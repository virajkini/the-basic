/**
 * Bottom sheets, banners and prompts in the web app.
 *
 * - Notification permission banner, app-update banner and app-update prompt only appear
 *   inside the Android WebView (window.isAndroidApp + window.AmgelJodiNative). We simulate
 *   the bridge with an init script; the FCM token check is mocked with page.route.
 * - Notification bell dropdown (a sheet on mobile).
 *
 * Read-only for pdf.verifiedM: everything here lives in the browser's own storage.
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import { fullyInViewport, isMobile } from './_helpers.js';

const WHO = 'pdf.verifiedM';
const PLAY = /play\.google\.com\/store\/apps\/details\?id=com\.amgeljodi\.app/;

async function gotoDashboard(page: Page) {
  await page.goto('/dashboard');
  await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });
}

/** Pretend to be inside the Android app with the given versionCode and notification permission. */
async function fakeAndroidBridge(page: Page, versionCode: number, permission: 'granted' | 'denied' | 'default') {
  await page.addInitScript(([vc, perm]) => {
    const w = window as any;
    w.__bridge = { requested: 0 };
    w.isAndroidApp = true;
    w.AmgelJodiNative = {
      getAppInfo: () => JSON.stringify({ versionCode: vc, versionName: `test-${vc}` }),
      getNotificationPermissionStatus: () => perm,
      requestNotificationPermission: () => {
        w.__bridge.requested++;
        setTimeout(() => w.onNativeMessage?.('notificationPermissionResult', { granted: true }), 50);
      },
      pickImages: () => {},
      takePhoto: () => {},
    };
  }, [versionCode, permission] as const);
}

test.describe('Android-only banners (simulated bridge)', () => {
  test.beforeEach(async ({ loginAs }) => {
    await loginAs(WHO);
  });

  test('plain browsers never see the Android banners', async ({ page, context }) => {
    await context.grantPermissions(['notifications']).catch(() => {});
    await gotoDashboard(page);
    await expect(page.getByText('Enable notifications to get timely updates on connection requests.')).toHaveCount(0);
    await expect(page.getByText('Update available')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Please update the app' })).toHaveCount(0);
    observe('Notification permission on the web', 'The web app never asks for browser notification permission; the banner is only for the Android app (native bridge).');
  });

  test('notification permission banner: shows, Enable asks the app, Dismiss hides, max 3 times', async ({ page }) => {
    await fakeAndroidBridge(page, 50, 'denied');
    await gotoDashboard(page);
    const text = page.getByText('Enable notifications to get timely updates on connection requests.');
    const banner = page.locator('div').filter({ has: text }).filter({ has: page.getByRole('button', { name: 'Enable' }) }).last();
    await expect(banner).toBeVisible();
    const fits = await fullyInViewport(page, banner);
    expect.soft(fits, 'banner fully on screen').toBe(true);
    if (!fits) finding({ kind: 'ux', severity: 'low', title: 'Notification banner is cut off', screenshot: await snap(page, 'notif-banner') });
    const firstCount = Number(await page.evaluate(() => localStorage.getItem('notif_prompt_count')));
    expect(firstCount).toBeGreaterThanOrEqual(1);

    await banner.getByRole('button', { name: 'Enable' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__bridge.requested)).toBe(1);
    await expect(text).toBeHidden();

    // Keep opening the app: it must stop after at most 3 showings, and Dismiss must hide it.
    let shows = 1;
    for (let i = 0; i < 4; i++) {
      await page.reload();
      await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });
      if (!(await text.isVisible())) break;
      shows++;
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await expect(text).toBeHidden();
    }
    expect(shows, 'banner stops after at most 3 showings').toBeLessThanOrEqual(3);
    await page.reload();
    await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });
    await expect(text).toHaveCount(0);
    if (firstCount > 1) {
      observe('Notification banner counter (dev build)', `One app open counted ${firstCount} showings (React StrictMode runs the effect twice in dev), so locally it stops after ${shows} opens; prod counts once per open.`);
    }
    observe('Notification banner frequency', 'Shown on every app open (also right after Dismiss) until it has been shown 3 times, then never again — even if the user still has notifications off.');
  });

  test('notification banner is not shown when permission is already granted', async ({ page }) => {
    await fakeAndroidBridge(page, 50, 'granted');
    await gotoDashboard(page);
    await expect(page.getByText('Enable notifications to get timely updates on connection requests.')).toHaveCount(0);
  });

  test('old app version: update prompt and update banner', async ({ page }) => {
    await fakeAndroidBridge(page, 7, 'granted');
    await page.route('**/api/notifications/fcm-token-status', (r) => r.fulfill({ json: { hasToken: false } }));
    await page.route(/play\.google\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Play Store (stub)</h1>' }));
    await gotoDashboard(page);

    // Blocking prompt (versionCode < 9).
    const prompt = page.getByRole('dialog', { name: 'Please update the app' });
    await expect(prompt).toBeVisible();
    expect.soft(await fullyInViewport(page, prompt), 'update prompt fully on screen').toBe(true);
    await expect(prompt.getByRole('button', { name: 'Update on Play Store' })).toBeVisible();
    await prompt.getByRole('button', { name: 'Later' }).click();
    await expect(prompt).toBeHidden();

    // Non-blocking banner (versionCode < 8 and no FCM token).
    const bannerText = page.getByText('Update available');
    await expect(bannerText).toBeVisible();
    await expect(page.getByText('Update the app to get timely push notifications.')).toBeVisible();

    // Prompt is once per app launch (sessionStorage).
    await page.reload();
    await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });
    await expect(prompt).toHaveCount(0);

    // Banner dismiss is remembered.
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(bannerText).toBeHidden();
    await page.reload();
    await expect(page.locator('div.group.cursor-pointer').first()).toBeVisible({ timeout: 15_000 });
    await expect(bannerText).toHaveCount(0);
    observe('Update banner', 'The "Update available" banner has no Update button — only a dismiss X; the user is told to update but not given a link.');

    // "Update on Play Store" navigates to the store (new session → prompt again).
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await expect(prompt).toBeVisible();
    await Promise.all([page.waitForURL(PLAY), prompt.getByRole('button', { name: 'Update on Play Store' }).click()]);
  });
});

test.describe('Notification bell dropdown', () => {
  test('opens fully on screen and closes', async ({ page, loginAs }) => {
    await loginAs(WHO);
    await gotoDashboard(page);
    await page.locator('header').getByRole('button', { name: 'Notifications' }).locator('visible=true').first().click();
    const panel = page.locator('div.fixed.inset-x-3.top-16');
    await expect(panel).toBeVisible();
    const fits = await fullyInViewport(page, panel);
    expect.soft(fits, 'dropdown fully on screen').toBe(true);
    if (!fits) finding({ kind: 'ux', severity: 'low', title: 'Notification dropdown is cut off', screenshot: await snap(page, 'bell-dropdown') });

    if (isMobile(page)) {
      // Backdrop below the dropdown.
      const vp = page.viewportSize()!;
      await page.mouse.click(vp.width / 2, vp.height - 20);
    } else {
      await page.mouse.click(200, 600);
    }
    await expect(panel).toBeHidden();
  });
});
