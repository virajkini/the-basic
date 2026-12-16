import express, { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { findUserByPhone, createUser, findUserByEmail, createUserWithEmail } from '../services/userManager.js';
import { readProfile } from '../services/profileManager.js';

const router = express.Router();

// MSG91 configuration
const MSG91_AUTH_KEY = process.env.MSG_TOKEN || '';
const MSG91_VERIFY_URL = 'https://control.msg91.com/api/v5/widget/verifyAccessToken';

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
const TOKEN_EXPIRY = '3d'; // 3 days - will be extended on activity
const TOKEN_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000; // 3 days in milliseconds
const REFRESH_THRESHOLD = 12 * 60 * 60; // Refresh if less than 12 hours left (in seconds)

// Token payload type
export interface TokenPayload {
  phone?: string;
  email?: string;
  authProvider: 'phone' | 'google';
  userId: string;
  verified: boolean;
  subscribed: boolean;
  gender: 'M' | 'F' | null;
}

// Generate access token
export const generateAccessToken = (payload: TokenPayload): string => {
  return jwt.sign(
    { ...payload, type: 'access' },
    JWT_SECRET,
    { expiresIn: TOKEN_EXPIRY }
  );
};

// Get cookie options for access token
export const getAccessTokenCookieOptions = () => {
  const isProduction = process.env.NODE_ENV === 'production';
  const options: any = {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    maxAge: TOKEN_EXPIRY_MS,
  };
  if (isProduction) {
    options.domain = '.amgeljodi.com';
  }
  return options;
};

// Helper function for token verification
const verifyAccessToken = (token: string): TokenPayload & { exp: number; type: string } => {
  const decoded = jwt.verify(token, JWT_SECRET) as TokenPayload & { exp: number; type: string };
  if (decoded.type !== 'access') {
    throw new Error('Invalid token type');
  }
  // Backfill authProvider for tokens issued before this field existed
  if (!decoded.authProvider) {
    decoded.authProvider = 'phone';
  }
  return decoded;
};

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

  // Fetch profile to get verified, subscribed, and gender status
  const profile = await readProfile(user._id);

  const accessToken = generateAccessToken({
    phone: normalizedPhone,
    email: user.email,
    authProvider: 'phone',
    userId: user._id,
    verified: profile?.verified ?? false,
    subscribed: profile?.subscribed ?? false,
    gender: profile?.gender ?? null,
  });

  res.cookie('accessToken', accessToken, getAccessTokenCookieOptions());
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
  const token = req.cookies?.accessToken;

  if (!phone || typeof phone !== 'string' || !token) {
    return res.status(401).json({ error: 'Not authenticated', message: APP_UPDATE_REQUIRED_MESSAGE });
  }

  try {
    const decoded = verifyAccessToken(token);
    if (decoded.phone !== normalizePhone(phone)) {
      return res.status(401).json({ error: 'Not authenticated', message: APP_UPDATE_REQUIRED_MESSAGE });
    }
    return res.json({ authenticated: true });
  } catch {
    return res.status(401).json({ error: 'Not authenticated', message: APP_UPDATE_REQUIRED_MESSAGE });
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

    const profile = await readProfile(user._id);
    const verified = profile?.verified ?? false;
    const subscribed = profile?.subscribed ?? false;
    const gender = profile?.gender ?? null;

    const accessToken = generateAccessToken({
      phone: user.phone,
      email,
      authProvider: 'google',
      userId: user._id,
      verified,
      subscribed,
      gender,
    });

    res.cookie('accessToken', accessToken, getAccessTokenCookieOptions());
    res.json({ authenticated: true });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to create session',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// POST /auth/msg91/verify - Verify MSG91 access token (DEPRECATED - kept for backwards compatibility)
router.post('/msg91/verify', async (req: Request, res: Response) => {
  try {
    const { accessToken, phone } = req.body;

    if (!accessToken) {
      return res.status(400).json({ error: 'Access token is required' });
    }

    if (!phone) {
      return res.status(400).json({ error: 'Phone number is required' });
    }

    if (!MSG91_AUTH_KEY) {
      console.error('MSG_TOKEN environment variable is not set');
      return res.status(500).json({ error: 'Server configuration error' });
    }

    // Log curl equivalent for debugging
    const requestBody = {
      authkey: MSG91_AUTH_KEY,
      'access-token': accessToken,
    };
    console.log(`curl -X POST '${MSG91_VERIFY_URL}' \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json' \\
  -d '${JSON.stringify(requestBody)}'`);

    // Verify token with MSG91 API
    const verifyResponse = await fetch(MSG91_VERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        authkey: MSG91_AUTH_KEY,
        'access-token': accessToken,
      }),
    });

    const verifyData = await verifyResponse.json() as { type?: string; message?: string };

    // Check if verification was successful
    if (!verifyResponse.ok || verifyData.type === 'error') {
      console.error('MSG91 verification failed:', verifyData);
      return res.status(401).json({
        error: 'Token verification failed',
        details: verifyData.message || 'Invalid or expired token'
      });
    }

    // Normalize phone number (remove spaces, ensure format)
    const normalizedPhone = phone.replace(/\s+/g, '').replace(/^\+/, '');

    // Check if user exists, if not create new user


    let user = await findUserByPhone(normalizedPhone);
   
    if (!user) {
      user = await createUser(normalizedPhone);
    }

    // Fetch profile to get verified, subscribed, and gender status
    const profile = await readProfile(user._id);
    const verified = profile?.verified ?? false;
    const subscribed = profile?.subscribed ?? false;
    const gender = profile?.gender ?? null;

    // Generate our access token
    const ourAccessToken = generateAccessToken({
      phone: normalizedPhone,
      email: user.email,
      authProvider: 'phone',
      userId: user._id,
      verified,
      subscribed,
      gender,
    });

    // Set cookie
    res.cookie('accessToken', ourAccessToken, getAccessTokenCookieOptions());

    res.json({ authenticated: true });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to verify token',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// GET /auth/me - Check authentication status (with sliding expiration)
router.get('/me', async (req: Request, res: Response) => {
  try {
    const accessToken = req.cookies?.accessToken;

    // No token → logged out
    if (!accessToken) {
      return res.status(401).json({ loggedIn: false });
    }

    try {
      const payload = verifyAccessToken(accessToken);
      const now = Math.floor(Date.now() / 1000);
      const timeLeft = payload.exp - now;

      // Sliding expiration: if less than 1 day left, issue new token
      if (timeLeft < REFRESH_THRESHOLD) {
        // Fetch fresh profile data
        const profile = await readProfile(payload.userId);
        const verified = profile?.verified ?? payload.verified;
        const subscribed = profile?.subscribed ?? payload.subscribed;
        const gender = profile?.gender ?? payload.gender;

        const newToken = generateAccessToken({
          phone: payload.phone,
          email: payload.email,
          authProvider: payload.authProvider,
          userId: payload.userId,
          verified,
          subscribed,
          gender,
        });

        res.cookie('accessToken', newToken, getAccessTokenCookieOptions());

        return res.json({
          loggedIn: true,
          user: {
            phone: payload.phone,
            email: payload.email,
            authProvider: payload.authProvider,
            userId: payload.userId,
            verified,
            subscribed,
          }
        });
      }

      return res.json({
        loggedIn: true,
        user: {
          phone: payload.phone,
          email: payload.email,
          authProvider: payload.authProvider,
          userId: payload.userId,
          verified: payload.verified ?? false,
          subscribed: payload.subscribed ?? false,
        }
      });
    } catch (err) {
      // Token expired or invalid
      res.clearCookie('accessToken', getAccessTokenCookieOptions());
      return res.status(401).json({ loggedIn: false });
    }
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
    res.clearCookie('accessToken', getAccessTokenCookieOptions());

    res.json({ loggedOut: true });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to logout',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

export default router;
