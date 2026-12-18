/**
 * Abuse: making yourself verified, bypassing validation and limits, account/phone
 * enumeration, CORS. Uses fresh users wherever quota or data would be consumed.
 */
import { test, expect, finding, observe, persona } from '../lib/fixtures.js';
import { stageDb, setVerification } from '../lib/db.js';
import { ROUTES, fill } from './routes.js';
import { createFreshUser, randomTestPhone } from '../lib/fresh.js';
import { env } from '../lib/env.js';

test.describe('Making yourself verified (mass assignment)', () => {
  test('a user cannot set verified, status, subscription or score on their own profile', async ({ api }) => {
    const me = persona('sec.c'); // pending
    const db = await stageDb();
    const res = await api.as(me).put(`/profiles/${me.userId}`, {
      userId: me.userId,
      verified: true, verificationStatus: 'verified', subscribed: true,
      base_score: 1, createdAt: '2000-01-01', _id: 'u_stage_999', fcmToken: 'x',
    });
    const after = await db.collection('profiles').findOne({ _id: me.userId as any });
    const leaked = {
      verified: after?.verified === true,
      verificationStatus: after?.verificationStatus === 'verified',
      base_score: after?.base_score === 1,
    };
    for (const [k, v] of Object.entries(leaked)) {
      if (v) finding({ kind: 'security', severity: 'critical', title: `A user can set "${k}" on their own profile`, detail: `PUT /profiles/:userId → ${res.status()}` });
    }
    expect(leaked).toEqual({ verified: false, verificationStatus: false, base_score: false });
  });
});

test.describe('Validation the app relies on', () => {
  test('impossible birth dates are rejected by the server (prod has years like 1197)', async ({ api }) => {
    const me = await createFreshUser({ withProfile: false });
    const res = await api.withToken(me.token()).post('/profiles', {
      userId: me.userId, creatingFor: 'self', firstName: 'Old', lastName: 'Date', dob: '1197-01-01',
      gender: 'M', nativePlace: 'Udupi', height: `5'9" (175 cm)`, workingStatus: 'employed',
    });
    if (res.status() === 201) {
      finding({
        kind: 'data', severity: 'medium',
        title: 'Server accepts impossible birth dates (age > 100)',
        detail: 'The app checks age ≤ 100 but the server only checks ≥ 18; prod data already contains birth years 1197 and 1928.',
      });
    }
    expect.soft(res.status()).toBe(400);
  });

  test('under-18 profiles are rejected by the server', async ({ api }) => {
    const me = await createFreshUser({ withProfile: false });
    const year = new Date().getFullYear() - 16;
    const res = await api.withToken(me.token()).post('/profiles', {
      userId: me.userId, creatingFor: 'self', firstName: 'Young', lastName: 'User', dob: `${year}-01-01`,
      gender: 'M', nativePlace: 'Udupi', height: `5'9" (175 cm)`, workingStatus: 'employed',
    });
    expect(res.status()).toBe(400);
  });

  test('editing the birth date is checked the same way (18 to 100)', async ({ api }) => {
    const me = await createFreshUser({ photos: 0 });
    const put = (dob: string) => api.withToken(me.token()).put(`/profiles/${me.userId}`, { dob });
    const young = `${new Date().getFullYear() - 16}-01-01`;
    for (const dob of ['1197-01-01', '1900-06-15', young, 'not-a-date']) {
      expect.soft((await put(dob)).status(), dob).toBe(400);
    }
    expect.soft((await put('1995-05-20')).status(), 'a normal date still saves').toBe(200);
  });

  test('a second profile for the same user is refused', async ({ api }) => {
    const me = await createFreshUser({ photos: 0 });
    const res = await api.withToken(me.token()).post('/profiles', {
      userId: me.userId, creatingFor: 'self', firstName: 'Dup', lastName: 'Licate', dob: '1995-01-01',
      gender: 'M', nativePlace: 'Udupi', height: `5'9" (175 cm)`, workingStatus: 'employed',
    });
    expect(res.status()).toBe(409);
  });

  test('very long text fields are limited', async ({ api }) => {
    const me = await createFreshUser({ photos: 0 });
    const huge = 'a'.repeat(200_000);
    const res = await api.withToken(me.token()).put(`/profiles/${me.userId}`, { userId: me.userId, aboutMe: huge });
    const db = await stageDb();
    const len = ((await db.collection('profiles').findOne({ _id: me.userId as any }))?.aboutMe ?? '').length;
    if (len > 10_000) {
      finding({ kind: 'security', severity: 'low', title: 'No length limit on profile text fields', detail: `aboutMe stored with ${len} characters` });
    }
    observe('Long aboutMe', `PUT → ${res.status()}, stored length ${len}`);
  });

  test('photo upload limits: count 0, 6, gif and over the 5-photo total are refused', async ({ api }) => {
    const me = await createFreshUser({ photos: 5 });
    const a = api.withToken(me.token());
    expect((await a.get('/files/presign?count=0')).status()).toBe(400);
    expect((await a.get('/files/presign?count=6')).status()).toBe(400);
    expect((await a.get('/files/presign?count=1&types=gif')).status()).toBe(400);
    expect((await a.get('/files/presign?count=1&types=jpeg')).status(), '6th photo').toBe(400);
  });

  test('photoKeys cannot hold more than 5 photos', async ({ api }) => {
    const me = await createFreshUser({ photos: 0 });
    const keys = Array.from({ length: 6 }, (_, i) => `profiles/${me.userId}/original/x${i}.jpg`);
    const res = await api.withToken(me.token()).put(`/profiles/${me.userId}`, { userId: me.userId, photoKeys: keys });
    expect(res.status()).toBe(400);
  });
});

