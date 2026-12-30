import { ObjectId } from 'mongodb';
import { getDatabase } from '../db/mongodb.js';
import { Connection, ConnectionStatus } from '../models/connection.js';
import type { Profile } from '../models/profile.js';

const COLLECTION_NAME = 'connections';

/** A rule about the other member failed: they are not available, or are the same gender. */
export class ConnectionNotAllowedError extends Error {
  constructor(
    public readonly code: 'USER_NOT_AVAILABLE' | 'SAME_GENDER',
    message: string
  ) {
    super(message);
    this.name = 'ConnectionNotAllowedError';
  }
}

/**
 * The other member must be verified. Unverified covers pending users and switched-off
 * ones (not_gsb / got_married / invalid all set verified=false). The caller's own
 * verification is enforced by middleware/requireVerified.ts.
 */
async function readAvailableMember(userId: string, message: string): Promise<Pick<Profile, 'gender'>> {
  const db = await getDatabase();
  const profile = await db.collection<Profile>('profiles').findOne(
    { _id: userId as any },
    { projection: { verified: 1, gender: 1 } }
  );
  if (!profile?.verified) {
    throw new ConnectionNotAllowedError('USER_NOT_AVAILABLE', message);
  }
  return profile;
}

/**
 * Send a connection request from one user to another
 * @param fromUserId - User sending the request
 * @param toUserId - User receiving the request
 * @param fromGender - Sender's gender (requests go to the opposite gender only)
 * @returns Created connection object
 */
export async function sendRequest(
  fromUserId: string,
  toUserId: string,
  fromGender: 'M' | 'F' | null
): Promise<Connection> {
  // Validate: cannot send request to self
  if (fromUserId === toUserId) {
    throw new Error('Cannot send connection request to yourself');
  }

  const target = await readAvailableMember(toUserId, 'This profile is not available for connection requests.');
  if (!fromGender || target.gender === fromGender) {
    throw new ConnectionNotAllowedError('SAME_GENDER', 'Connection requests can only be sent to the opposite gender.');
  }

  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  // Check if connection already exists (in either direction)
  const existingConnection = await collection.findOne({
    $or: [
      { fromUserId, toUserId },
      { fromUserId: toUserId, toUserId: fromUserId },
    ],
  });

  if (existingConnection) {
    if (existingConnection.status === ConnectionStatus.PENDING) {
      throw new Error('A connection request already exists between these users');
    }
    if (existingConnection.status === ConnectionStatus.ACCEPTED) {
      throw new Error('You are already connected with this user');
    }
    if (
      existingConnection.status === ConnectionStatus.REJECTED ||
      existingConnection.status === ConnectionStatus.EXPIRED
    ) {
      // Allow re-sending after a rejection or expiry: the record starts over as a new request,
      // so createdAt restarts (the reminder job counts days from it) and old reminders are cleared.
      const now = new Date();
      await collection.updateOne(
        { _id: existingConnection._id },
        {
          $set: {
            fromUserId,
            toUserId,
            status: ConnectionStatus.PENDING,
            createdAt: now,
            updatedAt: now,
          },
          $unset: { reminders: '', expiredAt: '' },
        }
      );
      const { reminders: _reminders, expiredAt: _expiredAt, ...rest } = existingConnection;
      return {
        ...rest,
        fromUserId,
        toUserId,
        status: ConnectionStatus.PENDING,
        createdAt: now,
        updatedAt: now,
      };
    }
  }

  const now = new Date();
  const connection: Connection = {
    fromUserId,
    toUserId,
    status: ConnectionStatus.PENDING,
    createdAt: now,
    updatedAt: now,
  };

  const result = await collection.insertOne(connection);
  return { ...connection, _id: result.insertedId };
}

/**
 * Accept a connection request
 * @param connectionId - ID of the connection to accept
 * @param userId - ID of the user accepting (must be toUserId)
 * @returns Updated connection object
 */
export async function acceptRequest(
  connectionId: string,
  userId: string
): Promise<Connection> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  const connection = await collection.findOne({
    _id: new ObjectId(connectionId),
  });

  if (!connection) {
    throw new Error('Connection request not found');
  }

  // Only recipient can accept
  if (connection.toUserId !== userId) {
    throw new Error('Only the recipient can accept a connection request');
  }

  // Can only accept pending requests
  if (connection.status !== ConnectionStatus.PENDING) {
    throw new Error(`Cannot accept a ${connection.status.toLowerCase()} connection`);
  }

  // The sender may have been switched off since sending
  await readAvailableMember(connection.fromUserId, 'This member is no longer available.');

  const now = new Date();
  await collection.updateOne(
    { _id: new ObjectId(connectionId) },
    {
      $set: {
        status: ConnectionStatus.ACCEPTED,
        updatedAt: now,
      },
    }
  );

  return {
    ...connection,
    status: ConnectionStatus.ACCEPTED,
    updatedAt: now,
  };
}

/**
 * Reject a connection request
 * @param connectionId - ID of the connection to reject
 * @param userId - ID of the user rejecting (must be toUserId)
 * @returns Updated connection object
 */
