/**
 * Filter sheet, sort sheet and name search on Discover.
 * Persona: discover.viewerM (Suhas, verified man → sees women). Read-only targets: seeded women.
 * Fresh users created by other specs (Testmale/Testfemale, u_stg_…) are ignored everywhere.
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { stageDb } from '../lib/db.js';
import {
  collectCardLabels, detailView, gotoDiscover, isSeeded, label, nextDiscover, openProfileFromCard,
  pinSavedSort, profileBackButton, waitForDiscoverReady, type DiscoverBody, type DiscoverCard,
} from './discover-helpers.js';

const viewer = persona('discover.viewerM');

const notFresh = (l: string) => !/^Test(male|female),/.test(l);
const seededLabels = (body: DiscoverBody) => body.profiles.filter((p) => isSeeded(p._id)).map(label);

async function openDiscover(page: Page): Promise<DiscoverBody> {
  const body = await gotoDiscover(page);
  await waitForDiscoverReady(page);
  return body;
}

// ---------- filter sheet ----------
const filterButton = (page: Page) => page.getByRole('button', { name: /^\d?\s*Filter$/ });
const filterHeading = (page: Page) => page.getByRole('heading', { name: 'Filters', exact: true });

async function openFilters(page: Page) {
  await filterButton(page).click();
  await expect(filterHeading(page)).toBeVisible();
}

/** The X in the sheet header (no accessible name, so: last button in the header row). */
const filterCloseX = (page: Page) => filterHeading(page).locator('xpath=../..').locator('button').last();
const locationCard = (page: Page) =>
  page.locator('div.rounded-2xl').filter({ has: page.getByRole('heading', { name: /^Location/ }) });

function ageOk(p: DiscoverCard, min?: number, max?: number) {
  return (min === undefined || p.age >= min) && (max === undefined || p.age <= max);
}

