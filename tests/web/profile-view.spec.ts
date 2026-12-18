/**
 * Full profile view opened from Discover: details, photo carousel, back behaviour, blur rules
 * for unverified viewers, own-profile preview, deactivated viewers and hidden profiles.
 *
 * Personas: view.verifiedM (Kiran), view.unverifiedM (Nikhil, pending), deactivated.invalidM,
 * deactivated.notGsbF. Read-only targets: view.targetF (Sahana, 5 photos, full data),
 * deactivated.marriedF.
 */
import type { Page } from '@playwright/test';
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { clearConnectionsFor, getProfile, getUserByPhone } from '../lib/db.js';
import {
  cardByName, detailView, discoverScrollTop, gotoDiscover, isMobileLayout, openProfileFromCard,
  profileBackButton, scrollToCard, waitForDiscoverReady,
} from './discover-helpers.js';

const verifiedM = persona('view.verifiedM');
const unverifiedM = persona('view.unverifiedM');
const target = persona('view.targetF');
const married = persona('deactivated.marriedF');

/** Photos in the profile view's carousel (alt "Photo N"). */
const viewPhotos = (page: Page) => detailView(page).locator('img[alt^="Photo "]');
/** Carousel dots: the row of unlabeled buttons at the top of the photo. */
const viewDots = (page: Page) => detailView(page).locator('div.absolute.top-4.left-0.right-0 > button');
const nameHeading = (page: Page) => detailView(page).getByRole('heading', { level: 2 }).first();

function formatBirthTime(t: string) {
  const [h, m] = t.split(':');
  const hour = parseInt(h, 10);
  return `${hour % 12 || 12}:${m} ${hour >= 12 ? 'PM' : 'AM'}`;
}

