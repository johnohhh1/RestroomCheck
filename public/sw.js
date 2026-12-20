// Restroom Check service worker: shows phone alerts and handles the On it / Snooze buttons.
// No fetch handler on purpose: pages always load fresh from the server.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : '' }; }
  const actions = d.ack ? [{ action: 'onit', title: 'On it' }, { action: 'snooze', title: 'Snooze 15 min' }] : [];
  event.waitUntil(self.registration.showNotification(d.title || 'Restroom Check', {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: !!d.tag,              // a repeat of the same alert rings again
    requireInteraction: !!d.sticky, // manager alerts stay up until handled
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    vibrate: [400, 200, 400, 200, 800],
    timestamp: d.ts || Date.now(),
    actions,
    data: { url: d.url || '/board', ack: d.ack || null },
  }));
});

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const { url, ack } = n.data || {};
  n.close();
  if ((event.action === 'onit' || event.action === 'snooze') && ack) {
    event.waitUntil(fetch('/api/push/ack', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-rc': '1' },
      body: JSON.stringify({ token: ack, action: event.action }),
    }).catch(() => {}));
    return;
  }
  const target = new URL(url || '/board', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url === target && 'focus' in w) return w.focus();
    }
    for (const w of wins) {
      if ('navigate' in w && 'focus' in w) { await w.focus(); return w.navigate(target); }
    }
    return self.clients.openWindow(target);
  })());
});
