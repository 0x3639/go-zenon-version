import { test, expect, type Page } from '@playwright/test';
const api = 'https://tw7v2v7y9rjq7mle1isnlktq.172.245.238.165.sslip.io';
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
test.beforeEach(async ({ page }) => { await page.route(`${api}/**`, route => route.fulfill({ status: 503, body: '{}' })); });

test('color mode follows the system until a choice is saved, including on the guide', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' }); await page.goto('/');
  await expect(page.getByRole('button', { name: 'Use dark mode' })).toBeVisible();
  const light = await background(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByRole('button', { name: 'Use light mode' })).toBeVisible();
  const dark = await background(page); expect(dark).not.toBe(light);
  await page.getByRole('button', { name: 'Use light mode' }).click(); expect(await background(page)).toBe(light);
  await page.reload(); await expect(page.getByRole('button', { name: 'Use dark mode' })).toBeVisible(); expect(await background(page)).toBe(light);
  await page.goto('/guide/'); expect(await background(page)).toBe(light);
});
test('navigation marks the current section and opens as a menu on small screens', async ({ page }, info) => {
  await page.goto('/'); const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const menu = page.getByRole('button', { name: 'Menu' });
  if (info.project.name === 'mobile') {
    await expect(nav).toBeHidden(); await menu.click(); await expect(nav).toBeVisible();
    await page.keyboard.press('Escape'); await expect(nav).toBeHidden(); await menu.click();
  } else await expect(menu).toBeHidden();
  await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'true');
  await nav.getByRole('link', { name: 'Peer explorer' }).click();
  if (info.project.name === 'mobile') await expect(nav).toBeHidden();
  // Read the closed menu directly: Playwright's click scrolls the page when its target is in a sticky bar.
  await expect(page.locator('#main-nav [aria-current]')).toHaveText('Peer explorer');
});
test('no page scrolls sideways between phone and tablet widths', async ({ page }) => {
  // Mobile emulation widens innerWidth to fit overflowing content, so compare with clientWidth.
  for (const path of ['/', '/guide/']) {
    await page.goto(path);
    for (const width of [320, 600, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
