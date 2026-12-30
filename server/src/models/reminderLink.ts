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
}

export const REMINDER_LINKS_COLLECTION = 'reminder_links';

/** How long a link stays valid. Requests expire after 21 days, so 30 days covers every reminder. */
export const REMINDER_LINK_TTL_DAYS = 30;
