/**
 * Builds ONE self-contained HTML report for a run:   tsx report/build-report.ts <RUN_DIR>
 *
 * Inputs (all inside RUN_DIR):
 *   results/<label>.json     Playwright JSON per project (security, web-*, security-last)
 *   android/results.json     written by the Android pass (see android/README.md), optional
 *   run-meta.json            branch, commit, times
 * Output: RUN_DIR/report.html (screenshots embedded, shrunk)
 */
import { promises as fs, existsSync } from 'fs';
import path from 'path';
import sharp from 'sharp';

type Severity = 'critical' | 'high' | 'medium' | 'low';
const SEV_ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];

interface Finding { kind: string; severity: Severity; title: string; detail?: string; screenshot?: string; where: Set<string>; tests: Set<string> }
interface Observation { title: string; detail: string; where: Set<string> }
interface Row { project: string; file: string; title: string; status: string; error?: string; shots: string[]; ms: number }

interface AndroidFlow {
  id: string; title: string; status: 'pass' | 'fail' | 'issue' | 'skipped';
  notes?: string; screenshots?: string[];
  findings?: Array<{ severity: Severity; title: string; detail?: string; screenshot?: string }>;
}
interface AndroidResults { device?: string; build?: string; startedAt?: string; flows: AndroidFlow[] }

const runDir = path.resolve(process.argv[2] ?? '.');
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

