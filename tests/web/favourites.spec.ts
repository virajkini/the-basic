/**
 * Shortlist (favourites) on Discover. Persona: fav.userM (Varun, verified man).
 * Every test starts with an empty shortlist (setFavorites(id, [])).
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { getProfile, setFavorites } from '../lib/db.js';
import {
  cardByName, collectCardLabels, detailView, gotoDiscover, isSeeded, label, nextDiscover,
  openProfileFromCard, profileBackButton, scrollToCard, waitForDiscoverReady, type DiscoverBody,
} from './discover-helpers.js';

const me = persona('fav.userM');

const star = (page: Page, firstName: string) =>
  cardByName(page, firstName).getByRole('button', { name: /^(Add to|Remove from) shortlist$/ });
const shortlistOnly = (page: Page) => page.getByRole('button', { name: 'Shortlist only' });
const showAll = (page: Page) => page.getByRole('button', { name: 'Show all profiles' });

async function favIds(): Promise<string[]> {
  return ((await getProfile(me.userId))?.favoriteUserIds ?? []) as string[];
}

async function open(page: Page): Promise<DiscoverBody> {
  const body = await gotoDiscover(page);
  await waitForDiscoverReady(page);
  return body;
}

test.describe('Shortlist', () => {
  test.beforeEach(async () => {
    await setFavorites(me.userId, []);
  });

  test('star on a card toggles at once, is saved, and survives reload', async ({ page, loginAs }) => {
    await loginAs(me);
    const body = await open(page);
    const target = body.profiles.find((p) => isSeeded(p._id))!;

    await scrollToCard(page, target.firstName);
    await expect(star(page, target.firstName)).toHaveAccessibleName('Add to shortlist');
    await star(page, target.firstName).click();
    // Optimistic: changes right away, not after the save round-trip.
    await expect(star(page, target.firstName)).toHaveAccessibleName('Remove from shortlist', { timeout: 1000 });
    await expect.poll(favIds, { message: 'saved to favoriteUserIds' }).toEqual([target._id]);

    await page.reload();
    await waitForDiscoverReady(page);
    await scrollToCard(page, target.firstName);
    await expect.soft(star(page, target.firstName), 'still starred after reload').toHaveAccessibleName('Remove from shortlist');

    await star(page, target.firstName).click();
    await expect(star(page, target.firstName)).toHaveAccessibleName('Add to shortlist', { timeout: 1000 });
    await expect.poll(favIds, { message: 'removed from favoriteUserIds' }).toEqual([]);
  });

  test('star inside the full profile view updates the card too', async ({ page, loginAs }) => {
    await loginAs(me);
    const body = await open(page);
    const target = body.profiles.filter((p) => isSeeded(p._id))[1];

    await openProfileFromCard(page, target.firstName);
    const viewStar = detailView(page).getByRole('button', { name: /^(Add to|Remove from) shortlist$/ });
    await expect(viewStar).toHaveAccessibleName('Add to shortlist');
    await viewStar.click();
    await expect(viewStar).toHaveAccessibleName('Remove from shortlist', { timeout: 1000 });
    await expect.poll(favIds).toEqual([target._id]);

    await (await profileBackButton(page)).click();
    await expect(detailView(page)).toBeHidden();
    await scrollToCard(page, target.firstName);
    await expect.soft(star(page, target.firstName)).toHaveAccessibleName('Remove from shortlist');
  });

  test('"Shortlist only" shows exactly the starred profiles; un-starring there removes it', async ({ page, loginAs }) => {
    await loginAs(me);
    const all = await open(page);
    const [a, b] = all.profiles.filter((p) => isSeeded(p._id)).slice(2, 4);
    await setFavorites(me.userId, [a._id, b._id]);
    await page.reload();
    await waitForDiscoverReady(page);

    const { body, url } = await nextDiscover(page, () => shortlistOnly(page).click());
    expect(url.searchParams.get('favoritesOnly')).toBe('1');
    await expect(showAll(page)).toBeVisible();
    expect.soft(new Set(body.profiles.map((p) => p._id))).toEqual(new Set([a._id, b._id]));
    const onScreen = await collectCardLabels(page);
    expect.soft(new Set(onScreen)).toEqual(new Set([label(a), label(b)]));
    for (const p of [a, b]) await expect.soft(star(page, p.firstName)).toHaveAccessibleName('Remove from shortlist');

    // Un-star A while in the shortlist view.
    await star(page, a.firstName).click();
    await expect.poll(favIds).toEqual([b._id]);
    await page.waitForTimeout(400);
    const after = await collectCardLabels(page);
    observe('Un-starring inside "Shortlist only"', `Cards shown afterwards: ${after.join(' | ')}`);
    const stillThere = after.includes(label(a));
    expect.soft(stillThere, 'un-starred profile leaves the shortlist view').toBe(false);
    if (stillThere) {
      finding({
        kind: 'ux', severity: 'low',
        title: 'Un-starring a profile in "Shortlist only" leaves it in the list',
        detail: `${a.firstName} stays in the shortlist view (with an empty star) until the view is toggled off and on again. The list is not refreshed after removing a favourite.`,
        screenshot: await snap(page, 'shortlist-unstar-stays'),
      });
    }

    // Back to everyone.
    const { body: full } = await nextDiscover(page, () => showAll(page).click());
    expect.soft(full.profiles.length).toBeGreaterThan(2);
    await expect(shortlistOnly(page)).toBeVisible();
  });

  test('empty shortlist state', async ({ page, loginAs }) => {
    await loginAs(me);
    await open(page);
    const { body } = await nextDiscover(page, () => shortlistOnly(page).click());
    expect(body.profiles).toEqual([]);
    await expect(page.getByText('Your shortlist is empty')).toBeVisible();
    await expect(page.getByText('Tap the star on a profile to add them to your shortlist')).toBeVisible();

    // Toggle back: the full list returns.
    const { body: full } = await nextDiscover(page, () => showAll(page).click());
    expect(full.profiles.length).toBeGreaterThan(0);
    await expect(page.getByText('Your shortlist is empty')).toBeHidden();
  });

  test('"Shortlist only" is not remembered after reload', async ({ page, loginAs }) => {
    await loginAs(me);
    const all = await open(page);
    await setFavorites(me.userId, [all.profiles.find((p) => isSeeded(p._id))!._id]);
    await page.reload();
    await waitForDiscoverReady(page);
    await nextDiscover(page, () => shortlistOnly(page).click());
    const resP = page.waitForResponse((r) => r.url().includes('/profiles/discover'));
    await page.reload();
    const res = await resP;
    const kept = new URL(res.url()).searchParams.get('favoritesOnly') === '1';
    observe('Shortlist filter after reload', kept ? 'Still showing only the shortlist' : 'Back to all profiles (the toggle is not saved)');
  });
});
