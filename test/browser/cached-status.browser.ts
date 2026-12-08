import { join } from 'path';
import { expect, Page, test } from '@playwright/test';
import { API_RESPONSES, SiteServer, startSiteServer } from './site-server';
import { resolveVersion } from '../../src/version';

/**
 * Checks that the pages keep the API's last responses: the home page shows the
 * last known status straight away and offline, the chart shows its last data
 * offline, and a push refreshes the cached status.
 */

const version = resolveVersion();
const bucketDirectory = join(__dirname, '..', '..', 'dist', 'site');

let site: SiteServer;
test.beforeAll(async () => {
  site = await startSiteServer({ bucketDirectory, version });
});
test.afterAll(async () => site?.close());

test.beforeEach(async ({ context }) => {
  // Keep the tests to this server, without analytics or other third parties
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort());
});

const FLOODED = { depth: 1.3, direction: 'rising', rate: 'fast', state: 'flooded' };
const status = (page: Page) => page.locator('#fordStatus');

/** Loads the home page while the API says the ford is flooded. */
async function visitWhileFlooded(page: Page) {
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { ...FLOODED, lastUpdate: new Date().toISOString() } }));
  await page.goto(`${site.url}/`);
  await expect(status(page)).toHaveText('Yes');
  await page.unrouteAll();
}

test.describe('without a service worker', () => {
  // The pages cache the API's responses themselves
  test.use({ serviceWorkers: 'block' });

  test('that the home page shows the last known status when the API is down', async ({ page }) => {
    await visitWhileFlooded(page);
    await page.route('**/api/status', (route) => route.abort());
    await page.reload();
    await expect(status(page)).toHaveText('Yes');
    await expect(page.locator('#lastUpdated time')).toBeVisible();
  });

  test('that the home page shows the last known status straight away when the API is slow', async ({ page }) => {
    await visitWhileFlooded(page);
    // The API doesn't answer
    await page.route('**/api/status', () => {});
    await page.reload();
    await expect(status(page)).toHaveText('Yes', { timeout: 2000 });
  });

  test('that a fresh status replaces the cached one', async ({ page }) => {
    await visitWhileFlooded(page);
    await page.reload();
    // The test server's status is clear
    await expect(status(page)).toHaveText('No');
  });

  test('that the chart shows its last data when the API is down', async ({ page }) => {
    await page.goto(`${site.url}/chart.html`);
    await expect(page.locator('#container .highcharts-series-0').first()).toBeVisible();
    await page.route('**/api/chart', (route) => route.abort());
    await page.reload();
    await expect(page.locator('#container .highcharts-series-0').first()).toBeVisible();
  });

  test('that the chart says so when it has no data', async ({ page }) => {
    await page.route('**/api/chart', (route) => route.abort());
    await page.goto(`${site.url}/chart.html`);
    await expect(page.locator('#container')).toContainText('Couldn\'t load the chart\'s data');
  });
});

test('that a push refreshes the cached status and the open page', async ({ page, context }) => {
  const original = API_RESPONSES['/api/status'];
  try {
    await page.goto(`${site.url}/`);
    await expect(status(page)).toHaveText('No');
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await page.evaluate(() => navigator.serviceWorker.ready);

    // The ford floods, and a push arrives. Tests can't send a real push, so
    // this calls the push handler's refresh directly.
    API_RESPONSES['/api/status'] = { ...FLOODED, lastUpdate: new Date().toISOString() };
    await worker.evaluate(() => (self as unknown as { refreshCachedStatus(): Promise<void> }).refreshCachedStatus());
    await expect(status(page)).toHaveText('Yes');

    // A page opened later shows it straight away, even with the API down
    await page.route('**/api/status', (route) => route.abort());
    await page.reload();
    await expect(status(page)).toHaveText('Yes');
  } finally {
    API_RESPONSES['/api/status'] = original;
  }
});
