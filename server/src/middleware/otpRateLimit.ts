/**
 * OTP Rate Limiting Middleware
 *
 * Per-phone limits stop repeated SMS to one number and OTP guessing. They used to be keyed on
 * IP + phone with the IP read from the left of X-Forwarded-For, which the client controls: a new
 * fake IP per request reset the count. The per-IP send limit (otpIpRateLimiter) reads the IP
 * App Runner appended instead (see clientIp.ts), which the caller can't fake.
 */

import { Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { getClientIp, ipRateLimitKey } from './clientIp.js';

// In-memory store for rate limiting
// For production with multiple servers, consider using Redis
interface RateLimitStore {
  [key: string]: {
    count: number;
    resetTime: number;
  };
}

const store: RateLimitStore = {};

// Cleanup old entries every hour
setInterval(() => {
  const now = Date.now();
  Object.keys(store).forEach((key) => {
    if (store[key].resetTime < now) {
      delete store[key];
    }
  });
}, 60 * 60 * 1000); // 1 hour

/** Wrong OTP guesses allowed per OTP; the next request must ask for a new OTP (routes/otp.ts). */
export const MAX_WRONG_OTP_ATTEMPTS = 5;

/**
 * Send / resend limit: 5 OTPs per phone number per 15 minutes, whatever the caller's IP.
 */
export const otpRateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const phone = req.body.phone;

  if (!phone) {
    return res.status(400).json({
      error: 'Phone number is required'
    });
  }

  const key = `send:${String(phone)}`;
  const now = Date.now();

  // Rate limit configuration
  const MAX_ATTEMPTS = 5; // Maximum attempts
  const WINDOW_MS = 15 * 60 * 1000; // 15 minutes window

  // Initialize or get existing entry
  if (!store[key]) {
    store[key] = {
      count: 0,
      resetTime: now + WINDOW_MS,
    };
  }

  const entry = store[key];

  // Reset if window has passed
  if (now > entry.resetTime) {
    entry.count = 0;
    entry.resetTime = now + WINDOW_MS;
  }

  // Check if limit exceeded
  if (entry.count >= MAX_ATTEMPTS) {
    res.locals.otpBlockedBy = 'phone';
    const timeLeft = Math.ceil((entry.resetTime - now) / 1000 / 60);
    return res.status(429).json({
      error: 'Too many OTP requests',
      message: `Please wait ${timeLeft} minutes before trying again`,
      retryAfter: timeLeft * 60, // in seconds
    });
  }

  // Increment counter
  entry.count++;

  // Add headers for rate limit info
  res.setHeader('X-RateLimit-Limit', MAX_ATTEMPTS.toString());
  res.setHeader('X-RateLimit-Remaining', (MAX_ATTEMPTS - entry.count).toString());
  res.setHeader('X-RateLimit-Reset', new Date(entry.resetTime).toISOString());

  next();
};

/**
 * Send / resend limit per caller IP: 8 OTPs per hour across all phone numbers, so one caller
 * can't cycle through many numbers (the per-phone limit above doesn't stop that).
 * The IP comes from getClientIp (App Runner's own X-Forwarded-For entry, not one the caller
 * can fake). When no public IP is found (local development) the limit is skipped.
 */
export const otpIpRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  // We read X-Forwarded-For ourselves in getClientIp; turn off the library's warning about it.
  validate: { xForwardedForHeader: false },
  skip: (req: Request) => getClientIp(req) === null,
  keyGenerator: (req: Request) => `send-ip:${ipRateLimitKey(getClientIp(req) as string)}`,
  handler: (_req: Request, res: Response) => {
    res.locals.otpBlockedBy = 'ip';
    res.status(429).json({
      error: 'Too many OTP requests',
      message: 'Too many OTP requests from your network. Please try again in an hour.',
    });
  },
});

/**
 * Verify limit: 10 attempts per phone number per 15 minutes, whatever the caller's IP.
 * On top of this, an OTP is cancelled after MAX_WRONG_OTP_ATTEMPTS wrong guesses.
 */
export const verifyRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 attempts per window per phone number
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many verification attempts',
    message: 'Please wait before trying again',
  },
  keyGenerator: (req: Request) => `verify:${String(req.body?.phone || '')}`,
});
