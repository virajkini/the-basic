/**
 * Notifications: bell badge, dropdown, notifications page, mark-as-read, tap-through, live (SSE) updates.
 *
 * Persona: notif.userM (Deepak). Seeded: unread REQUEST_RECEIVED from bg.f6 (Keerthi) and unread
 * REQUEST_ACCEPTED from bg.f8 (Madhura). Each test puts those two back to unread and removes anything
 * a previous run added (requests from fresh u_stg_ users).
 */
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { stageDb, setVerification } from '../lib/db.js';
import { createFreshUser } from '../lib/fresh.js';
import { bell, bellCount, connCard, waitTabLoaded } from './_conn-helpers.js';

const me = persona('notif.userM');
const requester = persona('bg.f6'); // Keerthi → REQUEST_RECEIVED
const accepter = persona('bg.f8');  // Madhura → REQUEST_ACCEPTED

async function resetNotifications(): Promise<void> {
  const db = await stageDb();
  const conns = await db.collection('connections').find({ toUserId: me.userId, fromUserId: /^u_stg_/ }).toArray();
  if (conns.length) await db.collection('connections').deleteMany({ _id: { $in: conns.map((c) => c._id) } });
  await db.collection('notifications').deleteMany({
    userId: me.userId,
    $nor: [
      { type: 'REQUEST_RECEIVED', actorUserId: requester.userId },
      { type: 'REQUEST_ACCEPTED', actorUserId: accepter.userId },
    ],
  });
  const r = await db.collection('notifications').updateMany(
    { userId: me.userId, $or: [{ type: 'REQUEST_RECEIVED', actorUserId: requester.userId }, { type: 'REQUEST_ACCEPTED', actorUserId: accepter.userId }] },
    { $set: { read: false } },
  );
  expect(r.matchedCount, 'seeded notifications present (re-seed stage if not)').toBe(2);
}

