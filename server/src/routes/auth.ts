import express, { Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { findUserByPhone, createUser, findUserByEmail, createUserWithEmail } from '../services/userManager.js';
import { setSessionCookie, clearSessionCookie } from '../services/accessToken.js';
import { resolveSession } from '../middleware/auth.js';

const router = express.Router();

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

// Normalize phone number (remove spaces and leading +)
const normalizePhone = (phone: string): string => phone.replace(/\s+/g, '').replace(/^\+/, '');

/**
 * Create a phone-auth session: find or create the user, issue an access token
 * and set it as the httpOnly cookie on the response.
 *
 * SECURITY: only call this after the phone number has been proven via OTP
 * verification (see POST /api/otp/verify). Never call it from a route that
 * accepts a bare phone number.
 */
export const createPhoneSession = async (res: Response, phone: string): Promise<void> => {
  const normalizedPhone = normalizePhone(phone);

  let user = await findUserByPhone(normalizedPhone);
  if (!user) {
    user = await createUser(normalizedPhone);
  }

  setSessionCookie(res, user._id, 'phone');
};

const APP_UPDATE_REQUIRED_MESSAGE =
  'This version of the Amgel Jodi app is outdated. Please update the app from the Play Store to log in.';

/**
 * POST /auth/otp/login - Legacy second step of phone login.
 *
 * The session is now created by POST /api/otp/verify itself. This endpoint no
 * longer issues a session for a bare phone number (that allowed logging in as
 * any user without an OTP). It only confirms an existing, valid session cookie
 * for the same phone, so older web bundles that still call it keep working.
 *
 * Old Android builds (versionCode <= 8) don't keep cookies between calls, so
 * they land in the 401 branch and show the "please update" message.
 */
router.post('/otp/login', async (req: Request, res: Response) => {
  const { phone } = req.body ?? {};
  const notAuthenticated = () =>
    res.status(401).json({ error: 'Not authenticated', message: APP_UPDATE_REQUIRED_MESSAGE });

  if (!phone || typeof phone !== 'string') return notAuthenticated();

  try {
    const session = await resolveSession(req, res);
    if (!session.ok || session.user.phone !== normalizePhone(phone)) return notAuthenticated();
    return res.json({ authenticated: true });
  } catch {
    return notAuthenticated();
  }
});

// POST /auth/google - Login via Google ID token
router.post('/google', async (req: Request, res: Response) => {
  try {
    const { idToken } = req.body;

    if (!idToken) {
      return res.status(400).json({ error: 'ID token is required' });
    }

    if (!GOOGLE_CLIENT_ID) {
      return res.status(500).json({ error: 'Google login is not configured' });
    }

    let email: string;
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken,
        audience: GOOGLE_CLIENT_ID,
      });
      const payload = ticket.getPayload();
      if (!payload?.email) {
        return res.status(400).json({ error: 'Could not retrieve email from Google token' });
      }
      email = payload.email;
    } catch {
      return res.status(401).json({ error: 'Invalid or expired Google token' });
    }

    let user = await findUserByEmail(email);
    if (!user) {
      user = await createUserWithEmail(email);
    }

    setSessionCookie(res, user._id, 'google');
    res.json({ authenticated: true });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to create session',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// GET /auth/me - Current session, with fresh account state (sliding expiration)
router.get('/me', async (req: Request, res: Response) => {
  try {
    const session = await resolveSession(req, res);
    if (!session.ok) {
      return res.status(401).json({ loggedIn: false });
    }
    const { phone, email, authProvider, userId, verified, subscribed } = session.user;
    return res.json({
      loggedIn: true,
      user: { phone, email, authProvider, userId, verified, subscribed },
    });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to check authentication status',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// POST /auth/logout
router.post('/logout', (_req: Request, res: Response) => {
  try {
    // Clear cookie
    clearSessionCookie(res);

    res.json({ loggedOut: true });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to logout',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

export default router;
