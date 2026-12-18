# Android UX pass (AI screenshot review)

Claude Code drives the stage build of the app on the emulator, looks at screenshots, and
judges the **experience**: sheets that don't open, missing back buttons, screens that don't
update after an action, blur rules, layout breakage. It is not an edge-case test (the web and
security suites do that). Run it through `/run-tests`; this file is the script it follows.

## Setup

```bash
export RUN_DIR=tests/reports/<this run>          # same folder as the web/security results
tests/android/adb.sh build    # only after app changes (stage APK → app/build/outputs/apk/stage/)
tests/android/adb.sh setup    # boots Medium_Phone_API_35, adb reverse 3000/3001/3002, installs APK
```

The stage build (`buildTypes.stage` in `client/amgel-jodi-android/app/build.gradle.kts`) loads
`http://localhost:3002/dashboard` and calls `http://localhost:3001/api`, which `adb reverse`
maps to the stage stack on the Mac. The stack must be running (`npm run all -- --keep-stack`).

## Rules

- **Screenshot budget: about 55–60 per run.** Navigate with `adb.sh ui` (text list of on-screen
  elements with tap coordinates) and `tapText`; take a screenshot only at the checkpoints below.
- **Logins use the real OTP** (stage code `1111`, typed into the native login screen). The server
  allows 5 OTP sends per phone number per 15 min, so log each persona in at most 4 times per run.
  If login shows "Please wait N minutes", record it, wait for the window, and continue.
- **Never upload photos or generate PDFs for seeded personas.** Registration uses a new phone.
  Biodata on Android is checked read-only (open page, see list/permissions), not generated.
- Avatars contain the text "XY · N / STAGE TEST PROFILE" near the bottom. That is part of the
  image, not app UI.
- Judge like a user: is it obvious what to do, does every action give feedback, can I always get
  back, does every screen show the new state after an action?

## Driving the app (learned on the first dry run)

- `adb.sh ui` lists native **and** WebView elements (card names, buttons like "View Full Profile",
  "Add to shortlist"), so most navigation needs no screenshot.
- `setup` turns the on-screen keyboard off: with it open, `ui` still reports buttons that sit
  under the keyboard and taps land on keys. Typing works without it. Use `adb.sh keyboard on`
  only to judge whether the keyboard covers a field (flow 11), then turn it off again.
- Login: `tapText "Log In"` → `tapText "Enter mobile number"` → `type 90000000NN` →
  `tapText "Send OTP"` → `type 1111` → `tapText "Verify and continue"`. Don't press Enter on the
  OTP field (it only hides the keyboard).
- The stage build shows two debug-only overlays: "🌐 Prod" (top right) and a "Debug Settings"
  gear (bottom right). They don't exist in the Play Store build; don't report them, and tap
  around them.
- Profiles created by the web tests (first name "Testfemale"/"Testmale"…) may show in Discover
  until the next reseed; Android starts with `seed-stage.ts --db-only` to avoid that.

## Personas (phone → OTP 1111)

| Persona | Phone | State |
|---|---|---|
| `android.userA` (Ganesh, M) | 919000000019 | verified; matched with Prajna (bg.f10); incoming request from Ramya (bg.f11) |
| `android.userB` (Rashmi, F) | 919000000033 | verified; incoming request from Vivek (bg.m1) |
| `android.unverifiedM` (Manoj, M) | 919000000020 | pending (unverified); incoming request from Lavanya (bg.f7) |
| new user | any `91900xxxxxxx` not in personas | no account yet |

Change verification during the pass with:
`cd tests && npx tsx -e "import('./lib/db.js').then(async m=>{await m.setVerification('u_stage_120','verified');await m.closeDb()})"`

## Flows and checkpoints (📸 = screenshot)

1. **Launch and login** (login 1: userA)
   splash → login screen 📸 → enter phone, OTP screen 📸 → wrong OTP? (skip: saves budget) →
   OTP 1111 → lands on Discover 📸. `adb.sh restart` → still logged in, no login screen 📸.
2. **Discover, filters, sort** (userA)
   cards render with photos (clear: verified) 📸 · filter sheet opens 📸, back button closes it ·
   age preset + location → Apply (n) shows count → results change 📸 · Clear All restores ·
   empty state (impossible filter) 📸 · sort sheet opens 📸 · choose "Age: Youngest First" →
   order changes and option highlighted 📸 · choose "Height: Tallest First" → order changes ·
   open a profile and come back → filter/sort still applied 📸.
