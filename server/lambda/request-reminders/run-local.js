/**
 * Local runner: loads server/.env, then runs the Lambda handler once.
 *   npm run reminders:dry   plan only, changes nothing (DRY_RUN=true)
 *   npm run reminders:run   real run: sends messages, expires requests, sends the report
 * On APP_ENV=stage, messages only go to WHATSAPP_STAGE_ALLOWED_NUMBERS.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRequire = createRequire(path.join(__dirname, '../../package.json'));

try {
  // override: false keeps DRY_RUN set on the command line
  serverRequire('dotenv').config({ path: path.join(__dirname, '../../.env') });
} catch {
  // optional
}

const { handler } = await import('./index.js');
const result = await handler();
console.log(JSON.stringify(JSON.parse(result.body), null, 2));
process.exit(result.statusCode === 200 ? 0 : 1);
