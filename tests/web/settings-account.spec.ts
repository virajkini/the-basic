/**
 * Settings page, logout, and delete account.
 *
 * - /settings exists as a route; the delete-account control lives on the last step of
 *   Edit Profile ("Delete my account" → DeleteAccountModal).
 * - DELETE /api/users/account needs { confirmation: "DELETE" }. It removes the profile,
 *   connections (either side), notifications (recipient or actor) and S3 files, and keeps the
 *   users doc and the login on purpose (server/src/routes/users.ts): "delete account" deletes the
 *   created profile, so the user lands back on "Let's Get You Started!" and can create a new one.
 * - Everything that could delete uses a fresh user. pdf.verifiedM is only read.
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import { stageDb, getProfile } from '../lib/db.js';
import { env } from '../lib/env.js';
import { createFreshUser, type FreshUser } from '../lib/fresh.js';
import { HOME_URL, isMobile, waitForLoaded } from './_helpers.js';

async function openHeaderMenu(page: Page) {
  if (isMobile(page)) await page.getByRole('button', { name: 'Menu' }).click();
  else await page.getByRole('button', { name: 'More options' }).click();
}

/** Go to the last step of Edit Profile, where "Delete my account" is. */
async function openDeleteModal(page: Page) {
  await page.goto('/profile');
  await expect(page.getByText('Step 1 of 3')).toBeVisible({ timeout: 15_000 });
  await waitForLoaded(page);
  for (const step of ['Step 2 of 3', 'Step 3 of 3']) {
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText(step)).toBeVisible();
  }
  const link = page.getByRole('button', { name: 'Delete my account' });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeVisible();
  await link.click();
  const title = page.getByRole('heading', { name: 'Delete Account' });
  await expect(title).toBeVisible();
  const modal = page.locator('div.fixed.inset-0').filter({ has: title });
  return { modal, title };
}

async function counts(userId: string) {
  const db = await stageDb();
  return {
    profile: await db.collection('profiles').countDocuments({ _id: userId as any }),
    user: await db.collection('users').countDocuments({ _id: userId as any }),
    connections: await db.collection('connections').countDocuments({ $or: [{ fromUserId: userId }, { toUserId: userId }] }),
    notifications: await db.collection('notifications').countDocuments({ $or: [{ userId }, { actorUserId: userId }] }),
  };
}

/** Give the user one connection and notifications on both sides, with another fresh user. */
async function addSocialData(me: FreshUser, other: FreshUser) {
  const db = await stageDb();
  const now = new Date();
  await db.collection('connections').insertOne({ fromUserId: me.userId, toUserId: other.userId, status: 'PENDING', createdAt: now, updatedAt: now });
  await db.collection('notifications').insertMany([
    { userId: other.userId, type: 'REQUEST_RECEIVED', refId: 'test', actorUserId: me.userId, actorName: me.firstName, read: false, createdAt: now },
    { userId: me.userId, type: 'SHORTLISTED', refId: 'test', actorUserId: other.userId, actorName: other.firstName, read: false, createdAt: now },
  ]);
}

