import { join } from 'path';
import { chromium } from '@playwright/test';
import { startSiteServer } from './site-server';
import { resolveVersion } from '../../src/version';

/**
 * Takes the web app manifest's screenshots, which browsers show in the install
 * prompt, from the site build with the test server's canned status. Run it
 * after a design change, with npx projen site:screenshots (needs site:build
 * first), and commit the images. Their sizes must match the manifest's.
 */

const IMAGES = join(__dirname, '..', '..', 'site', 'src', 'images');
const SCREENSHOTS = [
  // 780x1688
  { file: 'screenshot-narrow.png', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
  // 1280x800
  { file: 'screenshot-wide.png', viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
];

async function main() {
  const site = await startSiteServer({
    bucketDirectory: join(__dirname, '..', '..', 'dist', 'site'),
    version: resolveVersion(),
  });
  const browser = await chromium.launch();
  try {
    for (const { file, viewport, deviceScaleFactor } of SCREENSHOTS) {
      const context = await browser.newContext({ viewport, deviceScaleFactor, colorScheme: 'light' });
      // The icon font, but no other third parties
      await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|fonts\.(googleapis|gstatic)\.com)/, (route) => route.abort());
      const page = await context.newPage();
      await page.goto(`${site.url}/`, { waitUntil: 'networkidle' });
      await page.locator('#fordStatus').filter({ hasNotText: 'Loading...' }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(IMAGES, file) });
      await context.close();
      console.log(`Saved site/src/images/${file}`);
    }
  } finally {
    await browser.close();
    await site.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
