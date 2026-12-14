// Offline support. App files: network first (so updates arrive), cache as fallback.
// Fonts and the Firebase / Claude SDK scripts: cached copy first, refreshed in the background.
// Data requests (Firestore, Anthropic API) are never cached here.
// GitHub Pages can serve a file as 0 bytes right after a deploy: such responses are never cached,
// and an earlier good copy is used instead. Only page loads fall back to index.html.
const VERSION = 'dk-v6';
const APP = ['./', './index.html', './store.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const LIBS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'www.gstatic.com', 'esm.sh'];
const good = async res => res && res.ok && (await res.clone().blob()).size > 0;

self.addEventListener('install', e => {
  // Cache what arrives intact; a bad file now must not stop the update.
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(APP.map(u => fetch(u, {cache: 'reload'}).then(async r => { if (await good(r)) await c.put(u, r); }).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    const fallback = () => caches.match(req, {ignoreSearch: true}).then(r => r || (req.mode === 'navigate' ? caches.match('./index.html') : undefined));
    e.respondWith(fetch(req).then(async res => {
      if (await good(res)) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); return res; }
      return (await fallback()) || res;
    }).catch(async () => (await fallback()) || Response.error()));
  } else if (LIBS.includes(url.hostname)) {
    e.respondWith(caches.open(VERSION).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
  }
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(list => {
    const w = list.find(c => c.url.startsWith(self.registration.scope));
    return w ? w.focus() : self.clients.openWindow('./');
  }));
});
