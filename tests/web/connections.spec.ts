/**
 * Connection request lifecycle in the UI, checked from both sides:
 * send → Pending / Incoming / bell → accept → Unlocked + contact details; reject; withdraw;
 * daily limit; duplicate prevention.
 *
 * Personas (owned by this file only): conn.sender, conn.receiver, conn.rejecter, conn.canceller,
 * conn.cancelTarget, conn.quotaLimited. Every test resets its own rows at the start.
 */
import { test, expect, finding, observe, snap, persona, tokenFor } from '../lib/fixtures.js';
import { clearConnectionsFor, setQuota, stageDb } from '../lib/db.js';
import { fullName } from '../setup/personas.js';
import {
  bell, bellCount, closeProfile, connCard, last10, navTo, openProfileByName, openTab, profileView,
  secondUser, waitTabLoaded,
} from './_conn-helpers.js';

const sender = persona('conn.sender');        // Aditya Kamath
const receiver = persona('conn.receiver');    // Kavya Pai
const rejecter = persona('conn.rejecter');    // Sneha Kamath
const canceller = persona('conn.canceller');  // Rohan Shenoy
const cancelTarget = persona('conn.cancelTarget'); // Pooja Shenoy
const quotaLimited = persona('conn.quotaLimited'); // Pranav Pai (2 of 2 used today)
const quotaTarget = persona('bg.f9');         // Nisha (read-only background profile)

const today = () => new Date().toISOString().split('T')[0];

async function connectionsBetween(a: string, b: string) {
  const db = await stageDb();
  return db.collection('connections').find({ $or: [{ fromUserId: a, toUserId: b }, { fromUserId: b, toUserId: a }] }).toArray();
}

/** Sends a request from the open profile view through the confirm popup; returns the remaining-today number shown. */
async function sendFromProfile(page: import('@playwright/test').Page): Promise<string> {
  const view = profileView(page);
  await view.getByRole('button', { name: 'Send Connection Request' }).click();
  const dialog = page.getByRole('heading', { name: 'Send Connection Request?' });
  await expect(dialog, 'confirm popup opens').toBeVisible();
  const remaining = (await page.getByText('Remaining requests for today').locator('xpath=following-sibling::span').innerText()).trim();
  await page.getByRole('button', { name: 'Send Request', exact: true }).click();
  return remaining;
}

