/**
 * GET /api/links/:code — reminder link codes (`r` in WhatsApp reminder URLs).
 * A code only resolves for the user it was made for; for anyone else it must look exactly
 * like an unknown code, and the answer must never carry more than the target profile ID.
 */
import { test, expect, finding, persona } from '../lib/fixtures.js';
import { createReminderLink, getReminderLink } from '../lib/db.js';

const owner = persona('sec.a');
const other = persona('sec.c');
const target = persona('sec.b');

test.describe('Reminder link codes', () => {
  test('without a login cookie the lookup is refused', async ({ api }) => {
    const code = await createReminderLink({ recipientUserId: owner.userId, targetProfileId: target.userId });
    const res = await api.anon().get(`/links/${code}`);
    expect(res.status()).toBe(401);
    expect((await getReminderLink(code))?.clickedAt, 'no click recorded for a refused lookup').toBeFalsy();
  });

  test('the owner gets only the target profile ID, and the click is recorded', async ({ api }) => {
    const code = await createReminderLink({ recipientUserId: owner.userId, targetProfileId: target.userId });
    const res = await api.as(owner).get(`/links/${code}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ targetProfileId: target.userId });
    expect((await getReminderLink(code))?.clickedAt).toBeTruthy();
  });

  test("another user's code looks exactly like an unknown code", async ({ api }) => {
    const code = await createReminderLink({ recipientUserId: owner.userId, targetProfileId: target.userId });
    const theirs = await api.as(other).get(`/links/${code}`);
    const unknown = await api.as(other).get('/links/Tdoesnotexist');
    expect(theirs.status()).toBe(404);
    expect(unknown.status()).toBe(404);
    const [a, b] = [await theirs.text(), await unknown.text()];
    if (a !== b || a.includes(target.userId) || a.includes(owner.userId)) {
      finding({ kind: 'security', severity: 'high', title: "Reminder link lookup reveals another user's code", detail: `theirs=${a} unknown=${b}` });
    }
    expect(a).toBe(b);
    expect((await getReminderLink(code))?.clickedAt, "someone else's lookup is not a click").toBeFalsy();
  });

  test("an expired code is 410 for its owner, and still 404 for anyone else", async ({ api }) => {
    const code = await createReminderLink({ recipientUserId: owner.userId, targetProfileId: target.userId, expired: true });
    expect((await api.as(owner).get(`/links/${code}`)).status()).toBe(410);
    expect((await api.as(other).get(`/links/${code}`)).status()).toBe(404);
  });

  test('malformed codes are rejected without a server error', async ({ api }) => {
    for (const bad of ['a', '%7B%22%24ne%22%3A1%7D', 'x'.repeat(200), '..%2Fusers']) {
      const res = await api.as(owner).get(`/links/${bad}`);
      expect(res.status(), `code ${bad}`).toBe(404);
    }
  });
});
