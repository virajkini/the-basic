import type { CookieOptions, Response } from 'express';
import jwt from 'jsonwebtoken';

/**
 * Access token = identity only.
 *
 * The JWT carries who the caller is (userId) and how they signed in for this
 * session (authProvider). Everything that can change while a token is alive —
 * verified, subscribed, gender, phone, email, whether the account still exists —
 * is read from the database on every request (see middleware/auth.ts), so admin
 * changes take effect on the user's very next request.
 */

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

export const ACCESS_TOKEN_COOKIE = 'accessToken';
const TOKEN_TTL_SECONDS = 3 * 24 * 60 * 60; // 3 days, extended on activity
const REFRESH_THRESHOLD_SECONDS = 12 * 60 * 60; // re-issue when less than 12h remain

export type AuthProvider = 'phone' | 'google';

export interface AccessTokenClaims {
  userId: string;
  authProvider: AuthProvider;
  exp: number;
}

export function signAccessToken(userId: string, authProvider: AuthProvider): string {
  return jwt.sign({ userId, authProvider, type: 'access' }, JWT_SECRET, {
    expiresIn: TOKEN_TTL_SECONDS,
  });
}

/**
 * Verify signature, expiry and token type. Throws jwt.TokenExpiredError /
 * jwt.JsonWebTokenError on failure. Older tokens may still carry extra claims
 * (verified, phone, ...) — they are ignored.
 */
export function verifyAccessToken(token: string): AccessTokenClaims {
  const decoded = jwt.verify(token, JWT_SECRET);
  if (
    typeof decoded !== 'object' ||
    decoded.type !== 'access' ||
    typeof decoded.userId !== 'string' ||
    typeof decoded.exp !== 'number'
  ) {
    throw new jwt.JsonWebTokenError('Invalid token type');
  }
  // Tokens issued before authProvider existed were all phone logins
  const authProvider: AuthProvider = decoded.authProvider === 'google' ? 'google' : 'phone';
  return { userId: decoded.userId, authProvider, exp: decoded.exp };
}

function baseCookieOptions(): CookieOptions {
  const isProduction = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    ...(isProduction ? { domain: '.amgeljodi.com' } : {}),
  };
}

/** Issue a fresh token and set it as the session cookie. */
export function setSessionCookie(res: Response, userId: string, authProvider: AuthProvider): void {
  res.cookie(ACCESS_TOKEN_COOKIE, signAccessToken(userId, authProvider), {
    ...baseCookieOptions(),
    maxAge: TOKEN_TTL_SECONDS * 1000,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(ACCESS_TOKEN_COOKIE, baseCookieOptions());
}

/** Sliding expiration: re-issue the token when it is close to expiry. */
export function refreshSessionIfNearExpiry(res: Response, claims: AccessTokenClaims): void {
  const secondsLeft = claims.exp - Math.floor(Date.now() / 1000);
  if (secondsLeft < REFRESH_THRESHOLD_SECONDS) {
    setSessionCookie(res, claims.userId, claims.authProvider);
  }
}
