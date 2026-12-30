/**
 * Stage database access for tests. Only ever opens amgeljodi_stage for writes.
 */
import { Db, MongoClient } from 'mongodb';
import { assertStageDb, env, STAGE_DB_NAME } from './env.js';

let client: MongoClient | null = null;

export async function stageDb(): Promise<Db> {
  assertStageDb(STAGE_DB_NAME);
  if (!client) {
    client = new MongoClient(env.mongoUri);
    await client.connect();
  }
  return client.db(STAGE_DB_NAME);
}

export async function closeDb(): Promise<void> {
  await client?.close();
  client = null;
}

export type VerificationStatus =
  | 'pending' | 'not_reachable' | 'callback' | 'verified'
  | 'invalid' | 'not_gsb' | 'got_married' | 'on_hold';

/** Same rule as server verificationFields(): verified === (status === 'verified'). */
export async function setVerification(userId: string, status: VerificationStatus): Promise<void> {
  const db = await stageDb();
  await db.collection('profiles').updateOne(
    { _id: userId as any },
    { $set: { verificationStatus: status, verified: status === 'verified', updatedAt: new Date() } },
  );
}

export async function getProfile(userId: string): Promise<Record<string, any> | null> {
  const db = await stageDb();
  return db.collection('profiles').findOne({ _id: userId as any });
}

export async function getUserByPhone(phone: string): Promise<Record<string, any> | null> {
  const db = await stageDb();
  return db.collection('users').findOne({ phone });
}

/** Remove connections, notifications and quota usage between/for the given users. */
export async function clearConnectionsFor(userIds: string[]): Promise<void> {
  const db = await stageDb();
  await db.collection('connections').deleteMany({
    $or: [{ fromUserId: { $in: userIds } }, { toUserId: { $in: userIds } }],
  });
  await db.collection('notifications').deleteMany({ userId: { $in: userIds } });
  const today = new Date().toISOString().split('T')[0];
  await db.collection('connection_quotas').updateMany(
    { _id: { $in: userIds as any[] } },
    { $set: { dailyCount: 0, dailyResetDate: today, totalUsed: 0 } },
  );
}

export async function setQuota(userId: string, fields: Record<string, unknown>): Promise<void> {
  const db = await stageDb();
  await db.collection('connection_quotas').updateOne({ _id: userId as any }, { $set: fields }, { upsert: true });
}

export async function setFavorites(userId: string, favoriteUserIds: string[]): Promise<void> {
  const db = await stageDb();
  await db.collection('profiles').updateOne({ _id: userId as any }, { $set: { favoriteUserIds } });
}

/**
 * Insert a reminder link code (the `r` in /connections?r=<code>) straight into stage,
 * the way the reminder job will. Returns the code.
 */
export async function createReminderLink(opts: {
  recipientUserId: string;
  targetProfileId?: string;
  template?: string;
  expired?: boolean;
  wamid?: string;
}): Promise<string> {
  const db = await stageDb();
  const code = `T${Math.random().toString(36).slice(2, 11)}`.replace(/[^A-Za-z0-9]/g, 'x');
  const now = Date.now();
  await db.collection('reminder_links').insertOne({
    _id: code as any,
    recipientUserId: opts.recipientUserId,
    ...(opts.targetProfileId ? { targetProfileId: opts.targetProfileId } : {}),
    template: opts.template ?? 'request_reminder_single',
    createdAt: new Date(now - 60_000),
    expiresAt: new Date(opts.expired ? now - 1_000 : now + 7 * 24 * 60 * 60 * 1000),
    ...(opts.wamid ? { wamid: opts.wamid, status: 'sent', sentAt: new Date(now - 30_000) } : {}),
    createdByTests: true,
  });
  return code;
}

export async function getReminderLink(code: string): Promise<Record<string, any> | null> {
  const db = await stageDb();
  return db.collection('reminder_links').findOne({ _id: code as any });
}

/** A pending request straight in the DB (no credit used): from → to. Returns the connection id. */
export async function createPendingRequest(fromUserId: string, toUserId: string): Promise<string> {
  const db = await stageDb();
  const now = new Date();
  const res = await db.collection('connections').insertOne({
    fromUserId, toUserId, status: 'PENDING', createdAt: now, updatedAt: now, createdByTests: true,
  });
  return res.insertedId.toString();
}

export async function getConnectionStatus(fromUserId: string, toUserId: string): Promise<string | null> {
  const db = await stageDb();
  const c = await db.collection('connections').findOne({ fromUserId, toUserId });
  return (c?.status as string) ?? null;
}

export async function getUser(userId: string): Promise<Record<string, any> | null> {
  const db = await stageDb();
  return db.collection('users').findOne({ _id: userId as any });
}

export async function setUserWhatsApp(userId: string, whatsapp: Record<string, unknown> | null): Promise<void> {
  const db = await stageDb();
  await db.collection('users').updateOne(
    { _id: userId as any },
    whatsapp ? { $set: { whatsapp } } : { $unset: { whatsapp: '' } }
  );
}

export async function countNotifications(userId: string, type: string): Promise<number> {
  const db = await stageDb();
  return db.collection('notifications').countDocuments({ userId, type });
}
