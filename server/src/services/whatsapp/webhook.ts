/**
 * Handling events Meta posts to /api/whatsapp/webhook.
 *
 * Trust: the route checks the X-Hub-Signature-256 HMAC before anything here runs, and events
 * for any phone number other than ours are ignored. Every action is tied to the sender's
 * number: it only ever changes the account whose users.phone matches `from`.
 *
 * Retries: Meta may deliver an event more than once. Every handler is idempotent (state
 * changes are conditional, and a reply is sent only when something actually changed).
 *
 * Reply payloads:
 *  - template quick replies (set by the reminder job): `stop`, `accept:<code>`, `decline:<code>`
 *  - our confirm buttons: `yes_accept:<code>`, `yes_decline:<code>`, `cancel`
 *
 * Admin commands, only from ADMIN_WHATSAPP_NUMBER: SKIP JOB / RESUME JOB switch the nightly
 * reminder job off and on (the same switch as the admin panel).
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { findUserByPhone, setWhatsAppOptOut, setWhatsAppUnreachable } from '../userManager.js';
import { findActiveLinkTarget, recordMessageStatus } from '../reminderLinkManager.js';
import { findPendingRequest, ConnectionNotAllowedError } from '../connectionManager.js';
import { respondToRequest } from '../connectionResponse.js';
import { loadAuthUser } from '../authUser.js';
import { readProfile } from '../profileManager.js';
import { calculateAge } from '../../models/profile.js';
import { sendText, sendButtons } from './client.js';
import type { ReminderMessageStatus } from '../../models/reminderLink.js';
import type { User } from '../../models/user.js';
import { setJobPaused } from '../jobControlManager.js';
import { REQUEST_REMINDERS_JOB } from '../../models/jobControl.js';

const APP_URL = 'https://app.amgeljodi.com';

/** Meta error code: the number can't receive WhatsApp messages. */
export const ERROR_NOT_ON_WHATSAPP = 131026;

export const WA_COPY = {
  stopped: "Done. You won't get WhatsApp updates from Amgel Jodi anymore. To turn them back on, reply START.",
  started: 'WhatsApp updates from Amgel Jodi are back on. Reply STOP anytime to turn them off.',
  confirmAccept: (who: string) => `Accept the interest request from ${who}?`,
  confirmDecline: (who: string) => `Decline the interest request from ${who}? This can't be undone.`,
  accepted: (name: string) => `Done. You accepted ${name}'s request. See their details in Amgel Jodi: ${APP_URL}/connections?tab=matches`,
  declined: (name: string) => `Done. You declined ${name}'s request.`,
  cancelled: 'Okay, nothing was changed.',
  notPending: 'This request is no longer pending, so nothing was changed.',
  linkInvalid: `This request can't be answered from WhatsApp anymore. Please open Amgel Jodi: ${APP_URL}/connections`,
  unverified: `Your profile needs to be verified before you can answer requests. Please open Amgel Jodi: ${APP_URL}/connections`,
  memberUnavailable: 'This member is no longer available, so the request was not accepted.',
  jobPaused: 'Reminder job paused. No reminders or reports will go out until you reply RESUME JOB.',
  jobResumed: 'Reminder job resumed. It runs again tonight at 7:30 PM.',
};

const STOP_WORDS = new Set(['STOP', 'STOP UPDATES', 'UNSUBSCRIBE']);
const START_WORDS = new Set(['START', 'START UPDATES', 'SUBSCRIBE']);
const ADMIN_COMMANDS = new Map<string, boolean>([['SKIP JOB', true], ['RESUME JOB', false]]); // command → paused

// ---------------------------------------------------------------------------
// Signature

/**
 * True when `header` (X-Hub-Signature-256: "sha256=<hex>") is the HMAC-SHA256 of the exact
 * raw body with the app secret. Constant-time comparison.
 */
export function isValidSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ---------------------------------------------------------------------------
// Event payload (only the fields we use)

interface WaMessage {
  from: string;
  id: string;
  type: string;
  text?: { body?: string };
  button?: { payload?: string; text?: string };
  interactive?: { type?: string; button_reply?: { id?: string; title?: string } };
}

interface WaStatus {
  id: string;
  status: string;
  timestamp?: string;
  recipient_id?: string;
  errors?: Array<{ code?: number }>;
}

interface WaChangeValue {
  metadata?: { phone_number_id?: string };
  messages?: WaMessage[];
  statuses?: WaStatus[];
}

