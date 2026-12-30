/**
 * "Every screen has a way back" sweep, read-only, as pdf.verifiedM.
 *
 * For each protected page: renders without console errors, loading finishes within 10s,
 * no horizontal overflow, header text not cut off, there is a control that leaves the page,
 * and browser Back works. Plus: header menu items, bottom nav tabs, the profile view overlay,
 * a 404 route, and logged-out access.
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import {
  collectConsoleErrors, fullyInViewport, horizontalOverflow, HOME_URL, isMobile, waitForLoaded,
} from './_helpers.js';

const WHO = 'pdf.verifiedM';
const PAGES: Array<{ path: string; ready: (p: Page) => ReturnType<Page['getByText']> }> = [
  { path: '/dashboard', ready: (p) => p.locator('div.group.cursor-pointer').first() },
  { path: '/connections', ready: (p) => p.getByRole('link', { name: 'Connections' }).first() },
  { path: '/notifications', ready: (p) => p.getByRole('heading', { name: 'Notifications', exact: true }) },
  { path: '/profile', ready: (p) => p.getByText('Step 1 of 3') },
  { path: '/profile-pdf', ready: (p) => p.getByRole('heading', { level: 1, name: 'Bio-Data' }) },
  { path: '/settings', ready: (p) => p.getByRole('heading', { name: 'Settings' }) },
];

async function headerClipping(page: Page): Promise<string[]> {
  return page.locator('header').first().evaluate((h) => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of h.querySelectorAll('span, a, h1, p, button')) {
      const e = el as HTMLElement;
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      if (!r.width || s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) continue;
      const text = (e.innerText || '').trim();
      if (!text || e.children.length > 2) continue;
      if (e.scrollWidth > e.clientWidth + 1 && s.overflow !== 'visible') out.push(`"${text}" truncated`);
      if (r.right > vw + 1 || r.left < -1) out.push(`"${text}" off-screen`);
    }
    return out;
  });
}

async function openDiscoverProfile(page: Page) {
  await page.goto('/dashboard');
  const card = page.locator('div.group.cursor-pointer').first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  const view = page.locator('[data-profile-detail-view]');
  // The card can be visible before React has hydrated it (dev mode), so retry the tap.
  await expect(async () => {
    await card.getByText('View Full Profile').click();
    await expect(view).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  return view;
}

function backControl(page: Page, mobile: boolean) {
  const view = page.locator('[data-profile-detail-view]');
  return mobile
    ? view.locator('button:has(path[d="M15 19l-7-7 7-7"])').first()
    : view.locator('button:has(path[d="M6 18L18 6M6 6l12 12"])').first();
}

test.describe('Every protected page', () => {
  for (const { path, ready } of PAGES) {
    test(`${path}: renders cleanly and has a way back`, async ({ page, loginAs }) => {
      const cons = collectConsoleErrors(page);
      await loginAs(WHO);
      await page.goto('/notifications'); // a previous page to go back to
      await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
      const from = path === '/notifications' ? '/dashboard' : '/notifications';
      if (from === '/dashboard') await page.goto('/dashboard');

      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(ready(page)).toBeVisible({ timeout: 15_000 });

      const loaded = await waitForLoaded(page, 10_000);
      if (!loaded) {
        finding({ kind: 'ux', severity: 'medium', title: `${path}: still loading after 10s`,
          detail: 'A skeleton or spinner is still visible 10 seconds after the page opened.', screenshot: await snap(page, `slow-${path.slice(1)}`) });
      }
      expect.soft(loaded, 'loading finished within 10s').toBe(true);

      const ov = await horizontalOverflow(page);
      if (ov.overflow) {
        finding({ kind: 'ux', severity: 'medium', title: `${path}: page scrolls sideways`,
          detail: `scrollWidth ${ov.scrollWidth} > viewport ${ov.clientWidth}. Wide elements: ${ov.culprits.join(', ')}`, screenshot: await snap(page, `overflow-${path.slice(1)}`) });
      }
      expect.soft(ov.overflow, 'no horizontal overflow').toBe(false);

      const clipped = await headerClipping(page);
      if (clipped.length) {
        finding({ kind: 'ux', severity: 'low', title: `${path}: header text cut off`, detail: clipped.join('; '), screenshot: await snap(page, `header-${path.slice(1)}`) });
      }
      expect.soft(clipped, 'header text fully visible').toEqual([]);

      // A visible control that leaves the page: header logo (all pages), plus page-specific back.
      const logo = page.getByRole('link', { name: 'Amgel Jodi' }).first();
      await expect(logo).toBeVisible();
      if (path === '/profile-pdf') await expect(page.getByRole('button', { name: 'Go back' })).toBeVisible();
      const bottomNav = page.locator('body > div nav:not(header nav)').filter({ hasText: 'Discover' }).filter({ hasText: 'Connections' });
      observe(`${path}: ways out`, [
        'header logo → Discover',
        (await bottomNav.isVisible()) ? 'bottom nav' : null,
        path === '/profile-pdf' ? '"Go back" button' : null,
        isMobile(page) ? 'hamburger menu' : 'header nav links',
      ].filter(Boolean).join(', '));

      // Browser back returns to the previous page.
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${from}$`));
      await page.goForward();
      await expect(page).toHaveURL(new RegExp(`${path}$`));

      if (path !== '/dashboard') {
        await logo.click();
        await expect(page).toHaveURL(/\/dashboard$/);
      }

      if (cons.errors.length) {
        finding({ kind: 'bug', severity: 'low', title: `${path}: errors in the browser console`, detail: cons.errors.slice(0, 5).join('\n') });
      }
      expect.soft(cons.errors, 'console errors').toEqual([]);
    });
  }

  test('profile view: back control, browser back, no errors', async ({ page, loginAs }) => {
    const cons = collectConsoleErrors(page);
    await loginAs(WHO);
    const mobile = isMobile(page);
    const view = await openDiscoverProfile(page);
    expect.soft(await waitForLoaded(page), 'profile view loaded within 10s').toBe(true);

    const back = backControl(page, mobile);
    await expect(back, mobile ? 'floating back button' : 'close button').toBeVisible();
    const name = ((await back.getAttribute('aria-label')) ?? '') + ((await back.innerText()) ?? '').trim();
    if (!name) {
      finding({ kind: 'ux', severity: 'low', title: `Profile view ${mobile ? 'back' : 'close'} button has no accessible name`,
        detail: 'The floating back (mobile) / close (desktop) button in ProfileDetailView is an icon with no aria-label; screen readers announce just "button".' });
    }
    expect(await fullyInViewport(page, back)).toBe(true);

    const ov = await horizontalOverflow(page);
    expect.soft(ov.overflow, `no horizontal overflow (${ov.culprits.join(', ')})`).toBe(false);

    await back.click();
    await expect(view).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Browser / hardware back closes the view but stays in the app.
    await page.locator('div.group.cursor-pointer').first().getByText('View Full Profile').click();
    await expect(view).toBeVisible();
    // The view pushes a history entry in an effect after it mounts (twice in dev StrictMode);
    // a real user never presses Back within a few ms, so give it a moment.
    await page.waitForTimeout(400);
    await page.goBack();
    await expect(view).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);

    if (!mobile) {
      await page.locator('div.group.cursor-pointer').first().getByText('View Full Profile').click();
      await expect(view).toBeVisible();
      await page.keyboard.press('Escape');
      const escCloses = await view.isHidden().catch(() => false) || await view.waitFor({ state: 'hidden', timeout: 1_000 }).then(() => true, () => false);
      observe('Profile view and Escape (desktop)', escCloses ? 'Escape closes the profile view' : 'Escape does not close the profile view; only the X / backdrop do');
    }

    if (cons.errors.length) {
      finding({ kind: 'bug', severity: 'low', title: 'Profile view: errors in the browser console', detail: cons.errors.slice(0, 5).join('\n') });
    }
    expect.soft(cons.errors, 'console errors').toEqual([]);
  });
});

test.describe('Header menu', () => {
  test('every menu item goes to the right page', async ({ page, loginAs }) => {
    await loginAs(WHO);
    const mobile = isMobile(page);
    await page.goto('/dashboard');
    await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });

    const openMenu = async () => {
      const btn = page.getByRole('button', { name: mobile ? 'Menu' : 'More options' });
      await btn.click();
      await expect(page.getByRole('button', { name: 'Logout' })).toBeVisible();
      const menu = page.locator('div.absolute.right-0.mt-2').filter({ has: page.getByRole('button', { name: 'Logout' }) });
      expect.soft(await fullyInViewport(page, menu), 'menu fully on screen').toBe(true);
    };

    // In-app items.
    const inApp: Array<[string, RegExp]> = mobile
      ? [['Edit Profile', /\/profile$/], ['Create Bio-Data', /\/profile-pdf$/], ['Settings', /\/settings$/]]
      : [['Edit Profile', /\/profile$/], ['Bio-Data', /\/profile-pdf$/], ['Connections', /\/connections$/], ['Settings', /\/settings$/]]; // Discover: see the tabs test
    for (const [label, url] of inApp) {
      const inMenu = mobile || label === 'Settings'; // desktop: Settings is in the "More options" menu
      if (inMenu) await openMenu();
      await page.locator('header').getByRole('link', { name: label, exact: true }).first().click();
      await expect(page, label).toHaveURL(url);
      if (inMenu) await expect(page.getByRole('button', { name: 'Logout' }), 'menu closes after navigating').toBeHidden();
      await page.goBack();
      await expect(page, `back from ${label}`).toHaveURL(/\/dashboard$/);
    }

    // Download App opens the Play Store in a new tab (not followed).
    await openMenu();
    const dl = page.getByRole('link', { name: 'Download App' });
    await expect(dl).toHaveAttribute('href', /play\.google\.com\/store\/apps\/details\?id=com\.amgeljodi\.app/);
    await expect(dl).toHaveAttribute('target', '_blank');

    // Home-site pages: load, and Back returns to the app.
    for (const label of ['Contact Us', 'Terms of Service', 'Privacy Policy']) {
      if (!(await page.getByRole('button', { name: 'Logout' }).isVisible())) await openMenu();
      const link = page.getByRole('link', { name: label });
      const href = (await link.getAttribute('href'))!;
      expect(href.startsWith(HOME_URL), `${label} → ${href}`).toBe(true);
      const [resp] = await Promise.all([page.waitForNavigation(), link.click()]);
      expect.soft(resp?.status(), `${label} status`).toBeLessThan(400);
      await expect(page.locator('body')).not.toBeEmpty();
      const backToApp = await page.locator('a[href*="localhost:3002"], a[href*="app.amgeljodi.com"]').count();
      observe(`${label} page`, `${href} → ${resp?.status()}. Link back to the app on that page: ${backToApp ? 'yes' : 'no (only browser Back)'}`);
      await page.goBack();
      await expect(page, `back from ${label}`).toHaveURL(/\/dashboard$/);
    }
  });
});

test.describe('Bottom nav / main tabs', () => {
  test('each tab navigates and shows its active state', async ({ page, loginAs }) => {
    await loginAs(WHO);
    await page.goto('/dashboard');
    await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });
    const mobile = isMobile(page);

    if (mobile) {
      const nav = page.locator('nav').filter({ hasText: 'Discover' }).filter({ hasText: 'Connections' }).last();
      await expect(nav).toBeVisible();
      expect(await fullyInViewport(page, nav), 'bottom nav fully on screen').toBe(true);
      const discover = nav.getByRole('link', { name: 'Discover' });
      const connections = nav.getByRole('link', { name: 'Connections' });
      await expect(discover).toHaveClass(/text-myColor-600/);
      await expect(connections).toHaveClass(/text-gray-500/);

      await connections.click();
      await expect(page).toHaveURL(/\/connections$/);
      await expect(connections).toHaveClass(/text-myColor-600/);
      await expect(discover).toHaveClass(/text-gray-500/);

      await discover.click();
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(discover).toHaveClass(/text-myColor-600/);

      // Off the main tabs the bottom nav is hidden by design.
      await page.goto('/notifications');
      await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
      observe('Bottom nav on secondary pages', (await nav.isVisible()) ? 'Visible' : 'Hidden on /notifications, /profile, /profile-pdf, /settings (only the header leads back)');
    } else {
      const nav = page.locator('header nav');
      const discover = nav.getByRole('link', { name: 'Discover' });
      const connections = nav.getByRole('link', { name: 'Connections' });
      await expect(discover).toHaveClass(/bg-myColor-50/);
      await connections.click();
      await expect(page).toHaveURL(/\/connections$/);
      await expect(connections).toHaveClass(/bg-myColor-50/);
      await expect(discover).not.toHaveClass(/text-myColor-900 bg-myColor-50/);
      await discover.click();
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(discover).toHaveClass(/bg-myColor-50/);
    }
  });
});

test.describe('Dead ends', () => {
  test('unknown route shows a sensible 404 with a way back', async ({ page, loginAs }) => {
    await loginAs(WHO);
    const res = await page.goto('/does-not-exist');
    expect(res?.status()).toBe(404);
    const text = (await page.locator('body').innerText()).trim();
    expect(text.length).toBeGreaterThan(0);
    const links = await page.locator('a[href]').locator('visible=true').count();
    const buttons = await page.getByRole('button').locator('visible=true').count();
    observe('404 page', `Text: "${text.slice(0, 120).replace(/\s+/g, ' ')}"; visible links: ${links}, buttons: ${buttons}`);
    if (links + buttons === 0) {
      finding({ kind: 'ux', severity: 'low', title: '404 page has no way back',
        detail: `An unknown app URL shows Next.js's default "${text.replace(/\s+/g, ' ').slice(0, 60)}" page with no header, no link to Discover and no button. The user can only use browser Back (inside the Android app: the hardware back button).`,
        screenshot: await snap(page, '404') });
    }
    expect.soft(links + buttons, '404 page offers a way back').toBeGreaterThan(0);
  });

  test('logged out: protected pages send you to the home site', async ({ page }) => {
    for (const path of ['/dashboard', '/profile-pdf', '/settings', '/notifications']) {
      await page.goto(path);
      await expect(page, path).toHaveURL((u) => u.href.startsWith(HOME_URL));
    }
  });
});
