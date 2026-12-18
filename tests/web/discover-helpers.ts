/**
 * Helpers for the Discover / filters / sort / favourites / profile-view / kundali specs.
 * Not a spec file (no .spec.ts), so Playwright does not run it directly.
 *
 * The Discover list has no data-testids. A card is `div.group.cursor-pointer` with an
 * <h3> "FirstName, age". On narrow screens (< 640px) the list is virtualised
 * (@tanstack/react-virtual): only rows near the viewport are in the DOM, each row is a
 * `[data-index]` element, so reading the full order means scrolling the list container.
 */
import type { Locator, Page, Response } from '@playwright/test';
import { expect } from '../lib/fixtures.js';

export interface DiscoverCard {
  _id: string;
  firstName: string;
  age: number;
  nativePlace: string;
  workLocation?: string | null;
  height: string;
  heightCm?: number;
  designation: string | null;
  verified: boolean;
  createdAt?: string;
  images: string[];
}

export interface DiscoverBody {
  success: boolean;
  profiles: DiscoverCard[];
  count: number;
  isVerified: boolean;
  deactivated?: boolean;
  sort: string;
}

/** Seeded personas only (u_stage_101…150). Fresh users made by other specs (u_stg_…) are ignored. */
export const isSeeded = (id: string) => /^u_stage_1\d\d$/.test(id);
export const label = (p: { firstName: string; age: number }) => `${p.firstName}, ${p.age}`;

const isDiscoverResponse = (r: Response) =>
  r.url().includes('/api/profiles/discover') && r.request().method() === 'GET';

/** Open /dashboard and return the discover response the app itself received. */
export async function gotoDiscover(page: Page, path = '/dashboard'): Promise<DiscoverBody> {
  const resP = page.waitForResponse(isDiscoverResponse, { timeout: 30_000 });
  await page.goto(path);
  const res = await resP;
  const body = (await res.json()) as DiscoverBody;
  return body;
}

/** Wait for the "Discover Profiles" (or daily "Welcome …") heading, i.e. the skeleton is gone. */
export async function waitForDiscoverReady(page: Page): Promise<void> {
  await expect(
    page.getByRole('heading', { level: 2 }).filter({ hasText: /^(Discover Profiles|Welcome .+)$/ }).first(),
  ).toBeVisible({ timeout: 20_000 });
}

/** Run an action and return the next discover response body it triggers. */
export async function nextDiscover(page: Page, action: () => Promise<unknown>): Promise<{ body: DiscoverBody; url: URL }> {
  const resP = page.waitForResponse(isDiscoverResponse, { timeout: 20_000 });
  await action();
  const res = await resP;
  return { body: (await res.json()) as DiscoverBody, url: new URL(res.url()) };
}

export const cards = (page: Page): Locator => page.locator('div.group.cursor-pointer');

export function cardByName(page: Page, firstName: string): Locator {
  return cards(page).filter({ has: page.locator('h3', { hasText: new RegExp(`^\\s*${firstName},`) }) });
}

/**
 * Read every card label ("Name, age") in on-screen order, scrolling the list container
 * so virtualised rows get rendered. Restores the scroll position afterwards.
 */
export async function collectCardLabels(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const firstCard = document.querySelector('div.group.cursor-pointer h3');
    if (!firstCard) return [];
    let scroller: HTMLElement | null = firstCard.parentElement;
    while (scroller && scroller !== document.body) {
      const oy = getComputedStyle(scroller).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight) break;
      scroller = scroller.parentElement;
    }
    const el = (scroller && scroller !== document.body ? scroller : document.scrollingElement) as HTMLElement;
    const text = (h: Element) => (h.textContent ?? '').replace(/\s+/g, ' ').trim();
    const virtualised = () => el.querySelector('[data-index]') !== null;
    if (!virtualised()) {
      return Array.from(document.querySelectorAll('div.group.cursor-pointer h3')).map(text);
    }
    const original = el.scrollTop;
    const rows = new Map<number, string[]>();
    el.scrollTop = 0;
    await wait(150);
    for (let guard = 0; guard < 400; guard++) {
      el.querySelectorAll('[data-index]').forEach((row) => {
        const idx = Number((row as HTMLElement).dataset.index);
        rows.set(idx, Array.from(row.querySelectorAll('div.group.cursor-pointer h3')).map(text));
      });
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) break;
      el.scrollTop += Math.max(200, Math.floor(el.clientHeight * 0.7));
      await wait(120);
    }
    el.scrollTop = original;
    await wait(100);
    return Array.from(rows.entries()).sort((a, b) => a[0] - b[0]).flatMap(([, names]) => names);
  });
}

