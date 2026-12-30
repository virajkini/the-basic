import { randomBytes } from 'crypto';
import { getDatabase } from '../db/mongodb.js';
import {
  ReminderLink,
  REMINDER_LINKS_COLLECTION,
  REMINDER_LINK_TTL_DAYS,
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
