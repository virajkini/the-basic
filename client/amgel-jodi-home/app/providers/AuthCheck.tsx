'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { safeReturnPath } from '../lib/returnPath'

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001/api'
// Without a trailing slash, so APP_URL + next never becomes "…com//connections".
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3002').replace(/\/+$/, '')

/**
 * The app page to open after login. The protected app sends logged-out users
 * here with `?next=<path>` (e.g. a WhatsApp reminder link); only safe in-app
 * paths are honoured, everything else opens the app's default page.
 * Read straight from the URL each time: nothing is stored.
 */
function appDestination(): string {
  const next = safeReturnPath(new URLSearchParams(window.location.search).get('next'))
  return next ? `${APP_URL}${next}` : APP_URL
}

export default function AuthCheck({ children }: { children: React.ReactNode }) {
  const hasChecked = useRef(false)
  const pathname = usePathname()

  useEffect(() => {
    const isHomepage = pathname === '/'
    const hasReturnPath = isHomepage && safeReturnPath(new URLSearchParams(window.location.search).get('next')) !== null

    const checkAuthAndRedirect = async () => {
      try {
        const response = await fetch(`${API_BASE}/auth/me`, {
          credentials: 'include',
          cache: 'no-store',
        })

        if (response.ok) {
          const data = await response.json()
          if (data.loggedIn) {
            window.location.href = appDestination()
            return
          }
        }
      } catch {}

      // Logged out and sent here to log in: open the login sheet straight away.
      if (hasReturnPath) {
        window.dispatchEvent(new Event('openLoginSheet'))
      }
    }

    // Only redirect from homepage (not from legal pages like /privacy, /terms, /contact)
    if (isHomepage && !hasChecked.current) {
      hasChecked.current = true
      checkAuthAndRedirect()
    }

    // Listen for login events - redirect after successful login from login sheet
    const handleLoginSuccess = () => {
      window.location.href = appDestination()
    }

    window.addEventListener('loginSuccess', handleLoginSuccess)

    return () => {
      window.removeEventListener('loginSuccess', handleLoginSuccess)
    }
  }, [pathname])

  return <>{children}</>
}
