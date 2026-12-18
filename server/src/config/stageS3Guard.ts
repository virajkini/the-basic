import { IS_STAGE } from './appEnv.js';

/**
 * Stage-only S3 safety guard.
 *
 * Stage and prod share the same S3 bucket. On stage, the server may only write
 * or delete objects that belong to stage users, so a stage action (tests, manual
 * QA) can never touch a real user's photos or PDFs.
 *
 * Stage user ids:
 *   - u_stage_NNN   created by tests/setup/seed-stage.ts
 *   - u_stg_xxxxxxxx created by the server itself while APP_ENV=stage (see userManager)
 * Prod ids are u_ + 8 hex chars, which can never match either pattern.
 *
 * On prod (APP_ENV != stage) every function here is a no-op.
 */
const STAGE_USER_ID_PATTERN = /^u_(stage_\d+|stg_[0-9a-f]{8})$/;

export function isStageUserId(userId: string): boolean {
  return STAGE_USER_ID_PATTERN.test(userId);
}

/** Throws on stage when userId is not a stage-created user. */
export function assertStageSafeUser(userId: string, action: string): void {
  if (!IS_STAGE) return;
  if (!isStageUserId(userId)) {
    throw new Error(`[stage-guard] Refusing S3 ${action} for non-stage user "${userId}"`);
  }
}

/** Throws on stage when the S3 key is not inside a stage user's folder. */
export function assertStageSafeKey(key: string, action: string): void {
  if (!IS_STAGE) return;
  const match = /^profiles\/([^/]+)\//.exec(key);
  if (!match || !isStageUserId(match[1]) || key.includes('..')) {
    throw new Error(`[stage-guard] Refusing S3 ${action} on key outside stage users: "${key}"`);
  }
}
