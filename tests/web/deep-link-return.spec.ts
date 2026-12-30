/**
 * Links from outside the app (WhatsApp reminders) and coming back after login.
 *
 * - Logged out on an app page → home with `?next=<page>`, the login sheet opens, and after login
 *   the user lands back on that exact page (path + query).
 * - `next` only accepts in-app paths from an allow-list; anything else opens /dashboard.
 * - `/connections?r=<code>`: a reminder link code. A valid code opens that profile on top of the
 *   Incoming list; `r` is removed from the URL; bad/expired codes show a toast.
 *
 * Users: fresh users only (createFreshUser, no photos), so no seeded persona is touched.
 * Target profile: bg.f3 (read-only: only viewed). OTP: one real login per test, each on the fresh
 * user's own number (the verify limit is per phone).
 */
import type { Page, Locator } from '@playwright/test';
import { test, expect, snap, persona } from '../lib/fixtures.js';
import { env } from '../lib/env.js';
import { createFreshUser, type FreshUser } from '../lib/fresh.js';
import { createReminderLink, getReminderLink } from '../lib/db.js';
import { EMPTY_TITLE, profileView, waitTabLoaded } from './_conn-helpers.js';

const target = persona('bg.f3');

const freshVerified = (): Promise<FreshUser> => createFreshUser({ photos: 0, status: 'verified' });

/** The login sheet on the home site (LoginSheet.tsx). */
function loginSheet(page: Page): Locator {
  return page.locator('div.fixed.inset-0.z-\\[100\\]');
}

/** Real OTP login through the sheet, which must already be open. Uses the stage OTP. */
async function loginThroughSheet(page: Page, user: FreshUser): Promise<void> {
  const sheet = loginSheet(page);
  await expect(sheet.getByRole('heading', { name: 'Welcome' })).toBeVisible({ timeout: 15_000 });
  await sheet.getByPlaceholder('9876543210').fill(user.phone.slice(2));
  const sendRes = page.waitForResponse((r) => r.url().includes('/otp/send') && r.request().method() === 'POST');
  await sheet.getByRole('button', { name: /Send OTP/ }).click();
  expect((await sendRes).status(), 'POST /otp/send').toBe(200);
  await sheet.getByPlaceholder('0000').fill(env.stageOtp);
  const verifyRes = page.waitForResponse((r) => r.url().includes('/otp/verify'));
  await sheet.getByRole('button', { name: /Verify & Continue/ }).click();
  const vr = await verifyRes;
  test.skip(vr.status() === 429, 'OTP verify budget used up for this phone; try again in 15 minutes.');
  expect(vr.status(), 'POST /otp/verify').toBe(200);
}

function activeTabButton(page: Page, label: string): Locator {
  return page.getByRole('button', { name: label, exact: true }).filter({ visible: true }).first();
}

const toast = (page: Page) => page.getByTestId('app-toast');

