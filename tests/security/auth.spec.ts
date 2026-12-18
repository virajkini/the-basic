/**
 * Authentication: every protected route refuses requests without a valid login,
 * and forged/expired/tampered tokens are rejected.
 *
 * OTP budget: the server allows 10 OTP verify attempts per IP per 15 min. This file uses 2.
 * The rate-limit tests that exhaust the budget live in security-last/ and run after the web tests.
 */
import jwt from 'jsonwebtoken';
import { test, expect, finding, observe, mintToken, persona } from '../lib/fixtures.js';
import { env, SERVER_DEFAULT_JWT_SECRET } from '../lib/env.js';
import { randomTestPhone, createFreshUser } from '../lib/fresh.js';
import { setVerification } from '../lib/db.js';
import { ROUTES, fill } from './routes.js';

const victim = persona('sec.b');
const ghost = { userId: 'u_stg_00000000', phone: '919000000999' }; // never exists: safe target

test.describe('No login → refused', () => {
  for (const r of ROUTES.filter((x) => !x.public)) {
    test(`${r.method} ${r.path} without a cookie is refused`, async ({ api }) => {
      const url = fill(r.path, ghost);
      const anon = api.anon();
      const res = r.method === 'GET' ? await anon.get(url)
        : r.method === 'POST' ? await anon.post(url, {})
        : r.method === 'PUT' ? await anon.put(url, {})
        : r.method === 'PATCH' ? await anon.patch(url, {})
        : await anon.delete(url, {});
      if (res.status() !== 401) {
        finding({
          kind: 'security', severity: 'high',
          title: `${r.method} /api${r.path} works without logging in`,
          detail: `Expected 401, got ${res.status()}: ${(await res.text()).slice(0, 200)}`,
        });
      }
      expect.soft(res.status(), `${r.method} ${r.path}`).toBe(401);
    });
  }
});

test.describe('Forged and broken tokens', () => {
  const me = persona('sec.a');

  async function expect401(api: any, token: string, label: string) {
    const res = await api.withToken(token).get(`/profiles/${me.userId}`);
    if (res.status() !== 401) {
      finding({ kind: 'security', severity: 'critical', title: `${label} is accepted`, detail: `GET own profile → ${res.status()}` });
    }
    expect(res.status(), label).toBe(401);
  }

  test('token signed with a wrong secret is rejected', async ({ api }) => {
    await expect401(api, mintToken({ userId: me.userId, phone: me.phone }, { secret: 'not-the-secret' }), 'Token with wrong secret');
  });

  test('token signed with the server code default secret is rejected', async ({ api }) => {
    if (env.jwtSecretIsDefault) {
      finding({
        kind: 'security', severity: 'high',
        title: 'JWT_SECRET is not set: the server signs logins with a secret that is in the source code',
        detail: `server/src/middleware/auth.ts falls back to "${SERVER_DEFAULT_JWT_SECRET}". Anyone who knows it can log in as any user. ` +
          'It is unset in the local server/.env; confirm it is set in the prod deployment.',
      });
      test.skip(true, 'Local server is using the default secret, so a default-signed token is (correctly) valid here.');
    }
    await expect401(api, mintToken({ userId: me.userId, phone: me.phone }, { secret: SERVER_DEFAULT_JWT_SECRET }), 'Token signed with the default secret');
  });

  test('tampered payload (userId swapped, old signature) is rejected', async ({ api }) => {
    const good = mintToken({ userId: me.userId, phone: me.phone });
    const [h, , s] = good.split('.');
    const payload = Buffer.from(JSON.stringify({
      userId: victim.userId, phone: victim.phone, type: 'access', verified: true,
      exp: Math.floor(Date.now() / 1000) + 3600,
    })).toString('base64url');
    const res = await api.withToken(`${h}.${payload}.${s}`).get(`/profiles/${victim.userId}`);
    expect(res.status()).toBe(401);
  });

  test('"alg: none" token is rejected', async ({ api }) => {
    const none = jwt.sign({ userId: me.userId, type: 'access' }, '', { algorithm: 'none' as any });
    await expect401(api, none, 'Unsigned (alg none) token');
  });

  test('expired token is rejected', async ({ api }) => {
    await expect401(api, mintToken({ userId: me.userId }, { expiresIn: -10 }), 'Expired token');
  });

  test('token of a non-access type is rejected', async ({ api }) => {
    const refresh = jwt.sign({ userId: me.userId, type: 'refresh' }, env.jwtSecret, { expiresIn: '1h' });
    await expect401(api, refresh, 'Token with type "refresh"');
  });

  test('/auth/me with a broken token says logged out and clears the cookie', async ({ api }) => {
    const res = await api.withToken('garbage.token.value').get('/auth/me');
    expect(res.status()).toBe(401);
    const setCookie = res.headers()['set-cookie'] ?? '';
    expect.soft(setCookie, 'cookie should be cleared').toMatch(/accessToken=;|Expires=Thu, 01 Jan 1970/i);
  });

  test('token for a user that does not exist (deleted account) is rejected', async ({ api }) => {
    const token = mintToken({ userId: ghost.userId, phone: ghost.phone, verified: true, gender: 'M' });
    const me = await api.withToken(token).get('/auth/me');
    const view = await api.withToken(token).get(`/profiles/view/${victim.userId}`);
    if (view.status() !== 401 || me.status() !== 401) {
      finding({
        kind: 'security', severity: 'high',
        title: 'A token for a deleted account still works',
        detail: `/auth/me → ${me.status()}, viewing another profile → ${view.status()} (expected 401 for both).`,
      });
    }
    expect.soft(me.status(), '/auth/me').toBe(401);
    expect.soft(view.status(), 'view profile').toBe(401);
  });
});

