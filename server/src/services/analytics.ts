/**
 * Server-side PostHog, for OTP abuse monitoring only.
 *
 * Only pre-login OTP requests are sent: the phone number asked for and the caller's IP, so
 * abuse (one caller cycling through many numbers) can be traced. Nothing is sent after login
 * and these events are never linked to a user or person profile.
 *
 * The IP goes in `client_ip`, not `$ip`: the project discards `$ip` (and so does this client,
 * which runs on our server and would otherwise report the server's address).
 *
 * Disabled when POSTHOG_KEY is not set.
 */

import { Request, Response, NextFunction } from 'express';
import { PostHog } from 'posthog-node';
import { getClientIp } from '../middleware/clientIp.js';
import { APP_ENV } from '../config/appEnv.js';

const POSTHOG_KEY = process.env.POSTHOG_KEY;
const POSTHOG_HOST = process.env.POSTHOG_HOST || 'https://eu.i.posthog.com';

// Analytics must never hold up a request: short timeout, no retries, sent in small batches.
const client = POSTHOG_KEY
  ? new PostHog(POSTHOG_KEY, {
      host: POSTHOG_HOST,
      flushAt: 10,
      flushInterval: 5000,
      requestTimeout: 3000,
      fetchRetryCount: 0,
      // Geo would come from our server's address, not the caller's.
      disableGeoip: true,
    })
  : null;

function outcomeOf(res: Response): string {
  if (res.statusCode < 300) return 'sent';
  if (res.statusCode === 429) return `blocked_${res.locals.otpBlockedBy || 'limit'}`;
  if (res.statusCode < 500) return 'rejected';
  return 'failed';
}

/**
 * Captures `otp_requested` once the response is sent, so it records the outcome
 * (sent, blocked by the IP or phone limit, rejected, failed). Put it before the rate limiters.
 */
export function trackOtpRequest(kind: 'send' | 'resend') {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!client) return next();
    res.on('finish', () => {
      const ip = getClientIp(req);
      const phone = typeof req.body?.phone === 'string' ? req.body.phone : String(req.body?.phone ?? '');
      try {
        client.capture({
          distinctId: `otp-ip:${ip ?? 'unknown'}`,
          event: 'otp_requested',
          properties: {
            kind,
            outcome: outcomeOf(res),
            status_code: res.statusCode,
            phone,
            phone_country_prefix: phone.startsWith('91') ? '91' : phone.slice(0, 3),
            client_ip: ip,
            forwarded_for: req.headers['x-forwarded-for'] ?? null,
            user_agent: req.headers['user-agent'] ?? null,
            origin: req.headers.origin ?? null,
            app_env: APP_ENV,
            $process_person_profile: false,
          },
        });
      } catch (error) {
        console.error('[Analytics] capture failed:', error);
      }
    });
    next();
  };
}

/** Send queued events before the process exits. */
export async function shutdownAnalytics(): Promise<void> {
  await client?.shutdown();
}
