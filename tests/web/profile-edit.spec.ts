/**
 * Editing an existing profile on /profile.
 *  - Text fields: persona edit.userM (restored to its seeded values at the START of the test).
 *  - Photos (add / remove / set main / 5-photo limit): fresh users only (S3 rule: never touch
 *    seeded personas' photo folders).
 */
import { promises as fs } from 'fs';
import path from 'path';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { test, expect, observe, finding, snap, persona } from '../lib/fixtures.js';
import { STATE_DIR } from '../lib/env.js';
import { createFreshUser } from '../lib/fresh.js';
import { getProfile, stageDb } from '../lib/db.js';

// PostHog is proxied through /ingest on both Next apps; the shared fixture only blocks *posthog* URLs.
test.beforeEach(async ({ page }) => { await page.route('**/ingest/**', (r) => r.abort()); });


const me = persona('edit.userM');

/** Same value pools and pick() as setup/seed-stage.ts, so we can restore seeded text fields. */
async function seededTextFields(): Promise<Record<string, string>> {
  const pools: Record<string, string[]> = {
    education: ['MBA', 'B.E', 'B.Com', 'MCA', 'M.Tech', 'CA'],
    designation: ['Software Engineer', 'Manager', 'Consultant', 'Chartered Accountant', 'Doctor'],
  };
  try {
    const raw = JSON.parse(await fs.readFile(path.join(STATE_DIR, 'prod-values.json'), 'utf8'));
    for (const k of Object.keys(pools)) {
      const v = raw.values?.[k];
      if (Array.isArray(v) && v.length >= 3) pools[k] = v;
    }
  } catch { /* defaults */ }
  const pick = (arr: string[], n: number) => arr[n % arr.length];
  return {
    aboutMe: `Stage test profile ${me.index}. Family-oriented, enjoys music and travel.`,
    education: pick(pools.education, me.index),
    designation: pick(pools.designation, me.index),
  };
}

async function jpegFile(name: string, color: string) {
  const buffer = await sharp({ create: { width: 400, height: 500, channels: 3, background: color } }).jpeg().toBuffer();
  return { name, mimeType: 'image/jpeg', buffer };
}

const continueBtn = (page: Page) => page.getByRole('button', { name: 'Continue' });

async function openEditStep(page: Page, step: 1 | 2 | 3): Promise<void> {
  await page.goto('/profile');
  await expect(page.getByText('Step 1 of 3')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel('First Name')).not.toHaveValue('');
  for (let s = 1; s < step; s++) {
    await continueBtn(page).click();
    await expect(page.getByText(`Step ${s + 1} of 3`)).toBeVisible();
  }
}

async function saveUpdate(page: Page): Promise<void> {
  const put = page.waitForResponse((r) => /\/api\/profiles\/[^/]+$/.test(r.url()) && r.request().method() === 'PUT', { timeout: 45_000 });
  await page.getByRole('button', { name: /Update Profile/ }).click();
  expect((await put).status(), 'PUT /profiles/:id').toBe(200);
  await expect(page.getByText('Changes saved beautifully')).toBeVisible();
  await page.waitForURL('**/dashboard', { timeout: 15_000 });
}

/** Existing-photo tiles on step 2 (each has an <img alt="Photo N"> and a remove button). */
const photoTiles = (page: Page) => page.locator('div.relative.aspect-square').filter({ has: page.locator('img[alt^="Photo "]') });

