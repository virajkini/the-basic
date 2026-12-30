import { randomBytes } from 'crypto';
import { getDatabase } from '../db/mongodb.js';
import {
  ReminderLink,
  REMINDER_LINKS_COLLECTION,
  REMINDER_LINK_TTL_DAYS,
  ReminderMessageStatus,
} from '../models/reminderLink.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const CODE_LENGTH = 10;

/** Codes look like this; anything else is rejected before touching the DB. */
export const REMINDER_CODE_PATTERN = /^[A-Za-z0-9]{6,32}$/;

function generateCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

/** Make a link code for one reminder message. Used by the reminder job. */
export async function createReminderLink(input: {
  recipientUserId: string;
  targetProfileId?: string;
  template: string;
  ttlDays?: number;
}): Promise<ReminderLink> {
  const db = await getDatabase();
  const collection = db.collection<ReminderLink>(REMINDER_LINKS_COLLECTION);
  const now = new Date();
  const ttlDays = input.ttlDays ?? REMINDER_LINK_TTL_DAYS;

  // Collisions are astronomically unlikely; retry a couple of times anyway.
  for (let attempt = 0; attempt < 3; attempt++) {
    const link: ReminderLink = {
      _id: generateCode(),
      recipientUserId: input.recipientUserId,
      ...(input.targetProfileId ? { targetProfileId: input.targetProfileId } : {}),
      template: input.template,
      createdAt: now,
      expiresAt: new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000),
    };
    try {
      await collection.insertOne(link);
      return link;
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
    }
  }
  throw new Error('Could not create a unique reminder link code');
}

export type ResolveResult =
  | { status: 'ok'; targetProfileId: string | null }
  | { status: 'expired' }
  | { status: 'not_found' };

/**
 * Resolve a code for the logged-in user.
 * A code made for someone else is reported as not_found, so the answer
 * never tells a caller whether a code exists.
 */
export async function resolveReminderLink(code: string, userId: string): Promise<ResolveResult> {
  if (!REMINDER_CODE_PATTERN.test(code)) return { status: 'not_found' };

  const db = await getDatabase();
  const collection = db.collection<ReminderLink>(REMINDER_LINKS_COLLECTION);
  const link = await collection.findOne({ _id: code, recipientUserId: userId });
  if (!link) return { status: 'not_found' };

  if (link.expiresAt.getTime() <= Date.now()) return { status: 'expired' };

  if (!link.clickedAt) {
    await collection.updateOne({ _id: code, clickedAt: { $exists: false } }, { $set: { clickedAt: new Date() } });
  }

  return { status: 'ok', targetProfileId: link.targetProfileId ?? null };
}

/**
 * The target profile of a still-valid code, for a WhatsApp reply from the recipient.
 * Does not count as a click. Returns null for unknown, expired or someone else's codes.
 */
export async function findActiveLinkTarget(code: string, userId: string): Promise<string | null> {
  if (!REMINDER_CODE_PATTERN.test(code)) return null;
  const db = await getDatabase();
  const link = await db.collection<ReminderLink>(REMINDER_LINKS_COLLECTION).findOne(
    { _id: code, recipientUserId: userId },
    { projection: { targetProfileId: 1, expiresAt: 1 } }
  );
  if (!link || !link.targetProfileId || link.expiresAt.getTime() <= Date.now()) return null;
  return link.targetProfileId;
}

const STATUS_RANK: Record<ReminderMessageStatus, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
const STATUS_TIME_FIELD: Record<ReminderMessageStatus, keyof ReminderLink> = {
  sent: 'sentAt', delivered: 'deliveredAt', read: 'readAt', failed: 'failedAt',
};

/**
 * Apply a delivery status from Meta to the reminder message with this wamid.
 * Statuses only move forward (a late "delivered" never overwrites "read").
 * @returns the recipient's user ID when a reminder message matched, else null
 */
export async function recordMessageStatus(
  wamid: string,
  status: ReminderMessageStatus,
  at: Date,
  failedCode?: number
): Promise<string | null> {
  const db = await getDatabase();
  const collection = db.collection<ReminderLink>(REMINDER_LINKS_COLLECTION);
  const lower = (Object.keys(STATUS_RANK) as ReminderMessageStatus[]).filter((s) => STATUS_RANK[s] < STATUS_RANK[status]);

  const set: Partial<ReminderLink> = { status, [STATUS_TIME_FIELD[status]]: at };
  if (status === 'failed' && failedCode !== undefined) set.failedCode = failedCode;

  await collection.updateOne(
    { wamid, $or: [{ status: { $exists: false } }, { status: { $in: lower } }] },
    { $set: set }
  );
  const link = await collection.findOne({ wamid }, { projection: { recipientUserId: 1 } });
  return link?.recipientUserId ?? null;
}
