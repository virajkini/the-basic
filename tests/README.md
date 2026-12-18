# Amgel Jodi test suite

Stage-only tests for the web app, the API's security, and the Android app's experience.
Nothing here ever writes to prod. Results go to `tests/reports/<date_time>/report.html`
(git-ignored).

| Part | Folder | What it checks |
|---|---|---|
| Web flows | `web/` | Every user flow in the browser (Playwright): Mobile Chrome, Desktop Chrome, Mobile Safari |
| Security | `security/`, `security-last/` | Logged-out access, cross-user access, data leaks, abuse, rate limits |
| Android | `android/` | Major flows on the emulator, screenshots reviewed by Claude Code |
| Report | `report/` | Builds the single HTML report |

## Running

Use the `/run-tests` skill in Claude Code. It does everything below and the Android pass.
By hand:

```bash
cd tests
npm install                 # once
npx playwright install chromium webkit   # once
npm run seed:values         # once: read-only value lists from prod → .state/prod-values.json
npm run all                 # start stack on stage → seed → security → 3 browsers → report
npm run all -- --only=security          # or: web, web-mobile-chrome, …
npm run all -- --keep-stack             # leave servers running (for the Android pass)
```

`npm run all` starts server (3001), home (3000) and app (3002) itself, with `APP_ENV=stage` and
PostHog pointed at a dead address. If something is already on those ports it reuses it, but
first proves it is serving the stage database, otherwise it stops.

## Safety rules (do not break these)

1. **Stage database only.** `lib/env.ts` and `lib/db.ts` refuse any database except `amgeljodi_stage`.
   Prod is only read once, by `setup/collect-prod-values.ts` (value lists, no personal data).
2. **S3 is the prod bucket.** The server has a stage-only guard (`server/src/config/stageS3Guard.ts`):
   on stage it only writes/deletes inside stage users' folders (`u_stage_*`, `u_stg_*`).
   Test code never deletes from S3.
3. **Never upload or delete photos/PDFs for the 50 seeded personas.** The server shows photos and
   PDFs by listing S3 folders, so anything added there would stay forever and change later runs.
   Use `createFreshUser()` (new `u_stg_` folder every time) for uploads, PDFs and account deletion.
4. **OTP budget.** Per phone number, the server allows 5 OTP sends and 10 verify attempts per
   15 minutes, and cancels an OTP after 5 wrong guesses. Log in with
   `loginAs()` (minted token). Only the login spec uses the real OTP flow (one login per browser).
   Rate-limit tests live in `security-last/` and run after everything else.
5. **No paid APIs.** Kundali results for every seeded pair are pre-seeded, so the astrology and
   geocoding APIs are never called. Don't open kundali for fresh users with birth data.

## Data

`setup/seed-stage.ts` wipes stage and creates 50 profiles (`setup/personas.ts`):
`u_stage_101…150`, phones `919000000001…050`, OTP `1111`. Each persona has a **role** and belongs
to exactly one spec file, so spec files can run in parallel without touching each other.
Background profiles (`bg.*`) only fill Discover: never change them.

Seeded connections (`SEEDED_CONNECTIONS` in personas.ts) give `tabs.viewerM` one row in every
connections tab, `notif.userM` unread notifications, and the Android users a match plus requests.

## Writing tests

```ts
import { test, expect, finding, observe, snap, persona } from '../lib/fixtures.js';
import { clearConnectionsFor, setVerification } from '../lib/db.js';
import { createFreshUser } from '../lib/fresh.js';

test('sending a request moves it to Pending', async ({ page, loginAs }) => {
  const me = persona('conn.sender');
  await clearConnectionsFor([me.userId]);   // reset YOUR personas at the start of the test
  await loginAs(me);
  await page.goto('/dashboard');
  …
  if (somethingLooksWrong) {
    finding({ kind: 'ux', severity: 'medium', title: 'Pending tab does not update after sending', detail: '…',
              screenshot: await snap(page, 'pending-tab') });
  }
});
```

- `loginAs(role | persona, claims?)`: sets the login cookie (a minted JWT, same as the server's).
  The token holds only `userId` + `authProvider`; the server reads verified/gender/etc. from the DB.
  Extra claims (`{ verified: true }`) are ignored by the server; tests use them to prove that.
- `api.as(role).get('/profiles/discover')`: API calls as a persona; `api.anon()`, `api.withToken(t)`.
- `finding()`: a problem for the report (security / ux / bug / data, with severity). Use `expect.soft`
  as well if the test should fail.
- `observe(title, detail)`: a neutral measurement (e.g. "verified badge appears only after re-login").
- `snap(page, name)`: screenshot attached to the test and shown in the report.
- Selectors: the app has no `data-testid`s. Use roles, labels and visible text taken from the source.
  Don't change app code to make a test pass.
- Reset state at the start of each test, not at the end (a failed test must not break the next run).

## Keeping tests current

Run `/check-tests` after changes land on `main`. It diffs from the last commit it checked
(`tests/.state/last-checked-commit`), maps changed files to test areas, and proposes test updates.
