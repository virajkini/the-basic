import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import {
  ACCESS_TOKEN_COOKIE,
  verifyAccessToken,
  clearSessionCookie,
  refreshSessionIfNearExpiry,
} from '../services/accessToken.js';
import { loadAuthUser, AuthUser } from '../services/authUser.js';

declare global {
  namespace Express {
    interface Request {
      /** The authenticated caller. Set by authenticateToken; fresh from the DB on every request. */
      user?: AuthUser;
    }
  }
}

export type SessionResult =
  | { ok: true; user: AuthUser }
  | { ok: false; reason: 'missing' | 'expired' | 'invalid' | 'account_not_found' };

/**
 * Resolve the session cookie into the caller's current account state.
 *
 * 1. Verify the JWT (identity only: userId + authProvider).
 * 2. Load verified / subscribed / gender / phone / email from the DB, so admin
 *    changes and account deletion take effect on the next request.
 * 3. Sliding expiration: re-issue the cookie when it is close to expiry.
 *
 * Clears the cookie when it is unusable. DB errors propagate to the caller.
 */
export async function resolveSession(req: Request, res: Response): Promise<SessionResult> {
  const token = req.cookies?.[ACCESS_TOKEN_COOKIE];
  if (!token) return { ok: false, reason: 'missing' };

  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch (error) {
    clearSessionCookie(res);
    return { ok: false, reason: error instanceof jwt.TokenExpiredError ? 'expired' : 'invalid' };
  }

  const user = await loadAuthUser(claims.userId, claims.authProvider);
  if (!user) {
    clearSessionCookie(res);
    return { ok: false, reason: 'account_not_found' };
  }

  refreshSessionIfNearExpiry(res, claims);
  return { ok: true, user };
}

const UNAUTHORIZED_MESSAGES: Record<Exclude<SessionResult, { ok: true }>['reason'], string> = {
  missing: 'Access token not found',
  expired: 'Token expired',
  invalid: 'Invalid token',
  account_not_found: 'Account not found',
};

/** Express middleware: 401 unless the request carries a valid session for an existing account. */
export const authenticateToken = async (req: Request, res: Response, next: NextFunction) => {
  // Already resolved earlier in this request (route-level + global middleware)
  if (req.user) return next();

  try {
    const session = await resolveSession(req, res);
    if (!session.ok) {
      return res.status(401).json({ error: UNAUTHORIZED_MESSAGES[session.reason] });
    }
    req.user = session.user;
    next();
  } catch (error) {
    console.error('Auth middleware error:', error);
    return res.status(503).json({ error: 'Authentication temporarily unavailable' });
  }
};
