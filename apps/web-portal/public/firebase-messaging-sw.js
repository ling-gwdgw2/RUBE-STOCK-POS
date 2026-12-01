/* eslint-disable no-undef */
/**
 * RUBE-STOCK-POS Owner Companion PWA — FCM Background Push Service Worker
 *
 * Handles background Web Push messages from Firebase Cloud Messaging (FCM)
 * and navigates / focuses the Owner Companion PWA (`/owner?store=...&event=...`) on click.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: 'RUBE POS', body: event.data.text() } };
  }

  const notif = payload.notification || {};
  const data = payload.data || {};
  const title = notif.title || data.title || 'RUBE POS Alert';
  const body = notif.body || data.body || '';
  const link =
    (payload.fcmOptions && payload.fcmOptions.link) ||
    data.link ||
    '/owner';

  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.eventType ? `rube-${data.storeId || 'store'}-${data.eventType}` : 'rube-pos-alert',
    renotify: true,
    data: {
      link,
      storeId: data.storeId || '',
      eventId: data.eventId || '',
      eventType: data.eventType || '',
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetLink =
    (event.notification && event.notification.data && event.notification.data.link) || '/owner';
  const targetUrl = new URL(targetLink, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if ('navigate' in client) {
            return client.navigate(targetUrl).then((navigated) => (navigated ? navigated.focus() : client.focus()));
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
