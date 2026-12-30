/**
 * Static checks on the server source (no servers needed). Catches risky patterns as soon
 * as they are added, e.g. a new route without authenticateToken.
 */
import { promises as fs } from 'fs';
import path from 'path';
import { test, expect, finding } from '../lib/fixtures.js';
import { REPO_ROOT } from '../lib/env.js';

const SRC = path.join(REPO_ROOT, 'server', 'src');

/** Routes that are public on purpose. Anything else without authenticateToken is reported. */
const PUBLIC_OK = new Set([
  'auth POST /otp/login', 'auth POST /google', 'auth GET /me', 'auth POST /logout',
  'otp POST /send', 'otp POST /verify', 'otp POST /resend', 'contact POST /',
  // Meta's webhook: GET needs the verify token, POST needs the X-Hub-Signature-256 HMAC
  // (security/whatsapp-webhook.spec.ts).
  'whatsappWebhook GET /', 'whatsappWebhook POST /',
]);

async function read(rel: string) {
  return fs.readFile(path.join(SRC, rel), 'utf8');
}

test('every non-public route uses authenticateToken', async () => {
  const dir = path.join(SRC, 'routes');
  const unprotected: string[] = [];
  for (const file of await fs.readdir(dir)) {
    if (!file.endsWith('.ts')) continue;
    const s = await fs.readFile(path.join(dir, file), 'utf8');
    const re = /router\.(get|post|put|patch|delete)\(\s*'([^']*)'\s*,([\s\S]*?)(async\s*\(|\(req)/g;
    for (const m of s.matchAll(re)) {
      const id = `${file.replace('.ts', '')} ${m[1].toUpperCase()} ${m[2]}`;
      if (!m[3].includes('authenticateToken') && !PUBLIC_OK.has(id)) unprotected.push(id);
    }
  }
  for (const r of unprotected) {
    finding({ kind: 'security', severity: 'high', title: `Route without login check: ${r}`, detail: 'No authenticateToken middleware. Note: the global auth middleware in index.ts is registered after the routes, so it never runs for them.' });
  }
  expect.soft(unprotected, 'unprotected routes').toEqual([]);
});

test('the global auth middleware is registered before the routes (or removed)', async () => {
  const s = await read('index.ts');
  const firstRoute = s.indexOf("app.use('/api/");
  const globalAuth = s.indexOf('return authenticateToken(req, res, next)');
  if (globalAuth > firstRoute && firstRoute > 0) {
    finding({
      kind: 'security', severity: 'low',
      title: 'Global auth middleware in index.ts is dead code',
      detail: 'It is registered after all /api routes, so it never runs. It gives a false sense of safety (e.g. kundali.ts says "auth enforced globally below"). Remove it or move it above the routes.',
    });
  }
});

test('secrets are not written to logs', async () => {
  const s = await read('routes/auth.ts');
  const logsBodyWithKey = /requestBody\s*=\s*\{[\s\S]{0,120}authkey[\s\S]{0,600}console\.log\(`curl[\s\S]{0,400}requestBody/i.test(s);
  if (logsBodyWithKey || /console\.log\([^)]*authkey/i.test(s)) {
    finding({
      kind: 'security', severity: 'medium',
      title: 'MSG91 auth key is printed to server logs',
      detail: 'routes/auth.ts logs a ready-to-run curl command containing MSG91_AUTH_KEY on every /auth/msg91/verify call. Anyone with log access gets the key.',
    });
  }
});

test('JWT secret has no hard-coded fallback', async () => {
  const s = await read('middleware/auth.ts');
  if (/JWT_SECRET\s*\|\|\s*'/.test(s)) {
    finding({
      kind: 'security', severity: 'medium',
      title: 'JWT secret falls back to a hard-coded value',
      detail: 'middleware/auth.ts uses a default string when JWT_SECRET is missing. If prod ever starts without it, anyone can forge logins. Fail at startup instead.',
    });
  }
});

test('no debug headers in responses', async () => {
  const s = await read('index.ts');
  if (s.includes("'X-Debug-Origin'")) {
    finding({ kind: 'security', severity: 'low', title: 'X-Debug-Origin debug middleware is active', detail: 'index.ts adds X-Debug-Origin (CLIENT_URL) to every response and logs every CORS request.' });
  }
});
