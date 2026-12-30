export interface User {
  _id: string; // Format: "u_12345"
  phone?: string;
  email?: string;
  authProvider: 'phone' | 'google';
  createdAt: Date;
  whatsapp?: UserWhatsApp;
}

/**
 * WhatsApp update preferences and reachability, on the account (the phone lives here).
 * Absent = opted in: agreeing to the terms at sign-up covers WhatsApp updates.
 */
export interface UserWhatsApp {
  optedOut?: boolean;        // true after "Stop updates" / STOP, or the Settings toggle
  optedOutAt?: Date;
  optOutSource?: 'whatsapp' | 'settings';
  unreachable?: boolean;     // Meta reported the number can't receive WhatsApp messages
  unreachableAt?: Date;
}



