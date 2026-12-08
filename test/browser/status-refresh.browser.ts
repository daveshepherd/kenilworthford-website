import { join } from 'path';
import { expect, Page, test } from '@playwright/test';
import { SiteServer, startSiteServer } from './site-server';
import { resolveVersion } from '../../src/version';

/**
 * Checks when the home page fetches the status, that it keeps the reading's
 * age current, and that the page and the service worker set the installed
 * app's badge while the ford is flooded.
 */

const version = resolveVersion();
const bucketDirectory = join(__dirname, '..', '..', 'dist', 'site');
const MINUTE = 60000;

let site: SiteServer;
test.beforeAll(async () => {
  site = await startSiteServer({ bucketDirectory, version });
});
test.afterAll(async () => site?.close());

test.beforeEach(async ({ context }) => {
  // Keep the tests to this server, without analytics or other third parties
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort());
});

/** Counts the page's status fetches. */
function countStatusFetches(page: Page) {
  const counter = { count: 0 };
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/status') counter.count++;
  });
  return counter;
}

/** Makes the page hidden or visible, as switching tabs or apps does. */
async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { value, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: value ? 'hidden' : 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test.describe('refreshing the status', () => {
  test.use({ serviceWorkers: 'block' });

  test('that the page fetches the status every 15 minutes while visible', async ({ page }) => {
    await page.clock.install();
    const fetches = countStatusFetches(page);
    await page.goto(`${site.url}/`);
    await expect(page.locator('#fordStatus')).toHaveText('No');
    expect(fetches.count).toBe(1);

    await page.clock.fastForward(15 * MINUTE);
    await expect.poll(() => fetches.count).toBe(2);
  });

  test('that the page doesn\'t fetch the status while hidden, and does when shown again', async ({ page }) => {
    await page.clock.install();
    const fetches = countStatusFetches(page);
    await page.goto(`${site.url}/`);
    await expect(page.locator('#fordStatus')).toHaveText('No');

    await setHidden(page, true);
    await page.clock.fastForward(40 * MINUTE);
    expect(fetches.count).toBe(1);

    await setHidden(page, false);
    await expect.poll(() => fetches.count).toBe(2);
  });

  test('that the page shows the reading\'s current age', async ({ page }) => {
    await page.clock.install();
    await page.goto(`${site.url}/`);
    await expect(page.locator('#fordStatus')).toHaveText('No');

    await page.clock.fastForward(5 * MINUTE);
    await expect(page.locator('#lastUpdated')).toHaveText('5 minutes ago');
  });
});

test.describe('the app badge', () => {
  test.use({ serviceWorkers: 'block' });

  // Records the page's Badging API calls
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const calls: string[] = [];
      Object.assign(window, { badgeCalls: calls });
      Object.assign(navigator, {
        setAppBadge: async () => { calls.push('set'); },
        clearAppBadge: async () => { calls.push('clear'); },
      });
    });
  });

  const badgeCalls = (page: Page) => page.evaluate(() => (window as unknown as { badgeCalls: string[] }).badgeCalls);

  test('that the page sets the badge while the ford is flooded', async ({ page }) => {
    await page.route('**/api/status', (route) => route.fulfill({
      json: { state: 'flooded', direction: 'rising', lastUpdate: new Date().toISOString() },
    }));
    await page.goto(`${site.url}/`);
    await expect(page.locator('#fordStatus')).toHaveText('Yes');
    expect(await badgeCalls(page)).toEqual(['set']);
  });

  test('that the page clears the badge while the ford is clear', async ({ page }) => {
    await page.goto(`${site.url}/`);
    await expect(page.locator('#fordStatus')).toHaveText('No');
    expect(await badgeCalls(page)).toEqual(['clear']);
  });

  test('that the page clears the badge when the reading is too old to trust', async ({ page }) => {
    await page.route('**/api/status', (route) => route.fulfill({
      json: { state: 'flooded', direction: 'rising', lastUpdate: new Date(Date.now() - 4 * 60 * MINUTE).toISOString() },
    }));
    await page.goto(`${site.url}/`);
    await expect(page.locator('#fordStatus')).toHaveText('Unavailable');
    expect(await badgeCalls(page)).toEqual(['clear']);
  });
});

test('that a push sets the badge while the ford is flooded, and clears it otherwise', async ({ page, context }) => {
  await page.goto(`${site.url}/`);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await page.evaluate(() => navigator.serviceWorker.ready);

  // Tests can't send a real push, so this calls the push handler's badge update
  const calls = await worker.evaluate(async () => {
    const recorded: string[] = [];
    const proto = Object.getPrototypeOf(self.navigator);
    Object.defineProperty(proto, 'setAppBadge', { configurable: true, value: async () => { recorded.push('set'); } });
    Object.defineProperty(proto, 'clearAppBadge', { configurable: true, value: async () => { recorded.push('clear'); } });
    const sw = self as unknown as { updateAppBadge(state?: string): Promise<void> };
    for (const state of ['flooded', 'impassable', 'clear', undefined]) {
      await sw.updateAppBadge(state);
    }
    return recorded;
  });
  // No state, such as a push without one, leaves the badge as it is
  expect(calls).toEqual(['set', 'set', 'clear']);
});
