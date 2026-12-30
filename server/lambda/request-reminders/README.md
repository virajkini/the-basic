# request-reminders Lambda

Nightly job, 7:30 PM IST:

1. **Off switch.** If `job_controls` → `request_reminders.paused` is true, it stops: no messages,
   no expiry, no report. Switch it in the admin panel (Admin → Jobs) or reply **SKIP JOB** /
   **RESUME JOB** on WhatsApp from `ADMIN_WHATSAPP_NUMBER`.
2. **Reminders.** Pending requests are reminded on day 2, 7 and 19 (counted from
   `connections.createdAt`). Each recipient gets at most one message per night. Template, first
   match wins:
   - `request_reminder_first`: their first-ever reminder, and 2+ pending requests
   - `request_closing_soon`: a request just reached day 19, and 2+ requests are that old
   - `request_reminder_single`: exactly 1 pending request (Accept / Decline / View profile)
   - `request_reminder`: otherwise

   Skipped: recipient not verified (pending, switched off, deleted), no phone, opted out
   (`users.whatsapp.optedOut`), unreachable (`users.whatsapp.unreachable`). Requests from senders
   who are no longer verified don't count.
3. **Expiry.** Pending requests past 21 days become `EXPIRED`, and the sender gets the credit back.
   Nobody is notified. A request first reminded after day 14 (the old backlog) is given 7 more
   days from that reminder (`connections.reminders.closesAt`).
4. **Report** to `ADMIN_WHATSAPP_NUMBER` (template `reminder_job_report`): reminders sent in the
   last 24 hours and in total, with the estimated cost.

Each reminder writes a `reminder_links` document: the code in the button URL
(`/connections?r=<code>`), the WhatsApp message id and its delivery status (updated by the webhook).
Markers on the request: `connections.reminders.{d2At,d7At,d19At,closesAt}`.

Database access goes only through `store.js`: an allow-list of collections (`connections`,
`connection_quotas`, `users`, `profiles`, `reminder_links`, `job_controls`), with projections on
every read and narrow fixed updates. `plan.js` holds the rules as pure functions.

## AWS Lambda configuration

| Setting | Value |
|---|---|
| Runtime | Node.js 20.x or 22.x |
| Handler | `index.handler` |
| Timeout | 5 minutes |
| Memory | 256 MB |
| Trigger | EventBridge schedule `cron(0 14 * * ? *)` (14:00 UTC = 7:30 PM IST) |

## Environment variables

| Variable | Example | Notes |
|---|---|---|
| `MONGODB_URI` | `mongodb+srv://…` | Required |
| `APP_ENV` | `prod` / `stage` | Picks the database when `MONGODB_DB_NAME` is unset. On stage, messages only go to `WHATSAPP_STAGE_ALLOWED_NUMBERS` |
| `MONGODB_DB_NAME` | `amgeljodi` | Optional |
| `WHATSAPP_TOKEN` | | Same system-user token as the server |
| `WHATSAPP_PHONE_NUMBER_ID` | `1619214191266571` | |
| `ADMIN_WHATSAPP_NUMBER` | `918892043505` | Gets the nightly report. No report if unset |
| `WHATSAPP_UTILITY_RATE_INR` | `0.12` | Cost of one utility message, for the report estimate |
| `DRY_RUN` | `true` | Works out the plan and changes nothing. Use for the first prod run |

Set `ADMIN_WHATSAPP_NUMBER` on the API server too: it is how the webhook knows who may send
SKIP JOB / RESUME JOB.

## Deploy zip

```bash
npm install --omit=dev
zip -r request-reminders.zip index.js plan.js store.js whatsapp.js package.json node_modules
```

## Local run

From `server/` (uses `server/.env`):

```bash
npm run reminders:dry   # plan only: prints who would get what, changes nothing
npm run reminders:run   # real run
```
