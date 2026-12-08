/*
 * Keeps the API's last responses in the browser's Cache Storage, so the pages
 * can show the last known status and chart straight away, and when offline,
 * while the network catches up.
 *
 * The page does the caching, not Workbox, as only the page knows the API's
 * endpoint (config.js), which is on another origin. The service worker's push
 * handler (push-sw.js) refreshes these entries when the ford's state changes.
 */

// push-sw.js uses the same name
export const API_CACHE = 'api-responses';

const supported = typeof caches !== 'undefined';

/** The last response cached for a URL, as JSON, or undefined. */
export async function cachedJSON(url) {
  if (!supported) return undefined;
  try {
    const response = await caches.match(url, { cacheName: API_CACHE });
    return response ? await response.json() : undefined;
  } catch (error) {
    console.error('Error reading cached data:', error);
    return undefined;
  }
}

/**
 * Fetches a URL's JSON from the network, and caches the response for next
 * time. Rejects if the network fails, or doesn't answer within the timeout.
 */
export async function fetchJSON(url, { timeoutMs = 10000 } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  if (supported) {
    try {
      const cache = await caches.open(API_CACHE);
      await cache.put(url, response.clone());
    } catch (error) {
      // Private browsing can refuse storage; the page works without it
      console.error('Error caching data:', error);
    }
  }
  return response.json();
}
