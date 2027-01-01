/**
 * The nightly request-reminders job (server/lambda/request-reminders) and its off switch.
 *
 * The job's run() is called directly against the stage database with a fake WhatsApp sender, so
 * nothing is sent to anyone. Every run is scoped to this file's own users (scopeUserIds), so the
 * seeded personas' requests are never reminded or expired. Users are created straight in the DB
 * (no photos, no S3) and removed afterwards.
 *
 * Also covered: re-sending a request after it expired, the admin switch (API), and
 * SKIP JOB / RESUME JOB on WhatsApp from the admin number.
 */
import { createHmac, randomBytes } from 'crypto';
import path from 'path';
import { pathToFileURL } from 'url';
import type { Db, ObjectId } from 'mongodb';
import { test, expect, mintToken } from '../lib/fixtures.js';
import { env, REPO_ROOT } from '../lib/env.js';
import { stageDb } from '../lib/db.js';

const DAY = 24 * 60 * 60 * 1000;
const JOB_ID = 'request_reminders';
const LAMBDA = pathToFileURL(path.join(REPO_ROOT, 'server', 'lambda', 'request-reminders', 'index.js')).href;

type Run = (options: Record<string, unknown>) => Promise<any>;
let runJob: Run;
let db: Db;
const createdUserIds: string[] = [];
let savedControl: Record<string, any> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ run: runJob } = (await import(LAMBDA)) as { run: Run });
  db = await stageDb();
  savedControl = await db.collection('job_controls').findOne({ _id: JOB_ID as any });
  await db.collection('job_controls').deleteOne({ _id: JOB_ID as any });
});

test.afterAll(async () => {
  if (!db) return;
  const ids = createdUserIds;
  await db.collection('connections').deleteMany({ $or: [{ fromUserId: { $in: ids } }, { toUserId: { $in: ids } }] });
  await db.collection('reminder_links').deleteMany({ recipientUserId: { $in: ids } });
  await db.collection('notifications').deleteMany({ userId: { $in: ids } });
  await db.collection('connection_quotas').deleteMany({ _id: { $in: ids as any[] } });
  await db.collection('profiles').deleteMany({ _id: { $in: ids as any[] } });
  await db.collection('users').deleteMany({ _id: { $in: ids as any[] } });
  await db.collection('job_controls').deleteOne({ _id: JOB_ID as any });
  if (savedControl) await db.collection('job_controls').insertOne(savedControl);
});

// ---------------------------------------------------------------------------
// Users and requests straight in the stage DB

interface Person { userId: string; phone: string }

