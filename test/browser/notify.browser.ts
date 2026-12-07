import { join } from 'path';
import { expect, Page, Request, test } from '@playwright/test';
import { SiteServer, startSiteServer } from './site-server';
import { resolveVersion } from '../../src/version';

/**
 * Checks the "Notify me" control in a real browser: that it subscribes the
 * browser and sends the subscription to the API, and that turning it off
 * deletes it. Headless browsers can't reach a push service, so the tests
 * stand in for PushManager with a fake that records what it was asked.
 */

const version = resolveVersion();
const bucketDirectory = join(__dirname, '..', '..', 'dist', 'site');

const SUBSCRIPTION = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/test-endpoint',
  expirationTime: null,
  keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
};

let site: SiteServer;
test.beforeAll(async () => {
  site = await startSiteServer({ bucketDirectory, version });
});
test.afterAll(async () => site?.close());

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort());
  await context.grantPermissions(['notifications']);
  await context.addInitScript((subscription) => {
    // Headless Chromium reports 'denied' here even with the permission granted,
    // though Notification.requestPermission() resolves 'granted'
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    // A fake push subscription, kept in sessionStorage so it outlives a reload
    const fake = () => ({
      ...subscription,
      toJSON: () => subscription,
      unsubscribe: async () => {
        sessionStorage.removeItem('subscribed');
        return true;
      },
    });
    PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
      sessionStorage.setItem('subscribed', 'true');
      (window as any).subscribeOptions = {
        userVisibleOnly: options?.userVisibleOnly,
        keyLength: (options?.applicationServerKey as Uint8Array).length,
      };
      return fake() as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async function () {
      return (sessionStorage.getItem('subscribed') ? fake() : null) as unknown as PushSubscription;
    };
  }, SUBSCRIPTION);
});

/** Answers the subscriptions API with the status given, and records each request. */
async function routeSubscriptions(page: Page, status = 201) {
  const requests: Request[] = [];
  await page.route('**/api/push/subscriptions', async (route) => {
    requests.push(route.request());
    await route.fulfill({ status });
  });
  return requests;
}

const button = (page: Page) => page.getByRole('button', { name: /Notify me on this device|Stop notifications/ });

test('that turning notifications on sends the subscription to the API', async ({ page }) => {
  const requests = await routeSubscriptions(page);
  await page.goto(`${site.url}/`);
  await expect(button(page)).toHaveText('Notify me on this device');

  await button(page).click();

  await expect(button(page)).toHaveText('Stop notifications');
  await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#notifyStatus')).toContainText('You\'ll be notified');
  expect(requests.map((request) => request.method())).toEqual(['POST']);
  expect(requests[0].postDataJSON()).toEqual(SUBSCRIPTION);
  // An uncompressed P-256 public key
  expect(await page.evaluate(() => (window as any).subscribeOptions)).toEqual({
    userVisibleOnly: true,
    keyLength: 65,
  });
});

test('that turning notifications off deletes the subscription', async ({ page }) => {
  const requests = await routeSubscriptions(page);
  await page.goto(`${site.url}/`);
  await button(page).click();
  await expect(button(page)).toHaveText('Stop notifications');

  await button(page).click();

  await expect(button(page)).toHaveText('Notify me on this device');
  await expect(page.locator('#notifyStatus')).toHaveText('Notifications are off.');
  expect(requests.map((request) => request.method())).toEqual(['POST', 'DELETE']);
  expect(requests[1].postDataJSON()).toEqual({ endpoint: SUBSCRIPTION.endpoint });
});

test('that a subscribed browser shows notifications on and refreshes its subscription', async ({ page }) => {
  const requests = await routeSubscriptions(page);
  await page.goto(`${site.url}/`);
  await button(page).click();
  await expect(button(page)).toHaveText('Stop notifications');

  await page.reload();

  await expect(button(page)).toHaveText('Stop notifications');
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1].method()).toBe('POST');
});

test('that the control stays hidden where config.js has no VAPID key', async ({ page }) => {
  await page.route('**/config.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.__runtime_configuration = ${JSON.stringify({ apiEndpoint: `${site.url}/api` })};`,
    }),
  );
  await page.goto(`${site.url}/`);
  await expect(page.locator('#fordStatus')).not.toHaveText('Loading...');
  await expect(page.locator('#notify')).toBeHidden();
  // The section still offers X
  await expect(page.getByRole('heading', { name: 'Get notified' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Follow @kenilworthford' })).toBeVisible();
});

test('that a failed subscription leaves notifications off', async ({ page }) => {
  await routeSubscriptions(page, 502);
  await page.goto(`${site.url}/`);

  await button(page).click();

  await expect(button(page)).toHaveText('Notify me on this device');
  await expect(page.locator('#notifyStatus')).toContainText('couldn\'t be turned on');
  expect(await page.evaluate(() => sessionStorage.getItem('subscribed'))).toBeNull();
});