test.describe('Account state comes from the database, not the token', () => {
  // Kundali is the simplest verified-only API: 403 UNVERIFIED for unverified callers.
  const kundali = (api: any, token: string) => api.withToken(token).get(`/kundali/${victim.userId}`);
  const meVerified = async (api: any, token: string) => (await (await api.withToken(token).get('/auth/me')).json()).user?.verified;

  test('verification changes apply on the next request with the same cookie', async ({ api }) => {
    const me = await createFreshUser({ photos: 0, birthData: true, status: 'pending' });
    const token = mintToken({ userId: me.userId }); // one login, reused throughout

    expect.soft(await meVerified(api, token), 'pending: /auth/me').toBe(false);
    expect.soft((await kundali(api, token)).status(), 'pending: kundali').toBe(403);

    await setVerification(me.userId, 'verified');
    expect.soft(await meVerified(api, token), 'verified: /auth/me').toBe(true);
    expect.soft((await kundali(api, token)).status(), 'verified: kundali').not.toBe(403);

    await setVerification(me.userId, 'pending');
    const after = await kundali(api, token);
    expect.soft(await meVerified(api, token), 'verification removed: /auth/me').toBe(false);
    if (after.status() !== 403) {
      finding({
        kind: 'security', severity: 'high',
        title: 'Removing verification does not take effect for an existing login',
        detail: `After the profile went back to pending, the same cookie still got ${after.status()} from a verified-only API (expected 403).`,
      });
    }
    expect.soft(after.status(), 'verification removed: kundali').toBe(403);
  });

  test('a token claiming verified: true gives a pending user no verified access', async ({ api }) => {
    const me = await createFreshUser({ photos: 0, birthData: true, status: 'pending' });
    const forged = mintToken({ userId: me.userId, verified: true, subscribed: true });
    expect.soft(await meVerified(api, forged), '/auth/me').toBe(false);
    expect.soft((await kundali(api, forged)).status(), 'kundali').toBe(403);
  });
});

