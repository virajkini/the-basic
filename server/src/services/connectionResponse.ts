/**
 * Accept or decline a connection request, and tell the sender.
 * One path for both the app (PATCH /api/connections/:id) and WhatsApp replies, so the
 * rules (recipient only, pending only, sender still available) and the notification
 * are always the same.
 */
import { acceptRequest, rejectRequest } from './connectionManager.js';
import { createNotification } from './notificationManager.js';
import { readProfile } from './profileManager.js';
import { Connection } from '../models/connection.js';
import { NotificationType } from '../models/notification.js';

export type ConnectionAction = 'accept' | 'reject';

export async function respondToRequest(
  connectionId: string,
  userId: string,
  action: ConnectionAction
): Promise<Connection> {
  const connection = action === 'accept'
    ? await acceptRequest(connectionId, userId)
    : await rejectRequest(connectionId, userId);

  const responderProfile = await readProfile(userId);
  await createNotification(
    connection.fromUserId,
    action === 'accept' ? NotificationType.REQUEST_ACCEPTED : NotificationType.REQUEST_REJECTED,
    connection._id!.toString(),
    userId,
    responderProfile?.firstName || undefined
  );

  return connection;
}
