/**
 * request-reminders Lambda: nightly WhatsApp reminders for pending interest requests,
 * expiry of unanswered requests at 21 days, and a short report to the admin.
 *
 * Order each night:
 *   1. Stop at once if the job is switched off (job_controls.request_reminders.paused):
 *      nothing is sent or changed, not even the report.
 *   2. Reminders (see plan.js), one message per recipient.
 *   3. Expiry: pending requests past their closing date become EXPIRED and the sender gets
 *      the credit back. No notification to anyone.
 *   4. Report to ADMIN_WHATSAPP_NUMBER (template reminder_job_report).
 *
 * DRY_RUN=true works out the same plan and changes nothing: no messages, no writes.
 */
import { createStore } from './store.js';
import { planReminders, formatDate, DAY_MS, EXPIRE_AFTER_DAYS, TEMPLATES } from './plan.js';
import { buildComponents, buildReportComponents, sendTemplate } from './whatsapp.js';

/** Meta error code: the number can't receive WhatsApp messages. */
const ERROR_NOT_ON_WHATSAPP = 131026;

/**
 * One run of the job. The Lambda handler calls this; tests call it with the stage database,
 * a fake sender and scopeUserIds.
 *
 * @param {object} options
 * @param {import('mongodb').Db} options.db
 * @param {(to: string, template: string, components: unknown[]) => Promise<any>} [options.send]
 * @param {Date} [options.now]
 * @param {boolean} [options.dryRun]
 * @param {string} [options.adminNumber]  report recipient, e.g. 918892043505; no report if unset
 * @param {number} [options.rateInr]      estimated cost of one utility message
 * @param {string[]} [options.scopeUserIds] tests only
 */
export async function run({
  db,
  send = sendTemplate,
  now = new Date(),
  dryRun = false,
  adminNumber,
  rateInr = 0,
  scopeUserIds,
}) {
  const store = createStore(db, { scopeUserIds });
  const summary = {
    at: now.toISOString(),
    dryRun,
    paused: false,
    sent: {},
    failed: 0,
    suppressed: 0,
    skipped: {},
    expired: 0,
    report: 'not sent',
    planned: [],
  };

  if (await store.isPaused()) {
    summary.paused = true;
    return summary;
  }

  // ---- Reminders
  const pending = await store.findPending();
  const recipientIds = [...new Set(pending.map((r) => r.toUserId))];
  const everyoneIds = [...new Set([...recipientIds, ...pending.map((r) => r.fromUserId)])];
  const [users, profiles, messagedBefore] = await Promise.all([
    store.readUsers(recipientIds),
    store.readProfiles(everyoneIds),
    store.messagedBefore(recipientIds),
  ]);
  const { messages, skipped } = planReminders({ pending, users, profiles, messagedBefore, now });
  summary.skipped = skipped;

  const promisedIds = new Set();
  for (const message of messages) {
    for (const mark of message.marks) if (mark.closesAt) promisedIds.add(String(mark.connectionId));

    if (dryRun) {
      summary.planned.push({
        recipientUserId: message.recipientUserId,
        template: message.template,
        params: message.params,
        requests: message.marks.length,
      });
      continue;
    }

    const link = await store.createLink(
      { recipientUserId: message.recipientUserId, targetProfileId: message.targetProfileId, template: message.template },
      now
    );
    const result = await send(message.phone, message.template, buildComponents(message, link._id));

    if (result.ok) {
      await store.markLinkSent(link._id, result.wamid, now);
      for (const mark of message.marks) await store.markReminded(mark, now);
      summary.sent[message.template] = (summary.sent[message.template] ?? 0) + 1;
    } else if (result.suppressed) {
      await store.deleteLink(link._id);
      summary.suppressed++;
    } else {
      await store.markLinkFailed(link._id, now, result.errorCode);
      if (result.errorCode === ERROR_NOT_ON_WHATSAPP) await store.setUnreachable(message.recipientUserId, now);
      summary.failed++;
      console.error(`[reminders] ${message.template} to ${message.recipientUserId} failed: ${result.error}`);
    }
  }

  // ---- Expiry (after reminders, so tonight's promises of 7 more days are already saved)
  const cutoff = new Date(now.getTime() - EXPIRE_AFTER_DAYS * DAY_MS);
  const expirable = await store.findExpirable(cutoff, now);
  for (const request of expirable) {
    if (dryRun) {
      // Nothing was written above, so leave out the requests tonight's messages would extend.
      if (!promisedIds.has(String(request._id))) summary.expired++;
      continue;
    }
    if (await store.expireRequest(request, now)) summary.expired++;
  }

  // ---- Report
  if (!dryRun && adminNumber) {
    const [last24h, total] = await Promise.all([
      store.countSent(new Date(now.getTime() - DAY_MS)),
      store.countSent(),
    ]);
    const params = [
      formatDate(now),
      String(last24h),
      (last24h * rateInr).toFixed(2),
      String(total),
      (total * rateInr).toFixed(2),
    ];
    const result = await send(adminNumber, TEMPLATES.report, buildReportComponents(params));
    summary.report = result.ok ? 'sent' : result.suppressed ? 'suppressed' : `failed: ${result.error}`;
    summary.reportParams = params;
  }

  return summary;
}

// ---------------------------------------------------------------------------
// Lambda entry point

let mongoClient;

function databaseName() {
  if (process.env.MONGODB_DB_NAME) return process.env.MONGODB_DB_NAME;
  return (process.env.APP_ENV || 'prod').trim().toLowerCase() === 'stage' ? 'amgeljodi_stage' : 'amgeljodi';
}

export async function handler() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return { statusCode: 500, body: JSON.stringify({ error: 'MONGODB_URI is not set' }) };

  try {
    if (!mongoClient) {
      const { MongoClient } = await import('mongodb');
      mongoClient = new MongoClient(uri);
      await mongoClient.connect();
    }
    const summary = await run({
      db: mongoClient.db(databaseName()),
      dryRun: ['1', 'true', 'yes'].includes(String(process.env.DRY_RUN || '').toLowerCase()),
      adminNumber: (process.env.ADMIN_WHATSAPP_NUMBER || '').trim() || undefined,
      rateInr: Number(process.env.WHATSAPP_UTILITY_RATE_INR || '0.12'),
    });
    console.log('[reminders]', JSON.stringify(summary));
    return { statusCode: 200, body: JSON.stringify(summary) };
  } catch (error) {
    console.error('[reminders] run failed:', error);
    return { statusCode: 500, body: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) };
  }
}