export async function handleWebhookEvent(body: any): Promise<void> {
  if (body?.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return;
  const ourNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  for (const entry of body.entry) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== 'messages') continue;
      const value: WaChangeValue = change.value ?? {};
      if (!ourNumberId || value.metadata?.phone_number_id !== ourNumberId) continue;

      for (const status of value.statuses ?? []) {
        await handleStatus(status).catch((e) => console.error('[whatsapp] status failed:', e));
      }
      for (const message of value.messages ?? []) {
        await handleMessage(message).catch((e) => console.error('[whatsapp] message failed:', e));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Delivery statuses

const KNOWN_STATUSES: ReminderMessageStatus[] = ['sent', 'delivered', 'read', 'failed'];

async function handleStatus(s: WaStatus): Promise<void> {
  if (!s?.id || !KNOWN_STATUSES.includes(s.status as ReminderMessageStatus)) return;
  const status = s.status as ReminderMessageStatus;
  const at = s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date();
  const failedCode = s.errors?.[0]?.code;

  const recipientUserId = await recordMessageStatus(s.id, status, at, failedCode);
  if (!recipientUserId) return; // not a reminder message (e.g. one of our replies)

  if (status === 'failed' && failedCode === ERROR_NOT_ON_WHATSAPP) {
    await setWhatsAppUnreachable(recipientUserId, true);
  } else if (status === 'delivered' || status === 'read') {
    await setWhatsAppUnreachable(recipientUserId, false);
  }
}

// ---------------------------------------------------------------------------
// Incoming messages

async function handleMessage(m: WaMessage): Promise<void> {
  if (!m?.from || !/^\d{8,15}$/.test(m.from)) return;
  if (await handleAdminCommand(m)) return;
  const user = await findUserByPhone(m.from);
  if (!user) return; // not one of our members: say nothing

  const reply = replyPayload(m);

  if (reply === 'stop' || (m.type === 'text' && STOP_WORDS.has(normalize(m.text?.body)))) {
    if (await setWhatsAppOptOut(user._id, true)) await sendText(m.from, WA_COPY.stopped);
    return;
  }
  if (m.type === 'text' && START_WORDS.has(normalize(m.text?.body))) {
    if (await setWhatsAppOptOut(user._id, false)) await sendText(m.from, WA_COPY.started);
    return;
  }
  if (!reply) return;

  if (reply === 'cancel') {
    await sendText(m.from, WA_COPY.cancelled);
    return;
  }

  const [kind, code] = reply.split(':', 2);
  if (!code) return;
  if (kind === 'accept' || kind === 'decline') return askToConfirm(user, m.from, kind, code);
  if (kind === 'yes_accept' || kind === 'yes_decline') {
    return applyResponse(user, m.from, kind === 'yes_accept' ? 'accept' : 'reject', code);
  }
}

/** SKIP JOB / RESUME JOB from the admin's number. Returns true when the message was a command. */
async function handleAdminCommand(m: WaMessage): Promise<boolean> {
  const admin = (process.env.ADMIN_WHATSAPP_NUMBER || '').trim();
  if (!admin || m.from !== admin || m.type !== 'text') return false;
  const paused = ADMIN_COMMANDS.get(normalize(m.text?.body));
  if (paused === undefined) return false;
  await setJobPaused(REQUEST_REMINDERS_JOB, paused, 'whatsapp');
  await sendText(m.from, paused ? WA_COPY.jobPaused : WA_COPY.jobResumed);
  return true;
}

/** The id behind a tapped button, from a template quick reply or one of our buttons. */
function replyPayload(m: WaMessage): string | null {
  if (m.type === 'button') {
    if (m.button?.payload) return m.button.payload;
    // Without a payload, only the Stop button is safe to act on by its text.
    return normalize(m.button?.text) === 'STOP UPDATES' ? 'stop' : null;
  }
  if (m.type === 'interactive' && m.interactive?.type === 'button_reply') {
    return m.interactive.button_reply?.id ?? null;
  }
  return null;
}

function normalize(text: string | undefined): string {
  return (text ?? '').trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '').toUpperCase();
}

/** The pending request this code points at, for this user, or the reply explaining why not. */
async function findRequest(user: User, code: string) {
  const targetProfileId = await findActiveLinkTarget(code, user._id);
  if (!targetProfileId) return { error: WA_COPY.linkInvalid } as const;
  const connection = await findPendingRequest(targetProfileId, user._id);
  if (!connection) return { error: WA_COPY.notPending } as const;
  const sender = await readProfile(targetProfileId);
  return { connection, sender } as const;
}

function describe(sender: Awaited<ReturnType<typeof readProfile>>): { name: string; who: string } {
  const name = sender?.firstName || 'this member';
  const parts = [name];
  if (sender?.dob) parts.push(String(calculateAge(sender.dob)));
  const place = sender?.workLocation || sender?.nativePlace;
  return { name, who: place ? `${parts.join(', ')}, from ${place}` : parts.join(', ') };
}

async function askToConfirm(user: User, to: string, kind: 'accept' | 'decline', code: string): Promise<void> {
  const found = await findRequest(user, code);
  if ('error' in found) {
    await sendText(to, found.error!);
    return;
  }
  const { who } = describe(found.sender);
  if (kind === 'accept') {
    await sendButtons(to, WA_COPY.confirmAccept(who), [
      { id: `yes_accept:${code}`, title: 'Yes, accept' },
      { id: 'cancel', title: 'Cancel' },
    ]);
  } else {
    await sendButtons(to, WA_COPY.confirmDecline(who), [
      { id: `yes_decline:${code}`, title: 'Yes, decline' },
      { id: 'cancel', title: 'Cancel' },
    ]);
  }
}

async function applyResponse(user: User, to: string, action: 'accept' | 'reject', code: string): Promise<void> {
  const authUser = await loadAuthUser(user._id, user.authProvider);
  if (!authUser?.verified) {
    await sendText(to, WA_COPY.unverified);
    return;
  }
  const found = await findRequest(user, code);
  if ('error' in found) {
    await sendText(to, found.error!);
    return;
  }
  const { name } = describe(found.sender);
  try {
    await respondToRequest(found.connection._id!.toString(), user._id, action);
  } catch (error) {
    if (error instanceof ConnectionNotAllowedError) {
      await sendText(to, WA_COPY.memberUnavailable);
      return;
    }
    // Answered in the app (or by a retried event) in the meantime.
    if (error instanceof Error && error.message.startsWith('Cannot')) {
      await sendText(to, WA_COPY.notPending);
      return;
    }
    throw error;
  }
  await sendText(to, action === 'accept' ? WA_COPY.accepted(name) : WA_COPY.declined(name));
}
