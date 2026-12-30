/**
 * The login redirect URL and the `next` allow-list, checked directly (no browser).
 * Prod's NEXT_PUBLIC_HOME_URL ends in "/", local's doesn't: both must give one slash.
 * (A trailing slash once produced https://amgeljodi.com//?next=… which is a 404.)
 */
import { test, expect } from '../lib/fixtures.js';
import { readFileSync } from 'fs';
import path from 'path';
import ts from 'typescript';
import { REPO_ROOT } from '../lib/env.js';

// Load the app's real helper file (transpiled here; the app package can't be imported as ESM).
type ReturnPathModule = typeof import('../../client/amgel-jodi-app/lib/returnPath.js');
function loadAppReturnPath(): ReturnPathModule {
  const src = readFileSync(path.join(REPO_ROOT, 'client/amgel-jodi-app/lib/returnPath.ts'), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} as Record<string, unknown> };
  new Function('module', 'exports', js)(module, module.exports);
  return module.exports as unknown as ReturnPathModule;
}
const { homeLoginUrl, safeReturnPath } = loadAppReturnPath();

test('login redirect URL has a single slash whatever the home URL looks like', () => {
  for (const home of ['https://amgeljodi.com', 'https://amgeljodi.com/', 'https://amgeljodi.com//', 'http://localhost:3000']) {
    const base = home.replace(/\/+$/, '');
    expect(homeLoginUrl(home, '/connections?r=abc'), home).toBe(`${base}/?next=%2Fconnections%3Fr%3Dabc`);
    expect(homeLoginUrl(home, null), home).toBe(`${base}/`);
    expect(homeLoginUrl(home, '/settings')).not.toContain('//?');
  }
});

test('next allow-list', () => {
  expect(safeReturnPath('/connections?tab=awaiting&r=abc')).toBe('/connections?tab=awaiting&r=abc');
  for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/\t/evil.com', '/admin', '/connectionsX', 'connections', '']) {
    expect(safeReturnPath(bad), JSON.stringify(bad)).toBeNull();
  }
});
