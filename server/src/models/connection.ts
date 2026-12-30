import { ObjectId } from 'mongodb';

export enum ConnectionStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  REJECTED = 'REJECTED',
  /** Not answered in time (21 days, or the later date promised in a reminder). Set by the request-reminders job. */
  EXPIRED = 'EXPIRED',
}

/** Reminders the request-reminders job sent for this request (server/lambda/request-reminders). */
export interface ConnectionReminders {
  d2At?: Date;
  d7At?: Date;
  d19At?: Date;
  /** Closing date promised to a request first reminded late (after day 14); absent = createdAt + 21 days. */
  closesAt?: Date;
}

export interface Connection {
  _id?: ObjectId;
  fromUserId: string;
  toUserId: string;
  status: ConnectionStatus;
  createdAt: Date;
  updatedAt: Date;
  reminders?: ConnectionReminders;
  expiredAt?: Date;
}

export interface ConnectionWithProfile extends Connection {
  profile?: {
    userId: string;
    name: string;
    profilePictureUrl?: string;
  };
}
