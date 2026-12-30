/**
 * /api/whatsapp/webhook — Meta's WhatsApp Cloud API webhook, plus the Settings toggle API.
 *
 * The URL is public, so the tests check that only correctly signed events (HMAC-SHA256 of the
 * raw body with the app secret, like Meta signs them) change anything, and that every action
 * only affects the account whose phone sent the message.
 *
 * Replies the server sends back (confirmations) are never delivered on stage: the WhatsApp
 * client only sends to WHATSAPP_STAGE_ALLOWED_NUMBERS. The tests check the DB effects.
 * Users: fresh users only (no seeded persona is touched).
 */
import { createHmac, randomBytes } from 'crypto';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { test, expect, finding } from '../lib/fixtures.js';
import { env } from '../lib/env.js';
import { createFreshUser, type FreshUser } from '../lib/fresh.js';
import {
  createReminderLink, getReminderLink, createPendingRequest, getConnectionStatus,
  getUser, setUserWhatsApp, countNotifications,
} from '../lib/db.js';

const WEBHOOK = `${env.apiUrl}/whatsapp/webhook`;

test.beforeAll(() => {
  test.skip(!env.waAppSecret || !env.waVerifyToken || !env.waPhoneNumberId,
    'WHATSAPP_APP_SECRET / WHATSAPP_VERIFY_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing in server/.env');
});

// ---------------------------------------------------------------------------
// Event builders (shape of Meta's payloads)

function envelope(value: Record<string, unknown>, phoneNumberId = env.waPhoneNumberId) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'test-waba',
      changes: [{
        field: 'messages',
        value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '919731064961', phone_number_id: phoneNumberId }, ...value },
      }],
    }],
  };
}

const msgId = () => `wamid.TEST${randomBytes(8).toString('hex')}`;

const textFrom = (from: string, body: string, phoneNumberId?: string) =>
  envelope({ messages: [{ from, id: msgId(), timestamp: `${Math.floor(Date.now() / 1000)}`, type: 'text', text: { body } }] }, phoneNumberId);

/** A tap on a template quick-reply button (payload set by the reminder job). */
const templateButtonFrom = (from: string, payload: string | undefined, text: string) =>
  envelope({ messages: [{ from, id: msgId(), type: 'button', button: { ...(payload ? { payload } : {}), text } }] });

/** A tap on one of our interactive reply buttons. */
const replyButtonFrom = (from: string, id: string, title = 'Yes') =>
  envelope({ messages: [{ from, id: msgId(), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } }] });

const statusEvent = (wamid: string, status: string, recipient: string, errorCode?: number) =>
  envelope({
    statuses: [{
      id: wamid, status, recipient_id: recipient, timestamp: `${Math.floor(Date.now() / 1000)}`,
      ...(errorCode ? { errors: [{ code: errorCode, title: 'test' }] } : {}),
    }],
  });

function sign(raw: string, secret = env.waAppSecret): string {
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
}

/** Post like Meta: exact bytes, signed. `signature: null` sends none. */
async function post(request: APIRequestContext, event: unknown, opts: { signature?: string | null; raw?: string } = {}): Promise<APIResponse> {
  const raw = opts.raw ?? JSON.stringify(event);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const signature = opts.signature === undefined ? sign(JSON.stringify(event)) : opts.signature;
  if (signature) headers['X-Hub-Signature-256'] = signature;
  return request.post(WEBHOOK, { headers, data: raw, maxRedirects: 0 });
}

async function postOk(request: APIRequestContext, event: unknown): Promise<void> {
  const res = await post(request, event);
  expect(res.status(), 'signed event accepted').toBe(200);
}

const optedOut = async (u: FreshUser) => (await getUser(u.userId))?.whatsapp?.optedOut === true;

/** A recipient (verified, F) with one pending request from a sender (verified, M), and a reminder code for it. */
async function pendingSetup(opts: { recipientStatus?: 'verified' | 'pending'; expired?: boolean } = {}) {
  const sender = await createFreshUser({ gender: 'M', photos: 0, status: 'verified', firstName: 'Rahultest' });
  const recipient = await createFreshUser({ gender: 'F', photos: 0, status: opts.recipientStatus ?? 'verified' });
  await createPendingRequest(sender.userId, recipient.userId);
  const code = await createReminderLink({ recipientUserId: recipient.userId, targetProfileId: sender.userId, expired: opts.expired });
  return { sender, recipient, code };
}

