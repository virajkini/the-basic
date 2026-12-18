---
name: check-tests
description: Decide whether the Amgel Jodi test suite (tests/) needs updating for the changes merged to main since the last check, then update the tests. Use when the user asks to check, update or sync the tests after changes. Manual only.
---

# Check whether tests need updating

Compares `main` with the last commit this skill checked, works out which test areas the
changes touch, and updates the tests so they match the app again (or adds tests for new
behaviour). Never commits; the user reviews the changes.

## 1. What changed

```bash
cd tests
git fetch origin main
BASE=$(cat .state/last-checked-commit 2>/dev/null)   # missing → ask the user which commit to start from
HEAD_MAIN=$(git rev-parse --short origin/main)
git log --oneline "$BASE..origin/main"
git diff --stat "$BASE..origin/main" -- ../server ../client
```

If nothing under `server/` or `client/` changed: say so, update `.state/last-checked-commit`
to `$HEAD_MAIN`, stop.

## 2. Map changed files to test areas

| Changed path | Test files to review |
|---|---|
| `server/src/routes/*.ts`, `server/src/middleware/*` | `security/routes.ts` (route list), `security/*.spec.ts`, `security/static.spec.ts` (`PUBLIC_OK`) |
| `server/src/routes/profiles.ts`, `services/profileManager.ts`, `validation/profilePayload.ts` | `security/data-exposure.spec.ts`, `security/abuse.spec.ts`, `web/discover.spec.ts`, `web/filters-sort.spec.ts`, `web/profile-view.spec.ts`, `web/registration.spec.ts`, `web/profile-edit.spec.ts` |
| `server/src/routes/connections.ts`, `services/connectionManager.ts`, `services/quotaManager.ts` | `web/connections.spec.ts`, `web/connection-tabs.spec.ts`, `security/idor.spec.ts`, `security/abuse.spec.ts` |
| `server/src/routes/notifications.ts`, `services/notificationManager.ts`, `services/sseManager.ts` | `web/notifications.spec.ts` |
| `server/src/routes/files.ts`, `services/fileManager.ts`, `config/stageS3Guard.ts` | `security/data-exposure.spec.ts` (photos), `lib/fresh.ts`, `web/profile-edit.spec.ts` |
| `server/src/routes/profilePdf.ts`, `services/profilePdf*` | `web/biodata.spec.ts` |
| `server/src/routes/kundali.ts`, `services/kundali*` | `web/kundali.spec.ts`, `setup/seed-stage.ts` (seeded kundali docs) |
| `server/src/routes/auth.ts`, `routes/otp.ts`, `middleware/auth.ts`, `otpRateLimit.ts` | `security/auth.spec.ts`, `security-last/rate-limits.spec.ts`, `web/login.spec.ts`, `web/session.spec.ts`, `lib/auth.ts` (token shape) |
| `server/src/models/*` | `setup/seed-stage.ts`, `setup/personas.ts`, `lib/db.ts` |
| `client/amgel-jodi-app/**` | the web spec for that screen (selectors use visible text: grep the spec for changed strings), `web/navigation.spec.ts`, `web/sheets-banners.spec.ts` |
| `client/amgel-jodi-home/**` | `web/login.spec.ts`, `web/home-site.spec.ts` |
| `client/amgel-jodi-android/**` | `android/README.md` flows/checkpoints; note that the stage APK must be rebuilt (`adb.sh build`) |

Also always run the route check: list routes from the server (the regex in
`security/static.spec.ts`) and compare with `security/routes.ts`; add or remove entries.

## 3. Decide per area

For each affected area, read the diff and the matching spec(s), then decide:
- **No change**: the change doesn't affect anything the tests check. Say why in one line.
- **Update**: a selector/text/route/field/rule the test relies on changed. Edit the test.
- **Add**: new behaviour (new route, screen, sheet, filter, rule) has no test. Write one, following
  `tests/README.md` (persona ownership, fresh users for uploads/PDFs, OTP budget, findings).
- **Fixed finding**: a change fixes something the suite reports as a finding; turn the soft check
  into a strict one so it can't come back.

New personas: add them at the end of `setup/personas.ts` (never renumber existing ones).

## 4. Verify

Run only the affected specs against stage (stack must be up: `npm run all -- --only=security --keep-stack`
starts it, or reuse a running stage stack):
`RUN_DIR=$(mktemp -d) PW_LABEL=check npx playwright test --project=web-mobile-chrome web/<file>.spec.ts`
and `npx tsc --noEmit`. A failure caused by an app bug is fine (it's a finding); a failure caused by
the test is not.

## 5. Report and record

Tell the user, briefly: commits checked, a table of area → decision (no change / updated / added)
with one-line reasons, files changed, verification result. Leave changes uncommitted.
After the user confirms, write `$HEAD_MAIN` to `tests/.state/last-checked-commit`.
