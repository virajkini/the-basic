/**
 * Sending WhatsApp messages through the Meta Cloud API.
 *
 * On stage, messages go only to numbers in WHATSAPP_STAGE_ALLOWED_NUMBERS (comma-separated,
 * e.g. 918892043505). Anything else is logged and skipped, so tests and stage data never
 * message real people.
 */
import { IS_STAGE } from '../../config/appEnv.js';

const GRAPH_VERSION = 'v21.0';

export type SendResult =
  | { ok: true; wamid: string }
  | { ok: false; suppressed: true }
  | { ok: false; suppressed?: false; errorCode?: number; error: string };

function config(): { token: string; phoneNumberId: string } | null {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return null;
  return { token, phoneNumberId };
}

function stageAllowed(to: string): boolean {
  const list = (process.env.WHATSAPP_STAGE_ALLOWED_NUMBERS || '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
  return list.includes(to);
}

async function send(to: string, payload: Record<string, unknown>): Promise<SendResult> {
  if (IS_STAGE && !stageAllowed(to)) {
    console.log(`[whatsapp] stage: not sending ${String(payload.type)} to ${to.slice(0, 4)}…`);
    return { ok: false, suppressed: true };
  }
  const cfg = config();
  if (!cfg) return { ok: false, error: 'WhatsApp is not configured' };

  try {
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, ...payload }),
    });
    const body: any = await res.json().catch(() => ({}));
    const wamid = body?.messages?.[0]?.id;
    if (res.ok && typeof wamid === 'string') return { ok: true, wamid };
    return { ok: false, errorCode: body?.error?.code, error: body?.error?.message || `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Network error' };
  }
}

/** A plain text reply. Only allowed within 24 hours of the user's last message to us. */
export function sendText(to: string, text: string): Promise<SendResult> {
  return send(to, { type: 'text', text: { body: text, preview_url: false } });
}

/** A text with up to 3 reply buttons. Only allowed within 24 hours of the user's last message. */
export function sendButtons(
  to: string,
  text: string,
  buttons: Array<{ id: string; title: string }>
): Promise<SendResult> {
  return send(to, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text },
      action: { buttons: buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) },
    },
  });
}

/** An approved template (business-initiated). */
export function sendTemplate(
  to: string,
  name: string,
  components: unknown[],
  language = 'en'
): Promise<SendResult> {
  return send(to, { type: 'template', template: { name, language: { code: language }, components } });
}