3. **Profile view and back** (userA)
   open a profile: carousel swipes through all photos 📸 · in-app back button visible 📸 ·
   Android back returns to the same list position 📸 · last name/phone hidden (not connected).
4. **Favourites** (userA) star a profile → filled immediately · favourites-only view shows it 📸 ·
   unstar → disappears.
5. **Kundali** (userA, verified, viewing a verified woman with birth data, e.g. Divya/Bhavya)
   panel opens with score/tier/summary 📸 · viewing Shruti (no birth data) → clear message 📸.
6. **Biodata (read-only)** (userA) page opens, explains what it does, list/limits visible 📸 ·
   back works.
7. **Connections, both sides** (userA → userB)
   userA opens Rashmi → Connect → button changes immediately 📸 · Connections › Pending shows her 📸 ·
   counts match. Incoming tab shows Ramya; Unlocked shows Prajna with phone 📸.
   Logout (menu) 📸 → **login 2: userB** → bell badge shows new request 📸 · notifications list
   📸 → tap opens Ganesh's profile · Connections › Incoming shows Ganesh → Accept → moves to
   Unlocked immediately 📸 · Ganesh's profile now shows last name + phone 📸.
   **Login 3: userA** → Unlocked shows Rashmi with phone without manual refresh? 📸 · Pending no
   longer lists her.
8. **Notifications** (userA) bell badge = unread; open list 📸; mark all read clears badge 📸.
   Background push: `adb.sh key home`, have userB-side action create a notification
   (e.g. a fresh API request), check the system notification appears and tapping it opens the
   right screen 📸.
9. **Unverified experience** (login 4: android.unverifiedM)
   Discover: every card blurred 📸 · profile: exactly one blurred photo, carousel doesn't swipe to
   more 📸 · connections list photos blurred 📸 · notifications sender photo blurred (if any) ·
   favourites view blurred · own photos in Profile tab clear 📸 · kundali shows "verified only" 📸 ·
   biodata shows not-verified message 📸. No clear photo flashes while loading.
10. **Verification change (main pain point)** (still unverifiedM)
    set `u_stage_120` to `verified` in the DB (command above). Check, in order, and record which
    step finally shows clear photos / kundali / biodata:
    (a) nothing done (wait 10s) 📸 · (b) pull to refresh / reload 📸 · (c) switch tabs and back ·
    (d) `adb.sh restart` (close and reopen) 📸 · (e) logout + **login 5** 📸.
    Then set it back to `pending` and check the reverse after `restart` (does he still see clear
    photos?) 📸.
11. **Registration** (login 6: new phone)
    profile creation steps: errors shown for empty required fields 📸 · Back keeps values ·
    photo step → picker opens (camera and gallery options) 📸 → pick registration-photo.jpg
    from Pictures → preview 📸 · finish → lands on Discover/profile 📸 · new profile shows in
    Profile tab with the photo 📸.
12. **Edit profile** (new user from 11) edit a text field, save → shown on Profile tab 📸.
13. **Settings and sheets** (new user) delete-account modal opens 📸 → Cancel (nothing deleted) ·
    logout returns to login 📸.
14. **On every screen visited**: back button where expected, no stuck skeleton/spinner, no
    overlapping/cut-off text, keyboard doesn't cover the focused field, bottom nav visible where
    it should be. Note any problem with a screenshot.

## Output: `$RUN_DIR/android/results.json`

```json
{
  "device": "Medium_Phone_API_35 (Android 15)",
  "build": "stage, versionName 1.2.0",
  "startedAt": "2026-12-16T21:30:00Z",
  "flows": [
    {
      "id": "connections",
      "title": "7. Connections, both sides",
      "status": "pass | issue | fail | skipped",
      "notes": "Unlocked tab needed a pull-to-refresh after accept on userA's side.",
      "screenshots": ["android/shots/14-pending-tab.png"],
      "findings": [
        { "severity": "medium", "title": "Unlocked tab does not update after the other side accepts",
          "detail": "Ganesh had to pull to refresh to see Rashmi under Unlocked.",
          "screenshot": "android/shots/21-unlocked-stale.png" }
      ]
    }
  ]
}
```

Screenshot paths are relative to `$RUN_DIR`. Then rebuild the report:
`cd tests && npx tsx report/build-report.ts "$RUN_DIR"`.