async function person(opts: {
  gender: 'M' | 'F';
  creatingFor?: 'self' | 'daughter' | 'son' | 'other';
  firstName?: string;
  dob?: string;
  workLocation?: string;
  nativePlace?: string;
  verified?: boolean;
  phone?: string | null;
  whatsapp?: Record<string, unknown>;
  credits?: { totalUsed: number };
}): Promise<Person> {
  const userId = `u_stg_${randomBytes(4).toString('hex')}`;
  const phone = opts.phone === null ? '' : opts.phone ?? `91900${1_000_000 + Math.floor(Math.random() * 8_999_999)}`;
  const now = new Date();
  createdUserIds.push(userId);
  await db.collection('users').insertOne({
    _id: userId as any,
    ...(phone ? { phone } : {}),
    authProvider: 'phone',
    createdAt: now,
    ...(opts.whatsapp ? { whatsapp: opts.whatsapp } : {}),
    createdByTests: true,
  });
  const verified = opts.verified ?? true;
  await db.collection('profiles').insertOne({
    _id: userId as any,
    creatingFor: opts.creatingFor ?? 'self',
    firstName: opts.firstName ?? (opts.gender === 'M' ? 'Rahultest' : 'Priyatest'),
    lastName: 'Reminder',
    dob: opts.dob ?? '1996-03-15',
    gender: opts.gender,
    nativePlace: opts.nativePlace ?? 'Udupi',
    ...(opts.workLocation ? { workLocation: opts.workLocation } : {}),
    height: `5'6" (168 cm)`,
    workingStatus: 'employed',
    verified,
    verificationStatus: verified ? 'verified' : 'pending',
    subscribed: false,
    createdAt: now,
    updatedAt: now,
    createdByTests: true,
  });
  if (opts.credits) {
    await db.collection('connection_quotas').insertOne({
      _id: userId as any,
      dailyCount: 0,
      dailyResetDate: now.toISOString().split('T')[0],
      dailyLimit: 2,
      totalAvailable: 100,
      totalUsed: opts.credits.totalUsed,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { userId, phone };
}

/** A pending request from → to, sent `ageDays` days (and one hour) before `at`. */
async function request(from: Person, to: Person, ageDays: number, extra: Record<string, unknown> = {}, at = new Date()) {
  const createdAt = new Date(at.getTime() - ageDays * DAY - 60 * 60 * 1000);
  const res = await db.collection('connections').insertOne({
    fromUserId: from.userId,
    toUserId: to.userId,
    status: 'PENDING',
    createdAt,
    updatedAt: createdAt,
    ...extra,
    createdByTests: true,
  });
  return res.insertedId;
}

const connection = (id: ObjectId) => db.collection('connections').findOne({ _id: id });

// ---------------------------------------------------------------------------
// Running the job with a fake sender

interface Sent { to: string; template: string; components: any[] }

function fakeSender(result: (call: Sent) => any = () => ({ ok: true, wamid: `wamid.TEST${randomBytes(8).toString('hex')}` })) {
  const calls: Sent[] = [];
  return {
    calls,
    send: async (to: string, template: string, components: any[]) => {
      const call = { to, template, components };
      calls.push(call);
      return result(call);
    },
  };
}

async function job(people: Person[], options: Record<string, unknown> = {}) {
  const sender = (options.sender as ReturnType<typeof fakeSender>) ?? fakeSender();
  const { sender: _ignored, ...rest } = options;
  const summary = await runJob({ db, send: sender.send, scopeUserIds: people.map((p) => p.userId), ...rest });
  return { summary, calls: sender.calls };
}

const bodyParams = (call: Sent) => call.components.find((c) => c.type === 'body').parameters.map((p: any) => p.text);
const button = (call: Sent, index: number) => call.components.find((c) => c.type === 'button' && c.index === String(index));
const linkCodeOf = (call: Sent) => {
  const url = call.components.find((c) => c.type === 'button' && c.sub_type === 'url');
  return url.parameters[0].text as string;
};

function formatDate(date: Date) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date);
}

// ---------------------------------------------------------------------------

test.describe('Reminder job: who gets which message', () => {
  test('day 2, one request: request_reminder_single with Accept / Decline / View profile', async () => {
    const sender = await person({ gender: 'M', firstName: 'Rahul', dob: '1997-01-10', workLocation: 'Mangaluru' });
    const recipient = await person({ gender: 'F', creatingFor: 'daughter' });
    const id = await request(sender, recipient, 2);

    const { summary, calls } = await job([sender, recipient]);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.to).toBe(recipient.phone);
    expect(call.template).toBe('request_reminder_single');
    const params = bodyParams(call);
    expect(params[0]).toBe("daughter's");
    expect(params[1]).toBe('Rahul');
    expect(Number(params[2])).toBeGreaterThanOrEqual(28);
    expect(params[3]).toBe('Mangaluru');

    const code = linkCodeOf(call);
    expect(button(call, 0)).toMatchObject({ sub_type: 'quick_reply', parameters: [{ type: 'payload', payload: `accept:${code}` }] });
    expect(button(call, 1)).toMatchObject({ sub_type: 'quick_reply', parameters: [{ type: 'payload', payload: `decline:${code}` }] });
    expect(button(call, 2)).toMatchObject({ sub_type: 'url', parameters: [{ type: 'text', text: code }] });

    const link = await db.collection('reminder_links').findOne({ _id: code as any });
    expect(link).toMatchObject({ recipientUserId: recipient.userId, targetProfileId: sender.userId, template: 'request_reminder_single', status: 'sent' });
    expect(link?.wamid).toMatch(/^wamid\.TEST/);
    expect((await connection(id))?.reminders?.d2At).toBeTruthy();
    expect(summary.sent).toEqual({ request_reminder_single: 1 });

    const again = await job([sender, recipient]);
    expect(again.calls, 'nothing new is due the same night').toHaveLength(0);
  });

  test("first reminder with 2+ requests: request_reminder_first (Stop button); day 7: request_reminder", async () => {
    const recipient = await person({ gender: 'F', creatingFor: 'self' });
    const a = await person({ gender: 'M' });
    const b = await person({ gender: 'M' });
    await request(a, recipient, 2);
    await request(b, recipient, 2);
    const people = [recipient, a, b];

    const first = await job(people);
    expect(first.calls).toHaveLength(1);
    expect(first.calls[0].template).toBe('request_reminder_first');
    expect(bodyParams(first.calls[0])).toEqual(['Amgel Jodi', '2']);
    expect(button(first.calls[0], 1)).toMatchObject({ sub_type: 'quick_reply', parameters: [{ type: 'payload', payload: 'stop' }] });

    const day7 = await job(people, { now: new Date(Date.now() + 5 * DAY) });
    expect(day7.calls).toHaveLength(1);
    expect(day7.calls[0].template).toBe('request_reminder');
    expect(bodyParams(day7.calls[0])).toEqual(['Amgel Jodi', '2']);
  });

  test('day 19 with 2+ old requests: request_closing_soon with the closing date', async () => {
    const recipient = await person({ gender: 'F', creatingFor: 'daughter' });
    const a = await person({ gender: 'M' });
    const b = await person({ gender: 'M' });
    const earlier = { reminders: { d2At: new Date(Date.now() - 17 * DAY), d7At: new Date(Date.now() - 12 * DAY) } };
    const idA = await request(a, recipient, 19, earlier);
    await request(b, recipient, 19, earlier);
    await db.collection('reminder_links').insertOne({
      _id: `T${randomBytes(6).toString('hex')}` as any, recipientUserId: recipient.userId, template: 'request_reminder_first',
      createdAt: new Date(Date.now() - 17 * DAY), expiresAt: new Date(Date.now() + 13 * DAY), sentAt: new Date(Date.now() - 17 * DAY),
      createdByTests: true,
    });

    const { calls } = await job([recipient, a, b]);
    expect(calls).toHaveLength(1);
    expect(calls[0].template).toBe('request_closing_soon');
    const created = (await connection(idA))!.createdAt as Date;
    expect(bodyParams(calls[0])).toEqual(['2', "daughter's", formatDate(new Date(created.getTime() + 21 * DAY))]);
  });

  test('skips opted-out, unreachable, unverified and phoneless recipients; ignores unverified senders', async () => {
    const sender = await person({ gender: 'M' });
    const switchedOffSender = await person({ gender: 'M', verified: false });
    const optedOut = await person({ gender: 'F', whatsapp: { optedOut: true } });
    const unreachable = await person({ gender: 'F', whatsapp: { unreachable: true } });
    const unverified = await person({ gender: 'F', verified: false });
    const noPhone = await person({ gender: 'F', phone: null });
    const ok = await person({ gender: 'F' });
    for (const r of [optedOut, unreachable, unverified, noPhone]) await request(sender, r, 2);
    await request(sender, ok, 2);
    await request(switchedOffSender, ok, 2);

    const { summary, calls } = await job([sender, switchedOffSender, optedOut, unreachable, unverified, noPhone, ok]);
    expect(calls.map((c) => c.to)).toEqual([ok.phone]);
    expect(calls[0].template, "the switched-off sender's request doesn't count").toBe('request_reminder_single');
    expect(summary.skipped).toMatchObject({ optedOut: 1, unreachable: 1, recipientNotVerified: 1, noPhone: 1, senderNotVerified: 1 });
  });

  test("a number WhatsApp can't reach is marked unreachable and its request is not marked reminded", async () => {
    const sender = await person({ gender: 'M' });
    const recipient = await person({ gender: 'F' });
    const id = await request(sender, recipient, 2);
    const failing = fakeSender(() => ({ ok: false, errorCode: 131026, error: 'Message undeliverable' }));

    const { summary, calls } = await job([sender, recipient], { sender: failing });
    expect(summary.failed).toBe(1);
    const link = await db.collection('reminder_links').findOne({ _id: linkCodeOf(calls[0]) as any });
    expect(link).toMatchObject({ status: 'failed', failedCode: 131026 });
    expect((await db.collection('users').findOne({ _id: recipient.userId as any }))?.whatsapp?.unreachable).toBe(true);
    expect((await connection(id))?.reminders).toBeUndefined();
  });
});