test.describe('Verified viewer', () => {
  test.beforeEach(async () => {
    await clearConnectionsFor([verifiedM.userId]);
  });

  test('full profile shows every detail from the DB, but not last name or phone', async ({ page, loginAs, api }) => {
    await loginAs(verifiedM);
    await gotoDiscover(page);
    await waitForDiscoverReady(page);
    const doc = (await getProfile(target.userId))!;

    await openProfileFromCard(page, target.firstName);
    const view = detailView(page);
    await expect(nameHeading(page)).toBeVisible();
    const heading = (await nameHeading(page).innerText()).trim();
    expect.soft(heading).toMatch(new RegExp(`^${target.firstName}, \\d+$`));
    expect.soft(heading, 'last name hidden until connected').not.toContain(target.lastName);
    // Verified tick next to the name.
    await expect.soft(nameHeading(page).locator('xpath=..').locator('svg')).toHaveCount(1);

    const dobText = await page.evaluate((d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }), String(doc.dob));
    for (const text of [
      doc.nativePlace, dobText, String(doc.height).split('(')[0].trim(), doc.designation, 'Pure Veg',
      doc.aboutMe, doc.company, doc.workLocation, doc.salaryRange, doc.education,
    ]) {
      await expect.soft(view.getByText(String(text), { exact: false }).first(), `shows "${text}"`).toBeVisible();
    }
    await expect.soft(view.getByText(/^Active /).first()).toBeVisible();

    // Jatak / Kundali details are behind a toggle.
    await view.getByRole('button', { name: /Jatak \/ Kundali/ }).click();
    for (const text of [doc.placeOfBirth, formatBirthTime(String(doc.birthTiming)), doc.gothra, doc.nakshatra, doc.kuldeva]) {
      await expect.soft(view.getByText(String(text), { exact: true }).first(), `jatak shows "${text}"`).toBeVisible();
    }

    // Not connected: no phone, no contact card, no last name anywhere.
    const user = await getUserByPhone(target.phone);
    expect(user).toBeTruthy();
    const all = await view.innerText();
    expect.soft(all).not.toContain(target.phone);
    expect.soft(all).not.toContain(target.phone.slice(2));
    expect.soft(all).not.toMatch(/You're Connected|Phone Number|Contact Details/);
    expect.soft(all).not.toContain(`${target.firstName} ${target.lastName}`);

    // Same rule in the API the view uses.
    const res = await api.as(verifiedM).get(`/profiles/view/${target.userId}`);
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect.soft(json.profile.lastName).toBeNull();
    expect.soft(json.profile.phone).toBeNull();
    expect.soft(json.isConnected).toBe(false);
  });

  test('carousel: 5 photos, dots, swipe/next and full-screen view', async ({ page, loginAs }) => {
    await loginAs(verifiedM);
    const body = await gotoDiscover(page);
    await waitForDiscoverReady(page);
    const card = body.profiles.find((p) => p._id === target.userId)!;
    expect(card.images).toHaveLength(target.photoCount);

    await openProfileFromCard(page, target.firstName);
    await expect(viewPhotos(page)).toHaveCount(target.photoCount);
    for (let i = 0; i < target.photoCount; i++) {
      await expect.soft(viewPhotos(page).nth(i)).toHaveAttribute('src', /\/profiles\/u_stage_\d+\/compressed\//);
    }
    await expect.soft(viewDots(page)).toHaveCount(target.photoCount);
    await expect.soft(viewDots(page).nth(0)).toHaveClass(/w-6/);

    const scroller = viewPhotos(page).first().locator('xpath=../..');
    // Tap the 3rd dot → carousel moves to photo 3.
    await viewDots(page).nth(2).click();
    await expect.poll(() => scroller.evaluate((el) => Math.round(el.scrollLeft / el.clientWidth))).toBe(2);
    await expect.soft(viewDots(page).nth(2)).toHaveClass(/w-6/);

    // Swipe (horizontal scroll) → next photo and the dot follows.
    await scroller.evaluate((el) => el.scrollTo({ left: el.clientWidth * 3 }));
    await expect.poll(() => scroller.evaluate((el) => Math.round(el.scrollLeft / el.clientWidth))).toBe(3);
    await expect.soft(viewDots(page).nth(3)).toHaveClass(/w-6/);

    // Full-screen view.
    await detailView(page).getByRole('button', { name: 'View photo full screen' }).nth(3).click();
    const lightbox = page.getByRole('dialog', { name: 'Full screen photo' });
    await expect.soft(lightbox).toBeVisible();
    await page.getByRole('button', { name: 'Close full screen photo' }).click();
    await expect.soft(lightbox).toBeHidden();

    const dotNames = await viewDots(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''));
    if (dotNames.every((n) => !n)) {
      finding({ kind: 'ux', severity: 'low', title: 'Photo dots in the profile view have no labels', detail: 'The carousel dot buttons have no aria-label, so screen readers announce them as unnamed buttons (Discover cards use "Go to image N").' });
    }
  });

  test('back button and browser back return to Discover at the same scroll position', async ({ page, loginAs }) => {
    await loginAs(verifiedM);
    await page.goto('/settings'); // so browser back has somewhere to go if the app gets it wrong
    await gotoDiscover(page);
    await waitForDiscoverReady(page);

    await scrollToCard(page, target.firstName);
    const before = await discoverScrollTop(page);
    expect(before, 'list scrolled down to the target').toBeGreaterThan(0);

    // In-app back button.
    await cardByName(page, target.firstName).getByText('View Full Profile').click();
    await expect(detailView(page)).toBeVisible();
    const back = await profileBackButton(page);
    await expect(back, 'back/close button is shown').toBeVisible();
    const name = await back.evaluate((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '');
    if (!name) {
      finding({
        kind: 'ux', severity: 'low',
        title: `The profile view's ${(await isMobileLayout(page)) ? 'back' : 'close'} button has no accessible name`,
        detail: 'The icon-only button has no aria-label, so screen readers say just "button".',
      });
    }
    await back.click();
    await expect(detailView(page)).toBeHidden();
    await page.waitForTimeout(400);
    expect.soft(new URL(page.url()).pathname).toBe('/dashboard');
    expect.soft(Math.abs((await discoverScrollTop(page)) - before), 'scroll kept after in-app back').toBeLessThanOrEqual(5);

    // Browser / phone back.
    await cardByName(page, target.firstName).getByText('View Full Profile').click();
    await expect(detailView(page)).toBeVisible();
    await page.waitForTimeout(600); // let the 300ms slide-in finish, as a person would
    await page.goBack();
    await expect.soft(detailView(page), 'browser back closes the profile').toBeHidden();
    const path = new URL(page.url()).pathname;
    expect.soft(path, 'browser back stays on Discover').toBe('/dashboard');
    if (path !== '/dashboard') {
      finding({ kind: 'bug', severity: 'high', title: 'Browser back from a profile leaves Discover', detail: `Landed on ${path}.`, screenshot: await snap(page, 'profile-goback') });
    }
    await page.waitForTimeout(400); // list settles after the slide-out
    expect.soft(Math.abs((await discoverScrollTop(page)) - before), 'scroll kept after browser back').toBeLessThanOrEqual(5);
  });

  test('tapping the photo on a Discover card opens the profile', async ({ page, loginAs }) => {
    await loginAs(verifiedM);
    await gotoDiscover(page);
    await waitForDiscoverReady(page);
    const card = await scrollToCard(page, target.firstName);
    await card.locator('img').first().click();
    const opened = await detailView(page).waitFor({ timeout: 3_000 }).then(() => true, () => false);
    observe('Tapping a card photo', opened ? 'Opens the full profile' : 'Does nothing (only the name/details area opens the profile)');
    if (!opened) {
      finding({
        kind: 'ux', severity: 'medium',
        title: 'Tapping the photo on a Discover card does not open the profile',
        detail: 'The photo carousel swallows taps, so only the strip under the photo opens the profile. The photo is most of the card and the natural thing to tap.',
        screenshot: await snap(page, 'card-photo-tap'),
      });
    }
    expect(opened, 'a tap on the photo opens the profile').toBe(true);
  });

  test('swiping the photos on a Discover card changes the photo and does not open the profile', async ({ page, loginAs, browserName }) => {
    await loginAs(verifiedM);
    await gotoDiscover(page);
    await waitForDiscoverReady(page);
    const mobile = await page.evaluate(() => window.innerWidth < 768);
    test.skip(!mobile || browserName !== 'chromium', 'touch swipe is checked on mobile Chrome');

    // First card with more than one photo (its photo strip can scroll sideways)
    const strip = page.locator('div.snap-x').filter({ has: page.locator('img') }).first();
    await strip.waitFor();
    const scrollable = await strip.evaluate((el) => el.scrollWidth > el.clientWidth + 10);
    test.skip(!scrollable, 'no card with several photos on screen');
    await strip.scrollIntoViewIfNeeded();
    const box = (await strip.boundingBox())!;

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.synthesizeScrollGesture', {
      x: Math.round(box.x + box.width * 0.8), y: Math.round(box.y + box.height / 2),
      xDistance: -Math.round(box.width * 0.6), yDistance: 0, gestureSourceType: 'touch', speed: 1200,
    });
    await page.waitForTimeout(600);
    expect.soft(await strip.evaluate((el) => el.scrollLeft), 'swipe moved to another photo').toBeGreaterThan(0);
    expect.soft(await detailView(page).isVisible(), 'swipe did not open the profile').toBe(false);
  });
});

