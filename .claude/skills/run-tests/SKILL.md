---
name: run-tests
description: Run the Amgel Jodi test suite on STAGE (web flows on 3 browsers, API security checks, Android UX review on the emulator) and produce the single HTML report in tests/reports/. Use when the user asks to run the tests, the test agent, or a test report. Manual only.
---

# Run the Amgel Jodi test suite

Everything runs against the **stage** database. Read `tests/README.md` (safety rules) and
`tests/android/README.md` (Android script) before starting. Never commit anything; reports are
git-ignored.

Arguments (optional, from the user's message): `web`, `security`, `android`, or a browser name
to run only that part; default is everything.

## 1. Preflight (stop and tell the user if any check fails)

1. `cd tests`. If `node_modules` is missing: `npm install`. If Playwright browsers are missing:
   `npx playwright install chromium webkit`.
2. If `tests/.state/prod-values.json` is missing, run `npm run seed:values` (read-only on prod,
   value lists only; already approved by the user).
3. Ports 3000/3001/3002: `lsof -nP -iTCP:3000 -iTCP:3001 -iTCP:3002 -sTCP:LISTEN`. If something
   is listening that this suite didn't start, the runner will check it is this repo's stage stack.
   If it is not (the runner stops with a "[safety]" message), **do not kill it**: tell the user
   which process holds the port and ask them to stop it.

## 2. Web + security

```bash
cd tests && npm run all -- --keep-stack --defer-rate-limits
```

This starts the stack on stage, proves it's stage, seeds (wipes stage, 50 personas), runs
`security`, then each browser with a DB reseed between, and writes
`tests/reports/<date_time>/report.html`. Note the run folder it prints (RUN_DIR).
It takes roughly 15–30 minutes. Test failures are expected output, not a reason to stop.

## 3. Android UX pass (skip if the user excluded it or no emulator/Android SDK is available)

Follow `tests/android/README.md` exactly:
- `export RUN_DIR=<run folder>`; `tests/android/adb.sh build` only if `client/amgel-jodi-android`
  changed since the APK was built (or the APK is missing); then `tests/android/adb.sh setup`.
- Reseed DB only first so Android starts from the seeded state: `npx tsx setup/seed-stage.ts --db-only`.
- Walk flows 1–14. Navigate with `adb.sh ui` / `tapText` (text, no image); screenshot only at the
  📸 checkpoints (≈55–60 total). Look at each screenshot with the Read tool and judge it as a user.
- Max 6 OTP logins. If the app says too many attempts, note it and wait for the 15-minute window.
- Write `$RUN_DIR/android/results.json` in the documented format, one entry per flow, with a
  finding for every problem (severity, plain-language title, what happened, screenshot).

## 4. Rate limits, report, cleanup

```bash
cd tests
npm run all -- --only=security-last --run-dir=<RUN_DIR>   # OTP rate limits (uses up the OTP window)
npm run all -- --only=report --run-dir=<RUN_DIR>          # rebuild report with Android results
npm run all -- --stop                                      # stop servers this suite started
```

## 5. Tell the user (short)

- Path to `report.html` (full path) and offer to open it (`open <path>`).
- Counts: findings by severity, tests passed/failed per area.
- The top 5 problems in plain words (security first), each with where it is.
- Anything skipped (e.g. Android not run, OTP window hit) and why.

Do not fix app code during a run. If the user wants fixes, that's a separate task.
