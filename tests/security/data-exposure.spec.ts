/**
 * Data exposure: what one user can see about others, and whether photo/PDF links can be
 * opened without permission.
 */
import { test, expect, finding, observe, persona } from '../lib/fixtures.js';
import { setVerification, stageDb } from '../lib/db.js';
import { createFreshUser } from '../lib/fresh.js';

const DISCOVER_ALLOWED = new Set([
  '_id', 'firstName', 'age', 'nativePlace', 'workLocation', 'height', 'heightCm',
  'designation', 'verified', 'base_score', 'createdAt', 'images',
]);
const NEVER_EXPOSED = ['phone', 'email', 'lastName', 'fcmToken', 'favoriteUserIds', 'dob', 'birthTiming', 'placeOfBirth', 'photoKeys'];

test.describe('Discover', () => {
  test('cards only contain the expected fields (no phone, last name, birth details…)', async ({ api }) => {
    const res = await api.as('discover.viewerM').get('/profiles/discover?limit=100');
    expect(res.status()).toBe(200);
    const { profiles } = await res.json();
    expect(profiles.length).toBeGreaterThan(5);
    for (const p of profiles) {
      for (const k of NEVER_EXPOSED) {
        if (k in p && p[k] != null) {
          finding({ kind: 'security', severity: 'high', title: `Discover exposes "${k}"`, detail: `profile ${p._id}` });
        }
        expect.soft(p[k] ?? null, `${k} on ${p._id}`).toBeNull();
      }
      const extra = Object.keys(p).filter((k) => !DISCOVER_ALLOWED.has(k));
      if (extra.length) observe('Discover card has extra fields', extra.join(', '));
    }
  });

  test('shows only the opposite gender and never yourself', async ({ api }) => {
    const me = persona('discover.viewerM');
    const { profiles } = await (await api.as(me).get('/profiles/discover?limit=200')).json();
    const db = await stageDb();
    const genders = await db.collection('profiles')
      .find({ _id: { $in: profiles.map((p: any) => p._id) } }).project({ gender: 1 }).toArray();
    expect(profiles.some((p: any) => p._id === me.userId)).toBe(false);
    expect(genders.every((g) => g.gender === 'F')).toBe(true);
  });

  test('a token without gender still only shows the opposite gender', async ({ api }) => {
    const me = persona('discover.viewerM');
    const { profiles } = await (await api.as(me, { gender: null }).get('/profiles/discover?limit=200')).json();
    const db = await stageDb();
    const males = await db.collection('profiles')
      .countDocuments({ _id: { $in: profiles.map((p: any) => p._id) }, gender: 'M' });
    if (males > 0) {
      finding({
        kind: 'security', severity: 'medium',
        title: 'Discover shows same-gender profiles when the login token has no gender',
        detail: `${males} male profiles shown to a male user. The gender filter comes from the token, not the database (e.g. a token issued before the profile was created).`,
      });
    }
    expect.soft(males).toBe(0);
  });

  test('switched-off profiles (married / not GSB / invalid) are hidden from Discover', async ({ api }) => {
    const { profiles } = await (await api.as('discover.viewerM').get('/profiles/discover?limit=200')).json();
    const ids = new Set(profiles.map((p: any) => p._id));
    for (const role of ['deactivated.notGsbF', 'deactivated.marriedF']) {
      const shown = ids.has(persona(role).userId);
      if (shown) {
        finding({
          kind: 'security', severity: 'medium',
          title: `Switched-off profile still appears in Discover (${persona(role).verificationStatus})`,
          detail: 'listProfiles() never filters on verificationStatus, so profiles marked got_married / not_gsb / invalid stay browsable.',
        });
      }
      expect.soft(shown, role).toBe(false);
    }
  });

  test('a switched-off user cannot browse', async ({ api }) => {
    const res = await api.as('deactivated.invalidM').get('/profiles/discover');
    const body = await res.json();
    expect(body.profiles ?? []).toHaveLength(0);
  });

  test('name search treats input as text, not a pattern', async ({ api }) => {
    const all = (await (await api.as('discover.viewerM').get('/profiles/discover?limit=200')).json()).profiles.length;
    const regex = (await (await api.as('discover.viewerM').get(`/profiles/discover?limit=200&name=${encodeURIComponent('.*')}`)).json()).profiles.length;
    if (regex > 0 && regex === all) {
      finding({
        kind: 'security', severity: 'medium',
        title: 'Name search is a raw database pattern (regex injection)',
        detail: 'name=".*" matches every profile. User input goes straight into $regex (profileManager.ts), so a crafted pattern can also make the database slow (ReDoS). Escape the input.',
      });
    }
    expect.soft(regex).toBe(0);
  });

  test('name search: special characters and odd query shapes never error', async ({ api }) => {
    const viewer = api.as('discover.viewerM');
    const search = (qs: string) => viewer.get(`/profiles/discover?limit=200&${qs}`);
    for (const text of ['(', '[', '?', '(a+)+$', '\\']) {
      const res = await search(`name=${encodeURIComponent(text)}`);
      expect.soft(res.status(), `name=${text}`).toBe(200);
      expect.soft((await res.json()).profiles.length, `name=${text} finds nothing`).toBe(0);
    }
    const all = (await (await search('')).json()).profiles.length;
    for (const qs of ['name[]=x', 'name[$ne]=x', `name=${'a'.repeat(5000)}`]) {
      const res = await search(qs);
      expect.soft(res.status(), qs.slice(0, 30)).toBe(200);
      if (!qs.startsWith('name=')) expect.soft((await res.json()).profiles.length, `${qs} is ignored`).toBe(all);
    }
    // Normal partial, case-insensitive search still works.
    const target = persona('bg.f1');
    const part = target.firstName.slice(1, 4).toLowerCase();
    const found = (await (await search(`name=${part}`)).json()).profiles.map((p: any) => p._id ?? p.userId);
    expect.soft(found, `"${part}" finds ${target.firstName}`).toContain(target.userId);
  });
});

