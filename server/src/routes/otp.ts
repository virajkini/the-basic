/**
 * OTP Routes
 * Handles OTP sending and verification
 *
 * This file acts as the interface between the client and the OTP provider.
 * To switch OTP providers, only update the import from msg91Service to your new provider.
 */

import express, { Request, Response } from 'express';
import { sendOtp, verifyOtp, resendOtp } from '../services/msg91Service.js';
import { otpRateLimiter, otpIpRateLimiter, verifyRateLimiter, MAX_WRONG_OTP_ATTEMPTS } from '../middleware/otpRateLimit.js';
import { trackOtpRequest } from '../services/analytics.js';
import { BYPASS_OTP, STAGE_OTP_CODE } from '../config/appEnv.js';
import { createPhoneSession } from './auth.js';

const router = express.Router();

// Temporary storage for request IDs (in production, use Redis or similar)
// Maps phone number to request ID and the wrong guesses made against that OTP
const otpSessions = new Map<string, { requestId: string; expiresAt: number; wrongAttempts: number }>();

// Cleanup expired sessions every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [phone, session] of otpSessions.entries()) {
    if (now > session.expiresAt) {
      otpSessions.delete(phone);
    }
  }
}, 5 * 60 * 1000);

/**
 * POST /api/otp/send
 * Send OTP to phone number
 */
router.post('/send', trackOtpRequest('send'), otpIpRateLimiter, otpRateLimiter, async (req: Request, res: Response) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({
        error: 'Phone number is required',
      });
    }

    // Validate phone format (basic validation)
    const phoneRegex = /^\d{10,15}$/;
    if (!phoneRegex.test(phone)) {
      return res.status(400).json({
        error: 'Invalid phone number format',
        message: 'Phone number should contain 10-15 digits',
      });
    }

    console.log(`[OTP] Sending OTP to phone: ${phone}`);

    // In stage, bypass the external OTP provider.
    const requestId = BYPASS_OTP ? `stage-${phone}` : await sendOtp(phone);

    // Store request ID for verification
    // Session expires in 10 minutes
    otpSessions.set(phone, {
      requestId,
      expiresAt: Date.now() + 10 * 60 * 1000,
      wrongAttempts: 0,
    });

    console.log(`[OTP] OTP sent successfully. Request ID: ${requestId}`);

    res.json({
      success: true,
      message: 'OTP sent successfully',
      ...(BYPASS_OTP ? { otp: STAGE_OTP_CODE } : {}),
    });
  } catch (error) {
    console.error('[OTP] Send error:', error);

    const errorMessage = error instanceof Error ? error.message : 'Failed to send OTP';

    res.status(500).json({
      error: 'Failed to send OTP',
      message: errorMessage,
    });
  }
});

/**
 * POST /api/otp/verify
 * Verify OTP code and, on success, create the login session (accessToken cookie)
 */
router.post('/verify', verifyRateLimiter, async (req: Request, res: Response) => {
  try {
    const { phone, otp } = req.body;

    if (!phone) {
      return res.status(400).json({
        error: 'Phone number is required',
      });
    }

    if (!otp) {
      return res.status(400).json({
        error: 'OTP is required',
      });
    }

    // Validate OTP format
    const otpRegex = /^\d{4,6}$/;
    if (!otpRegex.test(otp)) {
      return res.status(400).json({
        error: 'Invalid OTP format',
        message: 'OTP should be 4-6 digits',
      });
    }

    // Get request ID from session
    const session = otpSessions.get(phone);

    if (!session) {
      return res.status(400).json({
        error: 'No OTP session found',
        message: 'Please request a new OTP',
      });
    }

    // Check if session expired
    if (Date.now() > session.expiresAt) {
      otpSessions.delete(phone);
      return res.status(400).json({
        error: 'OTP expired',
        message: 'Please request a new OTP',
      });
    }

    console.log(`[OTP] Verifying OTP for phone: ${phone}`);

    // In stage, only the fixed OTP is accepted.
    const isValid = BYPASS_OTP ? otp === STAGE_OTP_CODE : await verifyOtp(session.requestId, otp);

    if (!isValid) {
      // Cancel the OTP after too many wrong guesses, so a 4-digit code can't be brute-forced.
      session.wrongAttempts += 1;
      if (session.wrongAttempts >= MAX_WRONG_OTP_ATTEMPTS) {
        otpSessions.delete(phone);
        return res.status(429).json({
          error: 'Too many wrong attempts',
          message: 'Too many wrong attempts. Please request a new OTP.',
        });
      }
      return res.status(400).json({
        error: 'Invalid OTP',
        message: 'The OTP you entered is incorrect',
      });
    }

    // Clear session after successful verification
    otpSessions.delete(phone);

    console.log(`[OTP] OTP verified successfully for phone: ${phone}`);

    // The phone number is now proven - create the session (sets the accessToken cookie).
    await createPhoneSession(res, phone);

    res.json({
      success: true,
      authenticated: true,
      message: 'OTP verified successfully',
      phone,
    });
  } catch (error) {
    console.error('[OTP] Verify error:', error);

    const errorMessage = error instanceof Error ? error.message : 'Failed to verify OTP';

    res.status(500).json({
      error: 'Failed to verify OTP',
      message: errorMessage,
    });
  }
});

/**
 * POST /api/otp/resend
 * Resend OTP to phone number
 */
router.post('/resend', trackOtpRequest('resend'), otpIpRateLimiter, otpRateLimiter, async (req: Request, res: Response) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({
        error: 'Phone number is required',
      });
    }

    console.log(`[OTP] Resending OTP to phone: ${phone}`);

    // In stage, bypass the external OTP provider.
    const requestId = BYPASS_OTP ? `stage-${phone}` : await resendOtp(phone);

    // Update session with new request ID
    otpSessions.set(phone, {
      requestId,
      expiresAt: Date.now() + 10 * 60 * 1000,
      wrongAttempts: 0,
    });

    console.log(`[OTP] OTP resent successfully. Request ID: ${requestId}`);

    res.json({
      success: true,
      message: 'OTP resent successfully',
      ...(BYPASS_OTP ? { otp: STAGE_OTP_CODE } : {}),
    });
  } catch (error) {
    console.error('[OTP] Resend error:', error);

    const errorMessage = error instanceof Error ? error.message : 'Failed to resend OTP';

    res.status(500).json({
      error: 'Failed to resend OTP',
      message: errorMessage,
    });
  }
});

export default router;
