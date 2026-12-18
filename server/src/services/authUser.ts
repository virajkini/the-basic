import { getDatabase } from '../db/mongodb.js';
import type { User } from '../models/user.js';
import type { Profile } from '../models/profile.js';
import type { AuthProvider } from './accessToken.js';

/** The authenticated caller, as attached to req.user by middleware/auth.ts. */
export interface AuthUser {
  userId: string;
  /** How the caller signed in for this session (from the token). */
  authProvider: AuthProvider;
  phone?: string;
  email?: string;
  verified: boolean;
  subscribed: boolean;
  gender: 'M' | 'F' | null;
}

/**
 * Load the caller's current account state. Two primary-key reads run in
 * parallel, so this costs one database round trip.
 *
 * Returns null when the user record no longer exists (deleted account):
 * the session must be rejected. A missing profile is normal (not registered yet).
 */
export async function loadAuthUser(userId: string, authProvider: AuthProvider): Promise<AuthUser | null> {
  const db = await getDatabase();
  const [user, profile] = await Promise.all([
    db.collection<User>('users').findOne(
      { _id: userId as any },
      { projection: { phone: 1, email: 1 } }
    ),
    db.collection<Profile>('profiles').findOne(
      { _id: userId as any },
      { projection: { verified: 1, subscribed: 1, gender: 1 } }
    ),
  ]);

  if (!user) return null;

  return {
    userId,
    authProvider,
    phone: user.phone,
    email: user.email,
    verified: profile?.verified ?? false,
    subscribed: profile?.subscribed ?? false,
    gender: profile?.gender ?? null,
  };
}
