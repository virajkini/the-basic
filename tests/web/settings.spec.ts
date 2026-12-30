/**
 * Settings → WhatsApp updates toggle. Fresh users only.
 */
import { test, expect, snap } from '../lib/fixtures.js';
import { createFreshUser } from '../lib/fresh.js';
import { getUser, setUserWhatsApp } from '../lib/db.js';

test.describe('Settings: WhatsApp updates', () => {
  test('on by default; turning it off and on is saved and survives a reload', async ({ page, loginToken }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    await loginToken(user.token());
    await page.goto('/settings');

    const toggle = page.getByRole('switch', { name: 'WhatsApp updates' });
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await snap(page, 'settings-whatsapp-on');

    const save = page.waitForResponse((r) => r.url().includes('/users/me/whatsapp') && r.request().method() === 'PUT');
    await toggle.click();
    expect((await save).status()).toBe(200);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('app-toast')).toHaveText('WhatsApp updates turned off.');
    expect((await getUser(user.userId))?.whatsapp?.optedOut).toBe(true);

    await page.reload();
    await expect(page.getByRole('switch', { name: 'WhatsApp updates' })).toHaveAttribute('aria-checked', 'false', { timeout: 15_000 });

    await page.getByRole('switch', { name: 'WhatsApp updates' }).click();
    await expect(page.getByRole('switch', { name: 'WhatsApp updates' })).toHaveAttribute('aria-checked', 'true');
    await expect.poll(async () => (await getUser(user.userId))?.whatsapp?.optedOut).toBe(false);
  });

  test('someone who opted out on WhatsApp sees it off here', async ({ page, loginToken }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    await setUserWhatsApp(user.userId, { optedOut: true, optedOutAt: new Date(), optOutSource: 'whatsapp' });
    await loginToken(user.token());
    await page.goto('/settings');
    await expect(page.getByRole('switch', { name: 'WhatsApp updates' })).toHaveAttribute('aria-checked', 'false', { timeout: 15_000 });
  });

  test('a failed save puts the toggle back and says so', async ({ page, loginToken }) => {
    const user = await createFreshUser({ photos: 0, status: 'verified' });
    await loginToken(user.token());
    await page.route('**/users/me/whatsapp', (route) =>
      route.request().method() === 'PUT' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    await page.goto('/settings');
    const toggle = page.getByRole('switch', { name: 'WhatsApp updates' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });
    await toggle.click();
    await expect(page.getByTestId('app-toast')).toHaveText("Couldn't save. Please try again.");
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect((await getUser(user.userId))?.whatsapp?.optedOut).toBeFalsy();
  });
});
