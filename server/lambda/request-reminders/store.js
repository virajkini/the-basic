/**
 * The only database access the reminder job has.
 *
 * - Collections are allow-listed below; nothing else is reachable from the job.
 * - Every read has a projection with only the fields the job needs (no names beyond the
 *   first name, no photos, no contact data except the account phone).
 * - Every write is a fixed, narrow update: expire a pending request, refund one credit,
 *   mark reminders on a request, record a reminder link, flag an unreachable number.
 *
 * The rest of the job gets this object, never `db`.
 */
import { randomBytes } from 'crypto';

const COLLECTIONS = Object.freeze({
  connections: 'connections',     // pending requests: read; status → EXPIRED; reminders.* markers
  quotas: 'connection_quotas',    // refund one credit on expiry
  users: 'users',                 // phone + whatsapp.* only
  profiles: 'profiles',           // verified, creatingFor, firstName, dob, place
  links: 'reminder_links',        // one per message (code in the button URL, delivery status)
  controls: 'job_controls',       // the on/off switch
});

export const JOB_ID = 'request_reminders';

const PENDING = 'PENDING';
const EXPIRED = 'EXPIRED';
const LINK_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const CODE_LENGTH = 10;

function generateCode() {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

/**
 * @param {import('mongodb').Db} db
 * @param {{ scopeUserIds?: string[] }} [options] scopeUserIds limits the job to requests where
 *   both sides are in the list. Tests only, so they never touch seeded data; prod never sets it.
 */
export function createStore(db, options = {}) {
  const col = (key) => db.collection(COLLECTIONS[key]);
  const scope = options.scopeUserIds
    ? { fromUserId: { $in: options.scopeUserIds }, toUserId: { $in: options.scopeUserIds } }
    : {};
  const requestFields = { fromUserId: 1, toUserId: 1, createdAt: 1, reminders: 1 };

  return Object.freeze({
    async isPaused() {
      const control = await col('controls').findOne({ _id: JOB_ID }, { projection: { paused: 1 } });
      return control?.paused === true;
    },

    /** Pending requests past 21 days whose closing date (if one was promised) has passed. */
    findExpirable(cutoff, now) {
      return col('connections')
        .find(
          {
            ...scope,
            status: PENDING,
            createdAt: { $lte: cutoff },
            $or: [{ 'reminders.closesAt': { $exists: false } }, { 'reminders.closesAt': { $lte: now } }],
          },
          { projection: requestFields }
        )
        .toArray();
    },

    /**
     * Close a request as EXPIRED and give the sender their credit back.
     * Conditional on it still being pending, so a request answered meanwhile is left alone
     * and a re-run never refunds twice.
     * @returns {Promise<boolean>} true when this call expired it
     */
    async expireRequest(request, now) {
      const result = await col('connections').updateOne(
        { _id: request._id, status: PENDING },
        { $set: { status: EXPIRED, expiredAt: now, updatedAt: now } }
      );
      if (result.modifiedCount !== 1) return false;
      await col('quotas').updateOne(
        { _id: request.fromUserId, totalUsed: { $gt: 0 } },
        { $inc: { totalUsed: -1 }, $set: { updatedAt: now } }
      );
      return true;
    },

    findPending() {
      return col('connections').find({ ...scope, status: PENDING }, { projection: requestFields }).toArray();
    },

    async readUsers(ids) {
      const rows = await col('users')
        .find({ _id: { $in: ids } }, { projection: { phone: 1, whatsapp: 1 } })
        .toArray();
      return new Map(rows.map((u) => [u._id, u]));
    },

    async readProfiles(ids) {
      const rows = await col('profiles')
        .find(
          { _id: { $in: ids } },
          { projection: { verified: 1, creatingFor: 1, firstName: 1, dob: 1, workLocation: 1, nativePlace: 1 } }
        )
        .toArray();
      return new Map(rows.map((p) => [p._id, p]));
    },

    /** Recipients who have already been sent at least one reminder. */
    async messagedBefore(ids) {
      const found = await col('links').distinct('recipientUserId', {
        recipientUserId: { $in: ids },
        sentAt: { $exists: true },
      });
      return new Set(found);
    },

    /** A new link code for one message (the `r` in /connections?r=<code>). */
    async createLink({ recipientUserId, targetProfileId, template }, now) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const link = {
          _id: generateCode(),
          recipientUserId,
          ...(targetProfileId ? { targetProfileId } : {}),
          template,
          createdAt: now,
          expiresAt: new Date(now.getTime() + LINK_TTL_DAYS * DAY_MS),
        };
        try {
          await col('links').insertOne(link);
          return link;
        } catch (error) {
          if (error?.code !== 11000) throw error;
        }
      }
      throw new Error('Could not create a unique reminder link code');
    },

    markLinkSent(code, wamid, now) {
      return col('links').updateOne({ _id: code }, { $set: { wamid, status: 'sent', sentAt: now } });
    },

    markLinkFailed(code, now, errorCode) {
      return col('links').updateOne(
        { _id: code },
        { $set: { status: 'failed', failedAt: now, ...(errorCode !== undefined ? { failedCode: errorCode } : {}) } }
      );
    },

    /** A message we never sent (stage allow-list): drop its code. */
    deleteLink(code) {
      return col('links').deleteOne({ _id: code, sentAt: { $exists: false } });
    },

    /** Record which reminders a request got, and the closing date promised to a late request. */
    markReminded(mark, now) {
      const set = { updatedAt: now };
      for (const stage of mark.stages) set[`reminders.${stage}At`] = now;
      if (mark.closesAt) set['reminders.closesAt'] = mark.closesAt;
      return col('connections').updateOne({ _id: mark.connectionId, status: PENDING }, { $set: set });
    },

    /** Meta said this number can't receive WhatsApp (error 131026). */
    setUnreachable(userId, now) {
      return col('users').updateOne(
        { _id: userId },
        { $set: { 'whatsapp.unreachable': true, 'whatsapp.unreachableAt': now } }
      );
    },

    countSent(since) {
      return col('links').countDocuments(since ? { sentAt: { $gte: since } } : { sentAt: { $exists: true } });
    },
  });
}