test.describe('Connection requests', () => {
  test('cannot send a request to yourself', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', status: 'verified', photos: 0 });
    const res = await api.withToken(me.token()).post('/connections', { toUserId: me.userId });
    expect(res.status()).toBe(400);
  });

  test('cannot send a request to the same gender', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', status: 'verified' });
    const res = await api.withToken(me.token({ verified: true })).post('/connections', { toUserId: persona('bg.m2').userId });
    if (res.status() === 201) {
      finding({ kind: 'security', severity: 'medium', title: 'Connection requests can be sent to the same gender', detail: 'POST /connections has no gender check.' });
    }
    expect.soft(res.status()).not.toBe(201);
  });

  test('cannot send a request to a switched-off (married) profile', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', status: 'verified' });
    const res = await api.withToken(me.token({ verified: true })).post('/connections', { toUserId: persona('deactivated.marriedF').userId });
    if (res.status() === 201) {
      finding({ kind: 'security', severity: 'medium', title: 'Requests can be sent to switched-off profiles (married / not GSB)', detail: 'POST /connections does not check the target\'s verificationStatus.' });
    }
    expect.soft(res.status()).not.toBe(201);
  });

  test('a switched-off user cannot send requests', async ({ api }) => {
    const res = await api.as('deactivated.invalidM').post('/connections', { toUserId: persona('bg.f9').userId });
    if (res.status() === 201) {
      finding({ kind: 'security', severity: 'medium', title: 'Switched-off users can still send connection requests', detail: 'POST /connections does not check the sender\'s verificationStatus.' });
    }
    expect.soft(res.status()).not.toBe(201);
  });

  test('accepting a request from someone switched off since is refused; rejecting still works', async ({ api }) => {
    const [m, f, f2] = await Promise.all([
      createFreshUser({ gender: 'M', status: 'verified', photos: 0 }),
      createFreshUser({ gender: 'F', status: 'verified', photos: 0 }),
      createFreshUser({ gender: 'F', status: 'verified', photos: 0 }),
    ]);
    const sent = await (await api.withToken(m.token()).post('/connections', { toUserId: f.userId })).json();
    const sent2 = await (await api.withToken(m.token()).post('/connections', { toUserId: f2.userId })).json();
    await setVerification(m.userId, 'got_married');
    const accept = await api.withToken(f.token()).patch(`/connections/${sent.connection._id}`, { action: 'accept' });
    expect.soft(accept.status(), 'accept from a switched-off sender').toBe(403);
    expect.soft((await accept.json()).error).toBe('USER_NOT_AVAILABLE');
    const reject = await api.withToken(f2.token()).patch(`/connections/${sent2.connection._id}`, { action: 'reject' });
    expect.soft(reject.status(), 'reject still allowed').toBe(200);
  });

  test('a switched-off user cannot accept or reject requests they received earlier', async ({ api }) => {
    const [m, f] = await Promise.all([
      createFreshUser({ gender: 'M', status: 'verified', photos: 0 }),
      createFreshUser({ gender: 'F', status: 'verified', photos: 0 }),
    ]);
    const sent = await (await api.withToken(m.token()).post('/connections', { toUserId: f.userId })).json();
    await setVerification(f.userId, 'got_married');
    for (const action of ['accept', 'reject']) {
      const res = await api.withToken(f.token()).patch(`/connections/${sent.connection._id}`, { action });
      expect.soft(res.status(), action).toBe(403);
    }
  });

  test('the daily limit cannot be beaten by sending requests at the same moment', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', status: 'verified' });
    const targets = ['bg.f1', 'bg.f3', 'bg.f4', 'bg.f5', 'bg.f9', 'bg.f11'].map((r) => persona(r).userId);
    const a = api.withToken(me.token());
    const results = await Promise.all(targets.map((t) => a.post('/connections', { toUserId: t })));
    const created = results.filter((r) => r.status() === 201).length;
    if (created > 2) {
      finding({
        kind: 'security', severity: 'medium',
        title: `Daily request limit (2) bypassed: ${created} requests sent at once`,
        detail: 'The quota check and the credit use are separate steps, so parallel requests all pass the check. Use one atomic update with a condition.',
      });
    }
    expect.soft(created).toBeLessThanOrEqual(2);
    expect.soft(results.filter((r) => r.status() === 429).length, 'the rest are refused with 429').toBe(targets.length - created);
  });

  test('duplicate and reverse requests are refused', async ({ api }) => {
    const a = await createFreshUser({ gender: 'M', status: 'verified' });
    const b = await createFreshUser({ gender: 'F', status: 'verified' });
    expect((await api.withToken(a.token()).post('/connections', { toUserId: b.userId })).status()).toBe(201);
    expect((await api.withToken(a.token()).post('/connections', { toUserId: b.userId })).status()).toBe(409);
    expect((await api.withToken(b.token()).post('/connections', { toUserId: a.userId })).status()).toBe(409);
  });

  test('a request that is refused does not use up a credit', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', status: 'verified', photos: 0 });
    const a = api.withToken(me.token());
    const remaining = async () => (await (await a.get('/connections/quota')).json()).quota.dailyRemaining;
    const before = await remaining();
    expect.soft((await a.post('/connections', { toUserId: persona('bg.m2').userId })).status(), 'same gender').toBe(403);
    expect.soft((await a.post('/connections', { toUserId: persona('deactivated.marriedF').userId })).status(), 'switched off').toBe(403);
    expect.soft((await a.post('/connections', { toUserId: me.userId })).status(), 'yourself').toBe(400);
    expect.soft(await remaining(), 'credits after refused requests').toBe(before);
  });

  test('two requests to the same person at the same moment: one created, one 409, one credit used', async ({ api }) => {
    const [m, f] = await Promise.all([
      createFreshUser({ gender: 'M', status: 'verified', photos: 0 }),
      createFreshUser({ gender: 'F', status: 'verified', photos: 0 }),
    ]);
    const a = api.withToken(m.token());
    const statuses = (await Promise.all([1, 2].map(() => a.post('/connections', { toUserId: f.userId })))).map((r) => r.status()).sort();
    expect.soft(statuses, 'parallel duplicate').toEqual([201, 409]);
    const { quota } = await (await a.get('/connections/quota')).json();
    expect.soft(quota.dailyRemaining, 'only one credit used').toBe(1);
  });
});

