/**
 * On/off switch for a scheduled job. The job reads it before doing anything.
 * Switched from the admin panel or by WhatsApp from ADMIN_WHATSAPP_NUMBER (SKIP JOB / RESUME JOB).
 */
export interface JobControl {
  _id: JobId;
  paused: boolean;
  /** When it was last switched, and from where. */
  updatedAt: Date;
  updatedBy: 'admin_panel' | 'whatsapp';
}

/** The request-reminders Lambda (server/lambda/request-reminders). */
export const REQUEST_REMINDERS_JOB = 'request_reminders';

export type JobId = typeof REQUEST_REMINDERS_JOB;

export const JOB_CONTROLS_COLLECTION = 'job_controls';
