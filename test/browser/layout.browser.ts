import { join } from 'path';
import { expect, test } from '@playwright/test';
import { SiteServer, startSiteServer } from './site-server';
import { resolveVersion } from '../../src/version';

/**
 * Checks the site's layout and colours in a real browser: it follows the
 * system's light or dark mode, and fits a small phone's screen.
 */

const version = resolveVersion();
const bucketDirectory = join(__dirname, '..', '..', 'dist', 'site');
const PAGES = ['/', '/chart.html', '/about.html', `/${version}/offline.html`];

let site: SiteServer;
test.beforeAll(async () => {
  site = await startSiteServer({ bucketDirectory, version });
});
test.afterAll(async () => site?.close());

test.beforeEach(async ({ context }) => {
  // Keep the tests to this server, without analytics or other third parties
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort());
});

const backgroundColour = (page: import('@playwright/test').Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test.describe('in light mode', () => {
  test.use({ colorScheme: 'light' });

  test('that every page has a light background', async ({ page }) => {
    for (const path of PAGES) {
      await page.goto(`${site.url}${path}`);
      expect(await backgroundColour(page), path).toBe('rgb(255, 255, 255)');
    }
  });
});

test.describe('in dark mode', () => {
  test.use({ colorScheme: 'dark' });

  test('that every page has a dark background', async ({ page }) => {
    for (const path of PAGES) {
      await page.goto(`${site.url}${path}`);
      expect(await backgroundColour(page), path).toBe('rgb(18, 18, 18)');
    }
  });

  test('that the chart is drawn on the page\'s background', async ({ page }) => {
    await page.goto(`${site.url}/chart.html`);
    const background = page.locator('#container .highcharts-background');
    await expect(background).toHaveAttribute('fill', /transparent|rgba\(0, 0, 0, 0\)|none/);
  });
});

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test('that no page scrolls sideways', async ({ page }) => {
    for (const path of PAGES) {
      await page.goto(`${site.url}${path}`);
      // Names what sticks out past the screen's edge, to say what to fix
      const tooWide = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth <= width) return [];
        return Array.from(document.querySelectorAll('body *'))
          .filter((element) => element.getBoundingClientRect().right > width)
          .map((element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}`
            + `${element.className ? `.${String(element.className).split(' ').join('.')}` : ''}`
            + ` (right ${Math.round(element.getBoundingClientRect().right)}px, "${(element.textContent ?? '').trim().slice(0, 40)}")`);
      });
      expect(tooWide, path).toEqual([]);
    }
  });

  test('that the longest status fits', async ({ page }) => {
    // Readings over 3 hours old show "Unavailable"
    await page.route('**/api/status', (route) => route.fulfill({
      json: { state: 'clear', direction: 'falling', lastUpdate: new Date(Date.now() - 4 * 3600000).toISOString() },
    }));
    await page.goto(`${site.url}/`);
    const status = page.locator('#fordStatus');
    await expect(status).toHaveText('Unavailable');
    const fits = await status.evaluate((element) => {
      const box = element.closest('.status-box')!.getBoundingClientRect();
      const text = element.getBoundingClientRect();
      return text.left >= box.left && text.right <= box.right;
    });
    expect(fits).toBe(true);
  });
});
