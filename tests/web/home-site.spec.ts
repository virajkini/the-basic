/**
 * Marketing site (client/amgel-jodi-home, port 3000): every page loads cleanly on every browser
 * size, internal links resolve, and the contact form works.
 *
 * Contact budget: POST /api/contact allows only 3 requests per IP per HOUR (counting failures).
 * This file sends at most ONE request per browser project (the successful submission). If the
 * limit is already used up, the test checks that the UI shows the limit error instead.
 */
import type { ConsoleMessage, Page } from '@playwright/test';
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import { env } from '../lib/env.js';
import { stageDb } from '../lib/db.js';

// PostHog is proxied through /ingest on both Next apps; the shared fixture only blocks *posthog* URLs.
test.beforeEach(async ({ page }) => { await page.route('**/ingest/**', (r) => r.abort()); });


const PAGES = [
  '/',
  '/about',
  '/contact',
  '/privacy',
  '/terms',
  '/child-safety',
  '/create-free-biodata',
  '/gsb-konkani-matrimony-free',
  '/gsb-festival-goals',
  '/gsb-konkani-match-search',
  '/gsb-konkani-wedding-traditions',
  '/udupi-mangalore-marriage-culture',
  '/why-gsb-community-strong',
  '/gsb-marriage',
  '/konkani-gsb-wedding-life',
];

/** Errors we ignore: blocked analytics (fixture aborts PostHog; /ingest is the PostHog proxy) and dev-only noise. */
function isNoise(text: string, url = ''): boolean {
  const s = `${text} ${url}`;
  return /posthog|\/ingest\/|127\.0\.0\.1:9\b|ERR_CONNECTION_REFUSED|ERR_FAILED|net::ERR_ABORTED|Download the React DevTools|\[Fast Refresh\]|\[HMR\]|googletagmanager|google-analytics|accounts\.google\.com|gsi\/client/i.test(s);
}

/**
 * Errors caused by running on localhost, not by the site: the auth probe on "/" (401 when logged out,
 * by design) and the CDN's CORS rule, which allows only the amgeljodi.com origins.
 */
function isLocalOnly(text: string, url = ''): boolean {
  return (/\/api\/auth\/me/.test(url) && /401/.test(text))
    // Chromium: "Access to fetch at 'https://static.amgeljodi.com/…' from origin 'http://localhost:3000' … CORS policy"
    || (/static\.amgeljodi\.com/.test(`${text} ${url}`) && /CORS|access control|Access-Control-Allow-Origin/i.test(text))
    // WebKit logs a separate line without the URL.
    || /^Origin http:\/\/localhost:\d+ is not allowed by Access-Control-Allow-Origin/.test(text);
}

function collectErrors(page: Page): { errors: string[]; local: string[] } {
  const errors: string[] = [];
  const local: string[] = [];
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() !== 'error' || isNoise(m.text(), m.location().url)) return;
    const line = `console: ${m.text().slice(0, 200)}${m.location().url ? ` [${m.location().url}]` : ''}`;
    (isLocalOnly(m.text(), m.location().url) ? local : errors).push(line);
  });
  page.on('pageerror', (e) => {
    if (!isNoise(e.message)) errors.push(`pageerror: ${e.message.slice(0, 300)}`);
  });
  return { errors, local };
}

test.describe('Home site pages', () => {
  for (const path of PAGES) {
    test(`${path} loads with a title, an h1, no errors and no sideways scroll`, async ({ page }) => {
      const { errors, local } = collectErrors(page);
      const res = await page.goto(env.homeUrl + path, { waitUntil: 'load' });
      expect(res?.status(), `${path} HTTP status`).toBe(200);

      await expect(page).toHaveTitle(/\S/);
      const h1 = page.locator('h1');
      expect.soft(await h1.count(), `${path} has an h1`).toBeGreaterThan(0);
      if ((await h1.count()) > 1) {
        observe(`Home ${path}: ${await h1.count()} h1 elements`, 'More than one h1 on the page (SEO/accessibility prefer one).');
      }

      // Let client components settle (fonts, hydration).
      await page.waitForLoadState('networkidle').catch(() => undefined);

      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      if (scrollWidth > clientWidth + 1) {
        const culprits = await page.evaluate(() => {
          const w = document.documentElement.clientWidth;
          return Array.from(document.querySelectorAll('body *'))
            .filter((el) => el.getBoundingClientRect().right > w + 1)
            .slice(0, 5)
            .map((el) => `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)}`);
        });
        finding({
          kind: 'ux', severity: 'medium',
          title: `Home ${path} scrolls sideways at ${clientWidth}px wide`,
          detail: `scrollWidth ${scrollWidth} > clientWidth ${clientWidth}. Wider elements: ${culprits.join(' | ')}`,
          screenshot: await snap(page, `overflow-${path.replace(/\//g, '_') || 'home'}`),
        });
      }
      expect.soft(scrollWidth, `${path} horizontal overflow`).toBeLessThanOrEqual(clientWidth + 1);

      if (errors.length) {
        finding({
          kind: 'bug', severity: 'low',
          title: `Home ${path} logs errors in the browser console`,
          detail: errors.slice(0, 5).join('\n'),
        });
      }
      expect.soft(errors, `${path} console errors`).toEqual([]);
      if (local.length) {
        observe(`Home ${path}: localhost-only console errors`, [...new Set(local)].join('\n'));
      }
    });
  }

  test('internal links on the home page resolve (no 404)', async ({ page, request }) => {
    await page.goto(env.homeUrl + '/');
    const hrefs = await page.locator('a[href]').evaluateAll((as) =>
      Array.from(new Set(as.map((a) => (a as HTMLAnchorElement).href))));
    const internal = hrefs
      .filter((h) => h.startsWith(env.homeUrl))
      .map((h) => h.split('#')[0])
      .filter((h, i, all) => h && all.indexOf(h) === i);
    expect(internal.length, 'home page has internal links').toBeGreaterThan(3);

    const broken: string[] = [];
    for (const url of internal) {
      const r = await request.get(url, { maxRedirects: 5 });
      if (r.status() >= 400) broken.push(`${url} → ${r.status()}`);
    }
    if (broken.length) {
      finding({ kind: 'bug', severity: 'medium', title: 'Broken internal links on the home page', detail: broken.join('\n') });
    }
    expect(broken).toEqual([]);

    // In-page anchors point at sections that exist.
    const anchors = await page.locator('a[href^="#"]').evaluateAll((as) =>
      Array.from(new Set(as.map((a) => a.getAttribute('href')!))).filter((h) => h.length > 1));
    for (const a of anchors) {
      expect.soft(await page.locator(a).count(), `anchor ${a} has a target`).toBeGreaterThan(0);
    }

    // Placeholder links ("#") look clickable but go nowhere.
    const dead = await page.locator('a[href="#"]').count();
    if (dead) observe('Home: placeholder links', `${dead} link(s) on the home page have href="#".`);
  });
});

