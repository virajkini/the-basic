/**
 * Sending the job's WhatsApp templates through the Meta Cloud API.
 *
 * On stage (APP_ENV=stage) messages go only to WHATSAPP_STAGE_ALLOWED_NUMBERS, the same
 * guard as the server's client; anything else is skipped and reported as suppressed.
 */
import { TEMPLATES } from './plan.js';

const GRAPH_VERSION = 'v21.0';

const text = (value) => ({ type: 'text', text: value });
const body = (params) => ({ type: 'body', parameters: params.map(text) });
const urlButton = (index, code) => ({
  type: 'button',
  sub_type: 'url',
  index: String(index),
  parameters: [text(code)],
});
const quickReply = (index, payload) => ({
  type: 'button',
  sub_type: 'quick_reply',
  index: String(index),
  parameters: [{ type: 'payload', payload }],
});

/**
 * Template components for a planned message, with its link code.
 * Button order matches the approved templates; quick-reply payloads are what the
 * webhook understands (stop, accept:<code>, decline:<code>).
 */
export function buildComponents(message, code) {
  switch (message.template) {
    case TEMPLATES.first:
      return [body(message.params), urlButton(0, code), quickReply(1, 'stop')];
    case TEMPLATES.closing:
      return [body(message.params), urlButton(0, code)];
    case TEMPLATES.single:
      return [body(message.params), quickReply(0, `accept:${code}`), quickReply(1, `decline:${code}`), urlButton(2, code)];
    case TEMPLATES.multi:
      return [body(message.params), urlButton(0, code)];
    default:
      throw new Error(`Unknown template ${message.template}`);
  }
}

export function buildReportComponents(params) {
  return [body(params)];
}

function stageAllowed(to) {
  return (process.env.WHATSAPP_STAGE_ALLOWED_NUMBERS || '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
    .includes(to);
}

/**
 * @returns {Promise<{ok: true, wamid: string} | {ok: false, suppressed: true} |
 *   {ok: false, errorCode?: number, error: string}>}
 */
export async function sendTemplate(to, name, components) {
  const isStage = (process.env.APP_ENV || '').trim().toLowerCase() === 'stage';
  if (isStage && !stageAllowed(to)) return { ok: false, suppressed: true };

  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return { ok: false, error: 'WhatsApp is not configured' };

  try {
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: { name, language: { code: 'en' }, components },
      }),
    });
    const data = await res.json().catch(() => ({}));
    const wamid = data?.messages?.[0]?.id;
    if (res.ok && typeof wamid === 'string') return { ok: true, wamid };
    return { ok: false, errorCode: data?.error?.code, error: data?.error?.message || `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Network error' };
  }
}
