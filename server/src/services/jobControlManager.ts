import { getDatabase } from '../db/mongodb.js';
import { JobControl, JobId, JOB_CONTROLS_COLLECTION } from '../models/jobControl.js';

export interface JobState {
  paused: boolean;
  updatedAt: Date | null;
  updatedBy: JobControl['updatedBy'] | null;
}

/** A job with no control document is on. */
export async function getJobState(jobId: JobId): Promise<JobState> {
  const db = await getDatabase();
  const control = await db.collection<JobControl>(JOB_CONTROLS_COLLECTION).findOne({ _id: jobId });
  return {
    paused: control?.paused === true,
    updatedAt: control?.updatedAt ?? null,
    updatedBy: control?.updatedBy ?? null,
  };
}

export async function setJobPaused(
  jobId: JobId,
  paused: boolean,
  updatedBy: JobControl['updatedBy']
): Promise<JobState> {
  const db = await getDatabase();
  const updatedAt = new Date();
  await db
    .collection<JobControl>(JOB_CONTROLS_COLLECTION)
    .updateOne({ _id: jobId }, { $set: { paused, updatedAt, updatedBy } }, { upsert: true });
  return { paused, updatedAt, updatedBy };
}
