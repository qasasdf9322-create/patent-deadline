// OAuth 2.1 authorization server for the MCP connector (used by Claude's "Add custom connector").
//
// Who may connect: only the Google account whose e-mail equals ALLOWED_EMAIL.
// How: /authorize shows a page that signs in with Google through this Firebase project's Auth;
// the server checks the ID token, then issues a one-time code (PKCE S256) to the registered redirect URI.
// Tokens are random strings; only their SHA-256 hashes are stored (Firestore, server-only collections).
import crypto from 'node:crypto';
import {
  InvalidClientMetadataError, InvalidGrantError, InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import {loginPage, messagePage} from './pages.js';

const ACCESS_TTL = 3600;              // 1 hour
const REFRESH_TTL = 30 * 24 * 3600;   // 30 days (rotated on every use)
const CODE_TTL = 300;                 // 5 minutes
const PENDING_TTL = 600;              // 10 minutes to finish signing in
const MAX_AUTH_AGE = 600;             // Google sign-in must be this recent

// Claude's OAuth callback addresses. Registrations with any other redirect URI are refused,
// so nobody can register a look-alike client that would send codes elsewhere.
export const CLAUDE_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

const now = () => Math.floor(Date.now() / 1000);
const rand = () => crypto.randomBytes(32).toString('base64url');
const hash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const sameEmail = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export function createOAuth({db, auth, allowedEmail, extraRedirects = [], webConfig}) {
  const C = {
    clients: db.collection('mcp_clients'),
    pending: db.collection('mcp_pending'),
    codes: db.collection('mcp_codes'),
    tokens: db.collection('mcp_tokens'),
  };
  const allowedRedirects = new Set([...CLAUDE_REDIRECTS, ...extraRedirects]);

  // Take a one-time document: read and delete in one transaction, so it can be used only once.
  async function take(ref) {
    return db.runTransaction(async tx => {
      const s = await tx.get(ref);
      if (!s.exists) return null;
      tx.delete(ref);
      return s.data();
    });
  }

  async function issueTokens({uid, email, clientId, scopes, resource}) {
    const access = rand(), refresh = rand(), t = now();
    const batch = db.batch();
    batch.set(C.tokens.doc(hash(access)), {type: 'access', uid, email, clientId, scopes, resource: resource || null, exp: t + ACCESS_TTL});
    batch.set(C.tokens.doc(hash(refresh)), {type: 'refresh', uid, email, clientId, scopes, resource: resource || null, exp: t + REFRESH_TTL});
    await batch.commit();
    return {
      access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL, refresh_token: refresh,
      ...(scopes && scopes.length ? {scope: scopes.join(' ')} : {}),
    };
  }

  const clientsStore = {
    async getClient(clientId) {
      if (!clientId || String(clientId).includes('/')) return undefined;
      const s = await C.clients.doc(String(clientId)).get();
      return s.exists ? s.data() : undefined;
    },
    async registerClient(client) {
      const uris = client.redirect_uris || [];
      const bad = uris.filter(u => !allowedRedirects.has(u));
      if (!uris.length || bad.length) {
        throw new InvalidClientMetadataError(`redirect_uri not allowed: ${bad.join(', ') || '(none)'}`);
      }
      // Drop undefined values (Firestore refuses them).
      const doc = JSON.parse(JSON.stringify(client));
      await C.clients.doc(client.client_id).set(doc);
      return doc;
    },
  };

  const provider = {
    clientsStore,

    async authorize(client, params, res) {
      const rid = rand();
      await C.pending.doc(hash(rid)).set({
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state ?? null,
        scopes: params.scopes || [],
        resource: params.resource ? params.resource.href : null,
        exp: now() + PENDING_TTL,
      });
      sendHtml(res, 200, loginPage({rid, clientName: client.client_name || 'MCP 클라이언트', webConfig}));
    },

    async challengeForAuthorizationCode(client, code) {
      const s = await C.codes.doc(hash(code)).get();
      const d = s.exists ? s.data() : null;
      if (!d || d.clientId !== client.client_id || d.exp < now()) throw new InvalidGrantError('Invalid or expired authorization code');
      return d.codeChallenge;
    },

    async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
      // PKCE is checked by the SDK before this is called (challengeForAuthorizationCode).
      const d = await take(C.codes.doc(hash(code)));
      if (!d || d.clientId !== client.client_id || d.exp < now()) throw new InvalidGrantError('Invalid or expired authorization code');
      if (redirectUri && redirectUri !== d.redirectUri) throw new InvalidGrantError('redirect_uri mismatch');
      return issueTokens(d);
    },

    async exchangeRefreshToken(client, refreshToken, scopes) {
      const d = await take(C.tokens.doc(hash(refreshToken)));
      if (!d || d.type !== 'refresh' || d.clientId !== client.client_id || d.exp < now()) {
        throw new InvalidGrantError('Invalid or expired refresh token');
      }
      // Still the allowed owner, and the Google account still active?
      const user = await auth.getUser(d.uid).catch(() => null);
      if (!user || user.disabled || !sameEmail(user.email, allowedEmail()) || !sameEmail(d.email, allowedEmail())) {
        throw new InvalidGrantError('Account no longer allowed');
      }
      const keep = scopes && scopes.length ? scopes.filter(s => (d.scopes || []).includes(s)) : d.scopes;
      return issueTokens({...d, scopes: keep});
    },

    async verifyAccessToken(token) {
      const s = await C.tokens.doc(hash(token)).get();
      const d = s.exists ? s.data() : null;
      if (!d || d.type !== 'access' || d.exp < now()) throw new InvalidTokenError('Invalid or expired token');
      if (!sameEmail(d.email, allowedEmail())) throw new InvalidTokenError('Account not allowed');
      return {token, clientId: d.clientId, scopes: d.scopes || [], expiresAt: d.exp, extra: {uid: d.uid}};
    },

    async revokeToken(client, {token}) {
      const ref = C.tokens.doc(hash(token));
      const s = await ref.get();
      if (s.exists && s.data().clientId === client.client_id) await ref.delete();
    },
  };

  // POST /oauth/approve {rid, idToken}: the sign-in page sends the Google ID token here.
  async function approve(req, res) {
    res.set('Cache-Control', 'no-store');
    const {rid, idToken} = req.body || {};
    if (typeof rid !== 'string' || typeof idToken !== 'string') return res.status(400).json({error: '요청이 올바르지 않습니다.'});
    const pendingRef = C.pending.doc(hash(rid));
    const ps = await pendingRef.get();
    const p = ps.exists ? ps.data() : null;
    if (!p || p.exp < now()) return res.status(400).json({error: '로그인 요청이 만료되었습니다. Claude에서 연결을 다시 시작하세요.'});

    let tok;
    try {
      tok = await auth.verifyIdToken(idToken, true);
    } catch (e) {
      return res.status(401).json({error: 'Google 로그인을 확인하지 못했습니다.'});
    }
    // OAuth error texts above stay ASCII: they go into HTTP headers (WWW-Authenticate).
    const okEmail = tok.email_verified === true && sameEmail(tok.email, allowedEmail());
    const okProvider = tok.firebase && tok.firebase.sign_in_provider === 'google.com';
    const fresh = typeof tok.auth_time === 'number' && now() - tok.auth_time <= MAX_AUTH_AGE;
    if (!okEmail || !okProvider || !fresh) {
      console.warn('MCP login refused', {email: tok.email, provider: tok.firebase && tok.firebase.sign_in_provider, fresh});
      return res.status(403).json({error: '이 Google 계정으로는 연결할 수 없습니다. 허용된 본인 계정으로 로그인하세요.'});
    }

    const d = await take(pendingRef);
    if (!d) return res.status(400).json({error: '이미 처리된 로그인 요청입니다.'});
    const code = rand();
    await C.codes.doc(hash(code)).set({
      clientId: d.clientId, redirectUri: d.redirectUri, codeChallenge: d.codeChallenge,
      scopes: d.scopes, resource: d.resource, uid: tok.uid, email: tok.email, exp: now() + CODE_TTL,
    });
    const to = new URL(d.redirectUri);
    to.searchParams.set('code', code);
    if (d.state != null) to.searchParams.set('state', d.state);
    return res.json({redirect: to.href});
  }

  // POST /oauth/deny {rid}: the user pressed "취소".
  async function deny(req, res) {
    res.set('Cache-Control', 'no-store');
    const {rid} = req.body || {};
    if (typeof rid !== 'string') return res.status(400).json({error: '요청이 올바르지 않습니다.'});
    const d = await take(C.pending.doc(hash(rid)));
    if (!d) return res.status(400).json({error: '이미 처리된 로그인 요청입니다.'});
    const to = new URL(d.redirectUri);
    to.searchParams.set('error', 'access_denied');
    if (d.state != null) to.searchParams.set('state', d.state);
    return res.json({redirect: to.href});
  }

  return {provider, approve, deny};
}

export function sendHtml(res, status, html) {
  res.status(status)
    .set('Content-Type', 'text/html; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .set('X-Frame-Options', 'DENY')
    .set('Content-Security-Policy', "frame-ancestors 'none'")
    .set('Referrer-Policy', 'no-referrer')
    .send(html);
}

export {messagePage};
