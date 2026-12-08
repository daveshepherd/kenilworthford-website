/*
 * Web push handlers for the service worker. The production build imports this
 * into the Workbox service worker (importScripts in webpack.prod.js); the
 * development build serves it as the whole service worker. __PUBLIC_PATH__ is
 * replaced with the release's folder when it's copied.
 *
 * river-levels' web-push-deliverer sends each ford state change as
 * {title, body, url, tag, state, announcementId}.
 */
// The pages' cache of the API's responses (api-cache.js uses the same name)
const API_CACHE = 'api-responses';

/**
 * Fetches the ford's status again for each status URL the pages have cached,
 * so a page opened from the notification shows the new state straight away,
 * even offline, and tells open pages to show it. The push itself carries only
 * the state, not the reading's time or direction. The API's endpoint is in the
 * page's config.js, so this uses the URLs the pages cached.
 */
async function refreshCachedStatus() {
  const cache = await caches.open(API_CACHE);
  const requests = (await cache.keys()).filter((request) => new URL(request.url).pathname.endsWith('/status'));
  await Promise.all(requests.map((request) => cache.add(request.url).catch((error) => {
    console.error('Error refreshing the cached status:', error);
  })));
  if (requests.length > 0) {
    const windows = await self.clients.matchAll({ type: 'window' });
    windows.forEach((client) => client.postMessage({ type: 'api-updated', cacheName: API_CACHE }));
  }
}

/**
 * Shows a dot on the installed app's icon while the ford is flooded or
 * impassable, and clears it otherwise. Where the Badging API isn't supported,
 * or the site isn't installed, it does nothing.
 */
async function updateAppBadge(state) {
  if (!state || !('setAppBadge' in self.navigator)) return;
  if (state === 'flooded' || state === 'impassable') {
    await self.navigator.setAppBadge();
  } else {
    await self.navigator.clearAppBadge();
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(Promise.all([
    refreshCachedStatus().catch((error) => console.error('Error refreshing the cached status:', error)),
    updateAppBadge(data.state).catch((error) => console.error('Error updating the app badge:', error)),
    self.registration.showNotification(data.title || 'Kenilworth ford', {
      body: data.body || '',
      icon: '__PUBLIC_PATH__assets/icon-192.png',
      // One notification per station: a newer change replaces an older one,
      // and so does a repeat of the same one
      tag: data.tag || 'kenilworth',
      renotify: true,
      data: { state: data.state },
    }),
  ]));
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
