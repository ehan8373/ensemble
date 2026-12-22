// Ensemble phone page: a tiny service worker so the page can be added to the home screen and show a
// notification when a card or a question waits (also while it is closed: the push is an empty nudge, the words come
// straight from the PC). It caches nothing (every answer comes live from the PC).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {}); // network only
self.addEventListener('push', (e) => e.waitUntil((async () => {
  let n = {};
  try { const r = await fetch('note', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(8000) }); if (r.ok) n = await r.json(); } catch {}
  await self.registration.showNotification(n.title || 'Ensemble has something for you', { body: n.body || 'Tap to open it.', tag: 'ensemble-card', renotify: true, icon: 'icon-192.png', badge: 'icon-192.png' });
})()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow ? self.clients.openWindow(self.registration.scope) : undefined;
  }));
});