test.describe('Unverified viewer', () => {
  test('photos are blurred everywhere and no clear photo is ever requested', async ({ page, loginAs }) => {
    // Clear (compressed/original) photo requests for anyone but me.
    const leaks: string[] = [];
    page.on('request', (r) => {
      const m = r.url().match(/\/profiles\/(u_[a-z0-9_]+)\/(compressed|original)\//i);
      if (m && m[1] !== unverifiedM.userId) leaks.push(r.url().split('?')[0]);
    });

    await loginAs(unverifiedM);
    const body = await gotoDiscover(page);
    await waitForDiscoverReady(page);
    expect(body.isVerified).toBe(false);
    expect(body.profiles.length).toBeGreaterThan(0);

    const notBlurred = body.profiles.filter((p) => p.images.length !== 1 || !p.images[0].includes('/blurred/')).map((p) => p.firstName);
    expect.soft(notBlurred, 'API gives exactly one blurred photo per card').toEqual([]);

    // Banner explains the blur.
    await expect.soft(page.getByText('Profile pending verification')).toBeVisible();
    await expect.soft(page.getByText(/Photos appear blurred until verified/)).toBeVisible();
    // Name search is only for verified users.
    await expect.soft(page.getByRole('button', { name: 'Search profiles' })).toBeHidden();

    // Every rendered card photo is the blurred one.
    const srcs = await page.locator('div.group.cursor-pointer img').evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src));
    expect(srcs.length).toBeGreaterThan(0);
    expect.soft(srcs.filter((s) => !s.includes('/blurred/')), 'card photos not blurred').toEqual([]);
    // One photo per card → no carousel dots on cards.
    await expect.soft(page.getByRole('button', { name: /^Go to image/ })).toHaveCount(0);

    // Profile view: exactly one blurred photo, no dots.
    await openProfileFromCard(page, target.firstName);
    await expect(viewPhotos(page)).toHaveCount(1);
    await expect.soft(viewPhotos(page).first()).toHaveAttribute('src', /\/blurred\//);
    await expect.soft(viewDots(page)).toHaveCount(0);
    await expect.soft(detailView(page).getByText('Jatak Compatibility'), 'kundali entry hidden for unverified').toHaveCount(0);
    await nameHeading(page).waitFor();
    await page.waitForTimeout(500);
    const viewText = await detailView(page).innerText();
    // The connect area says "Profile verification pending"; what matters is whether the photo blur is explained.
    const explains = /blur/i.test(viewText);
    observe('Blur explanation in the profile view', explains
      ? 'The profile view says photos are blurred until verification'
      : 'The profile view shows one blurred photo with no word about why (the connect area only says "Profile verification pending"; the blur is explained only in the Discover banner)');
    if (!explains) {
      finding({
        kind: 'ux', severity: 'low',
        title: 'Profile view shows a blurred photo without saying why',
        detail: `An unverified user opening ${target.firstName}'s profile sees one blurred photo (she has ${target.photoCount}) and no note that photos unlock after verification.`,
        screenshot: await snap(page, 'unverified-profile-view'),
      });
    }
    await (await profileBackButton(page)).click();
    await expect(detailView(page)).toBeHidden();

    expect.soft(leaks, 'clear photos of other members requested by an unverified user').toEqual([]);
    if (leaks.length) {
      finding({
        kind: 'security', severity: 'high',
        title: 'Unverified user\'s browser loads clear photos of other members',
        detail: `${leaks.length} requests, e.g. ${leaks.slice(0, 3).join(', ')}`,
      });
    }
  });

  test('own profile preview shows my own photos clear', async ({ page, loginAs }) => {
    await loginAs(unverifiedM);
    await gotoDiscover(page);
    await waitForDiscoverReady(page);

    await page.getByRole('button', { name: 'My profile' }).click();
    await expect(detailView(page)).toBeVisible();
    await expect(nameHeading(page)).toContainText(unverifiedM.firstName);
    await expect.soft(nameHeading(page), 'own last name shown').toContainText(unverifiedM.lastName);
    await expect.soft(viewPhotos(page)).toHaveCount(unverifiedM.photoCount);
    const srcs = await viewPhotos(page).evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src));
    expect.soft(srcs.filter((s) => s.includes('/blurred/')), 'own photos must not be blurred').toEqual([]);
    expect.soft(srcs.every((s) => s.includes(`/profiles/${unverifiedM.userId}/`))).toBe(true);
    await expect.soft(detailView(page).getByRole('link', { name: 'Edit profile' })).toBeVisible();
    observe('Own profile preview (unverified)', `${srcs.length} photo(s), clear: ${srcs.every((s) => !s.includes('/blurred/'))}`);
  });
});

