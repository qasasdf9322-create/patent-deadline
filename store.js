// Storage for the patent deadline app.
// Both stores expose the small Firestore-like surface the page uses:
//   db.collection(name).add(data) / .onSnapshot(cb, err)
//   db.doc('col/id').set(data) / .update(patch) / .delete() / .onSnapshot(cb, err)
//   db.writeMany([[path, data], ...])   (bulk import)
// Snapshots look like Firestore's: {docs:[{id, data()}], metadata:{fromCache}} and {exists, data()}.
(() => {
  const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const genId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // ---- On this device only (localStorage) ----
  function local() {
    const KEY = 'dk.data';
    const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
    let data = load();
    const subs = new Set();
    const save = () => localStorage.setItem(KEY, JSON.stringify(data));
    const fire = s => {
      if (s.id) {
        const d = data[s.col] && data[s.col][s.id];
        s.cb({exists: !!d, data: () => clone(d), metadata: {fromCache: false}});
      } else {
        const docs = Object.entries(data[s.col] || {}).map(([id, d]) => ({id, data: () => clone(d)}));
        s.cb({docs, metadata: {fromCache: false}});
      }
    };
    const notify = col => { for (const s of subs) if (!col || s.col === col) fire(s); };
    // Another tab of the app changed the data.
    window.addEventListener('storage', e => { if (e.key === KEY) { data = load(); notify(); } });
    const listen = (col, id) => (cb) => { const s = {col, id, cb}; subs.add(s); queueMicrotask(() => fire(s)); return () => subs.delete(s); };
    const doc = (col, id) => ({
      async set(v) { (data[col] = data[col] || {})[id] = clone(v); save(); notify(col); },
      async update(v) {
        if (!data[col] || !data[col][id]) throw Object.assign(new Error('문서를 찾을 수 없습니다.'), {code: 'not_found'});
        Object.assign(data[col][id], clone(v)); save(); notify(col);
      },
      async delete() { if (data[col]) delete data[col][id]; save(); notify(col); },
      onSnapshot: listen(col, id),
    });
    return {
      kind: 'local',
      doc(path) { const [c, i] = path.split('/'); return doc(c, i); },
      collection(c) { return {async add(v) { const id = genId(); await doc(c, id).set(v); return {id}; }, onSnapshot: listen(c)}; },
      async writeMany(list) { for (const [path, v] of list) { const [c, i] = path.split('/'); (data[c] = data[c] || {})[i] = clone(v); } save(); notify(); },
    };
  }

  // ---- Synced through the user's own Firebase project (Google sign-in) ----
  const SDK = '10.14.1';
  const loadScript = src => new Promise((ok, bad) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Firebase를 불러오지 못했습니다 (인터넷 연결 확인).'));
    document.head.append(s);
  });
  async function firebaseStore(config) {
    for (const m of ['app', 'auth', 'firestore']) await loadScript(`https://www.gstatic.com/firebasejs/${SDK}/firebase-${m}-compat.js`);
    const fb = window.firebase;
    if (!fb.apps.length) fb.initializeApp(config);
    const auth = fb.auth();
    await auth.getRedirectResult().catch(() => {});
    const user = await new Promise(r => { const u = auth.onAuthStateChanged(x => { u(); r(x); }); });
    const provider = new fb.auth.GoogleAuthProvider();
    const login = () => auth.signInWithPopup(provider).catch(e => {
      if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) return auth.signInWithRedirect(provider);
      throw e;
    });
    if (!user) return {kind: 'firebase', needsLogin: true, login};
    const fs = fb.firestore();
    try { await fs.enablePersistence({synchronizeTabs: true}); } catch (e) {} // offline copy; fine if unsupported
    const root = fs.collection('users').doc(user.uid);
    const doc = path => { const [c, i] = path.split('/'); return root.collection(c).doc(i); };
    return {
      kind: 'firebase', user, login, logout: () => auth.signOut(),
      doc, collection: c => root.collection(c),
      async writeMany(list) {
        for (let i = 0; i < list.length; i += 400) {
          const b = fs.batch();
          for (const [path, v] of list.slice(i, i + 400)) b.set(doc(path), v);
          await b.commit();
        }
      },
    };
  }

  window.DKStore = {local, firebase: firebaseStore};
})();
