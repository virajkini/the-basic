/**
 * UI helpers shared by connections / connection-tabs / notifications / verification-ux specs.
 * Selectors come from the app source (no data-testids):
 *   components/ConnectionButton.tsx, components/tabs/ConnectionsTab.tsx, components/NotificationBell.tsx,
 *   components/ProfileDetailView.tsx, components/search/*
 */
import { expect, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { env } from '../lib/env.js';

export const TAB_LABEL = { interested: 'Incoming', awaiting: 'Pending', matches: 'Unlocked' } as const;
export type TabId = keyof typeof TAB_LABEL;

export const EMPTY_TITLE: Record<TabId, string> = {
  interested: 'No incoming requests',
  awaiting: 'No pending requests',
  matches: 'No unlocked contacts yet',
};

/** A second, independent browser (another user) with the same device profile as this project. */
export async function secondUser(browser: Browser, testInfo: TestInfo, token: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const u = testInfo.project.use as Record<string, any>;
  const ctx = await browser.newContext({
    baseURL: env.appUrl,
    viewport: u.viewport,
    userAgent: u.userAgent,
    deviceScaleFactor: u.deviceScaleFactor,
    isMobile: u.isMobile,
    hasTouch: u.hasTouch,
  });
  await ctx.route(/posthog|i\.posthog\.com/, (r) => r.abort());
  await ctx.addCookies([{ name: 'accessToken', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  return { ctx, page };
}

export const visible = (l: Locator) => l.filter({ visible: true }).first();

export function isMobileLayout(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1440) < 768;
}

/** Discover tab fully loaded (heading row rendered, skeletons gone). */
export async function gotoDiscover(page: Page): Promise<void> {
  await page.goto('/dashboard');
  await waitDiscoverLoaded(page);
}

export async function waitDiscoverLoaded(page: Page): Promise<void> {
  // The profile cards' names render as "<First>, <age>"; wait for at least one card or the empty state.
  await expect(
    page.locator('h3').filter({ hasText: /^[A-Z][a-z]+, \d{2}/ }).or(page.getByText('No profiles to show yet')).first(),
  ).toBeVisible({ timeout: 20_000 });
}

/** Opens another member's profile through the header search (works on every layout). */
export async function openProfileByName(page: Page, firstName: string): Promise<Locator> {
  if (!page.url().includes('/dashboard')) await gotoDiscover(page);
  else await waitDiscoverLoaded(page);
  const box = visible(page.getByLabel('Search profiles by name', { exact: true }));
  const option = visible(page.getByRole('option').filter({ hasText: firstName }));
  // Retry: the search bar can collapse while the list re-renders.
  for (let attempt = 1; ; attempt++) {
    try {
      if (isMobileLayout(page)) {
        // The collapsed mobile bar stays in the DOM (opacity 0, aria-hidden), so check the trigger instead.
        // When expanded, the trigger is removed and a "Close search" button shows instead.
        const expanded = await page.getByRole('button', { name: 'Close search', exact: true }).isVisible();
        if (!expanded) await page.getByRole('button', { name: 'Search profiles', exact: true }).click({ timeout: 5_000 });
      }
      await box.fill(firstName, { timeout: 5_000 });
      await option.click({ timeout: 5_000 });
      break;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
  const view = profileView(page);
  await expect(view).toBeVisible();
  // Wait for the detail content (pills / contact / connect button) to finish loading.
  await expect(view.locator('.animate-pulse').first()).toBeHidden({ timeout: 15_000 }).catch(() => {});
  return view;
}

export function profileView(page: Page): Locator {
  return page.locator('[data-profile-detail-view]').last();
}

/** Back arrow (mobile) / X (desktop) on the profile detail view. */
export async function closeProfile(page: Page): Promise<void> {
  const view = profileView(page);
  const btn = isMobileLayout(page)
    ? view.locator('button:has(path[d^="M15 19l-7-7"])').first()
    : view.locator('button:has(path[d^="M6 18L18 6"])').first();
  await expect(btn, 'profile view has a back/close button').toBeVisible();
  await btn.click();
  await expect(page.locator('[data-profile-detail-view]')).toHaveCount(0);
}

/** Bottom nav (mobile) or header nav (desktop). */
export async function navTo(page: Page, name: 'Discover' | 'Connections'): Promise<void> {
  await visible(page.getByRole('link', { name, exact: true })).click();
  await expect(page).toHaveURL(name === 'Discover' ? /\/dashboard/ : /\/connections/);
}

export async function openTab(page: Page, tab: TabId): Promise<void> {
  await page.getByRole('button', { name: TAB_LABEL[tab], exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`tab=${tab}`));
  await waitTabLoaded(page);
}

export async function waitTabLoaded(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Connections', exact: true })).toBeVisible({ timeout: 15_000 });
  // Skeleton cards use animate-pulse; wait until the list or the empty state shows.
  await expect(
    page.locator('main div.group h3').filter({ visible: true })
      .or(page.getByRole('heading', { name: /^No (incoming|pending) requests$|^No unlocked contacts yet$/ })).first(),
  ).toBeVisible({ timeout: 15_000 });
}

/** Connection cards in the visible Connections tab, by the other person's first name. */
export function connCard(page: Page, firstName: string): Locator {
  return page.locator('main div.group')
    .filter({ has: page.locator('h3', { hasText: new RegExp(`^${firstName}\\b`) }) })
    .filter({ visible: true });
}

export function connCardNames(page: Page): Locator {
  return page.locator('main div.group h3').filter({ visible: true });
}

/** The notification bell that is visible in this layout (header has one for mobile and one for desktop). */
export function bell(page: Page): Locator {
  return visible(page.getByRole('button', { name: 'Notifications', exact: true }));
}

/** Badge number on the bell (0 when no badge). */
export async function bellCount(page: Page): Promise<number> {
  const badge = bell(page).locator('span');
  if (!(await badge.count()) || !(await badge.isVisible())) return 0;
  const t = (await badge.innerText()).trim();
  return t === '9+' ? 10 : parseInt(t, 10) || 0;
}

export async function cookieToken(ctx: BrowserContext): Promise<string[]> {
  return (await ctx.cookies(env.apiUrl)).filter((c) => c.name === 'accessToken').map((c) => c.value);
}

/** Decode a JWT payload without verifying (to see which `verified` claim the browser holds). */
export function jwtClaims(token: string): Record<string, any> {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

export function last10(phone: string): string {
  return phone.replace(/\D/g, '').slice(-10);
}
