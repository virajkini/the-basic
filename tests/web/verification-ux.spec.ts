/**
 * THE verification pain point: an admin marks a user verified (or un-verified) while they are using the app.
 * What changes, where, and when? (live / reload / in-app navigation / reopen / re-login)
 *
 * The login token holds only userId + authProvider. The server's auth middleware reads verified/subscribed/
 * gender from the DB on every request, so /auth/me (the app's AuthContext), photos, kundali and bio-data
 * should all follow an admin change on the next request/reload.
 *
 * Personas (owned by this file): verify.flipM (pending → verified), verify.unflipF (verified → pending).
 * Both are put back to their seeded status at the start AND end (other specs' Discover lists depend on it).
 */
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, finding, observe, snap, persona, tokenFor } from '../lib/fixtures.js';
import { setVerification } from '../lib/db.js';

import { closeProfile, cookieToken, gotoDiscover, jwtClaims, navTo, openProfileByName, profileView, waitDiscoverLoaded } from './_conn-helpers.js';

const flipM = persona('verify.flipM');     // Harish, seeded pending
const unflipF = persona('verify.unflipF'); // Nayana, seeded verified
const targetForM = persona('bg.f10');      // Prajna (verified, read-only)
const targetForF = persona('bg.m1');       // Vivek (verified, read-only)

/** Host-only cookie, exactly like the server sets it on localhost, so a server-side re-issue replaces it. */
async function setLoginCookie(ctx: BrowserContext, token: string) {
  await ctx.clearCookies();
  await ctx.addCookies([{ name: 'accessToken', value: token, url: 'http://localhost', httpOnly: true, sameSite: 'Lax' }]);
}

type Photos = { blurred: number; clear: number };
const classify = (srcs: string[]): Photos => ({
  blurred: srcs.filter((s) => s.includes('/blurred/')).length,
  clear: srcs.filter((s) => /\/(compressed|original)\//.test(s)).length,
});

async function discoverPhotos(page: Page): Promise<Photos> {
  let p: Photos = { blurred: 0, clear: 0 };
  for (let i = 0; i < 20; i++) {
    const srcs = await page.locator('main img').evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e as HTMLImageElement).src));
    p = classify(srcs);
    if (p.blurred + p.clear > 0) break;
    await page.waitForTimeout(250);
  }
  return p;
}
const photoWord = (p: Photos) => (p.clear && !p.blurred ? 'clear' : p.blurred && !p.clear ? 'blurred' : p.clear || p.blurred ? `mixed (${p.clear} clear / ${p.blurred} blurred)` : 'none found');

interface ScreenState {
  banner: boolean;          // "Profile pending verification" on Discover
  search: boolean;          // name search in the header (verified users only)
  discover: string;         // clear | blurred
  profilePhotos: string;    // photos inside another member's profile view
  kundali: boolean;         // "Jatak Compatibility" entry shown on a profile
  connect: string;          // what the connect area says
  biodata?: string;         // bio-data page
  token: string;            // `verified` claim(s) in the browser's cookie
}

async function tokenWord(ctx: BrowserContext): Promise<string> {
  const toks = await cookieToken(ctx);
  return toks.map((t) => `verified=${jwtClaims(t).verified}`).join(' + ') || 'none';
}

/** Reads Discover (already loaded on `page`) and one profile view, without reloading. */
async function readDiscoverAndProfile(page: Page, ctx: BrowserContext, target: string): Promise<ScreenState> {
  await waitDiscoverLoaded(page);
  const banner = await page.getByText('Profile pending verification').isVisible();
  const discover = photoWord(await discoverPhotos(page));
  // Name search is only offered to verified users (AuthContext, i.e. the token); otherwise tap the first card.
  const search = await page.getByRole('button', { name: 'Search profiles', exact: true })
    .or(page.getByLabel('Search profiles by name', { exact: true })).filter({ visible: true }).count() > 0;
  let view;
  if (search) {
    view = await openProfileByName(page, target);
  } else {
    await page.getByText('View Full Profile').filter({ visible: true }).first().click();
    view = profileView(page);
    await expect(view).toBeVisible();
    await expect(view.locator('.animate-pulse').first()).toBeHidden({ timeout: 15_000 }).catch(() => {});
  }
  const srcs = await view.locator('img').evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src));
  const profilePhotos = photoWord(classify(srcs));
  const kundali = await view.getByText('Jatak Compatibility').isVisible();
  const connect = (await view.getByText('Profile verification pending').isVisible())
    ? 'verification pending (cannot send)'
    : (await view.getByRole('button', { name: 'Send Connection Request' }).isVisible()) ? 'Send Connection Request' : 'other';
  await closeProfile(page);
  return { banner, search, discover, profilePhotos, kundali, connect, token: await tokenWord(ctx) };
}

async function readBiodata(page: Page): Promise<string> {
  await page.goto('/profile-pdf');
  const need = page.getByRole('heading', { name: 'Verification needed' });
  const create = page.getByRole('heading', { name: 'Create your Bio-Data' });
  await expect(need.or(create).or(page.getByRole('heading', { name: 'Ready!' })).first()).toBeVisible({ timeout: 15_000 });
  return (await need.isVisible()) ? 'Verification needed' : 'available';
}

