/**
 * Shared Playwright fixtures for web/ and security/ specs.
 *
 *   import { test, expect, finding, observe } from '../lib/fixtures.js';
 *
 *   test('x', async ({ page, loginAs, api }) => {
 *     await loginAs('conn.sender');           // sets the auth cookie for this persona
 *     await page.goto('/dashboard');
 *     const r = await api.as('sec.a').get('/profiles/discover');
 *   });
 *
 * finding()  → shows up in the report as a UX or security problem (does not fail the test by itself)
 * observe()  → neutral measurement shown in the report (e.g. "verified badge appears only after re-login")
 */
import { test as base, expect, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import { cookieHeader, loginContext, mintToken, tokenFor, type TokenClaims } from './auth.js';
import { env } from './env.js';
import { persona, type Persona } from '../setup/personas.js';

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type FindingKind = 'security' | 'ux' | 'bug' | 'data';

export interface Finding {
  kind: FindingKind;
  severity: Severity;
  title: string;
  detail?: string;
  screenshot?: string;
}

/** Record a problem for the report. Use expect.soft alongside if the test should also fail. */
export function finding(f: Finding): void {
  base.info().annotations.push({ type: 'finding', description: JSON.stringify(f) });
}

/** Record a neutral observation (measurement) for the report. */
export function observe(title: string, detail: string): void {
  base.info().annotations.push({ type: 'observation', description: JSON.stringify({ title, detail }) });
}

/** Attach a named screenshot that the report shows next to findings. */
export async function snap(page: Page, name: string): Promise<string> {
  const file = base.info().outputPath(`${name.replace(/[^a-z0-9-]+/gi, '-')}.png`);
  await page.screenshot({ path: file, fullPage: false });
  await base.info().attach(name, { path: file, contentType: 'image/png' });
  return file;
}

type Who = string | Persona;
const resolve = (who: Who): Persona => (typeof who === 'string' ? persona(who) : who);

class ApiAs {
  constructor(private request: APIRequestContext, private token: string | null) {}
  private headers(extra?: Record<string, string>) {
    return { ...(this.token ? cookieHeader(this.token) : {}), ...(extra ?? {}) };
  }
  private url(p: string) { return p.startsWith('http') ? p : `${env.apiUrl}${p.startsWith('/') ? '' : '/'}${p}`; }
  get(p: string, headers?: Record<string, string>): Promise<APIResponse> {
    return this.request.get(this.url(p), { headers: this.headers(headers), maxRedirects: 0 });
  }
  post(p: string, data?: unknown, headers?: Record<string, string>): Promise<APIResponse> {
    return this.request.post(this.url(p), { headers: this.headers(headers), data, maxRedirects: 0 });
  }
  put(p: string, data?: unknown): Promise<APIResponse> {
    return this.request.put(this.url(p), { headers: this.headers(), data });
  }
  patch(p: string, data?: unknown): Promise<APIResponse> {
    return this.request.patch(this.url(p), { headers: this.headers(), data });
  }
  delete(p: string, data?: unknown): Promise<APIResponse> {
    return this.request.delete(this.url(p), { headers: this.headers(), data });
  }
}

export interface Api {
  /** Requests authenticated as a persona (optionally with tweaked token claims). */
  as(who: Who, claims?: Partial<TokenClaims>): ApiAs;
  /** Requests with a raw token string (forged, expired, tampered...). */
  withToken(token: string): ApiAs;
  /** Requests with no cookie at all. */
  anon(): ApiAs;
}

export const test = base.extend<{
  loginAs: (who: Who, claims?: Partial<TokenClaims>) => Promise<Persona>;
  /** Log the browser in with a raw token, e.g. freshUser.token({ verified: true }). */
  loginToken: (token: string) => Promise<void>;
  api: Api;
}>({
  page: async ({ page }, use) => {
    // Never send analytics from tests.
    // PostHog direct, and the /ingest/* proxy both Next apps use to forward to eu.i.posthog.com.
    await page.route(/posthog|\/ingest\//, (route) => route.abort());
    await use(page);
  },
  loginAs: async ({ context }, use) => {
    await use(async (who, claims) => {
      const p = resolve(who);
      await context.clearCookies();
      await loginContext(context, p, claims);
      return p;
    });
  },
  loginToken: async ({ context }, use) => {
    await use(async (token) => {
      await context.clearCookies();
      await context.addCookies([
        { name: 'accessToken', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
      ]);
    });
  },
  api: async ({ request }, use) => {
    await use({
      as: (who, claims) => new ApiAs(request, tokenFor(resolve(who), claims)),
      withToken: (token) => new ApiAs(request, token),
      anon: () => new ApiAs(request, null),
    });
  },
});

export { expect, mintToken, persona };
export { tokenFor } from './auth.js';