test.describe('Notifications', () => {
  test.beforeEach(async ({ page, loginAs }) => {
    await resetNotifications();
    await loginAs(me);
  });

  test('bell badge equals the unread count; opening the bell lists names and clears the badge', async ({ page, api }) => {
    const unread = (await (await api.as(me).get('/notifications/unread-count')).json()).count as number;
    expect(unread).toBe(2);
    await page.goto('/dashboard');
    await expect(bell(page).locator('span'), 'badge shows unread count').toHaveText(String(unread));
    await snap(page, 'bell-badge');

    await bell(page).click();
    const panel = page.getByRole('heading', { name: 'Notifications', exact: true }).locator('xpath=ancestor::div[contains(@class,"shadow-xl")][1]');
    await expect.soft(panel.getByText(`${requester.firstName} wants to connect with you.`)).toBeVisible();
    await expect.soft(panel.getByText(`Your request has been accepted by ${accepter.firstName}.`)).toBeVisible();
    await expect.soft(panel.getByRole('link', { name: 'View all notifications' })).toBeVisible();
    await snap(page, 'bell-dropdown');
    // Opening the dropdown marks everything read.
    await expect.soft(bell(page).locator('span'), 'badge clears after opening').toHaveCount(0);
    await expect.poll(async () => (await (await api.as(me).get('/notifications/unread-count')).json()).count).toBe(0);
    observe('Bell dropdown', 'Opening the bell marks every notification as read at once (no per-item read state is kept).');

    // Tap the request notification → Incoming tab with the requester.
    await panel.getByText(`${requester.firstName} wants to connect with you.`).click();
    await expect.soft(page).toHaveURL(/\/connections\?tab=interested/);
    await waitTabLoaded(page);
    await expect.soft(connCard(page, requester.firstName), 'tapping the notification shows the request').toBeVisible();
  });

  test('notifications page: list, names, badge, mark all read, tap-through', async ({ page, api }) => {
    await page.goto('/dashboard');
    await expect(bell(page).locator('span')).toHaveText('2');

    await page.goto('/notifications');
    await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
    const reqItem = page.getByRole('link').filter({ hasText: `${requester.firstName} wants to connect with you` });
    const accItem = page.getByRole('link').filter({ hasText: `accepted by ${accepter.firstName}` });
    await expect(reqItem).toBeVisible();
    await expect(accItem).toBeVisible();
    await expect.soft(reqItem).toContainText('New interest received');
    await expect.soft(accItem).toContainText("It's a match!");
    await snap(page, 'notifications-page');

    // The page marks everything read on open; does the header bell follow?
    await expect.poll(async () => (await (await api.as(me).get('/notifications/unread-count')).json()).count, { message: 'server count after opening page' }).toBe(0);
    const pageSays = await page.getByText(/unread notifications?$|All caught up!/).first().innerText();
    const badge = await bellCount(page);
    observe('Notifications page on open', `Server marks all read on open; page header says "${pageSays}"; bell badge shows ${badge}.`);
    if (badge > 0) {
      finding({
        kind: 'ux', severity: 'low',
        title: 'Bell badge still shows unread count on the notifications page',
        detail: `Opening /notifications marks everything read on the server (unread-count = 0), but the header bell keeps showing ${badge} until the app is reloaded. The page does not tell the bell to refresh.`,
        screenshot: await snap(page, 'notifications-page-stale-badge'),
      });
    }

    const markAll = page.getByRole('button', { name: 'Mark all as read' });
    if (await markAll.isVisible()) {
      await markAll.click();
      await expect.soft(page.getByText('All caught up!')).toBeVisible();
      const after = await bellCount(page);
      observe('Mark all as read (page button)', `Page header switches to "All caught up!"; bell badge shows ${after} immediately after.`);
      if (after > 0) {
        finding({ kind: 'ux', severity: 'low', title: '"Mark all as read" does not clear the bell badge', detail: `After tapping "Mark all as read" the bell still shows ${after}.`, screenshot: await snap(page, 'mark-all-stale-badge') });
      }
    }
    expect.soft(await page.getByRole('button', { name: /^mark as read$/i }).count(), 'per-item mark-as-read control').toBe(0);
    observe('Per-notification read', 'There is no way to mark a single notification read; the page and the bell both mark all read when opened.');

    // Tap-through.
    await reqItem.click();
    await expect.soft(page).toHaveURL(/\/connections\?tab=interested/);
    await waitTabLoaded(page);
    await expect.soft(connCard(page, requester.firstName), 'request notification → Incoming shows the requester').toBeVisible();
    await page.goBack();
    await expect(accItem).toBeVisible();
    await accItem.click();
    await expect.soft(page).toHaveURL(/\/connections\?tab=matches/);
    await waitTabLoaded(page);
    await expect.soft(connCard(page, accepter.firstName), 'accepted notification → Unlocked shows the match').toBeVisible();
    observe('Notification tap target', 'Tapping a notification opens the Connections tab (Incoming / Unlocked), not the person\'s profile.');
  });

  test('live update: a new request arrives while the app is open', async ({ page, api }) => {
    const streamReqs: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/notifications/stream')) streamReqs.push(r.url()); });
    await page.goto('/dashboard');
    await expect(bell(page).locator('span')).toHaveText('2');
    // Give the EventSource a moment to connect before the event is sent.
    await page.waitForTimeout(500);

    // Only verified users can send requests; put the sender back to pending right after so
    // it stays out of other specs' Discover lists.
    const fresh = await createFreshUser({ gender: 'F', photos: 0, status: 'verified' });
    const sentAt = Date.now();
    const res = await api.withToken(fresh.token()).post('/connections', { toUserId: me.userId });
    await setVerification(fresh.userId, 'pending');
    expect(res.status()).toBe(201);
    expect((await (await api.as(me).get('/notifications/unread-count')).json()).count).toBe(3);

    // Bounded wait for the SSE-driven badge update.
    let liveMs = -1;
    const deadline = sentAt + 15_000;
    while (Date.now() < deadline) {
      if ((await bellCount(page)) === 3) { liveMs = Date.now() - sentAt; break; }
      await page.waitForTimeout(250);
    }
    observe('Bell live update (SSE)', liveMs >= 0
      ? `Badge went 2 → 3 without reload ${liveMs} ms after the request was sent. Stream requests: ${streamReqs.length}.`
      : `Badge did not change within 15 s (stream requests seen: ${streamReqs.length}).`);
    if (liveMs < 0) {
      finding({
        kind: 'ux', severity: 'medium',
        title: 'New notifications do not appear until the app is reloaded',
        detail: `A connection request was sent to the user while the app was open; the server's unread count went to 3 but the bell badge stayed at 2 for 15 s. Live updates rely on /api/notifications/stream (SSE)${streamReqs.length ? '' : ', which the page never opened'}.`,
        screenshot: await snap(page, 'bell-not-live'),
      });
      await page.reload();
      await expect.soft(bell(page).locator('span'), 'correct after reload').toHaveText('3');
    }

    // The new request also shows in the bell dropdown with the sender's name.
    await bell(page).click();
    await expect.soft(page.getByText(`${fresh.firstName} wants to connect with you.`).first()).toBeVisible();
    await snap(page, 'bell-after-live-request');
  });
});
