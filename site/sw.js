// Are&Be · service worker: só trata das notificações push (não guarda páginas em cache).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Are&Be', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Are&Be', {
    body: d.body || '', icon: 'icon-192.png', badge: 'favicon.png', tag: d.tag || undefined,
    data: { url: d.url || '#/hoje' }, lang: 'pt-PT',
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.url) || '#/hoje';
  const target = new URL('./' + hash, self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { c.postMessage({ type: 'open', hash }); return c.focus(); }
    }
    return self.clients.openWindow(target);
  })());
});
