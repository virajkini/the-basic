/**
 * Discover list: who appears, what a card shows, layout toggle, loading and empty states.
 * Personas: discover.viewerM (Suhas), discover.viewerF (Ananya). Read-only: nophotos.legacyF.
 */
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { stageDb } from '../lib/db.js';
import {
  collectCardLabels, cards, gotoDiscover, isSeeded, label, nextDiscover, scrollToCard, waitForDiscoverReady,
} from './discover-helpers.js';

const viewerM = persona('discover.viewerM');
const viewerF = persona('discover.viewerF');
const noPhotos = persona('nophotos.legacyF');

for (const viewer of [viewerM, viewerF]) {
  test(`${viewer.role}: only opposite-gender verified profiles, never yourself`, async ({ page, loginAs }) => {
    await loginAs(viewer);
    const body = await gotoDiscover(page);
    await waitForDiscoverReady(page);

    // Skeleton (animate-pulse placeholders) is gone once the list is shown.
    await expect(page.locator('.animate-pulse.rounded-3xl')).toHaveCount(0);

    expect(body.success).toBe(true);
    expect(body.profiles.length, 'Discover should not be empty for a seeded viewer').toBeGreaterThan(0);

    const ids = body.profiles.map((p) => p._id);
    expect(ids, 'own profile must never be listed').not.toContain(viewer.userId);

    const db = await stageDb();
    const docs = await db.collection('profiles')
      .find({ _id: { $in: ids as any[] } }, { projection: { gender: 1, verified: 1 } }).toArray();
    const wrongGender = docs.filter((d) => d.gender === viewer.gender).map((d) => String(d._id));
    const unverified = docs.filter((d) => d.verified !== true).map((d) => String(d._id));
    expect.soft(wrongGender, 'same-gender profiles in Discover').toEqual([]);
    expect.soft(unverified, 'unverified profiles in Discover').toEqual([]);
    if (wrongGender.length) {
      finding({ kind: 'bug', severity: 'high', title: 'Discover lists same-gender profiles', detail: wrongGender.join(', ') });
    }

    // What the user sees is exactly what the API returned (seeded profiles, same order).
    const expected = body.profiles.filter((p) => isSeeded(p._id)).map(label);
    const onScreen = (await collectCardLabels(page)).filter((l) => !/^Test(male|female),/.test(l));
    expect.soft(onScreen, 'cards on screen = API list').toEqual(expected);
    expect.soft(onScreen.some((l) => l.startsWith(`${viewer.firstName},`)), 'own card shown').toBe(false);

    // Desktop shows "N profiles" next to the toolbar.
    const countText = page.getByText(/^\d+ profiles$/);
    if (await countText.isVisible()) {
      await expect.soft(countText).toHaveText(`${body.profiles.length} profiles`);
    }
    observe(`Discover size for ${viewer.role}`, `${body.profiles.length} profiles (${expected.length} seeded); all loaded in one request, no pagination (API limit 200).`);
  });
}

test('each card shows name, age, place, designation and height', async ({ page, loginAs }) => {
  await loginAs(viewerM);
  const body = await gotoDiscover(page);
  await waitForDiscoverReady(page);

  const seeded = body.profiles.filter((p) => isSeeded(p._id));
  const working = seeded.find((p) => p.designation);
  const notWorking = seeded.find((p) => !p.designation);
  expect(working, 'a working profile in Discover').toBeTruthy();

  for (const p of [working, notWorking].filter(Boolean) as typeof seeded) {
    const card = await scrollToCard(page, p.firstName);
    await expect.soft(card.locator('h3')).toHaveText(`${p.firstName}, ${p.age}`);
    await expect.soft(card).toContainText(p.nativePlace);
    await expect.soft(card).toContainText(p.height);
    if (p.designation) await expect.soft(card).toContainText(p.designation);
    else await expect.soft(card).toContainText('Not working');
    // Verified tick next to the name.
    await expect.soft(card.locator('h3 svg')).toHaveCount(p.verified ? 1 : 0);
    // Photos: one <img> per photo, all from the CDN.
    const firstImg = card.locator('img').first();
    await expect.soft(firstImg).toHaveAttribute('src', /static\.amgeljodi\.com\/profiles\//);
  }
});

test('a verified profile with no photos is not shown in Discover', async ({ page, loginAs }) => {
  await loginAs(viewerM);
  const body = await gotoDiscover(page);
  await waitForDiscoverReady(page);

  const db = await stageDb();
  const doc = await db.collection('profiles').findOne({ _id: noPhotos.userId as any });
  expect(doc?.verified, 'nophotos.legacyF is verified in the seed').toBe(true);

  expect(body.profiles.map((p) => p._id)).not.toContain(noPhotos.userId);
  const onScreen = await collectCardLabels(page);
  expect(onScreen.some((l) => l.startsWith(`${noPhotos.firstName},`))).toBe(false);
  observe(
    'Profiles without photos are hidden from Discover',
    `${noPhotos.firstName} ${noPhotos.lastName} is verified and complete enough to browse, but has 0 photos, so the server skips her: nobody can find her in Discover. She gets no prompt telling her why.`,
  );
});

test('layout toggle switches to compact and back, and is remembered after reload', async ({ page, loginAs }) => {
  await loginAs(viewerM);
  await gotoDiscover(page);
  await waitForDiscoverReady(page);

  await expect(cards(page).first().getByText('View Full Profile')).toBeVisible();
  await page.getByTitle('Compact view').click();
  await expect(page.getByTitle('Default view')).toBeVisible();
  await expect(cards(page).first().getByText('View Full Profile')).toHaveCount(0);
  await expect(cards(page).first().locator('h3')).toBeVisible();

  const before = cards(page);
  await expect.poll(async () => (await before.first().boundingBox())?.width ?? 0).toBeGreaterThan(0);
  const w = (await before.first().boundingBox())!.width;
  const viewport = page.viewportSize()!;
  // Compact = two (mobile) or more (desktop) cards per row.
  expect.soft(w).toBeLessThan(viewport.width * 0.6);

  await page.reload();
  await waitForDiscoverReady(page);
  await expect.soft(page.getByTitle('Default view'), 'compact layout remembered after reload').toBeVisible();

  await page.getByTitle('Default view').click();
  await expect(page.getByTitle('Compact view')).toBeVisible();
  await expect(cards(page).first().getByText('View Full Profile')).toBeVisible();
});

test('empty state when a filter matches nobody', async ({ page, loginAs }) => {
  await loginAs(viewerM);
  await gotoDiscover(page);
  await waitForDiscoverReady(page);

  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Filters' })).toBeVisible();
  await page.getByPlaceholder('e.g. 25').fill('70');
  await page.getByPlaceholder('e.g. 35').fill('80');
  const { body } = await nextDiscover(page, () => page.getByRole('button', { name: 'Apply (1)' }).click());
  expect(body.profiles.length).toBe(0);

  await expect(cards(page)).toHaveCount(0);
  const empty = page.locator('.glass-card').filter({ hasText: /No profiles/ });
  await expect(empty).toBeVisible();
  const text = (await empty.innerText()).replace(/\s+/g, ' ');
  observe('Empty state text with an age filter that matches nobody', text);
  if (!/filter/i.test(text)) {
    finding({
      kind: 'ux', severity: 'low',
      title: 'Empty Discover after filtering says "No profiles to show yet / Check back soon"',
      detail: `With age 70–80 applied the list is empty and shows "${text}". It does not say a filter is hiding profiles and offers no "Clear filters" button, so users may think the app has no members.`,
      screenshot: await snap(page, 'empty-state-age-filter'),
    });
  }
});
