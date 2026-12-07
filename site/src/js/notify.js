/*
 * The "Notify me" control: subscribes the browser to web push notifications
 * of ford state changes, through river-levels' /push/subscriptions API, or
 * unsubscribes it. config.js gives the API endpoint and the stage's VAPID
 * public key.
 */
const config = window.__runtime_configuration || {};
const SUBSCRIPTIONS_URL = `${config.apiEndpoint}/push/subscriptions`;

const supported =
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone =
  window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

/** The VAPID public key as push subscriptions want it. */
function applicationServerKey(base64url) {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** The service worker registration, or undefined if none takes control within a few seconds. */
async function registration() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((resolve) => setTimeout(() => resolve(undefined), 5000)),
  ]);
}

async function send(method, body) {
  const response = await fetch(SUBSCRIPTIONS_URL, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${method} ${SUBSCRIPTIONS_URL} returned ${response.status}`);
  }
}

function render(elements, state, message = '') {
  const { section, button, status } = elements;
  section.hidden = false;
  button.hidden = state === 'unavailable';
  button.disabled = state === 'busy';
  button.textContent = state === 'on' ? 'Stop notifications' : 'Notify me on this device';
  button.setAttribute('aria-pressed', String(state === 'on'));
  status.textContent = message;
}

async function subscribe(elements) {
  render(elements, 'busy');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    render(elements, 'off', 'Notifications are blocked for this site. Allow them in your browser settings to turn them on.');
    return;
  }
  const reg = await registration();
  if (!reg) {
    render(elements, 'unavailable', 'Notifications aren\'t available right now. Try reloading the page.');
    return;
  }
  let subscription;
  try {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey(config.vapidPublicKey),
    });
    await send('POST', subscription.toJSON());
    render(elements, 'on', 'You\'ll be notified when the ford floods, becomes impassable or clears.');
  } catch (error) {
    console.error('Subscribing failed:', error);
    if (subscription) {
      await subscription.unsubscribe().catch(() => {});
    }
    render(elements, 'off', 'Sorry, notifications couldn\'t be turned on. Please try again later.');
  }
}

async function unsubscribe(elements) {
  render(elements, 'busy');
  const reg = await registration();
  const subscription = reg && (await reg.pushManager.getSubscription());
  try {
    if (subscription) {
      await send('DELETE', { endpoint: subscription.endpoint });
      await subscription.unsubscribe();
    }
    render(elements, 'off', 'Notifications are off.');
  } catch (error) {
    console.error('Unsubscribing failed:', error);
    render(elements, 'on', 'Sorry, notifications couldn\'t be turned off. Please try again later.');
  }
}

async function initialise() {
  const elements = {
    section: document.getElementById('notify'),
    button: document.getElementById('notifyButton'),
    status: document.getElementById('notifyStatus'),
  };
  if (!elements.section || !config.vapidPublicKey) {
    return;
  }
  if (!supported) {
    render(
      elements,
      'unavailable',
      isIos && !isStandalone
        ? 'To get notifications on an iPhone or iPad, tap Share, then Add to Home Screen, and open the site from there.'
        : 'This browser can\'t show notifications from websites.',
    );
    return;
  }
  elements.button.addEventListener('click', () => {
    const on = elements.button.getAttribute('aria-pressed') === 'true';
    (on ? unsubscribe : subscribe)(elements);
  });

  const reg = await registration();
  const subscription = reg && (await reg.pushManager.getSubscription());
  if (subscription && Notification.permission === 'granted') {
    render(elements, 'on');
    // Sent again on each visit, so a subscription the API has dropped, or
    // one whose keys changed, is stored again
    send('POST', subscription.toJSON()).catch((error) =>
      console.error('Refreshing the subscription failed:', error),
    );
  } else {
    render(elements, 'off');
  }
}

document.addEventListener('DOMContentLoaded', initialise);
