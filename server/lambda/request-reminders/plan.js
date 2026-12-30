/**
 * Who gets which reminder tonight. Pure functions: no database, no network.
 *
 * Rules (agreed 30 Dec 2026):
 * - A pending request is reminded on day 2, 7 and 19 after it was sent (connections.createdAt).
 * - One message per recipient per night, covering all their pending requests.
 * - Template, first match wins:
 *     1. request_reminder_first  – the recipient's first-ever reminder and 2+ pending requests
 *     2. request_closing_soon    – a request just reached day 19 and 2+ requests are that old
 *     3. request_reminder_single – exactly 1 pending request (Accept / Decline buttons)
 *     4. request_reminder        – otherwise
 *   (The two count templates read "{{n}} … requests", so they are never used with n = 1.)
 * - Skipped: recipient not verified (pending, switched off or deleted), no phone, opted out of
 *   WhatsApp, or number unreachable. Requests from senders who are no longer verified don't count.
 * - Requests expire at 21 days. A request first reminded after day 14 (the backlog, or one that
 *   couldn't be reminded earlier) is promised 7 more days: reminders.closesAt. Reminders run
 *   before expiry each night, so an old request is reminded once before it can close; one whose
 *   recipient can't be messaged closes at 21 days.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const EXPIRE_AFTER_DAYS = 21;
export const STAGES = [
  { key: 'd2', day: 2 },
  { key: 'd7', day: 7 },
  { key: 'd19', day: 19 },
];
const CLOSING_STAGE = 'd19';
const LATE_FIRST_REMINDER_DAYS = 14;
const LATE_GRACE_DAYS = 7;

export const TEMPLATES = Object.freeze({
  first: 'request_reminder_first',
  closing: 'request_closing_soon',
  single: 'request_reminder_single',
  multi: 'request_reminder',
  report: 'reminder_job_report',
});

export function ageDays(createdAt, now) {
  return Math.floor((now.getTime() - new Date(createdAt).getTime()) / DAY_MS);
}

/** Reminder stages this request has reached but not yet received. */
export function dueStages(request, now) {
  const age = ageDays(request.createdAt, now);
  return STAGES.filter((s) => age >= s.day && !request.reminders?.[`${s.key}At`]).map((s) => s.key);
}

export function closeDate(request) {
  if (request.reminders?.closesAt) return new Date(request.reminders.closesAt);
  return new Date(new Date(request.createdAt).getTime() + EXPIRE_AFTER_DAYS * DAY_MS);
}

function neverReminded(request) {
  return !STAGES.some((s) => request.reminders?.[`${s.key}At`]);
}

/**
 * Closes in tonight's expiry step (which runs after the reminders). A request that was never
 * reminded is not closed yet: tonight's message promises it 7 more days instead.
 */
export function expiresTonight(request, now) {
  return (
    ageDays(request.createdAt, now) >= EXPIRE_AFTER_DAYS &&
    !neverReminded(request) &&
    closeDate(request).getTime() <= now.getTime()
  );
}

/** "daughter's" / "son's" profile, or "Amgel Jodi" profile for the user's own. */
export function profileWord(creatingFor) {
  if (creatingFor === 'daughter') return "daughter's";
  if (creatingFor === 'son') return "son's";
  return 'Amgel Jodi';
}

/** 13 Jan 2027, in IST. */
export function formatDate(date) {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(date);
}

/** WhatsApp template parameters can't hold newlines, tabs or long runs of spaces. */
export function cleanParam(value, fallback) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return text || fallback;
}

export function ageFromDob(dob, now) {
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday =
    now.getUTCMonth() < birth.getUTCMonth() ||
    (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age > 0 ? age : null;
}

/**
 * @param {object} input
 * @param {Array} input.pending      pending requests {_id, fromUserId, toUserId, createdAt, reminders}
 * @param {Map} input.users          recipient userId → {phone, whatsapp}
 * @param {Map} input.profiles       userId (senders and recipients) → profile fields
 * @param {Set} input.messagedBefore recipients who already got a reminder
 * @param {Date} input.now
 */
export function planReminders({ pending, users, profiles, messagedBefore, now }) {
  const skipped = { recipientNotVerified: 0, noPhone: 0, optedOut: 0, unreachable: 0, senderNotVerified: 0 };
  const byRecipient = new Map();
  for (const request of pending) {
    if (expiresTonight(request, now)) continue;
    if (!profiles.get(request.fromUserId)?.verified) {
      skipped.senderNotVerified++;
      continue;
    }
    const list = byRecipient.get(request.toUserId) ?? [];
    list.push(request);
    byRecipient.set(request.toUserId, list);
  }

  const messages = [];
  for (const [recipientUserId, requests] of byRecipient) {
    const due = requests.filter((r) => dueStages(r, now).length > 0);
    if (due.length === 0) continue;

    const profile = profiles.get(recipientUserId);
    const user = users.get(recipientUserId);
    if (!profile?.verified) { skipped.recipientNotVerified++; continue; }
    if (!user?.phone) { skipped.noPhone++; continue; }
    if (user.whatsapp?.optedOut) { skipped.optedOut++; continue; }
    if (user.whatsapp?.unreachable) { skipped.unreachable++; continue; }

    const word = profileWord(profile.creatingFor);
    const total = requests.length;
    const closing = requests.filter((r) => ageDays(r.createdAt, now) >= 19 || r.reminders?.closesAt);
    const closingJustDue = due.some((r) => dueStages(r, now).includes(CLOSING_STAGE));

    let message;
    if (!messagedBefore.has(recipientUserId) && total >= 2) {
      message = { template: TEMPLATES.first, params: [word, String(total)] };
    } else if (closingJustDue && closing.length >= 2) {
      const earliest = new Date(Math.min(...closing.map((r) => closeDate(r).getTime())));
      message = { template: TEMPLATES.closing, params: [String(closing.length), word, formatDate(earliest)] };
    } else if (total === 1) {
      const sender = profiles.get(requests[0].fromUserId);
      const age = ageFromDob(sender.dob, now);
      message = {
        template: TEMPLATES.single,
        params: [
          word,
          cleanParam(sender.firstName, 'A member'),
          age ? String(age) : 'age not given',
          cleanParam(sender.workLocation || sender.nativePlace, 'Karnataka'),
        ],
        targetProfileId: requests[0].fromUserId,
      };
    } else {
      message = { template: TEMPLATES.multi, params: [word, String(total)] };
    }

    const marks = due.map((r) => {
      const mark = { connectionId: r._id, stages: dueStages(r, now) };
      if (neverReminded(r) && ageDays(r.createdAt, now) >= LATE_FIRST_REMINDER_DAYS) {
        const promised = Math.max(closeDate(r).getTime(), now.getTime() + LATE_GRACE_DAYS * DAY_MS);
        mark.closesAt = new Date(promised);
      }
      return mark;
    });

    messages.push({ recipientUserId, phone: user.phone, ...message, marks });
  }

  return { messages, skipped };
}
