import { NextResponse, type NextRequest } from 'next/server'
import { RETURN_PATH_HEADER } from './lib/returnPath'

/**
 * Pass the requested path + query to server components, so the protected
 * layout can send a logged-out user to login with `?next=<this page>`.
 * Changes nothing else about the request.
 */
export function middleware(request: NextRequest) {
  const headers = new Headers(request.headers)
  headers.set(RETURN_PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`)
  return NextResponse.next({ request: { headers } })
}

export const config = {
  // Page routes only: skip Next internals, the PostHog proxy and files with an extension.
  matcher: ['/((?!_next/|ingest/|.*\\.[a-zA-Z0-9]+$).*)'],
}
