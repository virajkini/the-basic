/**
 * Bio-Data (profile PDF) page: /profile-pdf
 *
 * Rules: seeded personas only open the page read-only. Everything that generates or deletes
 * a PDF uses a fresh user (new u_stg_ S3 folder). Server limits: 5 PDFs (409 limit_reached),
 * unverified (incl. no profile) → 403 UNVERIFIED.
 */
import { test, expect, finding, observe, snap } from '../lib/fixtures.js';
import { createFreshUser } from '../lib/fresh.js';
import { isMobile, waitForLoaded } from './_helpers.js';

const FAMILY_MAX = 2000;

test.describe('Bio-Data page — who may create one', () => {
  test('unverified persona sees "Verification needed" and cannot create', async ({ page, loginAs }) => {
    await loginAs('pdf.unverifiedM');
    await page.goto('/profile-pdf');

    await expect(page.getByRole('heading', { name: 'Verification needed' })).toBeVisible();
    await expect(page.getByText('You can use this after your profile is verified.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Create Bio-Data/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Create your Bio-Data' })).toHaveCount(0);

    // The message has a way out.
    const back = page.getByRole('link', { name: 'Back', exact: true });
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('server refuses generation for an unverified user (403 UNVERIFIED)', async ({ api }) => {
    // Fresh user, so a broken check could never write a PDF into a seeded persona's folder.
    const u = await createFreshUser({ gender: 'M', photos: 0, status: 'pending' });
    const res = await api.withToken(u.token({ verified: true })).post('/profile-pdfs', {});
    const body = await res.text();
    if (res.status() !== 403) {
      finding({ kind: 'security', severity: 'high', title: 'Unverified user can generate a bio-data PDF',
        detail: `POST /profile-pdfs with a forged verified=true token for an unverified profile returned ${res.status()}: ${body.slice(0, 200)}` });
    }
    expect(res.status()).toBe(403);
    expect(body).toContain('UNVERIFIED');
  });

  test('user without a profile gets a sensible message', async ({ page, loginToken, api }) => {
    const u = await createFreshUser({ withProfile: false });

    // As the app would see a brand-new user (token verified=false).
    await loginToken(u.token());
    await page.goto('/profile-pdf');
    await expect(page.getByRole('heading', { level: 1, name: 'Bio-Data' })).toBeVisible();
    const verificationMsg = page.getByRole('heading', { name: 'Verification needed' });
    await expect(verificationMsg).toBeVisible();
    const mentionsProfile = await page.getByText(/create (your|a) profile|complete your profile/i).locator('visible=true').count();
    if (mentionsProfile === 0) {
      finding({ kind: 'ux', severity: 'low', title: 'Bio-Data tells a user with no profile to wait for verification',
        detail: 'A user who has not created a profile yet opens /profile-pdf and sees "Verification needed — You can use this after your profile is verified." It does not tell them to create a profile first, and the only button goes to Discover.',
        screenshot: await snap(page, 'biodata-no-profile') });
    }

    // A token claiming verified=true can't unlock it: the server reads the DB (no profile →
    // not verified → 403 UNVERIFIED) and the page stays locked.
    const forged = u.token({ verified: true });
    const res = await api.withToken(forged).post('/profile-pdfs', {});
    expect(res.status()).toBe(403);
    expect(await res.text()).toContain('UNVERIFIED');

    await loginToken(forged);
    await page.goto('/profile-pdf');
    await expect(page.getByRole('heading', { name: 'Verification needed' })).toBeVisible();
  });

  test('newly verified user: does the page unlock without logging in again?', async ({ page, loginToken }) => {
    const u = await createFreshUser({ gender: 'M', photos: 0, status: 'pending' });
    await loginToken(u.token({ verified: false }));
    await page.goto('/profile-pdf');
    await expect(page.getByRole('heading', { name: 'Verification needed' })).toBeVisible();

    // Admin verifies the profile in the DB while the user still holds the old token.
    const { setVerification } = await import('../lib/db.js');
    await setVerification(u.userId, 'verified');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Bio-Data' })).toBeVisible();
    const stillLocked = await page.getByRole('heading', { name: 'Verification needed' }).isVisible();
    if (stillLocked) {
      finding({ kind: 'ux', severity: 'medium', title: 'Bio-Data stays locked after verification until the user logs in again',
        detail: 'The page decides from the login token\'s "verified" claim (AuthContext ← /auth/me). After an admin verifies the profile, a reload still shows "Verification needed"; the token is only refreshed when it has < 1 day left, so the user must log out and in again (or wait up to ~2 days).',
        screenshot: await snap(page, 'biodata-stale-verification') });
    }
    observe('Bio-Data after verification (same session, reload)', stillLocked ? 'Still shows "Verification needed"' : 'Unlocked without re-login');

    await loginToken(u.token({ verified: true }));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Create your Bio-Data' })).toBeVisible();
  });

  test('verified persona: page opens read-only with fields and saved files', async ({ page, loginAs }) => {
    await loginAs('pdf.verifiedM');
    await page.goto('/profile-pdf');
    await expect(page.getByRole('heading', { name: 'Create your Bio-Data' })).toBeVisible();
    expect.soft(await waitForLoaded(page), 'skeletons gone within 10s').toBe(true);
    await expect(page.getByText('Saved files')).toBeVisible();
    await expect(page.getByText(/^\d+\/5$/)).toBeVisible();
    for (const label of ['Date of Birth', 'Gender', 'Height', 'Mobile Number']) {
      await expect(page.getByRole('button', { name: new RegExp(label) })).toBeVisible();
    }
    // Phone number is masked in the preview.
    await expect(page.getByText(/\+91 ●●●●● ●\d{4}/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit Profile' }).last()).toHaveAttribute('href', '/profile');
    // Back control.
    await expect(page.getByRole('button', { name: 'Go back' })).toBeVisible();
  });
});

test.describe('Bio-Data — create, download, share, delete (fresh verified user)', () => {
  test('full lifecycle', async ({ page, loginToken, request, api }) => {
    test.setTimeout(120_000);
    const u = await createFreshUser({ gender: 'M', photos: 2, status: 'verified' });
    const token = u.token({ verified: true });

    // Record share attempts instead of opening WhatsApp / the OS share sheet.
    await page.addInitScript(() => {
      (window as any).__shareCalls = [];
      (window as any).__openCalls = [];
      window.open = ((url?: string | URL) => { (window as any).__openCalls.push(String(url)); return null; }) as any;
      (navigator as any).canShare = () => true;
      (navigator as any).share = async (data: any) => {
        (window as any).__shareCalls.push({ title: data?.title, files: (data?.files ?? []).map((f: File) => ({ name: f.name, type: f.type, size: f.size })) });
      };
    });

    await loginToken(token);
    await page.goto('/profile-pdf');
    await expect(page.getByRole('heading', { name: 'Create your Bio-Data' })).toBeVisible();
    expect.soft(await waitForLoaded(page), 'skeletons gone within 10s').toBe(true);
    await expect(page.getByText('No files yet')).toBeVisible();
    await expect(page.getByText('0/5', { exact: true })).toBeVisible();

    // Family details: counter + 2000 cap.
    await page.getByRole('button', { name: /Add Extra Info/ }).click();
    const box = page.getByPlaceholder('Family details, alternate contact number…');
    await expect(box).toBeVisible();
    const text = 'Father: Ramesh (retired). Mother: Sunita. One younger sister.';
    await box.fill(text);
    await expect(page.getByText(`${text.length}/${FAMILY_MAX}`)).toBeVisible();
    await box.fill('x'.repeat(FAMILY_MAX + 150));
    const len = (await box.inputValue()).length;
    expect.soft(len, 'family details capped at 2000').toBe(FAMILY_MAX);
    await expect(page.getByText(`${FAMILY_MAX}/${FAMILY_MAX}`)).toBeVisible();
    await box.fill(text);

    // Field toggles: deselect Date of Birth, it must be left out of the request.
    const dob = page.getByRole('button', { name: /Date of Birth/ });
    await expect(dob).toBeVisible();
    await dob.click();
    await expect(dob.locator('span').nth(1)).toHaveClass(/text-gray-400/);

    const reqPromise = page.waitForRequest((r) => r.url().endsWith('/profile-pdfs') && r.method() === 'POST');
    await page.getByRole('button', { name: /Create Bio-Data/ }).click();
    const req = await reqPromise;
    const sent = req.postDataJSON() as { familyDetails: string; includedFields: string[] };
    expect.soft(sent.familyDetails).toBe(text);
    expect.soft(sent.includedFields).not.toContain('dob');
    expect.soft(sent.includedFields).toContain('gender');

    // Ready dialog.
    const ready = page.getByRole('dialog', { name: 'Ready!' });
    await expect(ready).toBeVisible({ timeout: 45_000 });
    const readyDownload = ready.getByRole('link', { name: 'Download' });
    await expect(readyDownload).toHaveAttribute('href', /^https?:\/\//);
    if (isMobile(page)) {
      await expect(ready.getByRole('button', { name: /Share on WhatsApp/ })).toBeVisible();
    } else {
      await expect(ready.getByRole('button', { name: /Share on WhatsApp/ })).toBeHidden();
      observe('WhatsApp share on desktop', 'Share buttons are hidden at ≥768px (md:hidden); desktop users only get Download.');
    }
    await ready.getByRole('button', { name: 'Close' }).click();
    await expect(ready).toBeHidden();

    // List shows the new item.
    const items = page.locator('ul > li').filter({ has: page.getByRole('link', { name: 'Download' }) });
    await expect(items).toHaveCount(1);
    const item = items.first();
    await expect(item.getByText('Just now')).toBeVisible();
    const fileName = (await item.locator('[title]').first().getAttribute('title')) ?? '';
    expect(fileName).toMatch(/\.pdf$/i);
    observe('Generated bio-data file name', fileName);
    if (!/Testmale/i.test(fileName)) {
      observe('File name does not contain the user name', fileName);
    }
    await expect(page.getByText('1/5', { exact: true })).toBeVisible();

    // The download link really is a PDF.
    const href = await item.getByRole('link', { name: 'Download' }).getAttribute('href');
    expect(href).toBeTruthy();
    await expect(item.getByRole('link', { name: 'Download' })).toHaveAttribute('download', fileName);
    const pdf = await request.get(href!);
    expect(pdf.status()).toBe(200);
    const ct = pdf.headers()['content-type'] ?? '';
    const bytes = await pdf.body();
    expect.soft(bytes.subarray(0, 4).toString('latin1'), 'file starts with %PDF').toBe('%PDF');
    if (!/application\/pdf/.test(ct)) {
      finding({ kind: 'bug', severity: 'low', title: 'Bio-data download is not served as application/pdf',
        detail: `Content-Type is "${ct}". Some phones will not open it as a PDF.` });
    }
    expect.soft(ct).toMatch(/application\/pdf/);

    // Share (mobile only).
    const share = item.getByTitle('Share via WhatsApp');
    if (isMobile(page)) {
      await expect(share).toBeVisible();
      await share.click();
      await expect.poll(async () => page.evaluate(() =>
        (window as any).__shareCalls.length + (window as any).__openCalls.length), { timeout: 15_000 }).toBeGreaterThan(0);
      const calls = await page.evaluate(() => ({ share: (window as any).__shareCalls, open: (window as any).__openCalls }));
      if (calls.share.length) {
        expect.soft(calls.share[0].files[0]?.type).toBe('application/pdf');
        observe('WhatsApp share', `Uses the system share sheet with the PDF file (${calls.share[0].files[0]?.size} bytes).`);
      } else {
        expect.soft(calls.open[0]).toMatch(/^https:\/\/wa\.me\/\?text=/);
        observe('WhatsApp share', 'Could not attach the PDF (fetching the signed URL failed, probably S3 CORS), so it fell back to wa.me with a text message only — the user must attach the file by hand.');
      }
    } else {
      await expect(share).toBeHidden();
    }

    // Delete: cancel first, then really delete.
    await item.getByRole('button', { name: 'Delete' }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete this file?' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText(fileName)).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    await expect(items).toHaveCount(1);

    await item.getByRole('button', { name: 'Delete' }).click();
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirm).toBeHidden({ timeout: 15_000 });
    await expect(items).toHaveCount(0);
    await expect(page.getByText('No files yet')).toBeVisible();
    await expect(page.getByText('0/5', { exact: true })).toBeVisible();

    const list = await api.withToken(token).get('/profile-pdfs');
    expect((await list.json()).count).toBe(0);
  });

  test('limit of 5: button locks, and a 6th is refused with a clear message', async ({ page, loginToken, api }) => {
    test.setTimeout(180_000);
    const u = await createFreshUser({ gender: 'F', photos: 1, status: 'verified' });
    const token = u.token({ verified: true });
    const as = api.withToken(token);
    for (let i = 0; i < 5; i++) {
      const r = await as.post('/profile-pdfs', {});
      expect(r.status(), `PDF ${i + 1}`).toBe(201);
    }
    const sixth = await as.post('/profile-pdfs', {});
    expect(sixth.status()).toBe(409);
    expect((await sixth.json()).error).toBe('limit_reached');

    await loginToken(token);
    await page.goto('/profile-pdf');
    await expect(page.getByText('5/5', { exact: true })).toBeVisible({ timeout: 15_000 });
    const locked = page.getByRole('button', { name: 'Limit reached (5)' });
    await expect(locked).toBeVisible();
    await expect(locked).toBeDisabled();
    await expect(page.getByText('Delete a saved file below to create a new one.')).toBeVisible();

    // If the page's list is out of date (e.g. a PDF made on another device), the server still
    // refuses and the page must explain why. Pretend the list only has 4.
    await page.route('**/api/profile-pdfs', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      const json = await res.json();
      json.items = json.items.slice(0, 4);
      json.count = 4;
      await route.fulfill({ response: res, json });
    });
    await page.reload();
    await expect(page.getByText('4/5', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: /^Create Bio-Data/ }).click();
    const alert = page.locator('[role="alert"]:not(#__next-route-announcer__)');
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(alert).toContainText(/up to 5|Maximum|Delete/i);
    await expect(page.getByRole('dialog', { name: 'Ready!' })).toHaveCount(0);
  });
});