test.describe('Viewing a profile', () => {
  test('last name and phone are hidden until connected', async ({ api }) => {
    const res = await api.as('sec.c').get(`/profiles/view/${persona('sec.b').userId}`);
    expect(res.status()).toBe(200);
    const { profile, isConnected } = await res.json();
    expect(isConnected).toBe(false);
    expect(profile.lastName).toBeNull();
    expect(profile.phone).toBeNull();
  });

  test('after a connection is accepted, both can see last name and phone', async ({ api }) => {
    const a = persona('sec.a'), b = persona('sec.b');
    const ab = await (await api.as(a).get(`/profiles/view/${b.userId}`)).json();
    const ba = await (await api.as(b).get(`/profiles/view/${a.userId}`)).json();
    expect(ab.profile.lastName).toBe(b.lastName);
    expect(ab.profile.phone).toBe(b.phone);
    expect(ba.profile.lastName).toBe(a.lastName);
  });

  test('a connected user who loses verification no longer sees the phone number', async ({ api }) => {
    const [m, f] = await Promise.all([
      createFreshUser({ gender: 'M', status: 'verified', photos: 0 }),
      createFreshUser({ gender: 'F', status: 'verified', photos: 0 }),
    ]);
    const sent = await (await api.withToken(m.token()).post('/connections', { toUserId: f.userId })).json();
    expect((await api.withToken(f.token()).patch(`/connections/${sent.connection._id}`, { action: 'accept' })).status()).toBe(200);
    const view = async () => (await (await api.withToken(m.token()).get(`/profiles/view/${f.userId}`)).json()).profile;

    expect.soft((await view()).phone, 'connected + verified').toBe(f.phone);

    // Moved back to pending: the profile still opens, without the phone.
    await setVerification(m.userId, 'pending');
    const after = (await view())?.phone;
    if (after) {
      finding({ kind: 'security', severity: 'high', title: 'A user who loses verification still sees contact numbers of old connections',
        detail: 'After the viewer went back to pending, GET /profiles/view still returned the connected member\'s phone.' });
    }
    expect.soft(after, 'connected but pending').toBeNull();

    // Switched off (married): profiles don't open at all.
    await setVerification(m.userId, 'got_married');
    const married = await api.withToken(m.token()).get(`/profiles/view/${f.userId}`);
    expect.soft(married.status(), 'switched-off viewer').toBe(403);
  });

  test('a switched-off (married) profile cannot be opened by direct link', async ({ api }) => {
    const res = await api.as('view.verifiedM').get(`/profiles/view/${persona('deactivated.marriedF').userId}`);
    if (res.status() === 200) {
      finding({
        kind: 'security', severity: 'medium',
        title: 'Switched-off profiles can still be opened by id',
        detail: 'GET /profiles/view/:userId only checks whether the viewer is switched off, not the profile being viewed.',
      });
    }
    expect.soft([403, 404]).toContain(res.status());
  });

  test('a switched-off user cannot view other profiles', async ({ api }) => {
    const res = await api.as('deactivated.invalidM').get(`/profiles/view/${persona('sec.b').userId}`);
    expect(res.status()).toBe(403);
  });

  test('same-gender profile by direct link', async ({ api }) => {
    const res = await api.as('view.verifiedM').get(`/profiles/view/${persona('sec.a').userId}`);
    observe('Same-gender profile by direct link', `GET /profiles/view/<male> as a male → ${res.status()} (no gender check on view).`);
  });
});

