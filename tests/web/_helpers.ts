/**
 * Small helpers shared by web/*.spec.ts (not a spec itself).
 */
import type { Page } from '@playwright/test';
import { env } from '../lib/env.js';

/** The app switches layouts at Tailwind's md breakpoint (768px). */
export function isMobile(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1440) < 768;
}

export interface ConsoleProblems { errors: string[] }

/** Collect page errors and console errors, ignoring the PostHog requests the fixture blocks on purpose. */
export function collectConsoleErrors(page: Page): ConsoleProblems {
  const out: ConsoleProblems = { errors: [] };
  const ignored = (text: string, url = '') =>
    /posthog|\/ingest\//i.test(text + url) ||
    // The fixture aborts PostHog; Chrome logs that as a generic failed resource.
    (/Failed to load resource/i.test(text) && /posthog|ingest|127\.0\.0\.1:9/i.test(url)) ||
    /net::ERR_FAILED|net::ERR_CONNECTION_REFUSED.*127\.0\.0\.1:9/i.test(text) ||
    // React DevTools hint in dev mode.
    /Download the React DevTools/i.test(text) ||
    // WebKit logs in-flight fetches that a full page navigation (page.goto / goBack) aborts as
    // "TypeError: Load failed"; a test artefact, not a page error.
    /TypeError: Load failed/.test(text);
  page.on('pageerror', (e) => {
    if (!ignored(e.message)) out.errors.push(`pageerror: ${e.message}`);
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url ?? '';
    if (!ignored(m.text(), url)) out.errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  return out;
}

/** Wait until no loading skeleton / spinner is visible. Returns false if still loading after `ms`. */
export async function waitForLoaded(page: Page, ms = 10_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const busy = await page.evaluate(() => {
      const visible = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        const s = getComputedStyle(el as HTMLElement);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      // Skeleton blocks are animate-pulse boxes bigger than a status dot; spinners are animate-spin.
      const pulses = [...document.querySelectorAll('.animate-pulse')].filter((el) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return visible(el) && r.width > 24 && r.height > 8;
      });
      const spins = [...document.querySelectorAll('.animate-spin')].filter(visible);
      return pulses.length + spins.length;
    });
    if (busy === 0) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

/** Elements wider than the viewport (horizontal overflow). */
export async function horizontalOverflow(page: Page): Promise<{ overflow: boolean; scrollWidth: number; clientWidth: number; culprits: string[] }> {
  return page.evaluate(() => {
    const de = document.documentElement;
    const vw = de.clientWidth;
    const culprits: string[] = [];
    if (de.scrollWidth > vw + 1) {
      for (const el of document.querySelectorAll('body *')) {
        const r = (el as HTMLElement).getBoundingClientRect();
        if (r.right > vw + 1 && r.width > 0 && getComputedStyle(el).position !== 'fixed') {
          culprits.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)}`);
          if (culprits.length >= 5) break;
        }
      }
    }
    return { overflow: de.scrollWidth > vw + 1, scrollWidth: de.scrollWidth, clientWidth: vw, culprits };
  });
}

/** Is the element entirely inside the viewport? */
export async function fullyInViewport(page: Page, selector: import('@playwright/test').Locator): Promise<boolean> {
  const box = await selector.boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) return false;
  return box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 1 && box.y + box.height <= vp.height + 1;
}

export const HOME_URL = env.homeUrl.replace(/\/$/, '');
export const API_URL = env.apiUrl.replace(/\/$/, '');
