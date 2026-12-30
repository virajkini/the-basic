'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

type ToastTone = 'info' | 'error'

interface ToastItem {
  id: number
  message: string
  tone: ToastTone
}

interface ToastContextValue {
  showToast: (message: string, options?: { tone?: ToastTone; durationMs?: number }) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

const DEFAULT_DURATION_MS = 4000

/** Small in-app toast: one message at a time, above the bottom nav, dismissible by tap. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idRef = useRef(0)

  const dismiss = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
    setToast(null)
  }, [])

  const showToast = useCallback<ToastContextValue['showToast']>((message, options) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    idRef.current += 1
    setToast({ id: idRef.current, message, tone: options?.tone ?? 'info' })
    timerRef.current = setTimeout(() => setToast(null), options?.durationMs ?? DEFAULT_DURATION_MS)
  }, [])

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-24 z-[100] flex justify-center px-4"
        aria-live="polite"
        role="status"
      >
        {toast ? (
          <button
            key={toast.id}
            type="button"
            onClick={dismiss}
            data-testid="app-toast"
            data-tone={toast.tone}
            className={`pointer-events-auto max-w-md rounded-xl px-4 py-3 text-sm font-medium text-white shadow-lg ${
              toast.tone === 'error' ? 'bg-red-600' : 'bg-myColor-800'
            }`}
          >
            {toast.message}
          </button>
        ) : null}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used inside ToastProvider')
  return ctx
}