test.describe('Photos for unverified users', () => {
  test('an unverified viewer only gets one blurred photo (view, files and discover)', async ({ api }) => {
    const target = persona('view.targetF'); // has 5 photos
    const view = await (await api.as('view.unverifiedM').get(`/profiles/view/${target.userId}`)).json();
    const files = await (await api.as('view.unverifiedM').get(`/files/${target.userId}`)).json();
    const disc = (await (await api.as('view.unverifiedM').get('/profiles/discover?limit=200')).json()).profiles;
    const card = disc.find((p: any) => p._id === target.userId);
    for (const [label, imgs] of [['view', view.profile.images], ['files', files.images], ['discover', card?.images ?? []]] as const) {
      expect.soft(imgs.length, `${label}: number of photos`).toBeLessThanOrEqual(1);
      for (const u of imgs) {
        const clear = !String(u).includes('/blurred/');
        if (clear) finding({ kind: 'security', severity: 'high', title: `Unverified user gets a clear photo (${label})`, detail: String(u).slice(0, 120) });
        expect.soft(clear, `${label}: ${u}`).toBe(false);
      }
    }
    expect(files.isBlurred).toBe(true);
  });

  test('a verified viewer gets all photos, unblurred', async ({ api }) => {
    const target = persona('view.targetF');
    const view = await (await api.as('view.verifiedM').get(`/profiles/view/${target.userId}`)).json();
    expect(view.profile.images.length).toBe(5);
    expect(view.profile.images.every((u: string) => !u.includes('/blurred/'))).toBe(true);
  });

  test('removing verification takes effect immediately (no stale access)', async ({ api }) => {
    const me = persona('verify.unflipF');
    const target = persona('view.verifiedM');
    await setVerification(me.userId, 'pending'); // admin removes verification in the DB…
    try {
      // …but the user still holds the token issued while verified.
      const res = await api.as(me, { verified: true }).get(`/profiles/view/${target.userId}`);
      const { profile } = await res.json();
      const clear = profile.images.some((u: string) => !u.includes('/blurred/'));
      if (clear) {
        finding({
          kind: 'security', severity: 'high',
          title: 'Removing verification does not take effect until the login token refreshes (up to ~2.5 days)',
          detail: 'After the profile went back to pending, the old login cookie still got clear photos. The auth middleware should read "verified" from the database on every request (server/src/middleware/auth.ts).',
        });
      }
      expect.soft(clear).toBe(false);
    } finally {
      await setVerification(me.userId, 'verified');
    }
  });
});

