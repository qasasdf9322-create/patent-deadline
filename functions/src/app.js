// Express app: OAuth endpoints + the MCP endpoint at /mcp.
import express from 'express';
import {mcpAuthRouter, getOAuthProtectedResourceMetadataUrl} from '@modelcontextprotocol/sdk/server/auth/router.js';
import {requireBearerAuth} from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {createOAuth, sendHtml, messagePage} from './oauth.js';
import {buildMcpServer} from './mcp.js';

// Rate limits are kept per server instance. Behind Firebase Hosting the client address is not
// reliable, so the limits act as an overall cap, which suits a one-person server.
const RL = {validate: false};

export function buildApp({db, auth, baseUrl, allowedEmail, extraRedirects, webConfig}) {
  const base = new URL(baseUrl);
  const mcpUrl = new URL('/mcp', base);
  const {provider, approve, deny} = createOAuth({db, auth, allowedEmail, extraRedirects, webConfig});

  const app = express();
  app.disable('x-powered-by');

  app.use(mcpAuthRouter({
    provider,
    issuerUrl: base,
    resourceServerUrl: mcpUrl,
    resourceName: '특허 기한 관리',
    scopesSupported: ['deadlines'],
    authorizationOptions: {rateLimit: {...RL, max: 60}},
    tokenOptions: {rateLimit: {...RL, max: 120}},
    revocationOptions: {rateLimit: {...RL, max: 60}},
    clientRegistrationOptions: {rateLimit: {...RL, max: 20}, clientSecretExpirySeconds: 0},
  }));

  // Some clients look for the resource metadata at the root as well.
  app.get('/.well-known/oauth-protected-resource', (req, res) => {
    res.set('Access-Control-Allow-Origin', '*').json({
      resource: mcpUrl.href, authorization_servers: [base.href], scopes_supported: ['deadlines'], resource_name: '특허 기한 관리',
    });
  });

  app.post('/oauth/approve', express.json({limit: '16kb'}), (req, res, next) => approve(req, res).catch(next));
  app.post('/oauth/deny', express.json({limit: '4kb'}), (req, res, next) => deny(req, res).catch(next));

  const bearer = requireBearerAuth({verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl)});

  // Stateless Streamable HTTP: one MCP server per request, plain JSON replies (no long-lived streams).
  app.post('/mcp', bearer, express.json({limit: '1mb'}), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const uid = req.auth && req.auth.extra && req.auth.extra.uid;
    if (!uid) return res.status(401).json({error: 'unauthorized'});
    const server = buildMcpServer(db, uid);
    const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.status(500).json({jsonrpc: '2.0', error: {code: -32603, message: 'Internal error'}, id: null});
    }
  });
  app.all('/mcp', bearer, (req, res) => {
    res.status(405).set('Allow', 'POST').json({jsonrpc: '2.0', error: {code: -32000, message: 'Method not allowed.'}, id: null});
  });

  app.get('/', (req, res) => sendHtml(res, 200, messagePage('특허 기한 관리 MCP 서버',
    `Claude의 커스텀 커넥터에 ${mcpUrl.href} 를 넣어 연결하세요.`)));

  app.use((req, res) => res.status(404).json({error: 'not_found'}));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (!res.headersSent) res.status(500).json({error: 'server_error'});
  });
  return app;
}
