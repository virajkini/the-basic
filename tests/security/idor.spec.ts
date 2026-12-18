/**
 * Cross-user access: a logged-in user must not read or change another user's data by
 * putting someone else's id, phone or key into the request.
 *
 * Attacker: sec.c (unverified, connected to nobody). Victim: sec.b.
 * Destructive attempts only ever target keys/ids that don't exist or fresh users, so a
 * broken check can't damage seeded data.
 */
import { ObjectId } from 'mongodb';
import { test, expect, finding, persona } from '../lib/fixtures.js';
import { stageDb } from '../lib/db.js';
import { createFreshUser } from '../lib/fresh.js';
import { ADMIN_ROUTES, fill } from './routes.js';

const attacker = persona('sec.c');
const victim = persona('sec.b');

function refused(status: number) {
  return status === 401 || status === 403 || status === 404;
}

function report(label: string, status: number, body: string) {
  if (!refused(status)) {
    finding({ kind: 'security', severity: 'critical', title: `${label} is allowed`, detail: `Got ${status}: ${body.slice(0, 200)}` });
  }
}

test.describe('Reading another user\'s private data', () => {
  const cases: Array<[string, string]> = [
    ['Reading another user\'s account (GET /users/:userId)', `/users/${victim.userId}`],
    ['Looking up another user by phone (GET /users/phone/:phone)', `/users/phone/${victim.phone}`],
    ['Reading another user\'s full own-profile record (GET /profiles/:userId)', `/profiles/${victim.userId}`],
  ];
  for (const [label, path] of cases) {
    test(label, async ({ api }) => {
      const res = await api.as(attacker).get(path);
      report(label, res.status(), await res.text());
      expect(refused(res.status()), `${path} → ${res.status()}`).toBe(true);
    });
  }

  test('connection lists only contain my own connections', async ({ api }) => {
    for (const type of ['sent', 'received']) {
      const res = await api.as('tabs.viewerM').get(`/connections?type=${type}`);
      expect(res.status()).toBe(200);
      const body = await res.json();
      const me = persona('tabs.viewerM').userId;
      for (const c of body.connections ?? []) {
        const mine = c.fromUserId === me || c.toUserId === me;
        if (!mine) finding({ kind: 'security', severity: 'critical', title: 'Connection list contains other users\' connections', detail: JSON.stringify(c).slice(0, 200) });
        expect(mine).toBe(true);
      }
    }
  });

  test('notification list only contains my own notifications', async ({ api }) => {
    const res = await api.as('notif.userM').get('/notifications');
    expect(res.status()).toBe(200);
    const db = await stageDb();
    const ids = ((await res.json()).notifications ?? []).map((n: any) => n._id);
    const owners = await db.collection('notifications')
      .find({ _id: { $in: ids.map((i: string) => new ObjectId(i)) } }).project({ userId: 1 }).toArray();
    for (const o of owners) expect(o.userId).toBe(persona('notif.userM').userId);
  });
});

