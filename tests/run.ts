/**
 * Test run orchestrator.   npm run all  [-- options]
 *
 *   --only=security | web | web-mobile-chrome | web-desktop-chrome | web-mobile-safari | security-last | report
 *   --no-seed            skip the full seed at the start (data must already be seeded)
 *   --keep-stack         leave servers running afterwards (needed before the Android pass)
 *   --defer-rate-limits  skip security-last (OTP rate limits). The Android pass logs in with real
 *                        OTPs, so /run-tests runs security-last only after Android is done.
 *   --run-dir=PATH       reuse an existing run folder (used by the Android pass to add results)
 *   --stop               stop the servers a previous --keep-stack run left running (only those)
 *
 * Steps: start server/home/app on STAGE → prove it is stage → seed → security tests →
 * each browser (DB reseed between, so every browser starts from identical data) → HTML report.
 */
import { spawn, execSync, type ChildProcess } from 'child_process';
import { openSync, promises as fs } from 'fs';
import path from 'path';
import { tokenFor } from './lib/auth.js';
import { env, REPO_ROOT, REPORTS_DIR, STATE_DIR, TESTS_DIR } from './lib/env.js';
import { persona } from './setup/personas.js';

const args = new Map(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'] as const;
}));
const only = args.get('only');
const WEB_PROJECTS = ['web-mobile-chrome', 'web-desktop-chrome', 'web-mobile-safari'];

// Folder name in local time, e.g. 2026-12-16_2153.
const now = new Date();
const pad = (n: number) => String(n).padStart(2, '0');
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
const RUN_DIR = args.get('run-dir') ?? path.join(REPORTS_DIR, stamp);
const children: ChildProcess[] = [];

/** Never let test traffic reach the real PostHog project. */
const DEAD_POSTHOG = 'http://127.0.0.1:9';

const SERVICES = [
  {
    name: 'server', port: 3001, url: 'http://localhost:3001/health',
    cwd: path.join(REPO_ROOT, 'server'), cmd: 'npm', argv: ['run', 'dev'],
    env: { APP_ENV: 'stage', NODE_ENV: 'development' },
  },
  {
    name: 'home', port: 3000, url: env.homeUrl,
    cwd: path.join(REPO_ROOT, 'client', 'amgel-jodi-home'), cmd: 'npm', argv: ['run', 'dev'],
    env: { NEXT_PUBLIC_API_BASE_URL: env.apiUrl, NEXT_PUBLIC_APP_URL: env.appUrl, NEXT_PUBLIC_POSTHOG_HOST: DEAD_POSTHOG },
  },
  {
    name: 'app', port: 3002, url: `${env.appUrl}/dashboard`,
    cwd: path.join(REPO_ROOT, 'client', 'amgel-jodi-app'), cmd: 'npm', argv: ['run', 'dev'],
    env: { NEXT_PUBLIC_API_BASE_URL: env.apiUrl, NEXT_PUBLIC_HOME_URL: env.homeUrl, NEXT_PUBLIC_POSTHOG_HOST: DEAD_POSTHOG },
  },
];

async function isUp(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return r.status < 500;
  } catch {
    return false;
  }
}

async function waitUp(url: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await isUp(url)) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function startStack(): Promise<string[]> {
  await fs.mkdir(path.join(RUN_DIR, 'logs'), { recursive: true });
  const notes: string[] = [];
  for (const s of SERVICES) {
    if (await isUp(s.url)) {
      notes.push(`${s.name}: reused the one already running on :${s.port}`);
      continue;
    }
    // Log straight to a file (not through this process), so servers kept alive with
    // --keep-stack keep working after the runner exits.
    const out = openSync(path.join(RUN_DIR, 'logs', `${s.name}.log`), 'a');
    const child = spawn(s.cmd, s.argv, {
      cwd: s.cwd, env: { ...process.env, ...s.env }, detached: true, stdio: ['ignore', out, out],
    });
    if (args.get('keep-stack') === 'true') child.unref();
    children.push(child);
    notes.push(`${s.name}: started on :${s.port} (log: logs/${s.name}.log)`);
  }
  for (const s of SERVICES) await waitUp(s.url, 240_000);
  return notes;
}

/** Proves the API on :3001 serves the STAGE database (stage persona exists; prod would 404). */
async function assertStageServer(): Promise<void> {
  const p = persona('conn.sender');
  const r = await fetch(`${env.apiUrl}/profiles/${p.userId}`, {
    headers: { Cookie: `accessToken=${tokenFor(p)}` },
  });
  const body = await r.json().catch(() => ({}));
  const firstName = body?.profile?.firstName ?? body?.firstName;
  if (r.status !== 200 || firstName !== p.firstName) {
    throw new Error(
      `[safety] The API on :3001 is NOT serving the stage database (GET own stage profile → ${r.status}). ` +
      'Stop whatever is running on :3001 or start it with APP_ENV=stage. Nothing was run.',
    );
  }
}

