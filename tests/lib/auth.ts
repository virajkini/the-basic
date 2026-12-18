/**
 * Login helpers.
 *
 * The real OTP verify endpoint allows only 10 attempts per IP per 15 minutes, so most
 * tests log in by minting the same JWT the server issues (signed with JWT_SECRET from
 * server/.env). Only the login specs go through the real OTP UI/API.
 */
import jwt from 'jsonwebtoken';
import type { BrowserContext } from '@playwright/test';
import { env } from './env.js';
import type { Persona } from '../setup/personas.js';

export interface TokenClaims {
  userId: string;
  authProvider?: 'phone' | 'google';
  /**
   * Claims older servers put in the token. The server now ignores them and reads
   * account state from the DB; tests pass them to prove that (e.g. a pending user's
   * token claiming verified: true).
   */
  phone?: string;
  email?: string;
  verified?: boolean;
  subscribed?: boolean;
  gender?: 'M' | 'F' | null;
}

/** Same payload as the server's signAccessToken() ({ userId, authProvider, type }), plus any legacy claims given. */
export function mintToken(claims: TokenClaims, opts: { expiresIn?: string | number; secret?: string } = {}): string {
  const { userId, authProvider, ...legacy } = claims;
  return jwt.sign(
    { ...legacy, userId, authProvider: authProvider ?? 'phone', type: 'access' },
    opts.secret ?? env.jwtSecret,
    { expiresIn: (opts.expiresIn ?? '3d') as any },
  );
}

export function tokenFor(p: Persona, overrides: Partial<TokenClaims> = {}): string {
  return mintToken({ userId: p.userId, ...overrides });
}

export function cookieHeader(token: string): Record<string, string> {
  return { Cookie: `accessToken=${token}` };
}

/** Put a login cookie for the persona into a browser context (works for localhost:3000/3001/3002). */
export async function loginContext(context: BrowserContext, p: Persona, overrides: Partial<TokenClaims> = {}): Promise<string> {
  const token = tokenFor(p, overrides);
  await context.addCookies([
    { name: 'accessToken', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
  ]);
  return token;
}