// ---------------------------------------------------------------------------

test.describe('Webhook: subscription check (GET)', () => {
  test("answers Meta's challenge only with the right verify token", async ({ request }) => {
    const ok = await request.get(`${WEBHOOK}?hub.mode=subscribe&hub.verify_token=${env.waVerifyToken}&hub.challenge=1158201444`);
    expect(ok.status()).toBe(200);
    expect(await ok.text()).toBe('1158201444');

    for (const q of [
      'hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123',
      'hub.mode=subscribe&hub.challenge=123',
      `hub.mode=unsubscribe&hub.verify_token=${env.waVerifyToken}&hub.challenge=123`,
      '',
    ]) {
      const res = await request.get(`${WEBHOOK}?${q}`);
      expect(res.status(), q || '(no query)').toBe(403);
      expect(await res.text()).not.toContain('123');
    }
  });
});

test.describe('Webhook: only signed events are accepted (POST)', () => {
  test('unsigned, wrongly signed and tampered events are refused and change nothing', async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    const event = textFrom(user.phone, 'STOP');
    const raw = JSON.stringify(event);

    const attempts: Array<[string, { signature?: string | null; raw?: string }]> = [
      ['no signature', { signature: null }],
      ['signed with another secret', { signature: sign(raw, 'not-the-app-secret') }],
      ['garbage signature', { signature: 'sha256=zzzz' }],
      ['sha1 style header', { signature: `sha1=${createHmac('sha1', env.waAppSecret).update(raw).digest('hex')}` }],
      ['body changed after signing', { signature: sign(raw), raw: raw.replace('STOP', 'STOP ') }],
    ];
    for (const [label, opts] of attempts) {
      const res = await post(request, event, opts);
      if (res.status() !== 401) {
        finding({ kind: 'security', severity: 'high', title: `WhatsApp webhook accepted an event with ${label}`, detail: `status ${res.status()}` });
      }
      expect(res.status(), label).toBe(401);
    }
    expect(await optedOut(user), 'still opted in').toBe(false);
  });

  test('a signed body that is not JSON is a 400', async ({ request }) => {
    const raw = 'not json';
    // text/plain: with application/json Playwright would quote a non-JSON string, changing the bytes.
    const res = await request.post(WEBHOOK, { headers: { 'Content-Type': 'text/plain', 'X-Hub-Signature-256': sign(raw) }, data: raw });
    expect(res.status()).toBe(400);
  });

  test("events for another business's phone number are ignored", async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    await postOk(request, textFrom(user.phone, 'STOP', '999999999999999'));
    expect(await optedOut(user)).toBe(false);
  });

  test('messages from numbers that are not members are ignored', async ({ request }) => {
    await postOk(request, textFrom('919000000999', 'STOP'));
  });
});

test.describe('Webhook: Stop updates / STOP / START', () => {
  test('STOP turns updates off, a repeat is harmless, START turns them back on', async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    await postOk(request, textFrom(user.phone, '  stop. '));
    let u = await getUser(user.userId);
    expect(u?.whatsapp?.optedOut).toBe(true);
    expect(u?.whatsapp?.optOutSource).toBe('whatsapp');
    const firstAt = u?.whatsapp?.optedOutAt;

    await postOk(request, textFrom(user.phone, 'STOP'));
    u = await getUser(user.userId);
    expect(u?.whatsapp?.optedOutAt?.getTime(), 'repeat does not reset the date').toBe(firstAt?.getTime());

    await postOk(request, textFrom(user.phone, 'Start'));
    u = await getUser(user.userId);
    expect(u?.whatsapp?.optedOut).toBe(false);
    expect(u?.whatsapp?.optedOutAt).toBeUndefined();
  });

  test('the "Stop updates" template button turns updates off (with or without a payload)', async ({ request }) => {
    const a = await createFreshUser({ photos: 0, status: 'verified' });
    await postOk(request, templateButtonFrom(a.phone, 'stop', 'Stop updates'));
    expect(await optedOut(a)).toBe(true);

    const b = await createFreshUser({ photos: 0, status: 'verified' });
    await postOk(request, templateButtonFrom(b.phone, undefined, 'Stop updates'));
    expect(await optedOut(b)).toBe(true);
  });

  test('other text does not change the setting', async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    for (const body of ['stop sending me rubbish please', 'hello', 'STOPP']) {
      await postOk(request, textFrom(user.phone, body));
    }
    expect(await optedOut(user)).toBe(false);
  });
});

