/**
 * Single source of truth for the test environment.
 *
 * - Loads server/.env (Mongo URI, JWT secret, AWS keys) but ALWAYS forces stage.
 * - Every write in this suite goes through STAGE_DB_NAME; the guard below refuses
 *   to run if anything resolves to the prod database.
 */
import * as dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const TESTS_DIR = path.resolve(here, '..');
export const REPO_ROOT = path.resolve(TESTS_DIR, '..');
export const STATE_DIR = path.join(TESTS_DIR, '.state');
export const REPORTS_DIR = path.join(TESTS_DIR, 'reports');

dotenv.config({ path: path.join(REPO_ROOT, 'server', '.env') });

/** server/src/middleware/auth.ts fallback. */
export const SERVER_DEFAULT_JWT_SECRET = 'your-secret-key-change-in-production';

export const STAGE_DB_NAME = 'amgeljodi_stage';
/** Prod is only ever read, once, by setup/collect-prod-values.ts. */
export const PROD_DB_NAME = 'amgeljodi';

process.env.APP_ENV = 'stage';
if (process.env.MONGODB_DB_NAME && process.env.MONGODB_DB_NAME !== STAGE_DB_NAME) {
  throw new Error(
    `[safety] MONGODB_DB_NAME is "${process.env.MONGODB_DB_NAME}". Tests only run against ${STAGE_DB_NAME}.`,
  );
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`[env] ${name} is missing from server/.env`);
  return value;
}

export const env = {
  get mongoUri() { return required('MONGODB_URI'); },
  /** Matches the server: falls back to its hard-coded default when JWT_SECRET is unset (flagged in the report). */
  get jwtSecret() { return process.env.JWT_SECRET || SERVER_DEFAULT_JWT_SECRET; },
  /** WhatsApp webhook secrets from server/.env, used to sign test events like Meta does. */
  get waAppSecret() { return process.env.WHATSAPP_APP_SECRET || ''; },
  get waVerifyToken() { return process.env.WHATSAPP_VERIFY_TOKEN || ''; },
  get waPhoneNumberId() { return process.env.WHATSAPP_PHONE_NUMBER_ID || ''; },
  jwtSecretIsDefault: !process.env.JWT_SECRET,
  bucket: process.env.S3_BUCKET_NAME || 'amgel-jodi-s3',
  awsRegion: process.env.AWS_REGION || 'ap-south-1',
  stageOtp: process.env.STAGE_OTP_CODE || '1111',
  apiUrl: process.env.TEST_API_URL || 'http://localhost:3001/api',
  homeUrl: process.env.TEST_HOME_URL || 'http://localhost:3000',
  appUrl: process.env.TEST_APP_URL || 'http://localhost:3002',
};

/** Throws unless the db name is the stage database. Call before any write. */
export function assertStageDb(dbName: string): void {
  if (dbName !== STAGE_DB_NAME) {
    throw new Error(`[safety] Refusing to write to "${dbName}". Only ${STAGE_DB_NAME} is allowed.`);
  }
}

/** Stage-created user ids (mirrors server/src/config/stageS3Guard.ts). */
export const STAGE_USER_ID = /^u_(stage_\d+|stg_[0-9a-f]{8})$/;
