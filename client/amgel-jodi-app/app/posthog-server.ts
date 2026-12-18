import { PostHog } from 'posthog-node'

/**
 * Server-side PostHog for one-off events in request handlers (e.g. logout).
 * Analytics must never hold up the user: short request timeout and no retries,
 * so an unreachable PostHog costs a few seconds at most, not minutes.
 */
export function getPostHogClient() {
  return new PostHog(process.env.NEXT_PUBLIC_POSTHOG_KEY!, {
    host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    flushAt: 1,
    flushInterval: 0,
    requestTimeout: 3000,
    fetchRetryCount: 0,
  })
}