test.describe('Verified-only APIs (policy in security/routes.ts)', () => {
  for (const r of ROUTES.filter((x) => x.verifiedOnly)) {
    test(`${r.method} ${r.path}: unverified and switched-off users get 403 UNVERIFIED`, async ({ api }) => {
      const pending = await createFreshUser({ gender: 'M', status: 'pending', photos: 0 });
      const target = persona('bg.f9');
      const url = fill(r.path, target);
      const body = r.path === '/connections' ? { toUserId: target.userId } : r.method === 'PATCH' ? { action: 'accept' } : {};
      for (const [who, client] of [['pending', api.withToken(pending.token())], ['switched off', api.as('deactivated.invalidM')]] as const) {
        const res = r.method === 'GET' ? await client.get(url)
          : r.method === 'POST' ? await client.post(url, body)
          : await client.patch(url, body);
        if (res.status() !== 403) {
          finding({
            kind: 'security', severity: 'high',
            title: `${r.method} /api${r.path} works for unverified users`,
            detail: `${who} user got ${res.status()} (expected 403 UNVERIFIED). Add requireVerified to the route.`,
          });
        }
        expect.soft(res.status(), `${who}: ${r.method} ${r.path}`).toBe(403);
        expect.soft((await res.json()).error, `${who}: error code`).toBe('UNVERIFIED');
      }
    });
  }
});

