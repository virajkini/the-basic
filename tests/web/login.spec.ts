/**
 * Home-site login (client/amgel-jodi-home/app/components/LoginSheet.tsx).
 *
 * OTP budget: /otp/verify allows 10 attempts per IP (+phone) per 15 minutes. This file does at most
 * ONE wrong-OTP verify and ONE correct verify per browser project, each on a brand-new random phone.
 * Everything else stops before verifying.
 */
import type { Page, Locator } from '@playwright/test';
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import { env } from '../lib/env.js';
import { randomTestPhone } from '../lib/fresh.js';
import { getUserByPhone, stageDb } from '../lib/db.js';

// PostHog is proxied through /ingest on both Next apps; the shared fixture only blocks *posthog* URLs.
test.beforeEach(async ({ page }) => { await page.route('**/ingest/**', (r) => r.abort()); });


/** Brand-new 10-digit local number (country code 91 is the sheet's default). */
const newLocalPhone = () => randomTestPhone().slice(2);

/** The header "Login" button (desktop nav and mobile header each have one; only one is visible). */
function headerLogin(page: Page): Locator {
  return page.locator('header').getByRole('button', { name: /^Login/ }).locator('visible=true').first();
}

async function openSheet(page: Page): Promise<{ sheet: Locator; phone: Locator; send: Locator }> {
  await page.goto(env.homeUrl + '/');
  await headerLogin(page).click();
  const sheet = page.locator('div.fixed.inset-0.z-\\[100\\]');
  await expect(sheet.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  return {
    sheet,
    phone: sheet.getByPlaceholder('9876543210'),
    send: sheet.getByRole('button', { name: /Send OTP/ }),
  };
}

async function sendOtp(page: Page, phone: Locator, send: Locator, local: string): Promise<void> {
  await phone.fill(local);
  const res = page.waitForResponse((r) => r.url().includes('/otp/send') && r.request().method() === 'POST');
  await send.click();
  expect((await res).status(), 'POST /otp/send').toBe(200);
}

test.describe('Login sheet', () => {
  test('opens from the header Login button and the page CTAs, and closes', async ({ page }) => {
    const { sheet, phone } = await openSheet(page);
    await expect(sheet.getByText('Enter your phone number to continue')).toBeVisible();
    await expect(phone).toBeVisible();

    // Escape closes it.
    await page.keyboard.press('Escape');
    await expect(sheet.getByRole('heading', { name: 'Welcome' })).toBeHidden();

    // Hero CTA "Register Free" opens the same sheet.
    await page.getByRole('button', { name: /Register Free/ }).first().click();
    await expect(sheet.getByRole('heading', { name: 'Welcome' })).toBeVisible();

    // The close (X) button has no accessible name: a screen reader announces just "button".
    const closeBtn = sheet.locator('button.absolute').first();
    const closeName = (await closeBtn.getAttribute('aria-label')) ?? (await closeBtn.innerText()).trim();
    if (!closeName) {
      finding({
        kind: 'ux', severity: 'low',
        title: 'Login sheet close button has no accessible label',
        detail: 'The X button in LoginSheet.tsx has only an SVG icon and no aria-label, so screen readers read it as "button".',
      });
    }
    await closeBtn.click();
    await expect(sheet.getByRole('heading', { name: 'Welcome' })).toBeHidden();
    // Body scroll lock is released after closing.
    await expect.poll(() => page.evaluate(() => document.body.style.position)).toBe('');
  });

  test('phone step: input rules, Send OTP stays disabled until 10 digits, country picker', async ({ page }) => {
    const { sheet, phone, send } = await openSheet(page);

    // Auto-focus on the phone input.
    await expect(phone).toBeFocused();

    // Empty → disabled.
    await expect(send).toBeDisabled();

    // Too short → still disabled, and no message explaining why.
    await phone.fill('98765');
    await expect(send).toBeDisabled();
    const helper = sheet.getByText(/10.digit|valid (phone|mobile)/i);
    if ((await helper.count()) === 0) {
      observe(
        'Login: short phone number gives no message',
        'With fewer than 10 digits the "Send OTP" button is just disabled; no text tells the user a 10-digit number is needed.',
      );
    }

    // Letters/symbols are stripped, length capped at 10.
    await phone.fill('');
    await phone.pressSequentially('98a7-6 5432109999');
    await expect(phone).toHaveValue('9876543210');
    await expect(send).toBeEnabled();

    // An obviously invalid national number (all zeros) is accepted by the client.
    await phone.fill('0000000000');
    if (await send.isEnabled()) {
      observe(
        'Login: no number plausibility check',
        '"0000000000" enables "Send OTP": the client only checks for 10 digits. The server accepts any 10–15 digits.',
      );
    }

    // Country picker.
    await sheet.getByRole('button', { name: /\+91/ }).click();
    await sheet.getByRole('button', { name: /United States/ }).click();
    await expect(sheet.getByRole('button', { name: /\+1\b/ })).toBeVisible();
    await expect(sheet.getByRole('button', { name: /United States/ })).toBeHidden();
  });

  test('Google sign-in button is offered (not clicked through)', async ({ page }) => {
    const { sheet } = await openSheet(page);
    const google = sheet.getByRole('button', { name: 'Continue with Google' });
    if ((await google.count()) === 0) {
      observe('Login: no Google button', 'NEXT_PUBLIC_GOOGLE_CLIENT_ID is not set for the running home site, so the Google option is hidden.');
      return;
    }
    await expect(google).toBeVisible();
    await expect(google).toBeEnabled();
  });

  test('OTP step: change number keeps it, resend cooldown, wrong OTP is rejected', async ({ page, context }) => {
    await page.clock.install();
    const { sheet, phone, send } = await openSheet(page);
    const local = newLocalPhone();
    await sendOtp(page, phone, send, local);

    // OTP step UI.
    await expect(sheet.getByRole('heading', { name: 'Verify OTP' })).toBeVisible();
    await expect(sheet.getByText(`Code sent to +91 ${local}`)).toBeVisible();
    const otp = sheet.getByPlaceholder('0000');
    await expect(otp).toBeFocused();
    const verify = sheet.getByRole('button', { name: /Verify & Continue/ });
    await expect(verify).toBeDisabled();
    await otp.fill('12');
    await expect(verify).toBeDisabled();
    await expect(sheet.getByRole('button', { name: /Resend in \d+s/ })).toBeDisabled();

    // "Change Number" goes back to the phone step and keeps the number (handleChangeNumber keeps `phone`).
    await sheet.getByRole('button', { name: /Change Number/ }).click();
    await expect(sheet.getByRole('heading', { name: 'Welcome' })).toBeVisible();
    await expect(phone).toHaveValue(local);
    await expect(phone).toBeFocused();

    // Send again (2nd send for this phone), OTP field starts empty.
    await sendOtp(page, phone, send, local);
    await expect(otp).toHaveValue('');

    // Resend: cooldown of 30 s, then enabled.
    await page.clock.runFor(31_000);
    const resend = sheet.getByRole('button', { name: 'Resend OTP' });
    await expect(resend).toBeEnabled();
    const resendRes = page.waitForResponse((r) => r.url().includes('/otp/resend'));
    await resend.click();
    expect((await resendRes).status(), 'POST /otp/resend').toBe(200);
    await expect(sheet.getByRole('button', { name: /Resend in \d+s/ })).toBeDisabled();

    // Wrong OTP (the single wrong verify of this file).
    const wrong = env.stageOtp === '9999' ? '8888' : '9999';
    await otp.fill(wrong);
    const verifyRes = page.waitForResponse((r) => r.url().includes('/otp/verify'));
    await verify.click();
    const vr = await verifyRes;
    test.skip(vr.status() === 429, 'OTP verify budget used up for this IP; try again in 15 minutes.');
    expect(vr.status()).toBe(400);
    await expect(sheet.getByText('The OTP you entered is incorrect')).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Verify OTP' })).toBeVisible();
    expect(page.url()).toContain(env.homeUrl);
    const cookies = await context.cookies(env.apiUrl);
    expect(cookies.find((c) => c.name === 'accessToken'), 'no login cookie after a wrong OTP').toBeUndefined();
    expect(await getUserByPhone(`91${local}`), 'no user is created for a wrong OTP').toBeNull();

    // Typing again clears nothing automatically; the error stays until the next submit.
    await otp.fill('');
    await expect(verify).toBeDisabled();
  });

  test('real OTP login with a new number lands in the app and asks to create a profile', async ({ page }) => {
    const { phone, send, sheet } = await openSheet(page);
    const local = newLocalPhone();
    await sendOtp(page, phone, send, local);

    await sheet.getByPlaceholder('0000').fill(env.stageOtp);
    const verifyRes = page.waitForResponse((r) => r.url().includes('/otp/verify'));
    await sheet.getByRole('button', { name: /Verify & Continue/ }).click();
    const vr = await verifyRes;
    test.skip(vr.status() === 429, 'OTP verify budget used up for this IP; try again in 15 minutes.');
    expect(vr.status()).toBe(200);

    // Mark the new user so it can be cleaned up with the other test users.
    const user = await getUserByPhone(`91${local}`);
    expect(user, 'user created on first login').not.toBeNull();
    await (await stageDb()).collection('users').updateOne(
      { _id: user!._id }, { $set: { createdByTests: true, testRunAt: new Date() } },
    );

    // AuthCheck → APP_URL → app "/" redirects to /dashboard.
    await page.waitForURL(`${env.appUrl}/dashboard`, { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: "Let's Get You Started!" })).toBeVisible({ timeout: 15_000 });
    const create = page.getByRole('link', { name: /Create My Profile/ });
    await expect(create).toBeVisible();
    await snap(page, 'new-user-dashboard');

    await create.click();
    await page.waitForURL('**/profile');
    await expect(page.getByText('Step 1 of 3')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'About You' })).toBeVisible();
  });
});