test.describe('Webhook: Accept / Decline from WhatsApp', () => {
  test('tapping Accept alone changes nothing; confirming accepts and notifies the sender once', async ({ request }) => {
    const { sender, recipient, code } = await pendingSetup();

    await postOk(request, templateButtonFrom(recipient.phone, `accept:${code}`, 'Accept'));
    expect(await getConnectionStatus(sender.userId, recipient.userId), 'waits for the confirm').toBe('PENDING');

    const confirm = replyButtonFrom(recipient.phone, `yes_accept:${code}`, 'Yes, accept');
    await postOk(request, confirm);
    expect(await getConnectionStatus(sender.userId, recipient.userId)).toBe('ACCEPTED');
    expect(await countNotifications(sender.userId, 'REQUEST_ACCEPTED')).toBe(1);

    // Meta retries the same event: no second notification, nothing breaks.
    await postOk(request, confirm);
    expect(await countNotifications(sender.userId, 'REQUEST_ACCEPTED')).toBe(1);
  });

  test('confirming Decline declines and notifies the sender', async ({ request }) => {
    const { sender, recipient, code } = await pendingSetup();
    await postOk(request, templateButtonFrom(recipient.phone, `decline:${code}`, 'Decline'));
    expect(await getConnectionStatus(sender.userId, recipient.userId)).toBe('PENDING');
    await postOk(request, replyButtonFrom(recipient.phone, `yes_decline:${code}`, 'Yes, decline'));
    expect(await getConnectionStatus(sender.userId, recipient.userId)).toBe('REJECTED');
    expect(await countNotifications(sender.userId, 'REQUEST_REJECTED')).toBe(1);
  });

  test('Cancel changes nothing', async ({ request }) => {
    const { sender, recipient } = await pendingSetup();
    await postOk(request, replyButtonFrom(recipient.phone, 'cancel', 'Cancel'));
    expect(await getConnectionStatus(sender.userId, recipient.userId)).toBe('PENDING');
  });

  test("someone else's phone cannot use the code", async ({ request }) => {
    const { sender, recipient, code } = await pendingSetup();
    const other = await createFreshUser({ gender: 'F', photos: 0, status: 'verified' });
    await postOk(request, replyButtonFrom(other.phone, `yes_accept:${code}`));
    await postOk(request, replyButtonFrom(sender.phone, `yes_accept:${code}`));
    const status = await getConnectionStatus(sender.userId, recipient.userId);
    if (status !== 'PENDING') {
      finding({ kind: 'security', severity: 'high', title: "A WhatsApp reply answered someone else's request", detail: `status became ${status}` });
    }
    expect(status).toBe('PENDING');
  });

  test('an expired code, an unknown code, or an unverified recipient changes nothing', async ({ request }) => {
    const expired = await pendingSetup({ expired: true });
    await postOk(request, replyButtonFrom(expired.recipient.phone, `yes_accept:${expired.code}`));
    expect(await getConnectionStatus(expired.sender.userId, expired.recipient.userId), 'expired code').toBe('PENDING');

    const unknown = await pendingSetup();
    await postOk(request, replyButtonFrom(unknown.recipient.phone, 'yes_accept:Tnosuchcode1'));
    await postOk(request, replyButtonFrom(unknown.recipient.phone, 'yes_accept:{"$ne":1}'));
    expect(await getConnectionStatus(unknown.sender.userId, unknown.recipient.userId), 'unknown code').toBe('PENDING');

    const unverified = await pendingSetup({ recipientStatus: 'pending' });
    await postOk(request, replyButtonFrom(unverified.recipient.phone, `yes_accept:${unverified.code}`));
    expect(await getConnectionStatus(unverified.sender.userId, unverified.recipient.userId), 'unverified recipient').toBe('PENDING');
  });

  test('a request already answered in the app is not changed again', async ({ request, api }) => {
    const { sender, recipient, code } = await pendingSetup();
    const res = await api.withToken(recipient.token({ verified: true })).get('/connections?type=received');
    const id = (await res.json()).connections?.find((c: any) => c.fromUserId === sender.userId)?._id;
    expect(id, 'request listed in the app').toBeTruthy();
    const decline = await api.withToken(recipient.token({ verified: true })).patch(`/connections/${id}`, { action: 'reject' });
    expect(decline.status()).toBe(200);

    await postOk(request, replyButtonFrom(recipient.phone, `yes_accept:${code}`));
    expect(await getConnectionStatus(sender.userId, recipient.userId)).toBe('REJECTED');
  });
});

