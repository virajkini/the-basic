/**
 * Where a logged-out user should come back to after login.
 * The same rules live in amgel-jodi-home/app/lib/returnPath.ts; keep them in step.
 */

/** App paths a `next` value may point to. Anything else falls back to the default page. */
export const RETURN_PATH_PREFIXES = ['/connections', '/dashboard', '/profile', '/notifications', '/settings'] as const

/** Header the middleware sets so server layouts can see the requested path + query. */
export const RETURN_PATH_HEADER = 'x-amgel-return-path'

/**
 * Returns the path + query if it is a safe in-app path, else null.
 * Rejects absolute URLs, protocol-relative (`//host`), backslash tricks and paths outside the allow-list.
 */
export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null
  if (value.length > 512) return null
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null
  // Control characters (tabs, newlines) can turn "/\t/evil.com" into a protocol-relative URL in browsers.
  if (/[\u0000-\u001f\u007f]/.test(value)) return null

  let url: URL
  try {
    url = new URL(value, 'https://app.invalid')
  } catch {
    return null
  }
  if (url.origin !== 'https://app.invalid') return null

  const allowed = RETURN_PATH_PREFIXES.some(
    (prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
  )
  if (!allowed) return null

  return `${url.pathname}${url.search}`
}

/**
 * The home-site URL a logged-out user is sent to, carrying `next` when there is a safe return path.
 * Works whether NEXT_PUBLIC_HOME_URL ends in "/" or not (prod's does: "https://amgeljodi.com/").
 */
export function homeLoginUrl(homeUrl: string, returnPath: string | null): string {
  const base = homeUrl.replace(/\/+$/, '')
  return returnPath ? `${base}/?next=${encodeURIComponent(returnPath)}` : `${base}/`
}
