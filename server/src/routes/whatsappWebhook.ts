/**
 * /api/whatsapp/webhook: Meta's WhatsApp Cloud API webhook. Public by design.
 *
 * GET  — Meta's one-time subscription check: answers only with the right verify token.
 * POST — events. Rejected unless X-Hub-Signature-256 is the HMAC of the raw body with the
 *        app secret, so nobody but Meta can post an event. Mounted with express.raw (before
 *        the global JSON parser) because the signature covers the exact bytes.
 */
import express from 'express';
import { timingSafeEqual } from 'crypto';
import { isValidSignature, handleWebhookEvent } from '../services/whatsapp/webhook.js';

const router = express.Router();

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

router.get('/', (req, res) => {
  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (
    verifyToken &&
    mode === 'subscribe' &&
    typeof token === 'string' &&
    safeEqual(token, verifyToken) &&
    typeof challenge === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(challenge)
  ) {
    return res.status(200).type('text/plain').send(challenge);
  }
  return res.sendStatus(403);
});

router.post('/', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!appSecret || !isValidSignature(raw, req.get('x-hub-signature-256'), appSecret)) {
    return res.sendStatus(401);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.sendStatus(400);
  }

  try {
    await handleWebhookEvent(body);
  } catch (error) {
    // Still 200: a retry would hit the same problem, and handlers are idempotent anyway.
    console.error('[whatsapp] webhook handling failed:', error);
  }
  return res.sendStatus(200);
});

export default router;
