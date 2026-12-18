/**
 * Multi-step profile creation (client/amgel-jodi-app/app/(protected)/profile/page.tsx).
 * Every test uses a brand-new user WITHOUT a profile (createFreshUser({ withProfile: false })),
 * so uploads go to a new u_stg_ S3 folder and no seeded persona is touched.
 */
import type { Page, Locator } from '@playwright/test';
import sharp from 'sharp';
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import { createFreshUser, type FreshUser } from '../lib/fresh.js';
import { getProfile } from '../lib/db.js';

// PostHog is proxied through /ingest on both Next apps; the shared fixture only blocks *posthog* URLs.
test.beforeEach(async ({ page }) => { await page.route('**/ingest/**', (r) => r.abort()); });


type FilePayload = { name: string; mimeType: string; buffer: Buffer };

async function jpegFile(name: string, color = '#fbcfe8'): Promise<FilePayload> {
  const buffer = await sharp({ create: { width: 400, height: 500, channels: 3, background: color } }).jpeg().toBuffer();
  return { name, mimeType: 'image/jpeg', buffer };
}
async function gifFile(): Promise<FilePayload> {
  const buffer = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#000' } }).gif().toBuffer();
  return { name: 'anim.gif', mimeType: 'image/gif', buffer };
}

const continueBtn = (page: Page) => page.getByRole('button', { name: 'Continue' });
/** The icon-only Back button in the sticky bottom bar (it has no text or aria-label). */
const backBtn = (page: Page) => page.locator('div.sticky.bottom-0 button').first();
const fileInput = (page: Page) => page.locator('input[type="file"]');
const stepLabel = (page: Page, n: number) => page.getByText(`Step ${n} of 3`);

async function startRegistration(page: Page, loginToken: (t: string) => Promise<void>): Promise<FreshUser> {
  const u = await createFreshUser({ withProfile: false });
  await loginToken(u.token());
  await page.goto('/dashboard');
  await page.getByRole('link', { name: /Create My Profile/ }).click();
  await page.waitForURL('**/profile');
  await expect(stepLabel(page, 1)).toBeVisible({ timeout: 15_000 });
  return u;
}

/** Pick a date in the custom DatePicker (portal with Month / Year / Day buttons). */
async function pickDob(page: Page, year: number, monthName: string, day: number): Promise<void> {
  await page.getByLabel('Date of Birth').click();
  await page.getByRole('button', { name: String(year), exact: true }).click();
  await page.getByRole('button', { name: monthName, exact: true }).click();
  await page.getByRole('button', { name: String(day), exact: true }).click();
}

async function pickFromSheet(page: Page, trigger: Locator, option: string): Promise<void> {
  await trigger.click();
  await page.getByRole('button', { name: option, exact: true }).click();
}

async function fillStep0(page: Page, o: { first?: string; last?: string } = {}): Promise<void> {
  await page.getByRole('button', { name: /^self$/i }).click();
  await page.getByLabel('First Name').fill(o.first ?? 'Regtest');
  await page.getByLabel('Last Name').fill(o.last ?? 'Kamath');
  await pickDob(page, 1995, 'June', 15);
  await page.getByRole('button', { name: 'Male', exact: true }).click();
  await page.getByLabel('Native Place').fill('Karkala');
  await pickFromSheet(page, page.getByLabel('Height'), `5'9" (175 cm)`);
}

