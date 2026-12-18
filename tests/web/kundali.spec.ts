/**
 * Kundali (Jatak compatibility) panel on a profile.
 *
 * Only these pairs are ever opened (results are pre-seeded, so the paid astrology API is never
 * called): kundali.verifiedM ↔ kundali.targetF (result), kundali.verifiedM ↔ kundali.noBirthF
 * (target has no birth data → stops before any API call), kundali.unverifiedM (server refuses).
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { stageDb } from '../lib/db.js';
import { detailView, gotoDiscover, isMobileLayout, openProfileFromCard, waitForDiscoverReady } from './discover-helpers.js';

const verifiedM = persona('kundali.verifiedM');
const unverifiedM = persona('kundali.unverifiedM');
const target = persona('kundali.targetF');
const noBirth = persona('kundali.noBirthF');

const TIER_LABEL: Record<string, string> = { LOW: 'Low', FAIR: 'Fair', GOOD: 'Good', VERY_GOOD: 'Very Good', EXCELLENT: 'Excellent' };
const KOOTA_LABELS: Record<string, string> = {
  rajju: 'Rajju', rashi: 'Rashi', rasyadhipati: 'Rasyadhipati', gana: 'Gana', yoni: 'Yoni',
  dina: 'Dina', mahendra: 'Mahendra', streeDeergha: 'Stree Deergha', vedha: 'Vedha', vashya: 'Vashya',
};

const entryStrip = (page: Page) => detailView(page).getByRole('button', { name: /Jatak Compatibility/ });
/** The panel is rendered next to (mobile) or inside (desktop) the profile view. */
const panelHeader = (page: Page) => page.getByText('Kundali Match', { exact: true });
const panelBack = (page: Page) => page.getByRole('button', { name: 'Back', exact: true });

async function pairDocs(a: string, b: string) {
  const [userAId, userBId] = [a, b].sort();
  const db = await stageDb();
  return db.collection('kundali_matches').find({ userAId, userBId }).toArray();
}

test('verified member sees the pre-computed score, tier and summary', async ({ page, loginAs }) => {
  const docsBefore = await pairDocs(verifiedM.userId, target.userId);
  expect(docsBefore, 'pre-seeded kundali result for this pair').toHaveLength(1);
  const doc = docsBefore[0];

  await loginAs(verifiedM);
  await gotoDiscover(page);
  await waitForDiscoverReady(page);
  await openProfileFromCard(page, target.firstName);

  await expect(entryStrip(page)).toBeVisible();
  const resP = page.waitForResponse((r) => r.url().includes(`/api/kundali/${target.userId}`));
  const t0 = Date.now();
  await entryStrip(page).click();
  await expect(panelHeader(page)).toBeVisible();
  await expect.soft(page.getByText(`Compatibility with ${target.firstName}`)).toBeVisible();
  const res = await resP;
  expect(res.status()).toBe(200);

  const tier = page.getByText(`${TIER_LABEL[doc.tier]} Compatibility`, { exact: true });
  await expect(tier).toBeVisible({ timeout: 15_000 });
  observe('Kundali result load time', `${Date.now() - t0} ms from tap to result (the panel shows its loader for at least 2s by design).`);

  // Score ring counts up to the stored number.
  const score = page.locator('span.text-3xl');
  await expect(score).toHaveText(String(doc.receivedPoints), { timeout: 5000 });
  await expect.soft(page.getByText(`of ${doc.totalPoints}`, { exact: true })).toBeVisible();
  await expect.soft(page.getByText(`${doc.receivedPoints} / ${doc.totalPoints}`, { exact: true })).toBeVisible();
  const min = doc.dashakootResult.total.minimum_required;
  const threshold = doc.receivedPoints >= min ? 'Meets minimum threshold' : 'Below minimum threshold';
  await expect.soft(page.getByText(new RegExp(`${threshold} \\(${min} pts\\)`))).toBeVisible();

  // Summary paragraphs and every koota row.
  const paragraphs = String(doc.summary).split('\n\n');
  await expect.soft(page.getByText(paragraphs[0], { exact: true })).toBeVisible();
  await expect.soft(page.getByText(paragraphs[paragraphs.length - 1], { exact: true })).toBeAttached();
  for (const [key, name] of Object.entries(KOOTA_LABELS)) {
    const k = doc.dashakootResult[key];
    const row = page.locator('div.px-5.py-3').filter({ has: page.getByText(name, { exact: true }) });
    await expect.soft(row, `${name} row`).toContainText(`${k.received_points}/${k.total_points}`);
  }

  // No new result was created (cached doc used, no paid API call).
  const docsAfter = await pairDocs(verifiedM.userId, target.userId);
  expect.soft(docsAfter).toHaveLength(1);
  expect.soft(String(docsAfter[0]._id)).toBe(String(doc._id));

  // Back from the panel returns to the profile.
  await panelBack(page).click();
  await expect(panelHeader(page)).toBeHidden();
  await expect(detailView(page)).toBeVisible();
  await expect.soft(entryStrip(page)).toBeVisible();

  // Phone back button closes the panel too (mobile layout pushes a history entry).
  if (await isMobileLayout(page)) {
    await entryStrip(page).click();
    await expect(panelHeader(page)).toBeVisible();
    await page.goBack();
    await expect.soft(panelHeader(page), 'browser back closes the kundali panel').toBeHidden();
    await expect.soft(detailView(page), 'profile stays open underneath').toBeVisible();
  }
});

