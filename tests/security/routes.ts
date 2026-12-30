/**
 * Every API route, for the "no cookie → must be refused" sweep.
 * Keep in sync with server/src/routes/*.ts (the /check-tests skill compares them).
 * Placeholders: :userId → a real stage user, :id → a fake ObjectId, :key → a stage S3 key.
 */
export interface RouteDef {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  /** Public routes are allowed without a cookie. */
  public?: boolean;
  /** Verified users only (server: middleware/requireVerified.ts). Unverified and switched-off users get 403 UNVERIFIED. */
  verifiedOnly?: boolean;
}

export const ROUTES: RouteDef[] = [
  // auth (public by design, except /me which must say loggedIn:false)
  { method: 'POST', path: '/auth/otp/login', public: true },
  { method: 'POST', path: '/auth/google', public: true },
  { method: 'GET', path: '/auth/me' },
  { method: 'POST', path: '/auth/logout', public: true },
  // otp (public)
  { method: 'POST', path: '/otp/send', public: true },
  { method: 'POST', path: '/otp/verify', public: true },
  { method: 'POST', path: '/otp/resend', public: true },
  // contact
  { method: 'POST', path: '/contact', public: true },
  { method: 'GET', path: '/contact/admin/messages' },
  // users
  // POST /users has NO auth middleware in the server today: expected to be refused, so it is
  // deliberately NOT marked public; the sweep reports it.
  { method: 'GET', path: '/users/phone/:phone' },
  { method: 'GET', path: '/users/:userId' },
  { method: 'DELETE', path: '/users/account' },
  // profiles
  { method: 'POST', path: '/profiles/last-active' },
  { method: 'GET', path: '/profiles/discover' },
  { method: 'GET', path: '/profiles/view/:userId' },
  { method: 'GET', path: '/profiles/:userId' },
  { method: 'POST', path: '/profiles' },
  { method: 'PUT', path: '/profiles/:userId' },
  // files
  { method: 'GET', path: '/files/presign?count=1' },
  { method: 'GET', path: '/files' },
  { method: 'GET', path: '/files/:userId' },
  { method: 'DELETE', path: '/files/:key' },
  // profile pdfs
  { method: 'GET', path: '/profile-pdfs' },
  { method: 'POST', path: '/profile-pdfs', verifiedOnly: true },
  { method: 'DELETE', path: '/profile-pdfs/:key' },
  // connections
  { method: 'GET', path: '/connections/quota' },
  { method: 'POST', path: '/connections', verifiedOnly: true },
  { method: 'PATCH', path: '/connections/:id', verifiedOnly: true },
  { method: 'GET', path: '/connections?type=received' },
  { method: 'GET', path: '/connections/status/:userId' },
  { method: 'DELETE', path: '/connections/:id' },
  // notifications
  { method: 'GET', path: '/notifications' },
  { method: 'GET', path: '/notifications/unread-count' },
  { method: 'PATCH', path: '/notifications/:id/read' },
  { method: 'PATCH', path: '/notifications/read-all' },
  { method: 'POST', path: '/notifications/fcm-token' },
  { method: 'GET', path: '/notifications/fcm-token-status' },
  { method: 'GET', path: '/notifications/stream' },
  // reminder link codes (`r` in WhatsApp reminder URLs)
  { method: 'GET', path: '/links/Tabcdefgh1' },
  // WhatsApp webhook: public on purpose, protected by Meta's signature (whatsapp-webhook.spec.ts)
  { method: 'POST', path: '/whatsapp/webhook', public: true },
  // kundali
  { method: 'GET', path: '/kundali/:userId', verifiedOnly: true },
  // admin (must never work without a cookie, nor for a non-admin)
  { method: 'GET', path: '/admin/profiles' },
  { method: 'PATCH', path: '/admin/profiles/:userId/verification-status' },
  { method: 'PATCH', path: '/admin/profiles/:userId/verified' },
  { method: 'POST', path: '/admin/users' },
  { method: 'GET', path: '/admin/users' },
  { method: 'GET', path: '/admin/page-assets/presign' },
  { method: 'GET', path: '/admin/users/:userId/files/presign' },
  { method: 'GET', path: '/admin/users/:userId/files' },
  { method: 'DELETE', path: '/admin/users/:userId/files' },
  { method: 'POST', path: '/admin/users/:userId/profile' },
  { method: 'PUT', path: '/admin/users/:userId/profile' },
  { method: 'GET', path: '/admin/users/:userId' },
  { method: 'DELETE', path: '/admin/users/:userId' },
  { method: 'POST', path: '/admin/notifications/send' },
  { method: 'POST', path: '/admin/notifications/broadcast' },
  { method: 'GET', path: '/admin/jobs/request-reminders' },
  { method: 'PATCH', path: '/admin/jobs/request-reminders' },
  { method: 'GET', path: '/contact/admin/messages/:id' },
  { method: 'PATCH', path: '/contact/admin/messages/:id/status' },
  { method: 'DELETE', path: '/contact/admin/messages/:id' },
];

/** Admin routes a logged-in NON-admin must be refused on. */
export const ADMIN_ROUTES = ROUTES.filter((r) => r.path.startsWith('/admin') || r.path.startsWith('/contact/admin'));

export function fill(path: string, v: { userId: string; phone: string; id?: string; key?: string }): string {
  return path
    .replace(':userId', v.userId)
    .replace(':phone', v.phone)
    .replace(':id', v.id ?? '000000000000000000000000')
    .replace(':key', encodeURIComponent(v.key ?? `profiles/${v.userId}/original/seed-1.jpg`));
}