test.describe('Logged out → login → back to the same page', () => {
  test('an app link with a query opens the login sheet and returns to it after login', async ({ page }) => {
    const user = await freshVerified();
    await page.goto(`${env.appUrl}/connections?tab=awaiting&src=wa`);

    // Sent to the home site with the page in `next`, and the sheet opens by itself.
    await page.waitForURL((u) => u.origin === new URL(env.homeUrl).origin, { timeout: 15_000 });
    const next = new URL(page.url()).searchParams.get('next');
    expect(next, 'next carries path + query').toBe('/connections?tab=awaiting&src=wa');
    await snap(page, 'login-sheet-auto-open');

    await loginThroughSheet(page, user);
    await page.waitForURL(`${env.appUrl}/connections?tab=awaiting&src=wa`, { timeout: 20_000 });
    await waitTabLoaded(page);
    await expect(activeTabButton(page, 'Pending')).toHaveClass(/bg-myColor-600/);
    await expect(page.getByRole('heading', { name: EMPTY_TITLE.awaiting })).toBeVisible();
  });

  test('a reminder link opens the profile after login, and the code leaves the URL', async ({ page }) => {
    const user = await freshVerified();
    const code = await createReminderLink({ recipientUserId: user.userId, targetProfileId: target.userId });

    await page.goto(`${env.appUrl}/connections?r=${code}`);
    await page.waitForURL((u) => u.origin === new URL(env.homeUrl).origin, { timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get('next')).toBe(`/connections?r=${code}`);

    await loginThroughSheet(page, user);
    await page.waitForURL((u) => u.origin === new URL(env.appUrl).origin && u.pathname === '/connections', { timeout: 20_000 });

    const view = profileView(page);
    await expect(view).toBeVisible({ timeout: 15_000 });
    await expect(view.getByText(new RegExp(`^${target.firstName}\\b.*, \\d{2}`)).first()).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('r'), { message: 'r removed from the URL' }).toBeNull();
    expect((await getReminderLink(code))?.clickedAt, 'click recorded').toBeTruthy();
    await snap(page, 'reminder-link-profile-after-login');
  });

  test('a logged-out link to a profile page comes back to it', async ({ page }) => {
    const user = await freshVerified();
    await page.goto(`${env.appUrl}/settings`);
    await page.waitForURL((u) => u.origin === new URL(env.homeUrl).origin, { timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get('next')).toBe('/settings');
    await loginThroughSheet(page, user);
    await page.waitForURL(`${env.appUrl}/settings`, { timeout: 20_000 });
  });
});

test.describe('next= on the home site', () => {
  test('a logged-in user opening home with a safe next goes straight there', async ({ page, loginToken }) => {
    const user = await freshVerified();
    await loginToken(user.token());
    await page.goto(`${env.homeUrl}/?next=${encodeURIComponent('/connections?tab=matches')}`);
    await page.waitForURL(`${env.appUrl}/connections?tab=matches`, { timeout: 20_000 });
    await waitTabLoaded(page);
    await expect(activeTabButton(page, 'Unlocked')).toHaveClass(/bg-myColor-600/);
  });

  const unsafe = [
    '//evil.example.com/connections',
    'https://evil.example.com/connections',
    '/\\evil.example.com',
    '/\t/evil.example.com',
    'javascript:alert(1)',
    '/admin',
    '/connectionsX',
    'connections',
  ];
  for (const value of unsafe) {
    test(`unsafe next ${JSON.stringify(value)} opens /dashboard`, async ({ page, loginToken }) => {
      const user = await freshVerified();
      await loginToken(user.token());
      await page.goto(`${env.homeUrl}/?next=${encodeURIComponent(value)}`);
      await page.waitForURL((u) => u.origin === new URL(env.appUrl).origin, { timeout: 20_000 });
      await page.waitForURL(`${env.appUrl}/dashboard`, { timeout: 20_000 });
      expect(new URL(page.url()).host, 'stayed on the app').toBe(new URL(env.appUrl).host);
    });
  }

  test('home without next does not open the login sheet by itself', async ({ page }) => {
    await page.goto(`${env.homeUrl}/`);
    await page.waitForLoadState('networkidle');
    await expect(loginSheet(page).getByRole('heading', { name: 'Welcome' })).toHaveCount(0);
  });
});

test.describe('Reminder link codes (logged in)', () => {
  test('a valid code opens the profile on top of the list; refresh does not reopen it', async ({ page, loginToken }) => {
    const user = await freshVerified();
    const code = await createReminderLink({ recipientUserId: user.userId, targetProfileId: target.userId });
    await loginToken(user.token());

    await page.goto(`/connections?tab=interested&r=${code}`);
    const view = profileView(page);
    await expect(view).toBeVisible({ timeout: 15_000 });
    await expect(view.getByText(new RegExp(`^${target.firstName}\\b.*, \\d{2}`)).first()).toBeVisible();
    await expect(toast(page)).toHaveCount(0);

    // r is gone, tab is kept.
    await expect.poll(() => new URL(page.url()).searchParams.get('r')).toBeNull();
    expect(new URL(page.url()).searchParams.get('tab')).toBe('interested');

    await page.reload();
    await waitTabLoaded(page);
    await expect(profileView(page)).toHaveCount(0);
  });

  test('the list loads without waiting for a slow code lookup', async ({ page, loginToken }) => {
    const user = await freshVerified();
    const code = await createReminderLink({ recipientUserId: user.userId, targetProfileId: target.userId });
    await loginToken(user.token());

    let releaseLookup: () => void = () => {};
    const lookupHeld = new Promise<void>((r) => { releaseLookup = r; });
    await page.route('**/api/links/**', async (route) => { await lookupHeld; await route.continue(); });

    await page.goto(`/connections?r=${code}`);
    // The Incoming list (empty for a fresh user) shows while the lookup is still held.
    await expect(page.getByRole('heading', { name: EMPTY_TITLE.interested })).toBeVisible({ timeout: 15_000 });
    await expect(profileView(page)).toHaveCount(0);

    releaseLookup();
    await expect(profileView(page)).toBeVisible({ timeout: 15_000 });
  });

  test('a code with no target profile just shows the Incoming list, no toast', async ({ page, loginToken }) => {
    const user = await freshVerified();
    const code = await createReminderLink({ recipientUserId: user.userId, template: 'request_reminder' });
    await loginToken(user.token());

    const lookup = page.waitForResponse((r) => r.url().includes(`/links/${code}`));
    await page.goto(`/connections?r=${code}`);
    expect((await lookup).status()).toBe(200);
    await waitTabLoaded(page);
    await expect(activeTabButton(page, 'Incoming')).toHaveClass(/bg-myColor-600/);
    await expect(profileView(page)).toHaveCount(0);
    await expect(toast(page)).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.get('r')).toBeNull();
  });

  const bad: Array<[string, (me: FreshUser) => Promise<string>, RegExp]> = [
    ['an expired code', (me) => createReminderLink({ recipientUserId: me.userId, targetProfileId: target.userId, expired: true }), /This link has expired/],
    ["someone else's code", async () => createReminderLink({ recipientUserId: persona('sec.a').userId, targetProfileId: target.userId }), /isn't valid for this account/],
    ['an unknown code', async () => 'Tnotarealcode', /isn't valid for this account/],
    ['a malformed code', async () => encodeURIComponent('../profiles/x'), /isn't valid for this account/],
  ];
  for (const [label, makeCode, message] of bad) {
    test(`${label} shows a toast and leaves the user on the Incoming list`, async ({ page, loginToken }) => {
      const user = await freshVerified();
      const code = await makeCode(user);
      await loginToken(user.token());

      await page.goto(`/connections?r=${code}`);
      await expect(toast(page)).toBeVisible({ timeout: 15_000 });
      await expect(toast(page)).toHaveText(message);
      await expect(profileView(page)).toHaveCount(0);
      await expect(page.getByRole('heading', { name: EMPTY_TITLE.interested })).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get('r')).toBeNull();

      // Refreshing does not bring the toast back.
      await page.reload();
      await waitTabLoaded(page);
      await expect(toast(page)).toHaveCount(0);
    });
  }
});
