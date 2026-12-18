/**
 * Playwright config. Normally driven by run.ts (npm run all), which:
 *   starts the stack on stage → seeds → runs security → runs each browser (reseeding between) → builds the report.
 *
 * Env set by run.ts:
 *   RUN_DIR   tests/reports/<timestamp>   (all output for this run)
 *   PW_LABEL  security | web-mobile-chrome | web-desktop-chrome | web-mobile-safari
 */
import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { env, REPORTS_DIR } from './lib/env.js';

const RUN_DIR = process.env.RUN_DIR || path.join(REPORTS_DIR, 'adhoc');
const LABEL = process.env.PW_LABEL || 'adhoc';

export default defineConfig({
  testDir: '.',
  outputDir: path.join(RUN_DIR, 'artifacts', LABEL),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // tests inside a file run in order (they share personas)
  workers: 3,           // spec files run in parallel; each owns its personas
  retries: 0,           // a flaky UX is a finding, not something to hide
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(RUN_DIR, 'results', `${LABEL}.json`) }],
  ],
  use: {
    baseURL: env.appUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    {
      name: 'security',
      testDir: './security',
      use: { baseURL: env.apiUrl },
    },
    {
      // Runs after the web tests: it uses up this IP's OTP verify allowance for 15 minutes.
      name: 'security-last',
      testDir: './security-last',
      use: { baseURL: env.apiUrl },
    },
    {
      name: 'web-mobile-chrome',
      testDir: './web',
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'web-desktop-chrome',
      testDir: './web',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'web-mobile-safari',
      testDir: './web',
      use: { ...devices['iPhone 14'] },
    },
  ],
});