test.describe('Contact form', () => {
  test('validation messages, then a successful submission saved to the stage DB', async ({ page }) => {
    await page.goto(env.homeUrl + '/contact');
    await expect(page.getByRole('heading', { name: 'Contact Us', level: 1 })).toBeVisible();
    // Wait for hydration so submit goes through React (not a native GET form post).
    await page.waitForLoadState('networkidle').catch(() => undefined);

    let posts = 0;
    page.on('request', (r) => { if (r.url().includes('/api/contact') && r.method() === 'POST') posts++; });

    const name = page.getByLabel('Your Name *');
    const email = page.getByLabel('Email Address');
    const phone = page.getByLabel('Phone Number');
    const subject = page.getByLabel('Subject *');
    const message = page.getByLabel('Message *');
    const send = page.getByRole('button', { name: /Send Message/ });

    // Empty form: the browser's required-field check stops it (native bubble, no app text).
    await send.click();
    expect(await name.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
    expect(posts).toBe(0);

    // Required fields but neither email nor phone → app message.
    await name.fill('Playwright Contact Test');
    await subject.selectOption('feedback');
    await message.fill('Automated stage test message. Please ignore.');
    await send.click();
    await expect(page.getByText('Please provide either an email address or phone number')).toBeVisible();
    expect(posts).toBe(0);

    // Malformed email → native type=email check blocks submission.
    await email.fill('not-an-email');
    await send.click();
    expect(await email.evaluate((el: HTMLInputElement) => el.validity.typeMismatch)).toBe(true);
    expect(posts).toBe(0);

    // Phone has no client-side format check (server checks 10–15 digits).
    await email.fill('');
    await phone.fill('12');
    const phoneValid = await phone.evaluate((el: HTMLInputElement) => el.checkValidity());
    if (phoneValid) observe('Contact: phone not checked in the browser', 'A 2-digit phone passes the form; only the server rejects it after a round trip (and that counts toward the 3-per-hour limit).');
    await phone.fill('');

    // Successful submission (the one POST of this test).
    const tag = `pw-${test.info().project.name}-${Date.now()}`;
    await email.fill(`${tag}@example.com`);
    const resP = page.waitForResponse((r) => r.url().includes('/api/contact') && r.request().method() === 'POST');
    await send.click();
    const res = await resP;
    if (res.status() === 429) {
      observe('Contact form rate limit reached', 'POST /api/contact allows 3 submissions per IP per hour; this run had already used them, so only the error display was checked.');
      await expect(page.getByText(/Too many submissions/)).toBeVisible();
      return;
    }
    expect(res.status()).toBe(201);
    await expect(page.getByRole('heading', { name: 'Message Sent!' })).toBeVisible();

    const saved = await (await stageDb()).collection('contact_messages').findOne({ email: `${tag}@example.com` });
    expect(saved, 'message saved in the stage DB').not.toBeNull();
    expect(saved!.subject).toBe('feedback');

    // "Send another message" resets the form.
    await page.getByRole('button', { name: 'Send another message' }).click();
    await expect(name).toHaveValue('');
    await expect(email).toHaveValue('');
  });

  test('contact page FAQ refers to a button that exists', async ({ page }) => {
    await page.goto(env.homeUrl + '/contact');
    const faq = page.getByText(/Click on "Begin Your Story"/);
    if (await faq.count()) {
      await page.goto(env.homeUrl + '/');
      const exists = await page.getByRole('button', { name: /Begin Your Story/ }).count();
      if (!exists) {
        finding({
          kind: 'ux', severity: 'low',
          title: 'Contact FAQ mentions a "Begin Your Story" button that does not exist',
          detail: 'contact/page.tsx says: Click on "Begin Your Story"… but the home page buttons are "Register Free", "Login" and "Start Your Journey Today".',
        });
      }
      expect.soft(exists, '"Begin Your Story" button on home').toBeGreaterThan(0);
    }
  });
});