test.describe('Switched-off profiles', () => {
  for (const role of ['deactivated.invalidM', 'deactivated.notGsbF']) {
    test(`${role} sees a deactivated message instead of Discover`, async ({ page, loginAs }) => {
      const p = persona(role);
      await loginAs(p);
      const body = await gotoDiscover(page);
      expect.soft(body.profiles).toEqual([]);
      expect.soft(body.deactivated).toBe(true);
      await expect(page.getByRole('heading', { name: 'Your profile has been deactivated' })).toBeVisible({ timeout: 20_000 });
      await expect.soft(page.getByText('If you think this is a mistake')).toBeVisible();
      await expect.soft(page.getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', /\/contact/);
      await expect.soft(page.locator('div.group.cursor-pointer')).toHaveCount(0);
      await expect.soft(page.getByRole('button', { name: 'Sort', exact: true })).toHaveCount(0);
      observe(`Discover for ${p.verificationStatus} user`, '"Your profile has been deactivated" card with a Contact us link; no profiles, sort or filters.');
      await snap(page, `deactivated-${p.verificationStatus}`);
    });
  }

  test('a married profile cannot be opened by a verified member', async ({ page, loginAs, api }) => {
    await loginAs(verifiedM);
    const body = await gotoDiscover(page);
    await waitForDiscoverReady(page);
    expect(body.profiles.map((p) => p._id), 'married profile is not in Discover').not.toContain(married.userId);

    // The app has no URL for a single profile (profiles open as an overlay from Discover /
    // Connections), so the only "direct" way in is the API the overlay uses.
    const res = await page.goto(`/profile/${married.userId}`);
    observe('Direct URL to a profile', `/profile/${married.userId} → HTTP ${res?.status()} (${new URL(page.url()).pathname}); the app has no per-profile route.`);

    const r = await api.as(verifiedM).get(`/profiles/view/${married.userId}`);
    const json = await r.json().catch(() => ({}));
    observe('GET /profiles/view/<married id> as a verified member', `HTTP ${r.status()}`);
    if (r.status() === 200 && json?.profile) {
      finding({
        kind: 'security', severity: 'medium',
        title: 'Married / deactivated profiles are still readable by id',
        detail: `GET /api/profiles/view/${married.userId} (verificationStatus got_married) returns 200 with ${Object.keys(json.profile).length} fields (name, dob, place, photos…) to any verified member who has the id, e.g. from an old connection or notification. The route does not check the target's status, gender or verification.`,
      });
    }
    expect.soft(r.status(), 'married profile hidden from /profiles/view').not.toBe(200);
  });
});