test.describe('Profile creation', () => {
  test('step 1: every required field shows its error and Continue is blocked', async ({ page, loginToken }) => {
    await startRegistration(page, loginToken);
    await expect(page.getByRole('heading', { name: 'About You' })).toBeVisible();
    await continueBtn(page).click();

    for (const msg of [
      'Please select who this profile is for',
      'First name is required',
      'Last name is required',
      'Date of birth is required',
      'Please select gender',
      'Native place is required',
      'Please select height',
    ]) {
      await expect.soft(page.getByText(msg), msg).toBeVisible();
    }
    await expect(stepLabel(page, 1)).toBeVisible();

    // Fixing a field clears just that field's error.
    await page.getByLabel('First Name').fill('A');
    await expect(page.getByText('First name is required')).toBeHidden();
    await expect(page.getByText('Last name is required')).toBeVisible();

    // Whitespace-only names are still "required".
    await page.getByLabel('First Name').fill('   ');
    await continueBtn(page).click();
    await expect(page.getByText('First name is required')).toBeVisible();
  });

  test('step 1: date of birth must be 18+; picker cannot go past 100', async ({ page, loginToken }) => {
    await startRegistration(page, loginToken);
    const now = new Date();
    const maxYear = now.getFullYear() - 18;
    test.skip(now.getMonth() === 11 && now.getDate() === 31, 'On 31 Dec every date in the newest year is 18+');

    // Youngest year in the picker, 31 December → 17 years old today.
    await pickDob(page, maxYear, 'December', 31);
    await continueBtn(page).click();
    await expect(page.getByText('Must be at least 18 years old')).toBeVisible();
    observe(
      'Registration: date picker offers under-18 dates',
      `The picker's newest year is ${maxYear}, so dates later in that year (e.g. 31 Dec ${maxYear}) can be chosen and only fail on Continue.`,
    );

    // Oldest year offered: > 100 is impossible through the UI.
    await page.getByLabel('Date of Birth').click();
    const years = page.locator('div.w-24 button');
    const oldest = Number((await years.last().innerText()).trim());
    expect(now.getFullYear() - oldest, 'oldest selectable age').toBeLessThanOrEqual(100);
    await page.keyboard.press('Escape');
    observe('Registration: "age over 100" error is unreachable', `The oldest selectable year is ${oldest}, so the >100 check in validateStep never fires from the UI.`);
  });

  test('step 1: optional email is validated', async ({ page, loginToken }) => {
    await startRegistration(page, loginToken);
    await fillStep0(page);
    const email = page.getByLabel(/Email address/);
    await email.fill('not-an-email');
    await continueBtn(page).click();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();
    await expect(stepLabel(page, 1)).toBeVisible();

    await email.fill('regtest@example.com');
    await expect(page.getByText('Enter a valid email address')).toBeHidden();
    await continueBtn(page).click();
    await expect(stepLabel(page, 2)).toBeVisible();
  });

  test('Back keeps the values entered on earlier steps', async ({ page, loginToken }) => {
    await startRegistration(page, loginToken);
    await fillStep0(page, { first: 'Keepme', last: 'Prabhu' });
    await continueBtn(page).click();
    await expect(stepLabel(page, 2)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Your Photos' })).toBeVisible();

    const back = backBtn(page);
    const name = ((await back.getAttribute('aria-label')) ?? '') + (await back.innerText()).trim();
    if (!name) {
      finding({
        kind: 'ux', severity: 'low',
        title: 'Profile form Back button has no accessible label',
        detail: 'The Back button in the sticky footer of /profile is an icon only, with no text or aria-label.',
      });
    }
    await back.click();
    await expect(stepLabel(page, 1)).toBeVisible();
    await expect(page.getByLabel('First Name')).toHaveValue('Keepme');
    await expect(page.getByLabel('Last Name')).toHaveValue('Prabhu');
    await expect(page.getByLabel('Native Place')).toHaveValue('Karkala');
    await expect(page.getByLabel('Date of Birth')).toContainText('Jun 15, 1995');
    await expect(page.getByLabel('Height')).toContainText(`5'9" (175 cm)`);
  });

  test('step 2: photo is required, wrong types and more than 5 are rejected', async ({ page, loginToken }) => {
    await startRegistration(page, loginToken);
    await fillStep0(page);
    await continueBtn(page).click();
    await expect(stepLabel(page, 2)).toBeVisible();
    await expect(page.getByText('5 slots available')).toBeVisible();

    await continueBtn(page).click();
    await expect(page.getByText('Please upload at least one photo')).toBeVisible();
    await expect(stepLabel(page, 2)).toBeVisible();

    // GIF (bypassing the accept= filter, like drag-and-drop or a permissive picker would).
    await fileInput(page).setInputFiles([await gifFile()]);
    await expect(page.getByText('Only JPEG, PNG, and WebP images are allowed')).toBeVisible();
    await expect(page.getByText('Ready to Upload')).toBeHidden();

    // Six at once → refused.
    const six = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => jpegFile(`p${i}.jpg`)));
    await fileInput(page).setInputFiles(six);
    await expect(page.getByText('You can only add 5 more images')).toBeVisible();

    // Five → accepted, upload zone disappears.
    await fileInput(page).setInputFiles(six.slice(0, 5));
    await expect(page.getByText('Ready to Upload')).toBeVisible();
    await expect(page.getByText('New', { exact: true })).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Choose Photos' })).toBeHidden();

    // Remove one → one slot again.
    await page.locator('img[alt="New 5"]').locator('xpath=../..').getByRole('button').click();
    await expect(page.getByText('New', { exact: true })).toHaveCount(4);
    await expect(page.getByText('1 slot available')).toBeVisible();
  });

  test('step 3: working status and terms are required; submit creates an unverified profile', async ({ page, loginToken }) => {
    const u = await startRegistration(page, loginToken);
    await fillStep0(page, { first: 'Newbie' });
    await continueBtn(page).click();
    await fileInput(page).setInputFiles([await jpegFile('me.jpg')]);
    await expect(page.getByText('Ready to Upload')).toBeVisible();
    await continueBtn(page).click();
    await expect(stepLabel(page, 3)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Career & Bio' })).toBeVisible();

    const create = page.getByRole('button', { name: /Create Profile/ });
    await create.click();
    await expect(page.getByText('Please select working status')).toBeVisible();
    await expect(page.getByText('Please agree to the Terms of Service and Privacy Policy')).toBeVisible();

    // Employed reveals the optional work fields.
    await page.getByRole('button', { name: 'Employed', exact: true }).click();
    await expect(page.getByText('Please select working status')).toBeHidden();
    await expect(page.getByLabel('Company')).toBeVisible();
    await page.getByLabel('Company').fill('Regtest Pvt Ltd');
    await page.getByLabel('Role').fill('Engineer');
    await page.getByLabel(/Education/).fill('B.E');
    await page.getByLabel(/About Me/).fill('Created by the registration test.');
    await expect(page.getByText('33/500')).toBeVisible();

    // Terms links point at the home site.
    await expect(page.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', /\/terms$/);
    await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', /\/privacy$/);

    // Still blocked without the checkbox.
    await create.click();
    await expect(page.getByText('Please agree to the Terms of Service and Privacy Policy')).toBeVisible();
    await page.getByRole('checkbox').check();
    await expect(page.getByText('Please agree to the Terms of Service and Privacy Policy')).toBeHidden();

    const post = page.waitForResponse((r) => r.url().endsWith('/api/profiles') && r.request().method() === 'POST', { timeout: 45_000 });
    await create.click();
    const res = await post;
    expect(res.status(), 'POST /profiles').toBe(201);
    await expect(page.getByText('You are all set')).toBeVisible();
    await snap(page, 'profile-created');

    // Redirects to the dashboard (~2.2 s), which shows the pending-verification banner.
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await expect(page.getByText('Profile pending verification')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Welcome Newbie/)).toBeVisible();

    const p = await getProfile(u.userId);
    expect(p, 'profile saved').not.toBeNull();
    expect(p!.firstName).toBe('Newbie');
    expect(p!.gender).toBe('M');
    expect(p!.creatingFor).toBe('self');
    expect(p!.dob).toBe('1995-06-15');
    expect(p!.height).toBe(`5'9" (175 cm)`);
    expect(p!.workingStatus).toBe('employed');
    expect(p!.company).toBe('Regtest Pvt Ltd');
    expect(Array.isArray(p!.photoKeys) ? p!.photoKeys.length : 0, 'photoKeys saved').toBe(1);
    expect(String(p!.photoKeys[0])).toContain(`profiles/${u.userId}/`);
    expect(p!.verified, 'new profile is unverified').not.toBe(true);
    expect([undefined, null, 'pending']).toContain(p!.verificationStatus);
    if (!p!.primaryPhotoKey) {
      observe('Registration: primaryPhotoKey not set on create', 'A new profile with one photo is saved with primaryPhotoKey = null; the main photo falls back to the first key.');
    }
  });
});