const fmt = (s: ScreenState) =>
  `banner=${s.banner ? 'pending shown' : 'gone'}; search=${s.search ? 'shown' : 'hidden'}; discover photos=${s.discover}; profile photos=${s.profilePhotos}; kundali entry=${s.kundali ? 'shown' : 'hidden'}; connect=${s.connect}${s.biodata ? `; bio-data=${s.biodata}` : ''}; cookie ${s.token}`;

const isFullyVerified = (s: ScreenState) => !s.banner && s.search && s.discover === 'clear' && s.profilePhotos === 'clear' && s.kundali && s.connect === 'Send Connection Request' && (s.biodata ?? 'available') === 'available';
const isFullyUnverified = (s: ScreenState) => s.banner && !s.search && s.discover === 'blurred' && s.profilePhotos === 'blurred' && !s.kundali && s.connect !== 'Send Connection Request' && (s.biodata ?? 'Verification needed') === 'Verification needed';

const NOW_VERIFIED = /you('| a)re (now )?verified|verification (is )?(complete|successful|done)|profile (is|has been) verified|congratulations/i;

test.describe('Verification status change while the user is logged in', () => {
  test.beforeEach(async ({ page }) => {
  });

  test('pending → verified: when does each screen catch up?', async ({ page, context }) => {
    test.setTimeout(240_000);
    await setVerification(flipM.userId, 'pending');
    try {
      await setLoginCookie(context, tokenFor(flipM, { verified: false })); // the token he got at login while pending
      const timeline: Array<[string, ScreenState]> = [];

      // 0. Before: pending.
      await gotoDiscover(page);
      const before = await readDiscoverAndProfile(page, context, targetForM.firstName);
      before.biodata = await readBiodata(page);
      timeline.push(['before (pending)', before]);
      expect.soft(isFullyUnverified(before), `pending user sees the locked state: ${fmt(before)}`).toBe(true);
      await gotoDiscover(page);
      await snap(page, 'verify-0-pending-discover');
      observe('Verification change: before (pending)', fmt(before));

      // Admin verifies him.
      await setVerification(flipM.userId, 'verified');

      // (a) live, on the open Discover page, no action (bounded wait for any change).
      let liveBanner = true;
      for (let i = 0; i < 8 && liveBanner; i++) {
        await page.waitForTimeout(400);
        liveBanner = await page.getByText('Profile pending verification').isVisible();
      }
      const liveDiscover = photoWord(await discoverPhotos(page));
      const liveSignal = await page.getByText(NOW_VERIFIED).count();
      observe('Verification change: live', `With the app open and no action for ~3 s: banner ${liveBanner ? 'still says pending' : 'disappeared'}, discover photos ${liveDiscover}, "you are verified" message: ${liveSignal ? 'yes' : 'none'}.`);
      await snap(page, 'verify-a-live');

      // (b) reload.
      await page.reload();
      const r1 = await readDiscoverAndProfile(page, context, targetForM.firstName);
      timeline.push(['reload #1', r1]);
      observe('Verification change: reload', `After one reload: ${fmt(r1)}`);
      expect.soft(isFullyVerified(r1), `one reload after verification should unlock everything: ${fmt(r1)}`).toBe(true);
      await snap(page, 'verify-b-reload1');
      if (!r1.banner && (r1.discover !== 'clear' || !r1.kundali)) {
        finding({
          kind: 'ux', severity: 'medium',
          title: 'After verification, the app looks half-verified until a second reload',
          detail: `On the first reload after being verified, the "pending verification" banner is gone (read from the DB) but photos are still ${r1.discover} and the kundali entry is ${r1.kundali ? 'shown' : 'hidden'} (read from the login token). The token is only re-issued during this load, so a second reload is needed.`,
          screenshot: await snap(page, 'verify-half-state'),
        });
      }

      // (c) in-app navigation: Connections and back to Discover (no full load).
      await navTo(page, 'Connections');
      await navTo(page, 'Discover');
      const nav = await readDiscoverAndProfile(page, context, targetForM.firstName);
      timeline.push(['tab switch', nav]);
      observe('Verification change: navigation', `After switching to Connections and back: ${fmt(nav)}`);

      // (d) bio-data page (full navigation; its API checks the DB).
      const bio = await readBiodata(page);
      observe('Verification change: bio-data page', `Bio-data page shows "${bio}" (the page decides from the login token; the PDF API checks the DB).`);

      // (b2) second reload.
      await gotoDiscover(page);
      const r2 = await readDiscoverAndProfile(page, context, targetForM.firstName);
      r2.biodata = await readBiodata(page);
      timeline.push(['reload #2', r2]);
      observe('Verification change: second reload', fmt(r2));

      // (e) "close and reopen the app": new page, same cookie jar.
      const page2 = await context.newPage();
      await page2.route(/posthog|i\.posthog\.com/, (r) => r.abort());
      await gotoDiscover(page2);
      const reopen = await readDiscoverAndProfile(page2, context, targetForM.firstName);
      reopen.biodata = await readBiodata(page2);
      timeline.push(['reopen', reopen]);
      observe('Verification change: reopen', fmt(reopen));
      await gotoDiscover(page2);
      await snap(page2, 'verify-e-reopen');
      const signal = await page2.getByText(NOW_VERIFIED).count();
      await page2.close();

      // (f) log out and in again.
      await setLoginCookie(context, tokenFor(flipM, { verified: true }));
      await gotoDiscover(page);
      const relog = await readDiscoverAndProfile(page, context, targetForM.firstName);
      relog.biodata = await readBiodata(page);
      timeline.push(['re-login', relog]);
      observe('Verification change: re-login', fmt(relog));
      expect.soft(isFullyVerified(relog), `everything unlocked after re-login: ${fmt(relog)}`).toBe(true);

      // When was everything unlocked?
      const firstClear = timeline.find(([, s]) => isFullyVerified(s))?.[0] ?? 'never';
      observe('Verification change: summary', `Everything unlocked first at: ${firstClear}. Timeline → ${timeline.map(([k, s]) => `${k}: ${isFullyVerified(s) ? 'verified' : isFullyUnverified(s) ? 'pending' : 'mixed'}`).join(' | ')}`);
      if (firstClear === 're-login' || firstClear === 'never') {
        finding({
          kind: 'ux', severity: 'high',
          title: 'Users must log out and in again after being verified',
          detail: `After an admin verified the profile, photos stayed blurred / kundali and connect stayed locked through reloads, in-app navigation and reopening the app; only a new login cleared it. The login token keeps verified=false for up to ~2.5 days. Timeline: ${timeline.map(([k, s]) => `${k}: ${fmt(s)}`).join(' || ')}`,
          screenshot: await snap(page, 'verify-needs-relogin'),
        });
      }
      if (!signal && !liveSignal) {
        finding({
          kind: 'ux', severity: 'low',
          title: 'No "you are now verified" message',
          detail: 'Nothing in the app tells the user their profile has been verified; the pending banner just disappears after a reload.',
        });
      }
    } finally {
      await setVerification(flipM.userId, 'pending');
    }
  });

  test('verified → pending: does the old session keep verified access?', async ({ page, context, api }) => {
    test.setTimeout(180_000);
    await setVerification(unflipF.userId, 'verified');
    try {
      const oldToken = tokenFor(unflipF, { verified: true });
      await setLoginCookie(context, oldToken);
      await gotoDiscover(page);
      const before = await readDiscoverAndProfile(page, context, targetForF.firstName);
      expect.soft(isFullyVerified(before), `verified user sees everything: ${fmt(before)}`).toBe(true);
      observe('Un-verification: before', fmt(before));

      await setVerification(unflipF.userId, 'pending');
      await page.waitForTimeout(500);
      const liveDiscover = photoWord(await discoverPhotos(page));
      observe('Un-verification: live', `Open page, no action: discover photos ${liveDiscover}.`);

      await page.reload();
      const r1 = await readDiscoverAndProfile(page, context, targetForF.firstName);
      observe('Un-verification: reload #1', fmt(r1));
      expect.soft(isFullyUnverified(r1), `one reload after un-verification should lock everything: ${fmt(r1)}`).toBe(true);
      if (!isFullyUnverified(r1)) {
        finding({
          kind: 'ux', severity: 'low',
          title: 'After losing verification, the first reload still shows clear photos and kundali',
          detail: `The banner says "pending verification" but the same screen still shows: ${fmt(r1)}. A second reload locks it.`,
        });
      }
      await snap(page, 'unverify-reload1');

      await gotoDiscover(page);
      const r2 = await readDiscoverAndProfile(page, context, targetForF.firstName);
      observe('Un-verification: reload #2', fmt(r2));
      if (!isFullyUnverified(r2)) {
        finding({
          kind: 'ux', severity: 'medium',
          title: 'A user who is no longer verified keeps verified features in the app',
          detail: `After the profile went back to pending, two reloads later the app still shows: ${fmt(r2)}.`,
          screenshot: await snap(page, 'unverify-stale'),
        });
      }

      // Someone who keeps the old cookie (copied, or a client that never calls GET /profiles/:ownId).
      const res = await api.withToken(oldToken).get('/profiles/discover');
      const imgs = ((await res.json()).profiles ?? []).flatMap((p: any) => p.images ?? []) as string[];
      const stale = classify(imgs);
      observe('Un-verification: old token on the API', `GET /profiles/discover with the token issued while verified returns ${photoWord(stale)} photos.`);
      if (stale.clear > 0) {
        finding({
          kind: 'security', severity: 'medium',
          title: 'Revoked verification is not enforced until the token expires',
          detail: `The server trusts the "verified" claim in the JWT. A token issued while verified still gets clear photos (${stale.clear} clear URLs from /profiles/discover) and kundali after the profile is set back to pending, for up to 3 days, unless the client happens to call GET /profiles/:ownId which re-issues the cookie.`,
        });
      }
    } finally {
      await setVerification(unflipF.userId, 'verified');
    }
  });
});