test.describe('Filter sheet', () => {
  test('opens, and closes with the X, Cancel, the backdrop and Escape', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await openDiscover(page);

    await openFilters(page);
    await filterCloseX(page).click();
    await expect.soft(filterHeading(page), 'closed by X').toBeHidden();

    await openFilters(page);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.soft(filterHeading(page), 'closed by Cancel').toBeHidden();

    await openFilters(page);
    await page.mouse.click(8, 8); // backdrop (sheet is at the bottom / centred)
    await expect.soft(filterHeading(page), 'closed by tapping the backdrop').toBeHidden();

    await openFilters(page);
    await page.keyboard.press('Escape');
    await expect.soft(filterHeading(page), 'closed by Escape').toBeHidden();

    // Body scroll is unlocked again after closing.
    expect.soft(await page.evaluate(() => document.body.style.overflow)).toBe('');
  });

  test('browser/phone back button closes the filter sheet and stays on Discover', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await page.goto('/settings');
    await openDiscover(page);
    await openFilters(page);

    await page.goBack();
    await page.waitForTimeout(400);
    const url = new URL(page.url());
    const sheetOpen = await filterHeading(page).isVisible();
    observe('Back button with the filter sheet open', `Landed on ${url.pathname}; sheet still open: ${sheetOpen}`);
    if (url.pathname !== '/dashboard' || sheetOpen) {
      finding({
        kind: 'ux', severity: 'medium',
        title: 'Back button with the filter sheet open does not just close the sheet',
        detail: `Pressing back while the Filters sheet is open landed on ${url.pathname} (sheet open: ${sheetOpen}). Back should close the sheet and stay on Discover; in the Android app Discover is the root, so leaving it exits the app.`,
        screenshot: await snap(page, 'filter-sheet-back'),
      });
    }
    expect.soft(url.pathname, 'back stays on Discover').toBe('/dashboard');
    expect.soft(sheetOpen, 'back closes the sheet').toBe(false);

    // Closing with the X leaves no extra history entry: one back now goes to the previous page.
    await openFilters(page);
    await filterCloseX(page).click();
    await expect(filterHeading(page)).toBeHidden();
    await page.goBack();
    await expect.soft(page, 'after closing with X, back goes to the previous page').toHaveURL(/\/settings/);
  });

  test('age presets set min/max, Apply shows the count, and every card is in range', async ({ page, loginAs }) => {
    await loginAs(viewer);
    const initial = await openDiscover(page);

    const db = await stageDb();
    for (const [preset, min, max] of [['25–30', 25, 30], ['28–35', 28, 35], ['30–40', 30, 40]] as const) {
      await openFilters(page);
      // A previous preset may be active: Clear All first so this one is the only filter.
      const clear = page.getByRole('button', { name: 'Clear All' });
      if (await clear.isVisible()) await clear.click();
      await page.getByRole('button', { name: preset, exact: true }).click();
      await expect.soft(page.getByPlaceholder('e.g. 25')).toHaveValue(String(min));
      await expect.soft(page.getByPlaceholder('e.g. 35')).toHaveValue(String(max));
      await expect.soft(page.getByText(`${min} – ${max}`)).toBeVisible();
      const apply = page.getByRole('button', { name: 'Apply (1)' });
      await expect(apply).toBeVisible();

      const { body, url } = await nextDiscover(page, () => apply.click());
      expect.soft(url.searchParams.get('ageMin')).toBe(String(min));
      expect.soft(url.searchParams.get('ageMax')).toBe(String(max));
      await expect(filterHeading(page)).toBeHidden();
      await expect.soft(filterButton(page)).toContainText('1');

      const outOfRange = body.profiles.filter((p) => !ageOk(p, min, max)).map(label);
      expect.soft(outOfRange, `${preset}: profiles outside the age range`).toEqual([]);
      if (outOfRange.length) {
        finding({ kind: 'bug', severity: 'medium', title: `Age filter ${preset} returns profiles outside the range`, detail: outOfRange.join('; ') });
      }

      // Cross-check with the stage DB: every seeded, verified, opposite-gender woman with photos in range is listed.
      const docs = await db.collection('profiles').find({
        _id: { $regex: /^u_stage_1\d\d$/ } as any, gender: 'F', verified: true, 'photoKeys.0': { $exists: true },
      }, { projection: { dob: 1, firstName: 1 } }).toArray();
      const listedSeeded = new Set(body.profiles.filter((p) => isSeeded(p._id)).map((p) => p._id));
      const initialIds = new Set(initial.profiles.map((p) => p._id));
      const missing = docs.filter((d) => {
        const age = ageFromDob(String(d.dob));
        return age >= min && age <= max && !listedSeeded.has(String(d._id)) && initialIds.has(String(d._id));
      }).map((d) => `${d.firstName} (${ageFromDob(String(d.dob))})`);
      expect.soft(missing, `${preset}: in-range profiles missing from results`).toEqual([]);

      const onScreen = (await collectCardLabels(page)).filter(notFresh);
      expect.soft(onScreen, `${preset}: cards on screen = API results`).toEqual(seededLabels(body));
      expect.soft(onScreen.length, `${preset}: filter narrows the list`).toBeLessThan(seededLabels(initial).length);
    }
  });

  test('custom min/max age, and validation messages', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await openDiscover(page);

    await openFilters(page);
    await page.getByPlaceholder('e.g. 25').fill('10');
    await page.getByRole('button', { name: 'Apply (1)' }).click();
    await expect.soft(page.getByText('Minimum age is 18')).toBeVisible();
    await expect.soft(filterHeading(page), 'sheet stays open on invalid input').toBeVisible();

    await page.getByPlaceholder('e.g. 25').fill('40');
    await page.getByPlaceholder('e.g. 35').fill('30');
    const apply = page.getByRole('button', { name: /^Apply/ });
    if (await apply.isEnabled()) await apply.click();
    await expect.soft(page.getByText('Min must be less than max')).toBeVisible();

    await page.getByPlaceholder('e.g. 25').fill('27');
    await page.getByPlaceholder('e.g. 35').fill('29');
    await expect(page.getByRole('button', { name: 'Apply (1)' })).toBeEnabled();
    const { body } = await nextDiscover(page, () => page.getByRole('button', { name: 'Apply (1)' }).click());
    const outOfRange = body.profiles.filter((p) => !ageOk(p, 27, 29)).map(label);
    expect.soft(outOfRange).toEqual([]);
    expect(body.profiles.length).toBeGreaterThan(0);
    const onScreen = (await collectCardLabels(page)).filter(notFresh);
    expect.soft(onScreen).toEqual(seededLabels(body));
  });

  test('location filter: Apply count, and every card is from the chosen place', async ({ page, loginAs }) => {
    await loginAs(viewer);
    const initial = await openDiscover(page);

    await openFilters(page);
    const chips = locationCard(page).locator('div.flex.flex-wrap.gap-2').first().getByRole('button');
    await expect(chips.first()).toBeVisible();
    const place = (await chips.first().innerText()).trim();
    await chips.first().click();
    await expect.soft(locationCard(page).getByText('1 selected')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apply (1)' })).toBeVisible();

    // Age + location = 2 active filters.
    await page.getByRole('button', { name: '25–30', exact: true }).click();
    await expect.soft(page.getByRole('button', { name: 'Apply (2)' })).toBeVisible();
    await page.getByRole('button', { name: '25–30', exact: true }).click(); // toggle the preset off again
    await expect(page.getByRole('button', { name: 'Apply (1)' })).toBeVisible();

    // Location filtering happens in the browser (the refetch that follows only carries age/sort).
    let refetched = false;
    page.on('request', (r) => { if (r.url().includes('/profiles/discover')) refetched = true; });
    await page.getByRole('button', { name: 'Apply (1)' }).click();
    await expect(filterHeading(page)).toBeHidden();
    await expect.soft(filterButton(page)).toContainText('1');

    const byLabel = new Map(initial.profiles.map((p) => [label(p), p]));
    const expected = initial.profiles
      .filter((p) => isSeeded(p._id) && (p.nativePlace === place || p.workLocation === place)).map(label);
    expect(expected.length, `seeded profiles from ${place}`).toBeGreaterThan(0);

    const onScreen = (await collectCardLabels(page)).filter(notFresh);
    const wrong = onScreen.filter((l) => {
      const p = byLabel.get(l);
      return !p || (p.nativePlace !== place && p.workLocation !== place);
    });
    observe('Location filter', `Chose "${place}": ${expected.length} seeded profiles match; ${onScreen.length} cards shown; network refetch: ${refetched}`);
    expect.soft(wrong, `cards not from ${place}`).toEqual([]);
    expect.soft(onScreen).toEqual(expected);
    if (wrong.length) {
      finding({
        kind: 'bug', severity: 'high',
        title: 'Location filter has no effect on the list on phones',
        detail: `After choosing "${place}" (Apply (1), the Filter button shows 1), Discover still shows ${onScreen.length} cards, ${wrong.length} of them not from ${place} (e.g. ${wrong.slice(0, 3).join('; ')}). ` +
          'DiscoverTab passes the unfiltered `discoverProfiles` to the mobile VirtualizedGrid instead of `visibleProfiles`.',
        screenshot: await snap(page, 'location-filter-ignored'),
      });
    }
  });

  test('Clear All restores the full list', async ({ page, loginAs }) => {
    await loginAs(viewer);
    const initial = await openDiscover(page);

    await openFilters(page);
    await page.getByRole('button', { name: '25–30', exact: true }).click();
    const { body: filtered } = await nextDiscover(page, () => page.getByRole('button', { name: 'Apply (1)' }).click());
    expect(seededLabels(filtered).length).toBeLessThan(seededLabels(initial).length);

    await openFilters(page);
    await page.getByRole('button', { name: 'Clear All' }).click();
    await expect(page.getByPlaceholder('e.g. 25')).toHaveValue('');
    const applyAll = page.getByRole('button', { name: 'Apply Filters' });
    await expect(applyAll).toBeVisible();
    const { body, url } = await nextDiscover(page, () => applyAll.click());
    expect.soft(url.searchParams.has('ageMin')).toBe(false);
    expect.soft(url.searchParams.has('ageMax')).toBe(false);
    expect.soft(new Set(seededLabels(body))).toEqual(new Set(seededLabels(initial)));
    await expect.soft(filterButton(page)).toHaveText(/^\s*Filter\s*$/);
    const onScreen = (await collectCardLabels(page)).filter(notFresh);
    expect.soft(onScreen).toEqual(seededLabels(body));
  });

  test('filters stay applied after opening a profile and coming back', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await openDiscover(page);

    await openFilters(page);
    await page.getByRole('button', { name: '25–30', exact: true }).click();
    const { body } = await nextDiscover(page, () => page.getByRole('button', { name: 'Apply (1)' }).click());
    const first = body.profiles.find((p) => isSeeded(p._id))!;

    let refetched = false;
    page.on('request', (r) => { if (r.url().includes('/profiles/discover')) refetched = true; });
    await openProfileFromCard(page, first.firstName);
    await (await profileBackButton(page)).click();
    await expect(detailView(page)).toBeHidden();

    await expect.soft(filterButton(page)).toContainText('1');
    const onScreen = (await collectCardLabels(page)).filter(notFresh);
    expect.soft(onScreen).toEqual(seededLabels(body));
    await openFilters(page);
    await expect.soft(page.getByPlaceholder('e.g. 25')).toHaveValue('25');
    await expect.soft(page.getByPlaceholder('e.g. 35')).toHaveValue('30');
    observe('Returning from a profile with filters applied', `Filters kept; list refetched: ${refetched}`);
  });
});

