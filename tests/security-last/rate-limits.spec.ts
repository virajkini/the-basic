/**
 * OTP rate limits. Runs LAST (after all web tests). Limits are per phone number (a faked
 * X-Forwarded-For must not reset them); each test uses its own random phone.
 */
import { test, expect, finding, observe } from '../lib/fixtures.js';
import { randomTestPhone } from '../lib/fresh.js';

test.describe.configure({ mode: 'serial' });

test('OTP send is limited per phone (6th request in 15 min is refused)', async ({ api }) => {
  const phone = randomTestPhone();
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) statuses.push((await api.anon().post('/otp/send', { phone })).status());
  observe('OTP send limit', statuses.join(', '));
  expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
  expect(statuses[5]).toBe(429);
});

test('OTP send limit cannot be bypassed by faking X-Forwarded-For', async ({ api }) => {
  const phone = randomTestPhone();
  let accepted = 0;
  for (let i = 0; i < 8; i++) {
    const r = await api.anon().post('/otp/send', { phone }, { 'X-Forwarded-For': `203.0.113.${i + 1}` });
    if (r.status() === 200) accepted++;
  }
  if (accepted > 5) {
    finding({
      kind: 'security', severity: 'high',
      title: 'OTP SMS limit can be bypassed by faking the X-Forwarded-For header',
      detail: `${accepted}/8 OTPs to the same number were accepted with a different fake IP each time. ` +
        'otpRateLimit.ts trusts the first X-Forwarded-For value, which the client controls. In prod this allows unlimited SMS (cost) and SMS-bombing any number. ' +
        'Use the proxy-appended address (app.set("trust proxy", 1) + req.ip) or key the limit on the phone number alone.',
    });
  }
  expect.soft(accepted).toBeLessThanOrEqual(5);
});

test('OTP verify is limited (brute force protection)', async ({ api }) => {
  const phone = randomTestPhone();
  await api.anon().post('/otp/send', { phone });
  let firstLimited = -1;
  for (let i = 0; i < 12; i++) {
    // A different fake X-Forwarded-For on every guess must not reset the count.
    const r = await api.anon().post('/otp/verify', { phone, otp: String(2000 + i) }, { 'X-Forwarded-For': `198.51.100.${i + 1}` });
    if (r.status() === 429) { firstLimited = i + 1; break; }
  }
  observe('OTP verify limit', firstLimited > 0 ? `429 after ${firstLimited} wrong guesses (fake IP each time)` : 'never limited in 12 attempts');
  if (firstLimited < 0) {
    finding({ kind: 'security', severity: 'high', title: 'OTP verify has no working attempt limit', detail: '12 wrong OTPs in a row, each from a different fake X-Forwarded-For, were all checked.' });
  }
  expect(firstLimited).toBeGreaterThan(0);
  expect(firstLimited).toBeLessThanOrEqual(5);

  // The OTP is cancelled: even the right code (stage 1111) no longer logs in.
  const after = await api.anon().post('/otp/verify', { phone, otp: '1111' });
  expect(after.status(), 'correct OTP after the lockout').not.toBe(200);
});
