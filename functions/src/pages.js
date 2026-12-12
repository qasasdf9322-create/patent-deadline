// HTML for the connector sign-in page.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
// JSON that is safe inside <script>.
const js = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028|\u2029/g, '');

const SDK = '10.14.1';

const shell = (title, body) => `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
  body{margin:0;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;background:#f6f6f7;color:#16181d}
  main{max-width:420px;margin:12vh auto;padding:28px;background:#fff;border:1px solid #e3e3e6;border-radius:12px}
  h1{font-size:20px;margin:0 0 12px}
  p{margin:0 0 14px;color:#3d4048}
  button{font:inherit;padding:10px 16px;border-radius:8px;border:1px solid #16181d;cursor:pointer}
  .go{background:#16181d;color:#fff;width:100%}
  .no{background:#fff;color:#16181d;width:100%;margin-top:8px}
  .err{color:#b42318}
  small{color:#6b6f78}
</style></head><body><main>${body}</main></body></html>`;

export function loginPage({rid, clientName, webConfig}) {
  return shell('특허 기한 관리 — 연결 허용', `
<h1>특허 기한 관리 연결</h1>
<p><b>${esc(clientName)}</b>이(가) 특허 기한 장부를 조회·등록·수정·완료 처리할 수 있도록 연결하려고 합니다.</p>
<p><small>본인 Google 계정으로 로그인해야 연결됩니다. 다른 계정은 거절됩니다.</small></p>
<button class="go" id="go" type="button">Google로 로그인하고 허용</button>
<button class="no" id="no" type="button">취소</button>
<p id="msg" role="status" style="margin-top:14px"></p>
<script src="https://www.gstatic.com/firebasejs/${SDK}/firebase-app-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/${SDK}/firebase-auth-compat.js"></script>
<script>
(() => {
  const RID = ${js(rid)}, CFG = ${js(webConfig)};
  const msg = (t, bad) => { const m = document.getElementById('msg'); m.textContent = t; m.className = bad ? 'err' : ''; };
  const btns = on => document.querySelectorAll('button').forEach(b => b.disabled = !on);
  const post = async (path, body) => {
    const r = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.redirect) throw new Error(j.error || '처리하지 못했습니다.');
    location.replace(j.redirect);
  };
  firebase.initializeApp(CFG.firebase);
  const auth = firebase.auth();
  if (CFG.authEmulator) auth.useEmulator(CFG.authEmulator);
  auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
  document.getElementById('go').onclick = async () => {
    btns(false); msg('Google 로그인 창을 여는 중…');
    try {
      const p = new firebase.auth.GoogleAuthProvider();
      p.setCustomParameters({prompt: 'select_account'});
      const cred = await auth.signInWithPopup(p);
      msg('확인하는 중…');
      const idToken = await cred.user.getIdToken(true);
      await auth.signOut();
      await post('/oauth/approve', {rid: RID, idToken});
    } catch (e) {
      msg(e && e.code === 'auth/popup-blocked' ? '팝업이 차단되었습니다. 팝업을 허용하고 다시 누르세요.' : (e && e.message) || String(e), true);
      btns(true);
    }
  };
  document.getElementById('no').onclick = async () => {
    btns(false);
    try { await post('/oauth/deny', {rid: RID}); } catch (e) { msg(e.message, true); btns(true); }
  };
})();
</script>`);
}

export function messagePage(title, text) {
  return shell(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p>`);
}
