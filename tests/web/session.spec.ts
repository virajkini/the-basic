/**
 * Session handling across the home site (3000) and the protected app (3002).
 * Persona: edit.userM (read-only here: we only log in / out with minted tokens).
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap, persona, mintToken } from '../lib/fixtures.js';
import { env } from '../lib/env.js';
import { createFreshUser } from '../lib/fresh.js';

// PostHog is proxied through /ingest on both Next apps; the shared fixture only blocks *posthog* URLs.
test.beforeEach(async ({ page }) => { await page.route('**/ingest/**', (r) => r.abort()); });


const PROTECTED = ['/dashboard', '/profile', '/connections', '/notifications', '/settings', '/profile-pdf'];
const onHome = (url: string) => url.startsWith(env.homeUrl);

/** Opens the app's account menu (burger on mobile, "More options" on desktop) and clicks Logout. */
async function logoutFromMenu(page: Page): Promise<void> {
  const burger = page.getByRole('button', { name: 'Menu' });
  if (await burger.isVisible()) await burger.click();
  else await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'Logout' }).locator('visible=true').click();
}

test.describe('Logged out', () => {
  for (const path of PROTECTED) {
    test(`visiting ${path} redirects to the home site`, async ({ page }) => {
      await page.context().clearCookies();
      await page.goto(path);
      await expect.poll(() => page.url(), { message: `${path} should end on the home site` }).toMatch(new RegExp(`^${env.homeUrl}`));
      // The home page should show its Login button, i.e. no redirect loop back into the app.
      await expect(page.locator('header').getByRole('button', { name: /^Login/ }).locator('visible=true').first()).toBeVisible();
    });
  }

  test('expired login cookie behaves like logged out (no redirect loop)', async ({ page, loginToken }) => {
    const me = persona('edit.userM');
    await loginToken(mintToken({ userId: me.userId, phone: me.phone, gender: me.gender, verified: true }, { expiresIn: -10 }));
    await page.goto('/dashboard');
    await expect.poll(() => page.url()).toMatch(new RegExp(`^${env.homeUrl}`));
    // Stays on home (AuthCheck's /auth/me returns 401) and shows Login.
    await expect(page.locator('header').getByRole('button', { name: /^Login/ }).locator('visible=true').first()).toBeVisible();
    expect(onHome(page.url())).toBe(true);
  });

  test('garbage login cookie behaves like logged out', async ({ page, loginToken }) => {
    await loginToken('not.a.jwt');
    for (const path of ['/dashboard', '/connections']) {
      await page.goto(path);
      await expect.poll(() => page.url()).toMatch(new RegExp(`^${env.homeUrl}`));
    }
    const me = await page.request.get(`${env.apiUrl}/auth/me`);
    expect(me.status()).toBe(401);
  });
});

test.describe('Logged in', () => {
  test('home page redirects a logged-in user into the app; other home pages do not', async ({ page, loginAs }) => {
    await loginAs('edit.userM');
    await page.goto(env.homeUrl + '/');
    await page.waitForURL(`${env.appUrl}/dashboard`, { timeout: 20_000 });
    await expect(page.getByText(/Welcome Rakesh/)).toBeVisible({ timeout: 15_000 });

    // AuthCheck only redirects from "/", so legal/content pages stay reachable.
    await page.goto(env.homeUrl + '/about');
    await expect(page.locator('h1').first()).toBeVisible();
    expect(page.url()).toBe(`${env.homeUrl}/about`);
  });

  test('all protected pages load for a logged-in user', async ({ page, loginAs }) => {
    await loginAs('edit.userM');
    for (const path of PROTECTED) {
      const res = await page.goto(path);
      expect.soft(res?.status(), `${path} status`).toBeLessThan(400);
      expect.soft(page.url(), `${path} stays in the app`).toContain(`${env.appUrl}${path}`);
    }
  });

  test('logout from the app menu clears the session', async ({ page, context, loginAs }) => {
    await loginAs('edit.userM');
    await page.goto('/dashboard');
    await expect(page.getByText(/Welcome Rakesh/)).toBeVisible({ timeout: 15_000 });

    const t0 = Date.now();
    await logoutFromMenu(page);
    await expect.poll(() => page.url(), { timeout: 20_000 }).toMatch(new RegExp(`^${env.homeUrl}`));
    const ms = Date.now() - t0;
    if (ms > 3000) {
      observe(
        `Logout took ${(ms / 1000).toFixed(1)} s`,
        'Likely the app\'s /api/logout route waiting on posthog.shutdown() (server-side analytics flush; PostHog is unreachable in tests). '
        + 'Check that prod logout is fast; a slow flush there would leave the user staring at the menu.',
      );
    }
    await expect(page.locator('header').getByRole('button', { name: /^Login/ }).locator('visible=true').first()).toBeVisible();

    const cookies = await context.cookies(env.appUrl);
    expect(cookies.find((c) => c.name === 'accessToken' && c.value), 'accessToken cookie removed').toBeUndefined();

    // Protected pages redirect again.
    await page.goto('/connections');
    await expect.poll(() => page.url()).toMatch(new RegExp(`^${env.homeUrl}`));

    // Browser Back must not show the previous user's data.
    await page.goto(env.homeUrl + '/');
    await page.goto('/dashboard');
    await expect.poll(() => page.url()).toMatch(new RegExp(`^${env.homeUrl}`));
    await page.goBack().catch(() => undefined);
    await page.waitForLoadState('domcontentloaded');
    const leaked = await page.getByText(/Welcome Rakesh/).isVisible().catch(() => false);
    if (leaked) {
      finding({
        kind: 'ux', severity: 'medium',
        title: 'After logout, browser Back shows the previous user\'s dashboard',
        detail: `URL ${page.url()} still shows "Welcome Rakesh" after logging out (page served from cache).`,
        screenshot: await snap(page, 'back-after-logout'),
      });
    }
    expect.soft(leaked, 'dashboard visible via Back after logout').toBe(false);
  });

  test('logout does not revoke the old token on the server (stateless JWT)', async ({ api }) => {
    const me = persona('edit.userM');
    const token = mintToken({ userId: me.userId, phone: me.phone, gender: me.gender, verified: true });
    const out = await api.withToken(token).post('/auth/logout');
    expect(out.status()).toBe(200);
    const after = await api.withToken(token).get('/auth/me');
    if (after.status() === 200) {
      observe(
        'Logout does not invalidate the token',
        'POST /auth/logout only clears the cookie; a copy of the same JWT still works until it expires (3 days, sliding).',
      );
    }
  });

  test('a brand-new user without a profile is sent to profile creation', async ({ page, loginToken }) => {
    const u = await createFreshUser({ withProfile: false });
    await loginToken(u.token());
    await page.goto('/');
    await page.waitForURL('**/dashboard');
    await expect(page.getByRole('heading', { name: "Let's Get You Started!" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link', { name: /Create My Profile/ })).toHaveAttribute('href', '/profile');
  });
});