test.describe('Settings page', () => {
  test('renders, has a way out, and no dead links', async ({ page, loginAs, request }) => {
    await loginAs('pdf.verifiedM');
    const res = await page.goto('/settings');
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

    if (await page.getByText(/coming soon/i).isVisible()) {
      finding({ kind: 'ux', severity: 'low', title: 'Settings page is an unfinished placeholder',
        detail: '/settings only says "Settings page content coming soon...". It is not linked from the header menu or anywhere else, so users can only reach it by typing the URL. Delete account and logout live elsewhere (Edit Profile last step / header menu).',
        screenshot: await snap(page, 'settings-placeholder') });
    }

    // Is Settings reachable from the header menu?
    await openHeaderMenu(page);
    const inMenu = await page.getByRole('link', { name: /settings/i }).count();
    observe('Settings in the header menu', inMenu ? 'Linked' : 'Not linked from the header menu');
    await page.keyboard.press('Escape');

    // Every link inside the page content responds.
    const hrefs = await page.locator('main a[href]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    for (const href of [...new Set(hrefs)]) {
      if (!/^https?:/.test(href) || /play\.google\.com/.test(href)) continue;
      const r = await request.get(href, { maxRedirects: 5 });
      if (r.status() >= 400) {
        finding({ kind: 'bug', severity: 'medium', title: `Dead link on Settings: ${href}`, detail: `HTTP ${r.status()}` });
      }
      expect.soft(r.status(), href).toBeLessThan(400);
    }

    // Way out: the header logo goes to Discover.
    await page.getByRole('link', { name: 'Amgel Jodi' }).first().click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('logout ends the session and protected pages send you home', async ({ page, loginAs, context }) => {
    await loginAs('pdf.verifiedM');
    await page.goto('/dashboard');
    await openHeaderMenu(page);
    const logout = page.getByRole('button', { name: 'Logout' });
    await expect(logout).toBeVisible();
    const t0 = Date.now();
    await logout.click();
    await page.waitForURL((u) => u.href.startsWith(HOME_URL), { timeout: 30_000 });
    observe('Logout time', `${((Date.now() - t0) / 1000).toFixed(1)}s from tap to home page (the /api/logout route awaits a server-side PostHog flush; locally PostHog is unreachable, so this may be slower than prod).`);

    const cookies = await context.cookies();
    const access = cookies.find((c) => c.name === 'accessToken' && c.value);
    observe('Cookie after logout', access ? `accessToken still present (domain ${access.domain})` : 'accessToken cleared');

    await page.goto('/dashboard');
    await page.waitForLoadState('domcontentloaded');
    const stillIn = page.url().startsWith('http://localhost:3002') || page.url().includes('/dashboard');
    if (stillIn) {
      finding({ kind: 'bug', severity: 'high', title: 'After logout, /dashboard still opens',
        detail: `URL after logout + goto /dashboard: ${page.url()}. Cookie: ${access ? 'still set' : 'cleared'}.`,
        screenshot: await snap(page, 'after-logout') });
    }
    expect(page.url().startsWith(HOME_URL)).toBe(true);
  });
});

test.describe('Delete account', () => {
  test('modal opens, needs the exact word, and Cancel / backdrop change nothing', async ({ page, loginToken }) => {
    const u = await createFreshUser({ photos: 1 });
    await loginToken(u.token());
    const before = await counts(u.userId);
    expect(before.profile).toBe(1);

    const { modal } = await openDeleteModal(page);
    await expect(modal.getByText('This action cannot be undone')).toBeVisible();
    for (const t of ['Your profile information', 'All your photos', 'All connections (sent and received)', 'All notifications']) {
      await expect(modal.getByText(t)).toBeVisible();
    }
    const input = modal.getByPlaceholder('Type DELETE to confirm');
    const confirm = modal.getByRole('button', { name: 'Delete Account' });
    await expect(confirm).toBeDisabled();

    await input.fill('DELET');
    await expect(confirm).toBeDisabled();
    await input.fill('DELETE ');
    await expect(confirm).toBeDisabled();
    await input.fill('delete');
    const lowerOk = await confirm.isEnabled();
    observe('Delete confirmation is case-insensitive', lowerOk ? 'Typing "delete" (lower case) enables the button although the copy says type DELETE.' : 'Only "DELETE" enables the button.');
    await input.fill('DELETE');
    await expect(confirm).toBeEnabled();

    // Fully visible on this screen size.
    const box = await modal.locator('div.bg-white.rounded-2xl').boundingBox();
    const vp = page.viewportSize()!;
    expect.soft(box && box.y >= 0 && box.y + box.height <= vp.height + 1, 'modal fits the screen').toBe(true);

    // Accessibility: is it announced as a dialog, and does the input have a label?
    if ((await page.getByRole('dialog').filter({ hasText: 'Delete Account' }).count()) === 0) {
      finding({ kind: 'ux', severity: 'low', title: 'Delete-account modal is not announced as a dialog',
        detail: 'DeleteAccountModal has no role="dialog"/aria-modal and the confirmation input has only a placeholder, no label. Screen readers do not know a modal opened.' });
    }

    // Escape.
    await page.keyboard.press('Escape');
    const escCloses = !(await modal.isVisible());
    if (!escCloses) {
      observe('Delete-account modal and Escape', 'Escape does not close the modal (Cancel and the backdrop do).');
    }

    // Cancel clears and closes.
    if (escCloses) await openDeleteModal(page);
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal).toBeHidden();

    // Reopen: the typed text must not survive.
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await expect(modal.getByPlaceholder('Type DELETE to confirm')).toHaveValue('');
    await expect(modal.getByRole('button', { name: 'Delete Account' })).toBeDisabled();

    // Backdrop closes.
    await page.mouse.click(5, 5);
    await expect(modal).toBeHidden();

    const after = await counts(u.userId);
    expect(after).toEqual(before);
  });

  test('server: wrong confirmation is refused', async ({ api }) => {
    const u = await createFreshUser({ photos: 0 });
    for (const body of [{}, { confirmation: 'delete' }, { confirmation: 'yes' }]) {
      const r = await api.withToken(u.token()).delete('/users/account', body);
      expect(r.status(), JSON.stringify(body)).toBe(400);
    }
    expect((await counts(u.userId)).profile).toBe(1);
  });

  test('full deletion from the UI removes profile, connections and notifications; the login stays', async ({ page, loginToken, api, context }) => {
    test.setTimeout(90_000);
    const u = await createFreshUser({ photos: 1 });
    const other = await createFreshUser({ gender: 'F', photos: 0 });
    await addSocialData(u, other);
    const before = await counts(u.userId);
    expect(before).toMatchObject({ profile: 1, user: 1, connections: 1, notifications: 2 });

    await loginToken(u.token());
    const { modal } = await openDeleteModal(page);
    await modal.getByPlaceholder('Type DELETE to confirm').fill('DELETE');

    const respPromise = page.waitForResponse((r) => r.url().includes('/users/account') && r.request().method() === 'DELETE', { timeout: 20_000 });
    await modal.getByRole('button', { name: 'Delete Account' }).click();
    const resp = await respPromise.catch(() => null);
    const deleteUrl = resp?.url() ?? '(no request)';
    const deleteStatus = resp?.status() ?? 0;
    observe('Delete-account request from the web app', `${deleteUrl} → ${deleteStatus}`);

    let uiDeleted = deleteStatus === 200;
    if (!uiDeleted) {
      // Give the modal a moment to show its error.
      const err = modal.locator('p.text-red-600');
      await err.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
      const errText = (await err.isVisible()) ? await err.innerText() : '(no error text)';
      finding({ kind: 'bug', severity: 'high', title: 'Delete account from the web app fails',
        detail: `DeleteAccountModal calls fetch('/api/users/account') — a path on the app's own origin, not NEXT_PUBLIC_API_BASE_URL. The Next app has no such route (only /api/logout), so the request goes to ${deleteUrl} and returns ${deleteStatus}. The user sees: "${errText.slice(0, 160)}". Unless the hosting layer rewrites /api/* on app.amgeljodi.com to the API, users cannot delete their account from the website or the Android app.`,
        screenshot: await snap(page, 'delete-account-error') });
      expect.soft(deleteStatus, 'DELETE /users/account from the UI').toBe(200);

      // Still check the server's side of deletion, the way the modal intends to call it.
      const r = await api.withToken(u.token()).delete('/users/account', { confirmation: 'DELETE' });
      expect(r.status()).toBe(200);
      // Then do what the modal does on success.
      await page.evaluate(() => { localStorage.clear(); window.location.href = '/'; });
    }

    // DB: profile, connections, notifications gone; users doc kept by design.
    await expect.poll(async () => counts(u.userId), { timeout: 10_000 }).toEqual({ profile: 0, user: 1, connections: 0, notifications: 0 });
    expect(await getProfile(u.userId)).toBeNull();
    // The other user's notification about me is gone too (actor side), theirs from others untouched.
    expect((await counts(other.userId)).connections).toBe(0);

    // After deletion: is the user logged out?
    await page.waitForLoadState('domcontentloaded');
    await page.waitForURL((url) => !url.href.endsWith('/profile'), { timeout: 15_000 }).catch(() => {});
    const landed = page.url();
    const cookie = (await context.cookies()).find((c) => c.name === 'accessToken' && c.value);
    observe('After account deletion', `Landed on ${landed}; accessToken cookie ${cookie ? 'still set' : 'cleared'}${uiDeleted ? '' : ' (UI delete failed; server delete done via API, then the modal\'s success redirect was replayed)'}`);

    // By design the login stays: the user is back in the app with no profile, ready to start again.
    await page.goto('/dashboard');
    await page.waitForLoadState('domcontentloaded');
    expect(page.url().startsWith(env.appUrl), 'still logged in after deleting (users doc and login are kept)').toBe(true);
    await expect(page.getByRole('heading', { name: "Let's Get You Started!" }), 'no profile: the create-profile start screen').toBeVisible({ timeout: 15_000 });
  });
});