/** Next dev compiles pages on first hit; warm them so the first test does not time out. */
async function warmPages(): Promise<void> {
  const pages = [
    `${env.homeUrl}/`, `${env.appUrl}/dashboard`, `${env.appUrl}/profile`, `${env.appUrl}/connections`,
    `${env.appUrl}/notifications`, `${env.appUrl}/settings`, `${env.appUrl}/profile-pdf`,
  ];
  const cookie = `accessToken=${tokenFor(persona('discover.viewerM'))}`;
  await Promise.all(pages.map((u) => fetch(u, { headers: { Cookie: cookie } }).catch(() => null)));
}

function sh(cmd: string, extraEnv: Record<string, string> = {}): boolean {
  try {
    execSync(cmd, { cwd: TESTS_DIR, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
    return true;
  } catch {
    return false; // test failures are expected output, not a crash
  }
}

const PIDS_FILE = path.join(STATE_DIR, 'stack-pids.json');

function stopStack(): void {
  for (const c of children) {
    try { if (c.pid) process.kill(-c.pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

/** Remember the process groups we started, so --stop can end exactly those later. */
async function rememberStack(): Promise<void> {
  const pids = children.map((c) => c.pid).filter(Boolean);
  if (!pids.length) return;
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.writeFile(PIDS_FILE, JSON.stringify({ pids, at: new Date().toISOString() }));
}

async function stopRemembered(): Promise<void> {
  const saved = await fs.readFile(PIDS_FILE, 'utf8').then(JSON.parse).catch(() => null);
  if (!saved) { console.log('No servers recorded from an earlier --keep-stack run.'); return; }
  for (const pid of saved.pids as number[]) {
    try { process.kill(-pid, 'SIGTERM'); console.log(`Stopped process group ${pid}`); } catch { /* gone */ }
  }
  await fs.rm(PIDS_FILE, { force: true });
}

async function main() {
  if (args.get('stop') === 'true') return stopRemembered();
  if (only === 'report') {
    sh(`npx tsx report/build-report.ts "${RUN_DIR}"`);
    return;
  }
  await fs.mkdir(path.join(RUN_DIR, 'results'), { recursive: true });
  const meta: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    branch: execSync('git branch --show-current', { cwd: REPO_ROOT }).toString().trim(),
    commit: execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT }).toString().trim(),
    dirty: execSync('git status --porcelain', { cwd: REPO_ROOT }).toString().trim().length > 0,
  };

  meta.stack = await startStack();
  await assertStageServer();      // before ANY seeding or testing
  if (args.get('no-seed') !== 'true' && only !== 'security-last') {
    if (!sh('npx tsx setup/seed-stage.ts')) throw new Error('Seed failed');
    await assertStageServer();
  }
  await warmPages();

  const env2 = { RUN_DIR };
  const ran: string[] = [];
  if (!only || only === 'security') {
    sh('npx playwright test --project=security', { ...env2, PW_LABEL: 'security' });
    ran.push('security');
  }
  const webs = !only ? WEB_PROJECTS : only === 'web' ? WEB_PROJECTS : WEB_PROJECTS.filter((p) => p === only);
  for (const [i, project] of webs.entries()) {
    if (i > 0 || ran.length) sh('npx tsx setup/seed-stage.ts --db-only');
    sh(`npx playwright test --project=${project}`, { ...env2, PW_LABEL: project });
    ran.push(project);
  }

  const runRateLimits = only === 'security-last' || ((!only || only === 'security') && args.get('defer-rate-limits') !== 'true');
  if (runRateLimits) {
    sh('npx playwright test --project=security-last', { ...env2, PW_LABEL: 'security-last' });
    ran.push('security-last');
  }

  // Merge with an existing run folder (e.g. security-last added after the Android pass).
  const metaFile = path.join(RUN_DIR, 'run-meta.json');
  const previous = await fs.readFile(metaFile, 'utf8').then(JSON.parse).catch(() => null);
  if (previous) {
    meta.startedAt = previous.startedAt;
    ran.unshift(...(previous.projects ?? []).filter((p: string) => !ran.includes(p)));
  }
  meta.finishedAt = new Date().toISOString();
  meta.projects = ran;
  await fs.writeFile(metaFile, JSON.stringify(meta, null, 2));
  sh(`npx tsx report/build-report.ts "${RUN_DIR}"`);
  console.log(`\nReport: ${path.join(RUN_DIR, 'report.html')}`);
}

main()
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(async () => {
    if (args.get('keep-stack') === 'true') await rememberStack();
    else stopStack();
  });