async function img(file: string | undefined, width = 360): Promise<string> {
  if (!file) return '';
  const abs = path.isAbsolute(file) ? file : path.join(runDir, file);
  if (!existsSync(abs)) return '';
  try {
    const buf = await sharp(abs).resize({ width, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
    return `<img loading="lazy" src="data:image/jpeg;base64,${buf.toString('base64')}" alt="">`;
  } catch {
    return '';
  }
}

async function main() {
  const meta = existsSync(path.join(runDir, 'run-meta.json'))
    ? JSON.parse(await fs.readFile(path.join(runDir, 'run-meta.json'), 'utf8')) : {};
  const findings = new Map<string, Finding>();
  const observations = new Map<string, Observation>();
  const rows: Row[] = [];

  const resultsDir = path.join(runDir, 'results');
  const files = existsSync(resultsDir) ? (await fs.readdir(resultsDir)).filter((f) => f.endsWith('.json')) : [];

  for (const f of files) {
    const label = f.replace('.json', '');
    const json = JSON.parse(await fs.readFile(path.join(resultsDir, f), 'utf8'));
    const walk = (suite: any, file: string) => {
      const specFile = suite.file ?? file;
      for (const spec of suite.specs ?? []) {
        for (const t of spec.tests ?? []) {
          const last = t.results?.[t.results.length - 1] ?? {};
          const status = t.status === 'expected' ? 'passed' : t.status === 'skipped' ? 'skipped' : t.status === 'flaky' ? 'flaky' : 'failed';
          const shots = (last.attachments ?? []).filter((a: any) => a.contentType === 'image/png' && a.path).map((a: any) => a.path);
          rows.push({
            project: label, file: specFile, title: [...(suite.title && suite.title !== specFile ? [suite.title] : []), spec.title].join(' › '),
            status, error: last.error?.message ? stripAnsi(last.error.message).split('\n').slice(0, 4).join('\n') : undefined,
            shots, ms: last.duration ?? 0,
          });
          for (const a of t.annotations ?? []) {
            try {
              const d = JSON.parse(a.description);
              if (a.type === 'finding') {
                const key = `${d.kind}|${d.title}`;
                const ex = findings.get(key) ?? { ...d, where: new Set(), tests: new Set() };
                ex.where.add(label); ex.tests.add(spec.title);
                if (!ex.screenshot && shots[0]) ex.screenshot = shots[0];
                findings.set(key, ex);
              } else if (a.type === 'observation') {
                const key = `${d.title}|${d.detail}`;
                const ex = observations.get(key) ?? { ...d, where: new Set() };
                ex.where.add(label);
                observations.set(key, ex);
              }
            } catch { /* not ours */ }
          }
        }
      }
      for (const s of suite.suites ?? []) walk(s, specFile);
    };
    for (const s of json.suites ?? []) walk(s, s.file);
  }

  // Android pass
  let android: AndroidResults | null = null;
  const aFile = path.join(runDir, 'android', 'results.json');
  if (existsSync(aFile)) {
    android = JSON.parse(await fs.readFile(aFile, 'utf8'));
    for (const flow of android!.flows) {
      for (const fd of flow.findings ?? []) {
        const key = `ux|${fd.title}`;
        const ex = findings.get(key) ?? { kind: 'ux', ...fd, where: new Set(), tests: new Set() };
        ex.where.add('android'); ex.tests.add(flow.title);
        findings.set(key, ex);
      }
    }
  }

  const sorted = [...findings.values()].sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity));
  const security = sorted.filter((f) => f.kind === 'security');
  const ux = sorted.filter((f) => f.kind !== 'security');
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const sevCount = (s: Severity) => sorted.filter((f) => f.severity === s).length;

  const findingCard = async (f: Finding) => `
    <div class="finding sev-${f.severity}">
      <div class="f-head"><span class="badge ${f.severity}">${f.severity}</span><strong>${esc(f.title)}</strong></div>
      ${f.detail ? `<p>${esc(f.detail)}</p>` : ''}
      <p class="where">Seen in: ${esc([...f.where].join(', '))} · Test: ${esc([...f.tests].slice(0, 3).join('; '))}</p>
      ${f.screenshot ? `<details class="shot"><summary>Screenshot</summary><div class="shots">${await img(f.screenshot)}</div></details>` : ''}
    </div>`;
  // Critical/high/medium are listed in full; low ones are folded into one list to keep the page short.
  const findingList = async (list: Finding[]) => {
    const main = list.filter((f) => f.severity !== 'low');
    const low = list.filter((f) => f.severity === 'low');
    return (await Promise.all(main.map(findingCard))).join('') +
      (low.length ? `<details class="low"><summary>${low.length} low-severity ${low.length === 1 ? 'item' : 'items'}</summary>${(await Promise.all(low.map(findingCard))).join('')}</details>` : '');
  };
  const localTime = (iso?: string, withDate = true) => iso ? new Date(iso).toLocaleString('en-GB', withDate
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { hour: '2-digit', minute: '2-digit' }) : '';

  // results by area
  const areas = new Map<string, Map<string, { p: number; f: number; s: number }>>();
  const projects = [...new Set(rows.map((r) => r.project))];
  for (const r of rows) {
    const area = path.basename(r.file).replace('.spec.ts', '');
    const m = areas.get(area) ?? new Map();
    const c = m.get(r.project) ?? { p: 0, f: 0, s: 0 };
    if (r.status === 'passed') c.p++; else if (r.status === 'skipped') c.s++; else c.f++;
    m.set(r.project, c); areas.set(area, m);
  }
  const areaTable = `<table><thead><tr><th>Area</th>${projects.map((p) => `<th>${esc(p)}</th>`).join('')}</tr></thead><tbody>
    ${[...areas.entries()].sort().map(([area, m]) => `<tr><td>${esc(area)}</td>${projects.map((p) => {
      const c = m.get(p); if (!c) return '<td class="na">–</td>';
      return `<td class="${c.f ? 'bad' : 'good'}">${c.f ? `${c.f} failed · ` : ''}${c.p} passed${c.s ? ` · ${c.s} skipped` : ''}</td>`;
    }).join('')}</tr>`).join('')}
  </tbody></table>`;

  const failures = rows.filter((r) => r.status === 'failed' || r.status === 'flaky');
  const failureHtml = (await Promise.all(failures.map(async (r) => `
    <details><summary><span class="badge fail">${esc(r.project)}</span> ${esc(path.basename(r.file))} › ${esc(r.title)}</summary>
      <pre>${esc(r.error ?? 'No message')}</pre>
      <div class="shots">${(await Promise.all(r.shots.slice(0, 2).map((s) => img(s, 300)))).join('')}</div>
    </details>`))).join('');

  const androidHtml = android ? `
    <h2>Android app (${esc(android.device ?? 'emulator')})</h2>
    <table><thead><tr><th>Flow</th><th>Result</th><th>Notes</th></tr></thead><tbody>
    ${android.flows.map((f) => `<tr><td>${esc(f.title)}</td><td class="${f.status === 'pass' ? 'good' : f.status === 'skipped' ? 'na' : 'bad'}">${esc(f.status)}</td><td>${esc(f.notes ?? '')}</td></tr>`).join('')}
    </tbody></table>
    ${(await Promise.all(android.flows.filter((f) => f.screenshots?.length).map(async (f) => `
      <details><summary>${esc(f.title)}: screenshots</summary><div class="shots">${(await Promise.all(f.screenshots!.map((s) => img(s, 220)))).join('')}</div></details>`))).join('')}
  ` : '<h2>Android app</h2><p class="muted">Not run in this report (run /run-tests with the emulator to add it).</p>';

  const obsHtml = [...observations.values()].map((o) => `<li><strong>${esc(o.title)}</strong>: ${esc(o.detail)} <span class="muted">(${esc([...o.where].join(', '))})</span></li>`).join('');

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Amgel Jodi test report · ${esc(localTime(meta.startedAt))}</title>
<style>
  :root { --bg:#fafaf9; --card:#fff; --ink:#1c1917; --muted:#78716c; --line:#e7e5e4;
          --crit:#b91c1c; --high:#ea580c; --med:#ca8a04; --low:#64748b; --good:#15803d; --bad:#b91c1c; }
  * { box-sizing: border-box; }
  body { margin:0; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; background:var(--bg); color:var(--ink); }
  main { max-width: 1100px; margin: 0 auto; padding: 32px 20px 80px; }
  h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 36px 0 12px; border-bottom:1px solid var(--line); padding-bottom:6px; }
  .muted, .where { color: var(--muted); font-size: 13px; }
  .stats { display:grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap:10px; margin: 20px 0; }
  .stat { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .stat b { display:block; font-size: 24px; } .stat span { color:var(--muted); font-size:13px; }
  .finding { background:var(--card); border:1px solid var(--line); border-left:4px solid var(--low); border-radius:8px; padding:12px 14px; margin:10px 0; }
  .finding p { margin: 6px 0 0; }
  .sev-critical { border-left-color: var(--crit); } .sev-high { border-left-color: var(--high); } .sev-medium { border-left-color: var(--med); }
  .f-head { display:flex; gap:10px; align-items:center; }
  .badge { font-size:11px; text-transform:uppercase; letter-spacing:.04em; font-weight:700; padding:2px 8px; border-radius:99px; background:#e7e5e4; color:#44403c; white-space:nowrap; }
  .badge.critical { background:#fee2e2; color:var(--crit); } .badge.high { background:#ffedd5; color:var(--high); }
  .badge.medium { background:#fef9c3; color:#854d0e; } .badge.low { background:#f1f5f9; color:var(--low); } .badge.fail { background:#fee2e2; color:var(--bad); }
  table { width:100%; border-collapse: collapse; background:var(--card); border:1px solid var(--line); border-radius:8px; overflow:hidden; font-size:14px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align: top; }
  th { background:#f5f5f4; font-weight:600; } td.good { color:var(--good); } td.bad { color:var(--bad); font-weight:600; } td.na { color:var(--muted); }
  details { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:8px 12px; margin:6px 0; }
  summary { cursor:pointer; } pre { white-space: pre-wrap; font-size:12px; background:#f5f5f4; padding:10px; border-radius:6px; }
  .shots { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; } .shots img { border:1px solid var(--line); border-radius:6px; max-width:100%; }
  details.shot { border:none; padding:0; margin:6px 0 0; background:none; } details.shot summary { font-size:12px; color:var(--muted); }
  details.low > summary { font-weight:600; }
  ul { padding-left: 20px; } li { margin: 6px 0; }
</style></head><body><main>
  <h1>Amgel Jodi test report</h1>
  <div class="muted">${esc(localTime(meta.startedAt))} → ${esc(localTime(meta.finishedAt, false))} ·
    branch <b>${esc(meta.branch)}</b> @ ${esc(meta.commit)}${meta.dirty ? ' (uncommitted changes)' : ''} · stage database</div>

  <div class="stats">
    <div class="stat"><b style="color:var(--crit)">${sevCount('critical')}</b><span>critical</span></div>
    <div class="stat"><b style="color:var(--high)">${sevCount('high')}</b><span>high</span></div>
    <div class="stat"><b style="color:#854d0e">${sevCount('medium')}</b><span>medium</span></div>
    <div class="stat"><b>${sevCount('low')}</b><span>low</span></div>
    <div class="stat"><b style="color:var(--good)">${count('passed')}</b><span>tests passed</span></div>
    <div class="stat"><b style="color:var(--bad)">${count('failed') + count('flaky')}</b><span>tests failed</span></div>
  </div>

  <h2>Security problems (${security.length})</h2>
  ${security.length ? await findingList(security) : '<p class="muted">None found.</p>'}

  <h2>Experience and bugs (${ux.length})</h2>
  ${ux.length ? await findingList(ux) : '<p class="muted">None found.</p>'}

  ${obsHtml ? `<h2>Measurements</h2><details><summary>${observations.size} measurements and notes (timings, what the server returned, how screens behaved)</summary><ul>${obsHtml}</ul></details>` : ''}

  ${androidHtml}

  <h2>Results by area</h2>
  ${rows.length ? areaTable : '<p class="muted">No web/security results in this run.</p>'}

  ${failures.length ? `<h2>Failed tests (${failures.length})</h2><details><summary>Show the ${failures.length} failed tests with error details</summary>${failureHtml}</details>` : ''}
</main></body></html>`;

  await fs.writeFile(path.join(runDir, 'report.html'), html);
  console.log(`Report written: ${path.join(runDir, 'report.html')} (${sorted.length} findings, ${rows.length} tests)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
