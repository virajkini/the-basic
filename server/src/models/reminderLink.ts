/**
 * A short code put in reminder messages (WhatsApp URL buttons:
 * https://app.amgeljodi.com/connections?r=<code>).
 *
 * The code is random and opaque, so a link never shows a profile ID.
 * It only resolves for the user it was made for.
 */
export interface ReminderLink {
  _id: string;               // the code itself
  recipientUserId: string;   // the user the message was sent to
  targetProfileId?: string;  // profile to open; absent = just show the Incoming list
  template: string;          // message template that carried the link, e.g. request_reminder_single
  createdAt: Date;
  expiresAt: Date;
  clickedAt?: Date;          // first time the recipient opened the link

  // Delivery of the message that carried this link (filled by the reminder job and the webhook).
  wamid?: string;            // WhatsApp message id returned by the send API
  status?: ReminderMessageStatus;
  sentAt?: Date;
  deliveredAt?: Date;
  readAt?: Date;
  failedAt?: Date;
  failedCode?: number;       // Meta error code, e.g. 131026 = number can't receive WhatsApp
}

export type ReminderMessageStatus = 'sent' | 'delivered' | 'read' | 'failed';

export const REMINDER_LINKS_COLLECTION = 'reminder_links';

/** How long a link stays valid. Requests expire after 21 days, so 30 days covers every reminder. */
export const REMINDER_LINK_TTL_DAYS = 30;