test.describe('Edit profile: text fields (edit.userM)', () => {
  test('changing About Me / Education / Role saves, survives reload and is visible to others', async ({ page, loginAs, api }) => {
    const seeded = await seededTextFields();
    await (await stageDb()).collection('profiles').updateOne({ _id: me.userId as any }, { $set: seeded });

    await loginAs(me);
    await openEditStep(page, 1);
    await expect(page.getByLabel('First Name')).toHaveValue(me.firstName);
    // Gender cannot be changed after creation.
    await expect(page.getByText('(locked)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Male', exact: true })).toBeDisabled();

    await continueBtn(page).click();
    await expect(page.getByText('Step 2 of 3')).toBeVisible();
    await expect(page.getByText('Current Photos')).toBeVisible();
    await continueBtn(page).click();
    await expect(page.getByText('Step 3 of 3')).toBeVisible();
    // No terms checkbox for an existing profile; delete-account entry is there instead.
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete my account' })).toBeVisible();

    await expect(page.getByLabel(/About Me/)).toHaveValue(seeded.aboutMe);
    const stamp = Date.now().toString(36);
    const next = {
      aboutMe: `Edited by profile-edit test ${stamp}. Loves Konkani food.`,
      education: `M.Sc ${stamp}`,
      designation: `Architect ${stamp}`,
    };
    await page.getByLabel(/About Me/).fill(next.aboutMe);
    await page.getByLabel(/Education/).fill(next.education);
    await page.getByLabel('Role').fill(next.designation);
    await saveUpdate(page);

    // Persisted in the UI after a fresh load.
    await openEditStep(page, 3);
    await expect(page.getByLabel(/About Me/)).toHaveValue(next.aboutMe);
    await expect(page.getByLabel(/Education/)).toHaveValue(next.education);
    await expect(page.getByLabel('Role')).toHaveValue(next.designation);

    // Persisted in the DB.
    const p = await getProfile(me.userId);
    expect(p!.aboutMe).toBe(next.aboutMe);
    expect(p!.education).toBe(next.education);
    expect(p!.designation).toBe(next.designation);
    expect(p!.gender).toBe('M');

    // Another (verified) user sees the change straight away.
    const view = await api.as('view.verifiedM').get(`/profiles/view/${me.userId}`);
    expect(view.status()).toBe(200);
    const body = await view.json();
    expect(body.profile.aboutMe).toBe(next.aboutMe);
    expect(body.profile.education).toBe(next.education);
    expect(body.profile.designation).toBe(next.designation);
  });

  test('clearing a required field on edit is blocked', async ({ page, loginAs }) => {
    await loginAs(me);
    await openEditStep(page, 1);
    await page.getByLabel('Native Place').fill('');
    await continueBtn(page).click();
    await expect(page.getByText('Native place is required')).toBeVisible();
    await expect(page.getByText('Step 1 of 3')).toBeVisible();
    // Nothing saved: leave without saving.
    const p = await getProfile(me.userId);
    expect(p!.nativePlace).toBeTruthy();
  });
});