test.describe('Kundali and biodata permissions', () => {
  test('kundali: unverified refused, self refused, missing birth data explained', async ({ api }) => {
    const unv = await api.as('kundali.unverifiedM').get(`/kundali/${persona('kundali.targetF').userId}`);
    expect(unv.status()).toBe(403);
    const self = await api.as('kundali.verifiedM').get(`/kundali/${persona('kundali.verifiedM').userId}`);
    expect(self.status()).toBe(400);
    const nobirth = await api.as('kundali.verifiedM').get(`/kundali/${persona('kundali.noBirthF').userId}`);
    expect(nobirth.status()).toBe(422);
  });

  test('biodata PDF: unverified refused', async ({ api }) => {
    const res = await api.as('pdf.unverifiedM').post('/profile-pdfs', {});
    expect(res.status()).toBe(403);
  });
});

test.describe('Account creation and phone lookup without login', () => {
  test('POST /api/users cannot be used to check whether a phone number is registered', async ({ api }) => {
    const registered = await api.anon().post('/users', { phone: persona('bg.f3').phone });
    if (registered.status() === 409) {
      finding({
        kind: 'security', severity: 'high',
        title: 'Anyone can check if a phone number is registered (POST /api/users needs no login)',
        detail: 'A registered number returns 409 "Phone number already exists". This reveals who is on a matrimony site. Remove the route or require login (admin has its own create-user route).',
      });
    }
    // The route was removed (accounts are created by OTP login or the admin route): 404, or 401 if it ever returns behind login.
    expect.soft([401, 404], `POST /users → ${registered.status()}`).toContain(registered.status());
  });

  test('POST /api/users cannot create accounts without login', async ({ api }) => {
    const res = await api.anon().post('/users', { phone: randomTestPhone() });
    if (res.status() === 201) {
      finding({ kind: 'security', severity: 'high', title: 'Anyone can create unlimited accounts without logging in (POST /api/users)', detail: 'No login and no rate limit.' });
      const db = await stageDb();
      const body = await res.json();
      await db.collection('users').updateOne({ _id: body?.user?._id }, { $set: { createdByTests: true } });
    }
    expect.soft([401, 404], `POST /users → ${res.status()}`).toContain(res.status());
  });
});

test.describe('CORS', () => {
  test('other websites cannot call the API with the user\'s cookie', async ({ api }) => {
    const evil = await api.as('sec.a').get('/auth/me', { Origin: 'https://evil.example.com' });
    const allow = evil.headers()['access-control-allow-origin'];
    if (allow === 'https://evil.example.com' || allow === '*') {
      finding({ kind: 'security', severity: 'critical', title: 'API allows any website to call it with credentials', detail: `ACAO: ${allow}` });
    }
    expect(allow).not.toBe('https://evil.example.com');
    const ok = await api.as('sec.a').get('/auth/me', { Origin: env.appUrl });
    expect(ok.headers()['access-control-allow-origin']).toBe(env.appUrl);
  });
});

test.describe('Public contact form', () => {
  test('the contact form is rate limited', async ({ api }) => {
    let limited = false;
    for (let i = 0; i < 12; i++) {
      const r = await api.anon().post('/contact', { name: 'Load Test', email: `t${i}@example.com`, subject: 'test', message: 'stage test' });
      if (r.status() === 429) { limited = true; break; }
    }
    if (!limited) {
      finding({ kind: 'security', severity: 'medium', title: 'Contact form has no rate limit', detail: '12 submissions in a row were all accepted (the route comment says it is rate limited).' });
    }
    expect.soft(limited).toBe(true);
  });
});
