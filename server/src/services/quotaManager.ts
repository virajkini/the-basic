import { getDatabase } from '../db/mongodb.js';
import {
  ConnectionQuota,
  QuotaStatus,
  DEFAULT_DAILY_LIMIT,
  DEFAULT_TOTAL_CREDITS,
} from '../models/connectionQuota.js';

const COLLECTION_NAME = 'connection_quotas';

/**
 * Get today's date in YYYY-MM-DD format
 */
function getTodayDate(): string {
  const now = new Date();
  return now.toISOString().split('T')[0];
}

/**
 * Get or create a quota record for a user
 * Uses upsert to atomically create if doesn't exist
 */
export async function getOrCreateQuota(userId: string): Promise<ConnectionQuota> {
  const db = await getDatabase();
  const collection = db.collection<ConnectionQuota>(COLLECTION_NAME);
  const today = getTodayDate();

  const result = await collection.findOneAndUpdate(
    { _id: userId },
    {
      $setOnInsert: {
        dailyCount: 0,
        dailyResetDate: today,
        dailyLimit: DEFAULT_DAILY_LIMIT,
        totalAvailable: DEFAULT_TOTAL_CREDITS,
        totalUsed: 0,
        createdAt: new Date(),
      },
      $set: { updatedAt: new Date() },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return result!;
}

/** Quota status as the app sees it. A stale dailyResetDate means a new day: 0 used today. */
function toQuotaStatus(quota: ConnectionQuota, today: string): QuotaStatus {
  const dailyCount = quota.dailyResetDate === today ? quota.dailyCount : 0;
  const dailyLimit = quota.dailyLimit;
  const dailyRemaining = dailyLimit === null ? -1 : Math.max(0, dailyLimit - dailyCount); // -1 = unlimited
  return {
    dailyRemaining,
    dailyLimit,
    totalRemaining: Math.max(0, quota.totalAvailable - quota.totalUsed),
    totalAvailable: quota.totalAvailable,
  };
}

/**
 * Get the current quota status for a user
 */
export async function getQuotaStatus(userId: string): Promise<QuotaStatus> {
  const quota = await getOrCreateQuota(userId);
  return toQuotaStatus(quota, getTodayDate());
}

export type ReserveResult =
  | { allowed: true; quota: QuotaStatus }
  | { allowed: false; reason: 'DAILY_LIMIT_EXCEEDED' | 'NO_CREDITS'; quota: QuotaStatus };

/**
 * Reserve one credit for a connection request, atomically.
 *
 * The limits are checked in the update's filter, so the check and the increment are a
 * single document operation: parallel requests are applied one after another and only
 * as many as the quota allows succeed. Call refundCredit() if the request then fails.
 */
export async function reserveCredit(userId: string): Promise<ReserveResult> {
  await getOrCreateQuota(userId);
  const db = await getDatabase();
  const collection = db.collection<ConnectionQuota>(COLLECTION_NAME);
  const today = getTodayDate();

  const reserved = await collection.findOneAndUpdate(
    {
      _id: userId,
      $expr: {
        $and: [
          { $lt: ['$totalUsed', '$totalAvailable'] },
          {
            $or: [
              { $eq: ['$dailyLimit', null] },
              { $ne: ['$dailyResetDate', today] }, // new day: count restarts
              { $lt: ['$dailyCount', '$dailyLimit'] },
            ],
          },
        ],
      },
    },
    [
      {
        $set: {
          dailyCount: {
            $cond: [{ $eq: ['$dailyResetDate', today] }, { $add: ['$dailyCount', 1] }, 1],
          },
          dailyResetDate: today,
          totalUsed: { $add: ['$totalUsed', 1] },
          updatedAt: '$$NOW',
        },
      },
    ],
    { returnDocument: 'after' }
  );

  if (reserved) {
    return { allowed: true, quota: toQuotaStatus(reserved, today) };
  }

  // Not reserved: read once to say why
  const quota = await getOrCreateQuota(userId);
  const status = toQuotaStatus(quota, today);
  const reason = status.totalRemaining <= 0 ? 'NO_CREDITS' : 'DAILY_LIMIT_EXCEEDED';
  return { allowed: false, reason, quota: status };
}

/**
 * Give back a credit taken by reserveCredit() when the request could not be sent.
 * The daily count is only reduced if it is still the same day.
 */
export async function refundCredit(userId: string): Promise<void> {
  const db = await getDatabase();
  const collection = db.collection<ConnectionQuota>(COLLECTION_NAME);
  const today = getTodayDate();

  await collection.updateOne({ _id: userId, totalUsed: { $gt: 0 } }, [
    {
      $set: {
        totalUsed: { $subtract: ['$totalUsed', 1] },
        dailyCount: {
          $cond: [
            { $and: [{ $eq: ['$dailyResetDate', today] }, { $gt: ['$dailyCount', 0] }] },
            { $subtract: ['$dailyCount', 1] },
            '$dailyCount',
          ],
        },
        updatedAt: '$$NOW',
      },
    },
  ]);
}

/**
 * Add credits to a user's account
 * @param userId - User ID
 * @param amount - Number of credits to add
 * @param removeDailyLimit - If true, sets dailyLimit to null (unlimited)
 */
export async function addCredits(
  userId: string,
  amount: number,
  removeDailyLimit: boolean = false
): Promise<ConnectionQuota> {
  const db = await getDatabase();
  const collection = db.collection<ConnectionQuota>(COLLECTION_NAME);

  // Ensure quota exists first
  await getOrCreateQuota(userId);

  const updateDoc: Record<string, unknown> = {
    $inc: { totalAvailable: amount },
    $set: { updatedAt: new Date() },
  };

  if (removeDailyLimit) {
    (updateDoc.$set as Record<string, unknown>).dailyLimit = null;
  }

  const result = await collection.findOneAndUpdate(
    { _id: userId },
    updateDoc,
    { returnDocument: 'after' }
  );

  return result!;
}

/**
 * Set daily limit for a user
 * @param userId - User ID
 * @param limit - New daily limit (null for unlimited)
 */
export async function setDailyLimit(
  userId: string,
  limit: number | null
): Promise<ConnectionQuota> {
  const db = await getDatabase();
  const collection = db.collection<ConnectionQuota>(COLLECTION_NAME);

  // Ensure quota exists first
  await getOrCreateQuota(userId);

  const result = await collection.findOneAndUpdate(
    { _id: userId },
    {
      $set: {
        dailyLimit: limit,
        updatedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  );

  return result!;
}

/**
 * Get raw quota record for admin purposes
 */
export async function getQuotaRaw(userId: string): Promise<ConnectionQuota | null> {
  const db = await getDatabase();
  const collection = db.collection<ConnectionQuota>(COLLECTION_NAME);
  return await collection.findOne({ _id: userId });
}