test('unverified member: no kundali entry, and the server refuses', async ({ page, loginAs, api }) => {
  await loginAs(unverifiedM);
  await gotoDiscover(page);
  await waitForDiscoverReady(page);
  await openProfileFromCard(page, target.firstName);
  await expect(detailView(page).getByRole('heading', { level: 2 }).first()).toContainText(target.firstName);
  await page.waitForTimeout(300);

  const stripCount = await entryStrip(page).count();
  const message = page.getByText('Kundali compatibility is available for verified profiles only.');
  // Note: "Jatak / Kundali" in the view is the birth-details section, not the compatibility feature.
  const explained = (await message.count()) > 0 || /compatib/i.test(await detailView(page).innerText());
  observe('Kundali for an unverified member', stripCount
    ? 'The "Jatak Compatibility" entry is shown'
    : `The entry is hidden; ${explained ? 'the view mentions compatibility matching' : 'nothing tells the user it exists or that verification unlocks it'}.`);
  expect.soft(stripCount, 'kundali entry hidden for unverified users').toBe(0);
  if (!stripCount && !explained) {
    finding({
      kind: 'ux', severity: 'low',
      title: 'Unverified members never see the "verified profiles only" kundali message',
      detail: 'The Jatak Compatibility entry is simply hidden for unverified users, so the panel\'s "Kundali compatibility is available for verified profiles only." message can never appear. Users get no hint that verification unlocks it.',
      screenshot: await snap(page, 'kundali-unverified'),
    });
  }

  // Server side: the same request from this user is refused before any computation.
  const before = await pairDocs(unverifiedM.userId, target.userId);
  const r = await api.as(unverifiedM).get(`/kundali/${target.userId}`);
  expect(r.status()).toBe(403);
  expect((await r.json()).error).toBe('UNVERIFIED');
  expect.soft(await pairDocs(unverifiedM.userId, target.userId)).toHaveLength(before.length);
});

test('target without birth details: "Birth details needed" message', async ({ page, loginAs }) => {
  expect(await pairDocs(verifiedM.userId, noBirth.userId)).toHaveLength(0);

  await loginAs(verifiedM);
  await gotoDiscover(page);
  await waitForDiscoverReady(page);
  await openProfileFromCard(page, noBirth.firstName);

  const resP = page.waitForResponse((r) => r.url().includes(`/api/kundali/${noBirth.userId}`));
  await entryStrip(page).click();
  const res = await resP;
  expect(res.status()).toBe(422);
  expect((await res.json()).missingFor).toBe('target');

  await expect(page.getByText('Birth details needed')).toBeVisible({ timeout: 10_000 });
  await expect.soft(page.getByText(`${noBirth.firstName} hasn't added their birth details yet.`, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(page.getByText('Birth details needed')).toBeHidden();
  await expect(detailView(page)).toBeVisible();

  expect.soft(await pairDocs(verifiedM.userId, noBirth.userId), 'no result stored').toHaveLength(0);
});
