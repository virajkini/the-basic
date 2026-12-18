'use client'

import { useEffect, useRef } from 'react'

let lastEntryId = 0

/**
 * Makes the device / browser back button close an open sheet or modal instead of leaving the page.
 *
 * While `isOpen` is true the hook adds one history entry. Back removes that entry, and the hook
 * calls `onClose`. In the Android app this also matters for the root screen: the WebView now has
 * history, so back goes to the page instead of exiting the app.
 * When the sheet is closed another way (X, Apply, backdrop), the hook removes its own entry so
 * history does not fill up with dead entries.
 *
 * Safe under React Strict Mode: the entry id lives in a ref, so the dev double-run of effects
 * does not push twice or go back by itself.
 */
export function useBackToClose(isOpen: boolean, onClose: () => void) {
  const entryIdRef = useRef<number | null>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  })

  // Add the entry on open; on a non-back close, remove it if it is still the current one
  useEffect(() => {
    if (isOpen) {
      if (entryIdRef.current === null) {
        const id = ++lastEntryId
        entryIdRef.current = id
        // Keep the router's own state (Next.js stores its tree in history.state)
        window.history.pushState({ ...window.history.state, backToClose: id }, '')
      }
    } else if (entryIdRef.current !== null) {
      const id = entryIdRef.current
      entryIdRef.current = null
      if (window.history.state?.backToClose === id) window.history.back()
    }
  }, [isOpen])

  // Back pressed: our entry is gone, so close the sheet
  useEffect(() => {
    if (!isOpen) return
    const onPopState = () => {
      const id = entryIdRef.current
      // Still on our entry: something opened on top of us was closed, not this sheet
      if (id === null || window.history.state?.backToClose === id) return
      entryIdRef.current = null
      onCloseRef.current()
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [isOpen])
}