test.describe('Edit profile: photos (fresh users)', () => {
  test('set another photo as main and save', async ({ page, loginToken }) => {
    const u = await createFreshUser({ photos: 2 });
    const before = await getProfile(u.userId);
    const [k0, k1] = [...(before!.photoKeys as string[])].sort();
    await loginToken(u.token());
    await openEditStep(page, 2);

    await expect(photoTiles(page)).toHaveCount(2);
    await expect(page.getByText('Main', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Main photo')).toHaveCount(1);
    await page.getByRole('button', { name: 'Set as main' }).click();
    // The newly chosen photo moves to the first position and becomes "Main".
    await expect(page.getByRole('button', { name: 'Set as main' })).toHaveCount(1);
    await expect(page.getByText('Main', { exact: true })).toHaveCount(1);

    await continueBtn(page).click();
    await saveUpdate(page);

    const after = await getProfile(u.userId);
    const expectedMain = before!.primaryPhotoKey === k0 || !before!.primaryPhotoKey ? k1 : k0;
    expect(after!.primaryPhotoKey, 'primaryPhotoKey').toBe(expectedMain);
    expect(after!.photoKeys[0], 'photoKeys ordered main-first').toBe(expectedMain);

    // Survives reload.
    await openEditStep(page, 2);
    const firstTile = photoTiles(page).first();
    await expect(firstTile.getByText('Main', { exact: true })).toBeVisible();
  });

  test('removing a photo asks for confirmation and applies immediately', async ({ page, loginToken }) => {
    const u = await createFreshUser({ photos: 2 });
    await loginToken(u.token());
    await openEditStep(page, 2);
    await expect(photoTiles(page)).toHaveCount(2);

    // Cancel the confirm → nothing removed.
    page.once('dialog', (d) => { expect(d.message()).toBe('Delete this photo?'); void d.dismiss(); });
    await photoTiles(page).nth(1).getByRole('button').click();
    await expect(photoTiles(page)).toHaveCount(2);

    // Accept → DELETE /files/:key, tile disappears, slot count goes up.
    page.once('dialog', (d) => void d.accept());
    const del = page.waitForResponse((r) => r.url().includes('/api/files/') && r.request().method() === 'DELETE');
    await photoTiles(page).nth(1).getByRole('button').click();
    expect((await del).status()).toBe(200);
    await expect(photoTiles(page)).toHaveCount(1);
    await expect(page.getByText('4 slots available')).toBeVisible();

    // Applied without pressing "Update Profile".
    const p = await getProfile(u.userId);
    expect((p!.photoKeys as string[]).length, 'photoKeys after delete').toBe(1);
    observe('Edit profile: photo delete is immediate', 'Removing a photo on step 2 deletes it from S3 and the profile at once; leaving the form without "Update Profile" does not undo it.');

    // Removing the last photo is allowed, but Continue then requires one.
    page.once('dialog', (d) => void d.accept());
    await photoTiles(page).first().getByRole('button').click();
    await expect(photoTiles(page)).toHaveCount(0);
    await continueBtn(page).click();
    await expect(page.getByText('Please upload at least one photo')).toBeVisible();
    const p2 = await getProfile(u.userId);
    if (((p2!.photoKeys as string[]) ?? []).length === 0) {
      finding({
        kind: 'ux', severity: 'low',
        title: 'A saved profile can be left with zero photos',
        detail: 'On /profile step 2 every existing photo can be deleted (each delete is applied immediately). The "at least one photo" rule only blocks Continue, so a user who leaves the page now has a profile with no photos.',
        screenshot: await snap(page, 'zero-photos'),
      });
    }
  });

  test('adding photos respects the 5-photo limit and saves new ones', async ({ page, loginToken }) => {
    const u = await createFreshUser({ photos: 2 });
    await loginToken(u.token());
    await openEditStep(page, 2);
    await expect(page.getByText('3 slots available')).toBeVisible();

    const input = page.locator('input[type="file"]');
    const four = await Promise.all(['#fde68a', '#a7f3d0', '#bfdbfe', '#fecaca'].map((c, i) => jpegFile(`add${i}.jpg`, c)));
    await input.setInputFiles(four);
    await expect(page.getByText('You can only add 3 more images')).toBeVisible();
    await expect(page.getByText('Ready to Upload')).toBeHidden();

    await input.setInputFiles(four.slice(0, 3));
    await expect(page.getByText('New', { exact: true })).toHaveCount(3);
    // Full: the upload zone is gone.
    await expect(page.getByRole('button', { name: 'Choose Photos' })).toBeHidden();

    // Drop one again before saving, then save two new photos.
    await page.locator('img[alt="New 3"]').locator('xpath=../..').getByRole('button').click();
    await expect(page.getByText('1 slot available')).toBeVisible();
    await continueBtn(page).click();
    await saveUpdate(page);

    const p = await getProfile(u.userId);
    expect((p!.photoKeys as string[]).length, 'photoKeys after adding 2').toBe(4);
    for (const k of p!.photoKeys as string[]) expect(k).toContain(`profiles/${u.userId}/`);

    await openEditStep(page, 2);
    await expect(photoTiles(page)).toHaveCount(4);
    await expect(page.getByText('1 slot available')).toBeVisible();
  });
});