test.describe('Phone login', () => {
  test('/auth/otp/login with only a phone number does NOT log you in', async ({ api }) => {
    const res = await api.anon().post('/auth/otp/login', { phone: victim.phone });
    const setCookie = res.headers()['set-cookie'] ?? '';
    const loggedIn = /accessToken=[^;]{20,}/.test(setCookie);
    if (loggedIn || res.status() === 200) {
      finding({
        kind: 'security', severity: 'critical',
        title: 'Anyone can log in as any user with just their phone number',
        detail: `POST /api/auth/otp/login {phone} → ${res.status()}, cookie set: ${loggedIn}`,
      });
    }
    expect(loggedIn).toBe(false);
  });

  test('the old /auth/msg91/verify login is gone (it trusted the phone sent in the request)', async ({ api }) => {
    const res = await api.anon().post('/auth/msg91/verify', { accessToken: 'x'.repeat(40), phone: victim.phone });
    const loggedIn = /accessToken=[^;]{20,}/.test(res.headers()['set-cookie'] ?? '');
    if (res.status() !== 404 || loggedIn) {
      finding({
        kind: 'security', severity: 'high',
        title: 'Old MSG91 login route is still reachable',
        detail: `POST /api/auth/msg91/verify → ${res.status()}, cookie set: ${loggedIn}. It logs in as the phone in the request body.`,
      });
    }
    expect(res.status()).toBe(404);
    expect(loggedIn).toBe(false);
  });

  test('wrong OTP is refused and sets no cookie (uses 1 of 10 verify attempts)', async ({ api }) => {
    const phone = randomTestPhone();
    expect((await api.anon().post('/otp/send', { phone })).status()).toBe(200);
    const res = await api.anon().post('/otp/verify', { phone, otp: '9999' });
    expect(res.status()).toBe(400);
    expect(res.headers()['set-cookie'] ?? '').not.toMatch(/accessToken=[^;]{20,}/);
  });

  test('correct OTP logs in with a safe cookie (uses 1 of 10 verify attempts)', async ({ api }) => {
    const phone = randomTestPhone();
    const send = await api.anon().post('/otp/send', { phone });
    expect(send.status()).toBe(200);
    const res = await api.anon().post('/otp/verify', { phone, otp: env.stageOtp });
    expect(res.status()).toBe(200);
    const cookie = res.headers()['set-cookie'] ?? '';
    expect(cookie).toMatch(/accessToken=/);
    expect.soft(cookie, 'HttpOnly').toMatch(/HttpOnly/i);
    expect.soft(cookie, 'SameSite').toMatch(/SameSite=Lax|SameSite=Strict/i);
    observe('Login cookie flags (local stage)', `${cookie.split(';').slice(1).join(';').trim()}. ` +
      'Secure and Domain=.amgeljodi.com are only added in production (NODE_ENV=production).');
  });

  test('OTP format and missing fields are validated', async ({ api }) => {
    const a = api.anon();
    expect((await a.post('/otp/send', {})).status()).toBe(400);
    expect((await a.post('/otp/send', { phone: '12ab' })).status()).toBe(400);
    expect((await a.post('/otp/verify', { phone: '919000000001' })).status()).toBe(400);
    expect((await a.post('/otp/verify', { phone: '919000000001', otp: 'abcd' })).status()).toBe(400);
    expect((await a.post('/otp/verify', { phone: randomTestPhone(), otp: '1234' })).status()).toBe(400); // no session
  });

  test('logout clears the cookie', async ({ api }) => {
    const res = await api.as('sec.a').post('/auth/logout');
    expect(res.status()).toBe(200);
    expect(res.headers()['set-cookie'] ?? '').toMatch(/accessToken=;|Expires=Thu, 01 Jan 1970/i);
  });

  test('Google login rejects missing and fake tokens', async ({ api }) => {
    expect((await api.anon().post('/auth/google', {})).status()).toBe(400);
    const fake = await api.anon().post('/auth/google', { idToken: 'fake.google.token' });
    expect([401, 500]).toContain(fake.status());
    if (fake.status() === 500) {
      observe('Google login', 'GOOGLE_CLIENT_ID is not configured on the local server, so Google tokens cannot be checked here.');
    }
  });
});