test.describe('Reminder job: expiry at 21 days', () => {
  test('a request past 21 days becomes EXPIRED, the sender gets the credit back, nobody is notified', async () => {
    const sender = await person({ gender: 'M', credits: { totalUsed: 5 } });
    const recipient = await person({ gender: 'F' });
    const sent = (d: number) => new Date(Date.now() - d * DAY);
    const id = await request(sender, recipient, 22, { reminders: { d2At: sent(20), d7At: sent(15), d19At: sent(3) } });

    const { summary, calls } = await job([sender, recipient]);
    expect(calls).toHaveLength(0);
    expect(summary.expired).toBe(1);
    const c = await connection(id);
    expect(c?.status).toBe('EXPIRED');
    expect(c?.expiredAt).toBeTruthy();
    expect((await db.collection('connection_quotas').findOne({ _id: sender.userId as any }))?.totalUsed).toBe(4);
    for (const p of [sender, recipient]) {
      expect(await db.collection('notifications').countDocuments({ userId: p.userId })).toBe(0);
    }

    const again = await job([sender, recipient]);
    expect(again.summary.expired, 'a re-run never expires or refunds twice').toBe(0);
    expect((await db.collection('connection_quotas').findOne({ _id: sender.userId as any }))?.totalUsed).toBe(4);
  });

  test('an old request never reminded gets one message and 7 more days, then expires', async () => {
    const sender = await person({ gender: 'M', credits: { totalUsed: 1 } });
    const recipient = await person({ gender: 'F' });
    const id = await request(sender, recipient, 40);

    const first = await job([sender, recipient]);
    expect(first.calls).toHaveLength(1);
    expect(first.summary.expired).toBe(0);
    const c = await connection(id);
    expect(c?.status).toBe('PENDING');
    const closesAt = c?.reminders?.closesAt as Date;
    expect(closesAt.getTime()).toBeGreaterThan(Date.now() + 6.9 * DAY);

    const nextNight = await job([sender, recipient], { now: new Date(Date.now() + DAY) });
    expect(nextNight.calls, 'no second message').toHaveLength(0);
    expect(nextNight.summary.expired).toBe(0);

    const later = await job([sender, recipient], { now: new Date(Date.now() + 8 * DAY) });
    expect(later.summary.expired).toBe(1);
    expect((await connection(id))?.status).toBe('EXPIRED');
    expect((await db.collection('connection_quotas').findOne({ _id: sender.userId as any }))?.totalUsed).toBe(0);
  });

  test("an old request whose recipient can't be messaged expires straight away", async () => {
    const sender = await person({ gender: 'M' });
    const recipient = await person({ gender: 'F', whatsapp: { optedOut: true } });
    const id = await request(sender, recipient, 30);

    const { summary, calls } = await job([sender, recipient]);
    expect(calls).toHaveLength(0);
    expect(summary.expired).toBe(1);
    expect((await connection(id))?.status).toBe('EXPIRED');
  });

  test('after expiry the sender can send the request again, and it starts as a new request', async ({ api }) => {
    const sender = await person({ gender: 'M', credits: { totalUsed: 0 } });
    const recipient = await person({ gender: 'F' });
    const id = await request(sender, recipient, 25, { status: 'EXPIRED', expiredAt: new Date(), reminders: { d2At: new Date() } });

    const res = await api.withToken(mintToken({ userId: sender.userId })).post('/connections', { toUserId: recipient.userId });
    expect(res.status(), await res.text()).toBe(201);
    const c = await connection(id);
    expect(c?.status).toBe('PENDING');
    expect((c?.createdAt as Date).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(c?.reminders).toBeUndefined();
    expect(c?.expiredAt).toBeUndefined();
  });
});

test.describe('Reminder job: dry run, report, off switch', () => {
  test('DRY_RUN plans the same messages and changes nothing', async () => {
    const sender = await person({ gender: 'M', credits: { totalUsed: 3 } });
    const recipient = await person({ gender: 'F' });
    const due = await request(sender, recipient, 2);
    const old = await request(await person({ gender: 'M' }), await person({ gender: 'F', whatsapp: { optedOut: true } }), 30);
    const people = createdUserIds.map((userId) => ({ userId, phone: '' }));

    const { summary, calls } = await job(people, { dryRun: true, adminNumber: '919000000001' });
    expect(calls, 'no messages, no report').toHaveLength(0);
    expect(summary.planned.find((p: any) => p.recipientUserId === recipient.userId)?.template).toBe('request_reminder_single');
    expect(summary.expired).toBeGreaterThanOrEqual(1);
    expect((await connection(due))?.reminders).toBeUndefined();
    expect((await connection(old))?.status).toBe('PENDING');
    expect(await db.collection('reminder_links').countDocuments({ recipientUserId: recipient.userId })).toBe(0);
  });

  test('the report goes to the admin number with counts and estimated cost', async () => {
    const sender = await person({ gender: 'M' });
    const recipient = await person({ gender: 'F' });
    await request(sender, recipient, 2);

    const { summary, calls } = await job([sender, recipient], { adminNumber: '919000000001', rateInr: 0.12 });
    const report = calls.at(-1)!;
    expect(report.to).toBe('919000000001');
    expect(report.template).toBe('reminder_job_report');
    const [date, last24h, cost24h, total, costTotal] = bodyParams(report);
    expect(date).toBe(formatDate(new Date()));
    expect(Number(last24h)).toBeGreaterThanOrEqual(1);
    expect(cost24h).toBe((Number(last24h) * 0.12).toFixed(2));
    expect(Number(total)).toBeGreaterThanOrEqual(Number(last24h));
    expect(costTotal).toBe((Number(total) * 0.12).toFixed(2));
    expect(summary.report).toBe('sent');
  });

  test('when switched off it sends nothing, expires nothing and sends no report', async () => {
    const sender = await person({ gender: 'M' });
    const recipient = await person({ gender: 'F' });
    const due = await request(sender, recipient, 2);
    const old = await request(sender, await person({ gender: 'F', whatsapp: { optedOut: true } }), 30);
    await db.collection('job_controls').updateOne({ _id: JOB_ID as any }, { $set: { paused: true } }, { upsert: true });
    try {
      const { summary, calls } = await job(createdUserIds.map((userId) => ({ userId, phone: '' })), { adminNumber: '919000000001' });
      expect(summary.paused).toBe(true);
      expect(calls).toHaveLength(0);
      expect((await connection(due))?.reminders).toBeUndefined();
      expect((await connection(old))?.status).toBe('PENDING');
    } finally {
      await db.collection('job_controls').deleteOne({ _id: JOB_ID as any });
    }
  });
});

test.describe('Reminder job switch: admin panel API and WhatsApp commands', () => {
  test('admin can read and flip the switch; it is saved in job_controls', async ({ api }) => {
    const adminId = process.env.ADMIN;
    const admin = adminId ? await db.collection('users').findOne({ _id: adminId as any }) : null;
    test.skip(!admin, 'ADMIN user is not in the stage database');
    const as = api.withToken(mintToken({ userId: adminId!, authProvider: admin!.authProvider }));

    expect((await (await as.get('/admin/jobs/request-reminders')).json()).paused).toBe(false);
    const off = await as.patch('/admin/jobs/request-reminders', { paused: true });
    expect(off.status()).toBe(200);
    expect((await db.collection('job_controls').findOne({ _id: JOB_ID as any }))).toMatchObject({ paused: true, updatedBy: 'admin_panel' });
    expect((await as.patch('/admin/jobs/request-reminders', { paused: 'yes' })).status()).toBe(400);
    expect((await (await as.patch('/admin/jobs/request-reminders', { paused: false })).json()).paused).toBe(false);
    await db.collection('job_controls').deleteOne({ _id: JOB_ID as any });
  });

  test('SKIP JOB / RESUME JOB work only from the admin number', async ({ request }) => {
    const adminNumber = (process.env.ADMIN_WHATSAPP_NUMBER || '').trim();
    test.skip(!adminNumber || !env.waAppSecret || !env.waPhoneNumberId, 'ADMIN_WHATSAPP_NUMBER / WhatsApp secrets not in server/.env');

    const post = async (from: string, body: string) => {
      const event = {
        object: 'whatsapp_business_account',
        entry: [{ id: 'test-waba', changes: [{ field: 'messages', value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '919731064961', phone_number_id: env.waPhoneNumberId },
          messages: [{ from, id: `wamid.TEST${randomBytes(8).toString('hex')}`, type: 'text', text: { body } }],
        } }] }],
      };
      const raw = JSON.stringify(event);
      const res = await request.post(`${env.apiUrl}/whatsapp/webhook`, {
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${createHmac('sha256', env.waAppSecret).update(raw).digest('hex')}` },
        data: raw,
      });
      expect(res.status()).toBe(200);
    };
    const paused = async () => (await db.collection('job_controls').findOne({ _id: JOB_ID as any }))?.paused;

    try {
      await post('919000000123', 'SKIP JOB');
      expect(await paused(), 'another number is ignored').toBeUndefined();

      await post(adminNumber, 'skip job');
      expect(await paused()).toBe(true);
      expect((await db.collection('job_controls').findOne({ _id: JOB_ID as any }))?.updatedBy).toBe('whatsapp');

      await post(adminNumber, 'RESUME JOB');
      expect(await paused()).toBe(false);
    } finally {
      await db.collection('job_controls').deleteOne({ _id: JOB_ID as any });
    }
  });
});