test.describe('Connection requests', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(150_000); // two users, several screens each
  });

  test('send → pending → incoming → accept → unlocked, on both sides', async ({ page, loginAs, api, browser }, testInfo) => {
    await clearConnectionsFor([sender.userId, receiver.userId]);
    await loginAs(sender);

    // Sender visits the Pending tab first (empty), as a user would, so we can see whether it refreshes later.
    await page.goto('/connections?tab=awaiting');
    await waitTabLoaded(page);
    await expect(page.getByRole('heading', { name: 'No pending requests' })).toBeVisible();

    // Open the receiver's profile from Discover.
    await navTo(page, 'Discover');
    let view = await openProfileByName(page, receiver.firstName);
    await expect.soft(view.getByText(new RegExp(last10(receiver.phone))), 'no phone before connecting').toHaveCount(0);
    await expect.soft(view.getByText(fullName(receiver)), 'no last name before connecting').toHaveCount(0);
    await expect(view.getByRole('button', { name: 'Send Connection Request' })).toBeVisible();

    const quotaBefore = (await (await api.as(sender).get('/connections/quota')).json()).quota;
    const shownRemaining = await sendFromProfile(page);
    expect.soft(shownRemaining, 'popup shows the real remaining count').toBe(String(quotaBefore.dailyRemaining));

    // Button state changes immediately: success animation, then the "awaiting" state.
    const t0 = Date.now();
    await expect(view.getByText('Request Sent!').or(view.getByText('Request sent, awaiting response')).first()).toBeVisible({ timeout: 5_000 });
    observe('Send request: button feedback', `Success state shown ${Date.now() - t0} ms after tapping "Send Request".`);
    await expect.soft(view.getByText('Request sent, awaiting response')).toBeVisible({ timeout: 5_000 });
    await expect.soft(view.getByRole('button', { name: 'Send Connection Request' }), 'no second send button').toHaveCount(0);
    await snap(page, 'sender-request-sent');

    // Quota went down by one; duplicate request is refused and creates nothing.
    const quotaAfter = (await (await api.as(sender).get('/connections/quota')).json()).quota;
    expect.soft(quotaAfter.dailyRemaining, 'quota decreases by 1').toBe(quotaBefore.dailyRemaining - 1);
    observe('Quota in the UI', 'The remaining daily count is only shown inside the send-confirmation popup; it is not visible anywhere else on the profile or Connections screens.');
    const dup = await api.as(sender).post('/connections', { toUserId: receiver.userId });
    expect.soft(dup.status(), 'duplicate request refused').toBe(409);
    expect.soft((await connectionsBetween(sender.userId, receiver.userId)).length, 'exactly one connection row').toBe(1);

    // Re-opening the profile keeps the pending state (no way to send twice).
    await closeProfile(page);
    view = await openProfileByName(page, receiver.firstName);
    await expect.soft(view.getByText('Request sent, awaiting response'), 'pending state after re-opening').toBeVisible();
    await closeProfile(page);

    // Sender's Pending tab: does it update without a reload?
    await navTo(page, 'Connections');
    await waitTabLoaded(page);
    const keptTab = /tab=awaiting/.test(page.url());
    observe('Connections nav remembers the tab', keptTab
      ? 'Coming back to Connections re-opens the Pending tab the user was on.'
      : `Coming back to Connections opens ${page.url().replace(/^.*\/connections/, '/connections')} (Incoming), not the Pending tab the user was on.`);
    if (!keptTab) await openTab(page, 'awaiting');
    const pendingLive = await connCard(page, receiver.firstName).waitFor({ timeout: 4_000 }).then(() => true, () => false);
    if (!pendingLive) {
      finding({
        kind: 'ux', severity: 'medium',
        title: 'Pending tab does not show a request that was just sent',
        detail: `After sending a request to ${receiver.firstName} from Discover and coming back to Connections → Pending (visited earlier in the session), the list is still empty. The tab caches its first load (ConnectionsTab fetch guard) and only refreshes after a full reload or switching tabs.`,
        screenshot: await snap(page, 'pending-stale'),
      });
      await page.reload();
      await waitTabLoaded(page);
    }
    observe('Sender Pending tab after sending', pendingLive ? 'Updated without reload.' : 'Needed a reload (or tab switch) to show the new request.');
    await expect(connCard(page, receiver.firstName), 'request shows under Pending').toBeVisible();
    await expect.soft(connCard(page, receiver.firstName).getByText('Awaiting their response')).toBeVisible();

    // Receiver: bell badge + Incoming.
    const B = await secondUser(browser, testInfo, tokenFor(receiver));
    try {
      const rp = B.page;
      await rp.goto('/dashboard');
      const unread = (await (await api.as(receiver).get('/notifications/unread-count')).json()).count as number;
      expect.soft(unread, 'receiver has an unread notification').toBeGreaterThanOrEqual(1);
      await expect.soft(bell(rp).locator('span'), 'bell badge shows unread count').toHaveText(String(Math.min(unread, 9) === unread ? unread : '9+'));
      await snap(rp, 'receiver-bell');

      await rp.goto('/connections?tab=interested');
      await waitTabLoaded(rp);
      const inCard = connCard(rp, sender.firstName);
      await expect(inCard, 'request shows under Incoming').toBeVisible();
      await expect.soft(inCard.locator('h3'), 'no last name before accepting').not.toContainText(sender.lastName);

      // Receiver opens the sender's profile from Incoming: offers Accept/Decline, never "Send".
      await inCard.locator('h3').click();
      const rv = profileView(rp);
      await expect.soft(rv.getByText('This person wants to connect with you')).toBeVisible();
      await expect.soft(rv.getByRole('button', { name: 'Send Connection Request' })).toHaveCount(0);
      await closeProfile(rp);

      // Accept from the Incoming card.
      await inCard.getByRole('button', { name: 'Accept' }).click();
      await expect(connCard(rp, sender.firstName), 'card leaves Incoming after accept').toHaveCount(0);
      await expect.poll(async () => (await connectionsBetween(sender.userId, receiver.userId))[0]?.status).toBe('ACCEPTED');

      await openTab(rp, 'matches');
      const rMatch = connCard(rp, sender.firstName);
      await expect(rMatch, 'receiver sees sender under Unlocked').toBeVisible();
      await expect.soft(rMatch.locator('h3')).toContainText(fullName(sender));
      await rMatch.locator('h3').click();
      const rPhoneLive = await profileView(rp).getByText(new RegExp(last10(sender.phone))).first().waitFor({ timeout: 5_000 }).then(() => true, () => false);
      observe('Receiver sees phone right after accepting', rPhoneLive ? 'Immediately, without reload.' : 'Only after a full page reload.');
      if (!rPhoneLive) {
        finding({
          kind: 'ux', severity: 'high',
          title: 'After accepting, the new match\'s phone is hidden until the app is reloaded (receiver side)',
          detail: `${receiver.firstName} opened ${sender.firstName}'s profile from Incoming, accepted, then opened him from Unlocked: still the "not connected" view with no phone/last name, because the profile is cached in memory (useProfileData profileCache). A reload fixes it.`,
          screenshot: await snap(rp, 'receiver-unlocked-profile-stale'),
        });
        expect.soft(rPhoneLive, 'receiver sees phone right after accepting (no reload)').toBe(true);
        await closeProfile(rp);
        await rp.reload();
        await waitTabLoaded(rp);
        await connCard(rp, sender.firstName).locator('h3').click();
      }
      await expect.soft(profileView(rp).getByText(new RegExp(last10(sender.phone))).first(), 'receiver sees sender phone').toBeVisible();
      await expect.soft(profileView(rp).getByText(fullName(sender)).first(), 'receiver sees sender last name').toBeVisible();
      await snap(rp, 'receiver-unlocked-profile');
      await closeProfile(rp);
    } finally {
      await B.ctx.close();
    }

    // Sender, still on Pending without reloading.
    const stillPending = await connCard(page, receiver.firstName).isVisible();
    observe('Sender Pending tab after the other side accepts', stillPending
      ? 'Still lists the accepted person as pending until the user switches tab or reloads (no live update).'
      : 'Removed live.');
    const senderBadge = await bellCount(page);
    observe('Sender bell after the other side accepts', `Badge shows ${senderBadge} without reload (REQUEST_ACCEPTED notification is delivered over SSE).`);

    // Switch to Unlocked without a full reload.
    await openTab(page, 'matches');
    const sMatch = connCard(page, receiver.firstName);
    const unlockedLive = await sMatch.waitFor({ timeout: 5_000 }).then(() => true, () => false);
    observe('Sender Unlocked tab after accept', unlockedLive ? 'Shows the match after switching tab (no reload needed).' : 'Empty until a full reload.');
    if (!unlockedLive) {
      finding({ kind: 'ux', severity: 'medium', title: 'Unlocked tab does not show a new match without reloading', detail: 'After the other person accepted, switching to Unlocked did not show them until the page was reloaded.', screenshot: await snap(page, 'unlocked-stale') });
      await page.reload();
      await waitTabLoaded(page);
    }
    await expect(sMatch).toBeVisible();
    await expect.soft(sMatch.locator('h3'), 'sender sees receiver full name in Unlocked').toContainText(fullName(receiver));

    // Open the match: phone + last name. The profile was opened earlier in this session (cached as "not connected").
    await sMatch.locator('h3').click();
    view = profileView(page);
    const phoneLive = await view.getByText(new RegExp(last10(receiver.phone))).first().waitFor({ timeout: 5_000 }).then(() => true, () => false);
    if (!phoneLive) {
      finding({
        kind: 'ux', severity: 'high',
        title: 'Contact details stay hidden after the request is accepted until the app is reloaded',
        detail: `${sender.firstName} had opened ${receiver.firstName}'s profile before she accepted. After acceptance, opening her from Unlocked still shows the "not connected" view (no phone, no "You're Connected!") because profile details are cached in memory for the session (useProfileData profileCache). A reload fixes it.`,
        screenshot: await snap(page, 'sender-unlocked-profile-stale'),
      });
      await closeProfile(page);
      await page.reload();
      await waitTabLoaded(page);
      await connCard(page, receiver.firstName).locator('h3').click();
      view = profileView(page);
    }
    observe('Sender sees phone after accept', phoneLive ? 'Immediately, without reload.' : 'Only after a full page reload.');
    expect.soft(phoneLive, 'sender sees phone right after the accept (no reload)').toBe(true);
    await expect.soft(view.getByText(new RegExp(last10(receiver.phone))).first(), 'sender sees receiver phone').toBeVisible();
    await expect.soft(view.getByText(/You're Connected!|Connected - Contact Details/).first()).toBeVisible();
    await expect.soft(view.getByText(fullName(receiver)).first(), 'sender sees receiver last name').toBeVisible();
    await snap(page, 'sender-unlocked-profile');
  });

  test('receiver declines: gone from Incoming; what the sender sees', async ({ page, loginAs, api, browser }, testInfo) => {
    await clearConnectionsFor([sender.userId, rejecter.userId]);
    const res = await api.as(sender).post('/connections', { toUserId: rejecter.userId });
    expect(res.status()).toBe(201);

    await loginAs(rejecter);
    await page.goto('/connections?tab=interested');
    await waitTabLoaded(page);
    const card = connCard(page, sender.firstName);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Not Interested' }).click();
    await expect(card, 'declined request leaves Incoming').toHaveCount(0);
    await expect.poll(async () => (await connectionsBetween(sender.userId, rejecter.userId))[0]?.status).toBe('REJECTED');
    await page.reload();
    await waitTabLoaded(page);
    await expect.soft(connCard(page, sender.firstName), 'still gone after reload').toHaveCount(0);
    for (const tab of ['awaiting', 'matches'] as const) {
      await openTab(page, tab);
      await expect.soft(connCard(page, sender.firstName), `declined request not in ${tab}`).toHaveCount(0);
    }

    // Sender side.
    const A = await secondUser(browser, testInfo, tokenFor(sender));
    try {
      const sp = A.page;
      await sp.goto('/connections?tab=awaiting');
      await waitTabLoaded(sp);
      await expect.soft(connCard(sp, rejecter.firstName), 'declined request leaves sender Pending').toHaveCount(0);
      const notifs = (await (await api.as(sender).get('/notifications')).json()).notifications as any[];
      const rejNote = notifs.find((n) => n.type === 'REQUEST_REJECTED' && n.actorUserId === rejecter.userId);
      const v = await openProfileByName(sp, rejecter.firstName);
      const canResend = await v.getByRole('button', { name: 'Send Connection Request' }).isVisible();
      observe('After being declined, the sender', [
        rejNote ? `gets a notification "Request not accepted by ${rejNote.actorName}"` : 'gets no notification',
        'the request disappears from Pending',
        canResend ? 'and the profile shows "Send Connection Request" again (can re-send; server re-opens the same request)' : 'and cannot send again',
      ].join(', ') + '.');
      await snap(sp, 'sender-after-decline');
    } finally {
      await A.ctx.close();
    }
  });

  test('withdrawing a sent request (Pending)', async ({ page, loginAs, api, browser }, testInfo) => {
    await clearConnectionsFor([canceller.userId, cancelTarget.userId]);
    await loginAs(canceller);
    const view = await openProfileByName(page, cancelTarget.firstName);
    await sendFromProfile(page);
    await expect(view.getByText('Request sent, awaiting response')).toBeVisible({ timeout: 6_000 });

    // Is there any way to withdraw it in the app?
    const withdrawInProfile = view.getByRole('button', { name: /cancel|withdraw|undo/i });
    const inProfile = await withdrawInProfile.count();
    await closeProfile(page);
    await page.goto('/connections?tab=awaiting');
    await waitTabLoaded(page);
    const card = connCard(page, cancelTarget.firstName);
    await expect(card).toBeVisible();
    const withdrawInCard = card.getByRole('button', { name: /cancel|withdraw|undo/i });
    const inCard = await withdrawInCard.count();

    const conn = (await connectionsBetween(canceller.userId, cancelTarget.userId))[0];
    if (inCard + inProfile === 0) {
      finding({
        kind: 'ux', severity: 'medium',
        title: 'A sent request cannot be withdrawn in the app',
        detail: 'Neither the Pending card nor the profile view has a cancel/withdraw action, although the API supports it (DELETE /api/connections/:id). A request sent by mistake also uses up one of the 2 daily requests.',
        screenshot: await snap(page, 'pending-no-withdraw'),
      });
      const del = await api.as(canceller).delete(`/connections/${conn._id.toString()}`);
      expect(del.status(), 'withdraw through the API').toBe(200);
      await page.reload();
      await waitTabLoaded(page);
    } else {
      await (inCard ? withdrawInCard : withdrawInProfile).first().click();
    }
    await expect.soft(connCard(page, cancelTarget.firstName), 'withdrawn request leaves sender Pending').toHaveCount(0);
    expect.soft((await connectionsBetween(canceller.userId, cancelTarget.userId)).length, 'row removed').toBe(0);

    // Target's Incoming.
    const B = await secondUser(browser, testInfo, tokenFor(cancelTarget));
    try {
      await B.page.goto('/connections?tab=interested');
      await waitTabLoaded(B.page);
      await expect.soft(connCard(B.page, canceller.firstName), 'withdrawn request leaves target Incoming').toHaveCount(0);
      const notes = (await (await api.as(cancelTarget).get('/notifications')).json()).notifications as any[];
      const stale = notes.find((n) => n.type === 'REQUEST_RECEIVED' && n.actorUserId === canceller.userId);
      const unread = (await (await api.as(cancelTarget).get('/notifications/unread-count')).json()).count;
      if (stale) {
        finding({
          kind: 'ux', severity: 'low',
          title: 'Withdrawn request still shows as a notification',
          detail: `After ${canceller.firstName} withdrew the request, ${cancelTarget.firstName} still has "${canceller.firstName} wants to connect with you" (unread count ${unread}); tapping it leads to an empty Incoming tab.`,
        });
      }
    } finally {
      await B.ctx.close();
    }
  });

  test('daily limit reached: clear message, nothing created', async ({ page, loginAs, api }) => {
    const db = await stageDb();
    await db.collection('connections').deleteMany({ $or: [{ fromUserId: quotaLimited.userId }, { toUserId: quotaLimited.userId }] });
    await db.collection('notifications').deleteMany({ $or: [{ userId: quotaLimited.userId }, { actorUserId: quotaLimited.userId }] });
    await setQuota(quotaLimited.userId, { dailyCount: 2, dailyResetDate: today(), dailyLimit: 2, totalUsed: 2, totalAvailable: 100 });

    await loginAs(quotaLimited);
    const view = await openProfileByName(page, quotaTarget.firstName);
    await view.getByRole('button', { name: 'Send Connection Request' }).click();
    await expect(page.getByRole('heading', { name: 'Send Connection Request?' })).toBeVisible();
    const remaining = (await page.getByText('Remaining requests for today').locator('xpath=following-sibling::span').innerText()).trim();
    expect.soft(remaining, 'shows 0 remaining').toBe('0');
    await expect.soft(page.getByText('Come back tomorrow!')).toBeVisible();
    await expect.soft(page.getByText(/You can send only 2 requests per day/)).toBeVisible();
    const sendBtn = page.getByRole('button', { name: 'Send Request', exact: true });
    await expect.soft(sendBtn, 'Send is disabled at the limit').toBeDisabled();
    await snap(page, 'daily-limit-popup');
    if (await sendBtn.isEnabled()) {
      await sendBtn.click();
      await expect.soft(view.getByText(/daily connection request limit/)).toBeVisible();
    } else {
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    observe('Daily limit UX', 'The limit is only discovered after tapping "Send Connection Request": the popup shows 0 remaining, "Come back tomorrow!" and a disabled Send button. The profile itself gives no hint beforehand.');

    // Server also refuses, and nothing is written.
    const res = await api.as(quotaLimited).post('/connections', { toUserId: quotaTarget.userId });
    expect.soft(res.status(), 'API refuses at the limit').toBe(429);
    const created = await connectionsBetween(quotaLimited.userId, quotaTarget.userId);
    if (created.length) {
      finding({ kind: 'bug', severity: 'high', title: 'Daily request limit can be exceeded', detail: `A connection was created while the user had used 2 of 2 requests today (status ${res.status()}).` });
    }
    expect(created.length, 'no connection created').toBe(0);
  });
});