export async function rejectRequest(
  connectionId: string,
  userId: string
): Promise<Connection> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  const connection = await collection.findOne({
    _id: new ObjectId(connectionId),
  });

  if (!connection) {
    throw new Error('Connection request not found');
  }

  // Only recipient can reject
  if (connection.toUserId !== userId) {
    throw new Error('Only the recipient can reject a connection request');
  }

  // Can only reject pending requests
  if (connection.status !== ConnectionStatus.PENDING) {
    throw new Error(`Cannot reject a ${connection.status.toLowerCase()} connection`);
  }

  const now = new Date();
  await collection.updateOne(
    { _id: new ObjectId(connectionId) },
    {
      $set: {
        status: ConnectionStatus.REJECTED,
        updatedAt: now,
      },
    }
  );

  return {
    ...connection,
    status: ConnectionStatus.REJECTED,
    updatedAt: now,
  };
}

/**
 * Cancel (withdraw) a pending connection request
 * @param connectionId - ID of the connection to cancel
 * @param userId - ID of the user cancelling (must be fromUserId)
 */
export async function cancelRequest(
  connectionId: string,
  userId: string
): Promise<void> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  const connection = await collection.findOne({
    _id: new ObjectId(connectionId),
  });

  if (!connection) {
    throw new Error('Connection request not found');
  }

  // Only sender can cancel
  if (connection.fromUserId !== userId) {
    throw new Error('Only the sender can cancel a connection request');
  }

  // Can only cancel pending requests
  if (connection.status !== ConnectionStatus.PENDING) {
    throw new Error(`Cannot cancel a ${connection.status.toLowerCase()} connection`);
  }

  await collection.deleteOne({ _id: new ObjectId(connectionId) });
}

/**
 * Get connections for a user with optional filters
 * @param userId - User ID
 * @param status - Optional status filter
 * @param type - Optional type filter: 'sent' or 'received'
 * @param limit - Maximum number of results
 * @param skip - Number to skip for pagination
 * @returns Array of connections
 */
export async function getConnections(
  userId: string,
  status?: ConnectionStatus,
  type?: 'sent' | 'received',
  limit: number = 50,
  skip: number = 0
): Promise<Connection[]> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  const filter: Record<string, unknown> = {};

  // Filter by type
  if (type === 'sent') {
    filter.fromUserId = userId;
  } else if (type === 'received') {
    filter.toUserId = userId;
  } else {
    // All connections involving this user
    filter.$or = [{ fromUserId: userId }, { toUserId: userId }];
  }

  // Filter by status
  if (status) {
    filter.status = status;
  }

  const connections = await collection
    .find(filter)
    .sort({ updatedAt: -1 })
    .skip(skip)
    .limit(limit)
    .toArray();

  return connections;
}

/**
 * Get a connection between two specific users
 * @param userId1 - First user ID
 * @param userId2 - Second user ID
 * @returns Connection object or null
 */
export async function getConnectionBetweenUsers(
  userId1: string,
  userId2: string
): Promise<Connection | null> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  const connection = await collection.findOne({
    $or: [
      { fromUserId: userId1, toUserId: userId2 },
      { fromUserId: userId2, toUserId: userId1 },
    ],
  });

  return connection;
}

/** The pending request from one user to another, if there is one. */
export async function findPendingRequest(fromUserId: string, toUserId: string): Promise<Connection | null> {
  const db = await getDatabase();
  return db.collection<Connection>(COLLECTION_NAME).findOne({
    fromUserId,
    toUserId,
    status: ConnectionStatus.PENDING,
  });
}

/**
 * Get a connection by ID
 * @param connectionId - Connection ID
 * @returns Connection object or null
 */
export async function getConnectionById(
  connectionId: string
): Promise<Connection | null> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  try {
    const connection = await collection.findOne({
      _id: new ObjectId(connectionId),
    });
    return connection;
  } catch {
    return null;
  }
}

/**
 * Count pending incoming requests received after each user's activity cutoff.
 * Uses the later of createdAt/updatedAt so re-sent requests count as new.
 */
export async function countUnseenIncomingRequestsSince(
  userSince: Map<string, Date>
): Promise<Map<string, number>> {
  const userIds = [...userSince.keys()];
  const counts = new Map<string, number>();
  for (const id of userIds) counts.set(id, 0);
  if (userIds.length === 0) return counts;

  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);
  const pending = await collection
    .find({
      toUserId: { $in: userIds },
      status: ConnectionStatus.PENDING,
    })
    .toArray();

  for (const c of pending) {
    const since = userSince.get(c.toUserId);
    if (!since) continue;
    const receivedAt =
      c.updatedAt.getTime() > c.createdAt.getTime() ? c.updatedAt : c.createdAt;
    if (receivedAt > since) {
      counts.set(c.toUserId, (counts.get(c.toUserId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Delete all connections for a user (used for account deletion)
 * @param userId - User ID
 * @returns Number of deleted connections
 */
export async function deleteAllUserConnections(userId: string): Promise<number> {
  const db = await getDatabase();
  const collection = db.collection<Connection>(COLLECTION_NAME);

  const result = await collection.deleteMany({
    $or: [{ fromUserId: userId }, { toUserId: userId }],
  });

  return result.deletedCount;
}