/** Scroll the list until the card for `firstName` is rendered, then return it. */
export async function scrollToCard(page: Page, firstName: string): Promise<Locator> {
  const found = await page.evaluate(async (name) => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const find = () =>
      Array.from(document.querySelectorAll('div.group.cursor-pointer h3')).find((h) =>
        (h.textContent ?? '').trim().startsWith(`${name},`),
      );
    const firstCard = document.querySelector('div.group.cursor-pointer h3');
    if (!firstCard) return false;
    let scroller: HTMLElement | null = firstCard.parentElement;
    while (scroller && scroller !== document.body) {
      const oy = getComputedStyle(scroller).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight) break;
      scroller = scroller.parentElement;
    }
    const el = (scroller && scroller !== document.body ? scroller : document.scrollingElement) as HTMLElement;
    el.scrollTop = 0;
    await wait(120);
    for (let guard = 0; guard < 400; guard++) {
      const h = find();
      if (h) {
        h.scrollIntoView({ block: 'center' });
        await wait(150);
        return true;
      }
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) return false;
      el.scrollTop += Math.max(200, Math.floor(el.clientHeight * 0.7));
      await wait(120);
    }
    return false;
  }, firstName);
  expect(found, `card for ${firstName} should be in Discover`).toBe(true);
  const card = cardByName(page, firstName);
  await card.scrollIntoViewIfNeeded();
  return card;
}

/** Scroll position of the Discover list container. */
export async function discoverScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => {
    const firstCard = document.querySelector('div.group.cursor-pointer');
    let el: HTMLElement | null = firstCard as HTMLElement | null;
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el.scrollTop;
      el = el.parentElement;
    }
    return document.scrollingElement?.scrollTop ?? 0;
  });
}

export async function setDiscoverScrollTop(page: Page, top: number): Promise<void> {
  await page.evaluate(async (t) => {
    const firstCard = document.querySelector('div.group.cursor-pointer');
    let el: HTMLElement | null = firstCard as HTMLElement | null;
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) break;
      el = el.parentElement;
    }
    const target = el && el !== document.body ? el : (document.scrollingElement as HTMLElement);
    target.scrollTop = t;
    await new Promise((r) => setTimeout(r, 200));
  }, top);
}

/** The full-profile overlay (mobile slide-in or desktop modal). */
export const detailView = (page: Page): Locator => page.locator('[data-profile-detail-view]');

/** True when the app renders the mobile layout of the profile view (window width < 768). */
export async function isMobileLayout(page: Page): Promise<boolean> {
  return page.evaluate(() => window.innerWidth < 768);
}

/**
 * The back (mobile, top-left) / close (desktop, top-right) button of the profile view.
 * Neither has an accessible name, so this is structural.
 */
export async function profileBackButton(page: Page): Promise<Locator> {
  const view = detailView(page);
  return (await isMobileLayout(page))
    ? view.locator('button.fixed.top-4.left-4')
    : view.locator('button.absolute.top-4.right-4');
}

/** Open a profile from its Discover card via the "View Full Profile" hint (or the card in compact layout). */
export async function openProfileFromCard(page: Page, firstName: string): Promise<void> {
  const card = await scrollToCard(page, firstName);
  const hint = card.getByText('View Full Profile');
  if (await hint.count()) await hint.click();
  else await card.locator('h3').click({ force: true });
  await expect(detailView(page)).toBeVisible();
}

/** Close any open sheet/modal so the next step starts from the plain list. */
export async function closeSheets(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
}

/**
 * Start as a returning user whose saved sort is `sort` (only if nothing is saved yet, so a
 * sort chosen during the test survives reloads).
 *
 * Why: on a first visit DiscoverTab fetches with "relevant" but, under React StrictMode in
 * `next dev`, its layout effect runs twice and the second run switches the sort state to
 * "recent" without refetching, so the sheet highlights "Recently Added" while the list is in
 * "Relevant" order, and picking "Recently Added" then does nothing. Production builds run the
 * effect once, so this is a dev-server artefact, not an app bug.
 */
export async function pinSavedSort(page: Page, sort = 'relevant'): Promise<void> {
  await page.addInitScript((s) => {
    try {
      if (!localStorage.getItem('amgel-dashboard-sort-visited')) {
        localStorage.setItem('amgel-dashboard-sort-visited', '1');
        localStorage.setItem('amgel-dashboard-sort', s);
      }
    } catch { /* ignore */ }
  }, sort);
}