test.describe('Photo and PDF links', () => {
  async function head(url: string) {
    const r = await fetch(url, { method: 'GET', redirect: 'manual' });
    return r.status;
  }

  test('compressed and original photos cannot be opened without a signed link', async ({ api }) => {
    const target = persona('view.targetF');
    const { images } = await (await api.as('view.unverifiedM').get(`/files/${target.userId}`)).json();
    expect(images.length).toBe(1);
    const blurred = images[0] as string;
    const base = blurred.split('?')[0];
    const compressed = base.replace('/blurred/', '/compressed/').replace(/\.jpg$/, '.webp');
    const original = base.replace('/blurred/', '/original/');
    const results = { blurred: await head(blurred), compressedUnsigned: await head(compressed), originalUnsigned: await head(original) };
    observe('CDN access without signature', JSON.stringify(results));
    for (const [k, status] of Object.entries(results)) {
      if (k !== 'blurred' && status === 200) {
        finding({
          kind: 'security', severity: 'high',
          title: `Clear photos can be opened without a signed link (${k})`,
          detail: 'An unverified user gets the blurred URL; replacing /blurred/ with /compressed/ (and .jpg with .webp) opens the clear photo with no signature. ' +
            'This defeats the blur for unverified users and lets anyone who knows a userId fetch photos. Require signed URLs on /compressed/ in CloudFront (originals already return 403).',
        });
      }
    }
    expect.soft(results.compressedUnsigned).not.toBe(200);
    expect.soft(results.originalUnsigned).not.toBe(200);
  });

  test('biodata PDFs cannot be opened without a signed link', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', photos: 1, status: 'verified', birthData: true });
    const res = await api.withToken(me.token({ verified: true })).post('/profile-pdfs', {});
    test.skip(res.status() !== 200 && res.status() !== 201, `PDF generation returned ${res.status()}`);
    const body = await res.json();
    const item = body.item ?? body.pdf ?? body;
    const signed: string = item.signedUrl;
    expect(signed).toBeTruthy();
    const unsigned = signed.split('?')[0];
    const status = await head(unsigned);
    if (status === 200) {
      finding({
        kind: 'security', severity: 'medium',
        title: 'Biodata PDF links never expire (signature not enforced)',
        detail: 'The PDF opens without the CloudFront signature, so the expiry in the signed link means nothing. A PDF (with phone number and photos) forwarded once can be opened forever by anyone who has the link. ' + unsigned,
      });
    }
    expect.soft(status).not.toBe(200);
  });
});

test.describe('Leaky responses', () => {
  test('responses do not reveal server configuration', async ({ api }) => {
    const res = await api.as('sec.a').get('/auth/me');
    const h = res.headers();
    if (h['x-debug-origin']) {
      finding({ kind: 'security', severity: 'low', title: 'Debug header X-Debug-Origin is sent on every response', detail: `Value: ${h['x-debug-origin']} (server/src/index.ts debug middleware)` });
    }
    if (h['x-powered-by']) {
      finding({ kind: 'security', severity: 'low', title: 'X-Powered-By header reveals the server framework', detail: h['x-powered-by'] });
    }
  });

  test('server errors do not return internal error messages', async ({ api }) => {
    const res = await api.as('sec.a').patch('/notifications/not-an-id/read');
    const body = await res.text();
    if (res.status() >= 500 && /details|BSON|stack|at\s+\w+/i.test(body)) {
      finding({ kind: 'security', severity: 'low', title: 'Server errors return internal error details', detail: body.slice(0, 200) });
    }
    expect(res.status()).not.toBe(200);
  });
});