test.describe('Webhook: delivery statuses', () => {
  test('statuses move forward only and are stored on the reminder link', async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    const wamid = msgId();
    const code = await createReminderLink({ recipientUserId: user.userId, wamid, template: 'request_reminder' });

    await postOk(request, statusEvent(wamid, 'delivered', user.phone));
    await postOk(request, statusEvent(wamid, 'read', user.phone));
    await postOk(request, statusEvent(wamid, 'delivered', user.phone)); // late, out of order
    const link = await getReminderLink(code);
    expect(link?.status).toBe('read');
    expect(link?.deliveredAt).toBeTruthy();
    expect(link?.readAt).toBeTruthy();
  });

  test('"not on WhatsApp" marks the user unreachable; a later delivery clears it', async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    const failed = msgId();
    const failedCode = await createReminderLink({ recipientUserId: user.userId, wamid: failed, template: 'request_reminder' });
    await postOk(request, statusEvent(failed, 'failed', user.phone, 131026));
    expect((await getReminderLink(failedCode))?.failedCode).toBe(131026);
    expect((await getUser(user.userId))?.whatsapp?.unreachable).toBe(true);

    const ok = msgId();
    await createReminderLink({ recipientUserId: user.userId, wamid: ok, template: 'request_reminder' });
    await postOk(request, statusEvent(ok, 'delivered', user.phone));
    expect((await getUser(user.userId))?.whatsapp?.unreachable).toBe(false);
  });

  test('other failures and unknown message ids do not mark anyone unreachable', async ({ request }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    const wamid = msgId();
    await createReminderLink({ recipientUserId: user.userId, wamid, template: 'request_reminder' });
    await postOk(request, statusEvent(wamid, 'failed', user.phone, 131047));
    await postOk(request, statusEvent(msgId(), 'failed', user.phone, 131026));
    expect((await getUser(user.userId))?.whatsapp?.unreachable).toBeFalsy();
  });
});

test.describe('Settings API: WhatsApp updates on/off', () => {
  test('default on; turning off and on again is saved on the account', async ({ api }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    const me = api.withToken(user.token());

    let res = await me.get('/users/me/whatsapp');
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ enabled: true, hasPhone: true, unreachable: false });

    res = await me.put('/users/me/whatsapp', { enabled: false });
    expect(res.status()).toBe(200);
    let u = await getUser(user.userId);
    expect(u?.whatsapp?.optedOut).toBe(true);
    expect(u?.whatsapp?.optOutSource).toBe('settings');
    expect((await (await me.get('/users/me/whatsapp')).json()).enabled).toBe(false);

    res = await me.put('/users/me/whatsapp', { enabled: true });
    expect(res.status()).toBe(200);
    u = await getUser(user.userId);
    expect(u?.whatsapp?.optedOut).toBe(false);
  });

  test('bad values are rejected; each user only changes their own setting', async ({ api }) => {
    const a = await createFreshUser({ photos: 0, status: 'verified' });
    const b = await createFreshUser({ photos: 0, status: 'verified' });
    await setUserWhatsApp(b.userId, null);
    for (const body of [{ enabled: 'no' }, { enabled: 0 }, {}, { enabled: false, userId: b.userId }]) {
      const res = await api.withToken(a.token()).put('/users/me/whatsapp', body);
      if ('userId' in body) expect(res.status()).toBe(200);
      else expect(res.status(), JSON.stringify(body)).toBe(400);
    }
    expect((await getUser(b.userId))?.whatsapp, "b's setting untouched").toBeUndefined();
    expect((await getUser(a.userId))?.whatsapp?.optedOut).toBe(true);
  });
});