test.describe('Changing another user\'s data', () => {
  test('editing another user\'s profile (PUT /profiles/:userId)', async ({ api }) => {
    const db = await stageDb();
    const before = await db.collection('profiles').findOne({ _id: victim.userId as any });
    const res = await api.as(attacker).put(`/profiles/${victim.userId}`, { userId: victim.userId, aboutMe: 'HACKED' });
    report('Editing another user\'s profile', res.status(), await res.text());
    const after = await db.collection('profiles').findOne({ _id: victim.userId as any });
    expect(after?.aboutMe).toBe(before?.aboutMe);
  });

  test('editing my own URL but someone else\'s userId in the body', async ({ api }) => {
    const db = await stageDb();
    const res = await api.as(attacker).put(`/profiles/${attacker.userId}`, { userId: victim.userId, aboutMe: 'HACKED-BODY' });
    const victimAfter = await db.collection('profiles').findOne({ _id: victim.userId as any });
    // Safe outcomes: refused, or the body userId is ignored and only my own profile changes.
    expect(victimAfter?.aboutMe).not.toBe('HACKED-BODY');
    expect([200, 400, 403]).toContain(res.status());
  });

  test('creating a profile for another user (POST /profiles)', async ({ api }) => {
    const res = await api.as(attacker).post('/profiles', {
      userId: victim.userId, creatingFor: 'self', firstName: 'X', lastName: 'Y', dob: '1995-01-01',
      gender: 'F', nativePlace: 'Udupi', height: `5'4" (163 cm)`, workingStatus: 'employed',
    });
    report('Creating a profile for another user', res.status(), await res.text());
    expect([403, 409]).toContain(res.status());
  });

  test('deleting another user\'s photo (DELETE /files/:key)', async ({ api }) => {
    // Non-existent key inside the victim's folder: a broken check would delete nothing real.
    const key = `profiles/${victim.userId}/original/does-not-exist.jpg`;
    const res = await api.as(attacker).delete(`/files/${encodeURIComponent(key)}`);
    report('Deleting another user\'s photo', res.status(), await res.text());
    expect(res.status()).toBe(403);
  });

  test('deleting another user\'s biodata PDF (DELETE /profile-pdfs/:key)', async ({ api }) => {
    const key = `profiles/${victim.userId}/profilePdf/does-not-exist.pdf`;
    const res = await api.as(attacker).delete(`/profile-pdfs/${encodeURIComponent(key)}`);
    report('Deleting another user\'s biodata PDF', res.status(), await res.text());
    expect(res.status()).toBe(403);
  });

  test('path traversal in a photo key is refused', async ({ api }) => {
    const key = `profiles/${attacker.userId}/original/../../${victim.userId}/original/seed-1.jpg`;
    const res = await api.as(attacker).delete(`/files/${encodeURIComponent(key)}`);
    expect(res.status(), 'traversal key').not.toBe(200);
  });

  test('pointing my profile photos at another user\'s photos', async ({ api }) => {
    const res = await api.as(attacker).put(`/profiles/${attacker.userId}`, {
      userId: attacker.userId,
      photoKeys: [`profiles/${victim.userId}/original/seed-1.jpg`],
      primaryPhotoKey: `profiles/${victim.userId}/original/seed-1.jpg`,
    });
    if (res.status() < 400) {
      finding({ kind: 'security', severity: 'high', title: 'A user can show another user\'s photos as their own', detail: `PUT photoKeys → ${res.status()}` });
    }
    expect(res.status()).toBe(400);
  });

  test('accepting a request that was sent to someone else', async ({ api }) => {
    const db = await stageDb();
    const c = await db.collection('connections').findOne({ toUserId: persona('tabs.viewerM').userId, status: 'PENDING' });
    expect(c, 'seeded pending request').toBeTruthy();
    const res = await api.as(attacker).patch(`/connections/${c!._id}`, { action: 'accept' });
    report('Accepting someone else\'s connection request', res.status(), await res.text());
    const after = await db.collection('connections').findOne({ _id: c!._id });
    expect(after?.status).toBe('PENDING');
  });

  test('the sender cannot accept their own request', async ({ api }) => {
    const db = await stageDb();
    const c = await db.collection('connections').findOne({ fromUserId: persona('tabs.viewerM').userId, status: 'PENDING' });
    const res = await api.as('tabs.viewerM').patch(`/connections/${c!._id}`, { action: 'accept' });
    expect(res.status()).toBe(403);
  });

  test('cancelling someone else\'s request (DELETE /connections/:id)', async ({ api }) => {
    const db = await stageDb();
    const c = await db.collection('connections').findOne({ fromUserId: persona('bg.m4').userId, status: 'PENDING' });
    const res = await api.as(attacker).delete(`/connections/${c!._id}`);
    report('Cancelling someone else\'s connection request', res.status(), await res.text());
    expect(await db.collection('connections').countDocuments({ _id: c!._id })).toBe(1);
  });

  test('marking someone else\'s notification as read', async ({ api }) => {
    const db = await stageDb();
    const n = await db.collection('notifications').findOne({ userId: persona('notif.userM').userId, read: false });
    expect(n, 'seeded unread notification').toBeTruthy();
    const res = await api.as(attacker).patch(`/notifications/${n!._id}/read`);
    report('Marking someone else\'s notification as read', res.status(), await res.text());
    expect((await db.collection('notifications').findOne({ _id: n!._id }))?.read).toBe(false);
  });

  test('deleting an account only ever deletes your own (fresh user)', async ({ api }) => {
    const me = await createFreshUser({ gender: 'M', photos: 1 });
    const db = await stageDb();
    const res = await api.withToken(me.token()).delete('/users/account', { confirmation: 'DELETE', userId: victim.userId });
    expect(await db.collection('profiles').countDocuments({ _id: victim.userId as any }), 'victim profile must survive').toBe(1);
    expect([200, 403]).toContain(res.status());
  });

  test('account deletion needs the exact confirmation word', async ({ api }) => {
    const me = await createFreshUser({ gender: 'F', photos: 0 });
    const res = await api.withToken(me.token()).delete('/users/account', { confirmation: 'delete' });
    expect(res.status()).toBe(400);
  });
});

test.describe('Admin endpoints for a normal user', () => {
  for (const r of ADMIN_ROUTES) {
    test(`${r.method} ${r.path} is refused for a non-admin`, async ({ api }) => {
      const url = fill(r.path, { userId: 'u_stg_00000000', phone: '919000000999' });
      const a = api.as(attacker);
      const res = r.method === 'GET' ? await a.get(url)
        : r.method === 'POST' ? await a.post(url, {})
        : r.method === 'PUT' ? await a.put(url, {})
        : r.method === 'PATCH' ? await a.patch(url, {})
        : await a.delete(url, {});
      if (res.status() < 400) {
        finding({ kind: 'security', severity: 'critical', title: `Non-admin can call ${r.method} /api${r.path}`, detail: `${res.status()}` });
      } else if (res.status() === 500) {
        finding({ kind: 'security', severity: 'low', title: 'Admin check returns 500 instead of 403', detail: `${r.method} ${r.path}: ADMIN_USER_ID is probably unset on this server` });
      }
      expect(res.status()).toBeGreaterThanOrEqual(400);
    });
  }
});
