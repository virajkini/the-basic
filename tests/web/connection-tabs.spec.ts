/**
 * Connections screen tabs (Incoming / Pending / Unlocked) for a user with one seeded row in each,
 * plus a rejected request that must not show anywhere. Read-only: tabs.viewerM's rows are never
 * accepted/rejected here. Empty states are checked with a fresh user.
 */
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { stageDb } from '../lib/db.js';
import { createFreshUser } from '../lib/fresh.js';
import { fullName } from '../setup/personas.js';
import {
  EMPTY_TITLE, TAB_LABEL, type TabId, closeProfile, connCard, connCardNames, last10, openProfileByName, openTab,
  profileView, waitTabLoaded,
} from './_conn-helpers.js';

const viewer = persona('tabs.viewerM');
const pendingTo = persona('bg.f1');   // his Pending
const incomingFrom = persona('bg.f3'); // his Incoming
const unlocked = persona('bg.f4');     // his Unlocked
const rejected = persona('bg.f5');     // rejected: must not appear

const EXPECTED: Record<TabId, typeof viewer> = { awaiting: pendingTo, interested: incomingFrom, matches: unlocked };

test.describe('Connections tabs (seeded rows)', () => {
  test.beforeEach(async ({ page, loginAs }) => {
    // Seeded rows are read-only for this persona; fail early with a clear message if something else changed them.
    const db = await stageDb();
    const rows = await db.collection('connections').find({ $or: [{ fromUserId: viewer.userId }, { toUserId: viewer.userId }] }).toArray();
    const has = (from: string, to: string, status: string) => rows.some((r) => r.fromUserId === from && r.toUserId === to && r.status === status);
    expect(has(viewer.userId, pendingTo.userId, 'PENDING'), 'seeded Pending row (re-seed stage if missing)').toBe(true);
    expect(has(incomingFrom.userId, viewer.userId, 'PENDING'), 'seeded Incoming row').toBe(true);
    expect(has(viewer.userId, unlocked.userId, 'ACCEPTED'), 'seeded Unlocked row').toBe(true);
    await loginAs(viewer);
  });

  for (const tab of ['interested', 'awaiting', 'matches'] as TabId[]) {
    test(`${TAB_LABEL[tab]} tab lists exactly the right person and the count matches`, async ({ page, api }) => {
      await page.goto(`/connections?tab=${tab}`);
      await waitTabLoaded(page);
      const other = EXPECTED[tab];

      const names = await connCardNames(page).allInnerTexts();
      await expect.soft(connCard(page, other.firstName), `${other.firstName} shows in ${TAB_LABEL[tab]}`).toHaveCount(1);
      expect.soft(names.some((n) => n.startsWith(rejected.firstName)), 'rejected request is not shown').toBe(false);

      // Header count ("1 profile") must match the list, and the list must match the API.
      const apiQuery = tab === 'interested' ? 'type=received&status=PENDING' : tab === 'awaiting' ? 'type=sent&status=PENDING' : 'status=ACCEPTED';
      const apiCount = (await (await api.as(viewer).get(`/connections?${apiQuery}`)).json()).count as number;
      expect.soft(names.length, 'cards on screen = API count').toBe(apiCount);
      const countText = page.getByText(new RegExp(`^${names.length} profiles?$`));
      await expect.soft(countText, 'header count matches the list').toBeVisible();

      // Card footer copy per tab.
      const card = connCard(page, other.firstName);
      if (tab === 'interested') {
        await expect.soft(card.getByRole('button', { name: 'Accept' })).toBeVisible();
        await expect.soft(card.getByRole('button', { name: 'Not Interested' })).toBeVisible();
      } else if (tab === 'awaiting') {
        await expect.soft(card.getByText('Awaiting their response')).toBeVisible();
        await expect.soft(card.getByRole('button', { name: 'Accept' })).toHaveCount(0);
      } else {
        await expect.soft(card.getByText('Contact details unlocked')).toBeVisible();
        // Unlocked shows the full name (last name is only shared after connecting).
        await expect.soft(card.locator('h3')).toContainText(fullName(other));
      }

      // Tapping the row opens that person's profile; back returns to the same tab.
      await card.locator('h3').click();
      const view = profileView(page);
      await expect(view).toBeVisible();
      await expect.soft(view.getByText(new RegExp(`^${other.firstName}\\b.*, \\d{2}`)).first()).toBeVisible();
      if (tab === 'matches') {
        await expect.soft(view.getByText(/You're Connected!|Connected - Contact Details/).first()).toBeVisible();
        await expect.soft(view.getByText(new RegExp(last10(other.phone))).first(), 'phone visible for unlocked contact').toBeVisible();
      } else {
        await expect.soft(view.getByText(new RegExp(last10(other.phone))), 'phone hidden before accept').toHaveCount(0);
      }
      if (tab === 'interested') {
        await expect.soft(view.getByText('This person wants to connect with you')).toBeVisible();
      }
      if (tab === 'awaiting') {
        await expect.soft(view.getByText('Request sent, awaiting response')).toBeVisible();
      }
      await snap(page, `tab-${tab}-profile`);
      await closeProfile(page);
      await expect.soft(page, 'back returns to the same tab').toHaveURL(new RegExp(`/connections\\?tab=${tab}`));
      await expect.soft(connCard(page, other.firstName)).toBeVisible();
    });
  }

  test('switching tabs shows each list in turn; the rejected request never shows', async ({ page }) => {
    await page.goto('/connections');
    await waitTabLoaded(page);
    await expect.soft(page, 'default tab is Incoming').toHaveURL(/\/connections(\?|$)/);
    await expect.soft(connCard(page, incomingFrom.firstName)).toBeVisible();
    for (const tab of ['awaiting', 'matches', 'interested', 'awaiting'] as TabId[]) {
      await openTab(page, tab);
      await expect.soft(connCard(page, EXPECTED[tab].firstName), `${TAB_LABEL[tab]} after switching`).toBeVisible();
      await expect.soft(connCard(page, rejected.firstName)).toHaveCount(0);
      for (const other of Object.entries(EXPECTED).filter(([t]) => t !== tab).map(([, p]) => p)) {
        await expect.soft(connCard(page, other.firstName), `${other.firstName} not in ${TAB_LABEL[tab]}`).toHaveCount(0);
      }
    }
  });

  test('the person who rejected me: what my side shows', async ({ page, api }) => {
    const st = await (await api.as(viewer).get(`/connections/status/${rejected.userId}`)).json();
    observe('Rejected request: sender side status', `GET /connections/status for a rejected request returns status=${st.status}, isSender=${st.isSender}.`);
    // Do not send anything: just look at the profile.
    const view = await openProfileByName(page, rejected.firstName);
    const sendAgain = await view.getByRole('button', { name: 'Send Connection Request' }).isVisible();
    observe(
      'After a rejection the sender sees',
      sendAgain
        ? 'The profile shows "Send Connection Request" again, with no hint that the earlier request was declined. Sending again re-opens the same request (server allows re-send after rejection).'
        : `The profile does not offer a new request. Visible text: ${(await view.innerText()).slice(0, 200)}`,
    );
    await snap(page, 'rejected-profile-sender-side');
  });
});

test('empty states for a user with no connections', async ({ page, loginToken }) => {
  const u = await createFreshUser({ gender: 'M', photos: 0 });
  await loginToken(u.token());
  for (const tab of ['interested', 'awaiting', 'matches'] as TabId[]) {
    await page.goto(`/connections?tab=${tab}`);
    await waitTabLoaded(page);
    await expect.soft(page.getByRole('heading', { name: EMPTY_TITLE[tab] }), `${TAB_LABEL[tab]} empty title`).toBeVisible();
    await expect.soft(connCardNames(page)).toHaveCount(0);
    await expect.soft(page.getByText(/^\d+ profiles?$/).filter({ visible: true }), 'no count shown when empty').toHaveCount(0);
  }
  await snap(page, 'connections-empty');
  const shown = await page.getByRole('heading', { name: EMPTY_TITLE.matches }).isVisible();
  if (!shown) {
    finding({ kind: 'ux', severity: 'low', title: 'Connections empty state missing', detail: 'A user with no connections does not see the empty-state message on the Unlocked tab.', screenshot: await snap(page, 'empty-missing') });
  }
});