// ---------- sort sheet ----------
const SORTS = [
  ['relevant', 'Relevant'],
  ['recent', 'Recently Added'],
  ['active', 'Recently Active'],
  ['updated', 'Recently Updated'],
  ['age_asc', 'Age: Youngest First'],
  ['age_desc', 'Age: Oldest First'],
  ['height_asc', 'Height: Shortest First'],
  ['height_desc', 'Height: Tallest First'],
] as const;

const sortButton = (page: Page) => page.getByRole('button', { name: 'Sort', exact: true });
const sortHeading = (page: Page) => page.getByRole('heading', { name: 'Sort By' });
const sortOption = (page: Page, text: string) => page.getByRole('button', { name: text, exact: true });

async function chooseSort(page: Page, text: string) {
  await sortButton(page).click();
  await expect(sortHeading(page)).toBeVisible();
  return nextDiscover(page, () => sortOption(page, text).click());
}

/** First index where the sequence breaks the order, or -1. */
function firstViolation<T>(xs: T[], ok: (a: T, b: T) => boolean): number {
  for (let i = 1; i < xs.length; i++) if (!ok(xs[i - 1], xs[i])) return i;
  return -1;
}

test.describe('Sort sheet', () => {
  test('opens and closes with the X, the backdrop and Escape', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await pinSavedSort(page, 'relevant');
    await openDiscover(page);

    await sortButton(page).click();
    await expect(sortHeading(page)).toBeVisible();
    for (const [, t] of SORTS) await expect.soft(sortOption(page, t)).toBeVisible();
    await sortHeading(page).locator('xpath=following-sibling::button').click();
    await expect.soft(sortHeading(page), 'closed by X').toBeHidden();

    await sortButton(page).click();
    await page.mouse.click(8, 8);
    await expect.soft(sortHeading(page), 'closed by backdrop').toBeHidden();

    await sortButton(page).click();
    await page.keyboard.press('Escape');
    await expect.soft(sortHeading(page), 'closed by Escape').toBeHidden();
  });

  test('browser/phone back button closes the sort sheet and stays on Discover', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await page.goto('/settings');
    await openDiscover(page);
    await sortButton(page).click();
    await expect(sortHeading(page)).toBeVisible();

    await page.goBack();
    await expect.soft(sortHeading(page), 'back closes the sort sheet').toBeHidden();
    expect.soft(new URL(page.url()).pathname, 'back stays on Discover').toBe('/dashboard');

    // Picking a sort closes the sheet without leaving an extra history entry.
    await sortButton(page).click();
    await sortOption(page, SORTS[0][1]).click();
    await expect(sortHeading(page)).toBeHidden();
    await page.goBack();
    await expect.soft(page, 'after choosing a sort, back goes to the previous page').toHaveURL(/\/settings/);
  });

  for (const [value, text] of SORTS) {
    test(`sort "${text}": highlighted, cards match the API order, order is correct`, async ({ page, loginAs }) => {
      const testStart = Date.now();
      await loginAs(viewer);
      await pinSavedSort(page, 'relevant');
      await openDiscover(page);
      // Compact layout = shorter list to scan.
      await page.getByTitle('Compact view').click();

      if (value === 'relevant') await chooseSort(page, 'Recently Added'); // so choosing Relevant is a change
      const { body, url } = await chooseSort(page, text);
      expect(url.searchParams.get('sort')).toBe(value);
      expect(body.sort).toBe(value);
      await expect(sortHeading(page), 'sheet closes after choosing').toBeHidden();

      // Highlighted option + Sort button state.
      await sortButton(page).click();
      for (const [, t] of SORTS) {
        const opt = sortOption(page, t);
        if (t === text) await expect.soft(opt, `${t} highlighted`).toHaveClass(/bg-myColor-50/);
        else await expect.soft(opt, `${t} not highlighted`).not.toHaveClass(/bg-myColor-50/);
      }
      await page.keyboard.press('Escape');
      if (value === 'relevant') await expect.soft(sortButton(page)).not.toHaveClass(/bg-myColor-600/);
      else await expect.soft(sortButton(page)).toHaveClass(/bg-myColor-600/);

      // Screen order = API order (seeded profiles).
      const expected = seededLabels(body);
      const onScreen = (await collectCardLabels(page)).filter(notFresh);
      expect.soft(onScreen, 'cards on screen in API order').toEqual(expected);

      // API order is correct for the underlying data.
      const seeded = body.profiles.filter((p) => isSeeded(p._id));
      const db = await stageDb();
      const docs = new Map((await db.collection('profiles').find(
        { _id: { $in: seeded.map((p) => p._id) as any[] } },
        { projection: { dob: 1, heightCm: 1, createdAt: 1, updatedAt: 1, lastActive: 1 } },
      ).toArray()).map((d) => [String(d._id), d]));
      const t = (d: unknown) => (d ? new Date(d as string).getTime() : 0);
      let values: Array<{ name: string; v: number | string }> = [];
      let ok: (a: { v: number | string }, b: { v: number | string }) => boolean = () => true;
      switch (value) {
        case 'recent':
          values = seeded.map((p) => ({ name: label(p), v: t(p.createdAt) }));
          ok = (a, b) => a.v >= b.v; break;
        case 'updated':
          // Ignore profiles another spec touched during this run.
          values = seeded.map((p) => ({ name: label(p), v: t(docs.get(p._id)?.updatedAt) })).filter((x) => x.v < testStart);
          ok = (a, b) => a.v >= b.v; break;
        case 'active':
          values = seeded.map((p) => {
            const d = docs.get(p._id);
            return { name: label(p), v: t(d?.lastActive ?? d?.updatedAt) };
          }).filter((x) => x.v < testStart);
          ok = (a, b) => a.v >= b.v; break;
        case 'age_asc':
          values = seeded.map((p) => ({ name: label(p), v: String(docs.get(p._id)?.dob) }));
          ok = (a, b) => a.v >= b.v; break; // youngest first = latest dob first
        case 'age_desc':
          values = seeded.map((p) => ({ name: label(p), v: String(docs.get(p._id)?.dob) }));
          ok = (a, b) => a.v <= b.v; break;
        case 'height_asc':
          values = seeded.map((p) => ({ name: label(p), v: Number(p.heightCm ?? docs.get(p._id)?.heightCm) }));
          ok = (a, b) => a.v <= b.v; break;
        case 'height_desc':
          values = seeded.map((p) => ({ name: label(p), v: Number(p.heightCm ?? docs.get(p._id)?.heightCm) }));
          ok = (a, b) => a.v >= b.v; break;
        case 'relevant':
          observe('Relevant sort order', expected.join(' | '));
      }
      const bad = firstViolation(values, ok);
      if (bad >= 0) {
        const detail = `${values[bad - 1].name} (${values[bad - 1].v}) is before ${values[bad].name} (${values[bad].v})`;
        finding({ kind: 'bug', severity: 'medium', title: `Sort "${text}" returns profiles in the wrong order`, detail });
      }
      expect.soft(bad, `sort ${value} order by data`).toBe(-1);

      // Age shown on cards follows the same order for the age sorts.
      if (value === 'age_asc' || value === 'age_desc') {
        const ages = seeded.map((p) => p.age);
        const badAge = firstViolation(ages, (a, b) => (value === 'age_asc' ? a <= b : a >= b));
        expect.soft(badAge, 'ages on cards monotonic').toBe(-1);
      }
    });
  }

  test('the chosen sort is remembered after reload', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await pinSavedSort(page, 'relevant');
    await openDiscover(page);
    await chooseSort(page, 'Height: Tallest First');

    const resP = page.waitForResponse((r) => r.url().includes('/profiles/discover'));
    await page.reload();
    const res = await resP;
    expect.soft(new URL(res.url()).searchParams.get('sort')).toBe('height_desc');
    await waitForDiscoverReady(page);
    await expect.soft(sortButton(page)).toHaveClass(/bg-myColor-600/);
  });
});

