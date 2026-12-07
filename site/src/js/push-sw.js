/*
 * Web push handlers for the service worker. The production build imports this
 * into the Workbox service worker (importScripts in webpack.prod.js); the
 * development build serves it as the whole service worker. __PUBLIC_PATH__ is
 * replaced with the release's folder when it's copied.
 *
 * river-levels' web-push-deliverer sends each ford state change as
 * {title, body, url, tag, state, announcementId}.
 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Kenilworth ford', {
      body: data.body || '',
      icon: '__PUBLIC_PATH__assets/icon-192.png',
      // One notification per station: a newer change replaces an older one,
      // and so does a repeat of the same one
      tag: data.tag || 'kenilworth',
      renotify: true,
      data: { state: data.state },
    }),
  );
});

// Opens the site, on this origin, or focuses it if it's already open. Not the
// notification's url, which is the production site even on development.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        return open.focus();
      }
      return self.clients.openWindow('/');
    }),
  );
});