// ---------- name search ----------
async function searchBox(page: Page) {
  const box = page.getByRole('searchbox', { name: 'Search profiles by name' }).filter({ visible: true });
  if (!(await box.count())) await page.getByRole('button', { name: 'Search profiles' }).click();
  await expect(box).toBeVisible();
  return box;
}

test.describe('Name search', () => {
  test('finds a profile by first name, case-insensitive, and opens it', async ({ page, loginAs }) => {
    await loginAs(viewer);
    const body = await openDiscover(page);
    const target = body.profiles.find((p) => isSeeded(p._id) && p.firstName.length >= 4)!;
    const mixed = target.firstName.split('').map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join('');

    const box = await searchBox(page);
    await box.fill(mixed);
    const list = page.getByRole('listbox').filter({ visible: true });
    await expect(list).toBeVisible();
    const option = list.getByRole('option').filter({ hasText: target.firstName });
    await expect(option).toHaveCount(1);
    await expect.soft(option).toContainText(`from ${target.nativePlace}`);

    // Partial match (first 3 letters) also finds it.
    await box.fill(target.firstName.slice(0, 3).toUpperCase());
    await expect.soft(list.getByRole('option').filter({ hasText: target.firstName })).toHaveCount(1);
    const n = await list.getByRole('option').count();
    expect.soft(n).toBeLessThanOrEqual(5);

    await box.fill(mixed);
    await list.getByRole('option').filter({ hasText: target.firstName }).click();
    await expect(detailView(page)).toBeVisible();
    await expect(detailView(page).getByRole('heading', { level: 2 }).first()).toContainText(`${target.firstName}, ${target.age}`);
  });

  test('shows "No profiles found" for a name nobody has', async ({ page, loginAs }) => {
    await loginAs(viewer);
    await openDiscover(page);
    const box = await searchBox(page);
    await box.fill('Zzqxv');
    await expect(page.getByText('No profiles found').filter({ visible: true })).toBeVisible();
    await page.keyboard.press('Escape');
    observe('Name search scope', 'Search only looks through the profiles already loaded in Discover (first name, max 5 suggestions); it is hidden for unverified users.');
  });
});

function ageFromDob(dob: string): number {
  const d = new Date(dob);
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age;
}
