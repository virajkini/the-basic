'use client'

import { useEffect, useState } from 'react'

const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.amgeljodi.app'

// Android builds below this versionCode use the old phone-login flow, which the
// server no longer accepts. They keep working while logged in, but can't log in
// with phone OTP again after logging out - so nudge them to update.
const MIN_SUPPORTED_VERSION_CODE = 9

// Shown at most once per app launch (sessionStorage resets when the app restarts).
const SHOWN_KEY = 'app_update_prompt_shown'

export default function AppUpdatePrompt() {
  const [show, setShow] = useState(false)

  useEffect(() => {
    function checkAndMaybeShow() {
      const w = window as any
      if (!w.isAndroidApp || !w.AmgelJodiNative) return
      if (sessionStorage.getItem(SHOWN_KEY)) return

      let versionCode = 0
      try {
        versionCode = JSON.parse(w.AmgelJodiNative.getAppInfo?.() || '{}')?.versionCode ?? 0
      } catch {
        versionCode = 0
      }
      if (versionCode >= MIN_SUPPORTED_VERSION_CODE) return

      sessionStorage.setItem(SHOWN_KEY, '1')
      setShow(true)
    }

    window.addEventListener('amgeljodi:native-context', checkAndMaybeShow)
    checkAndMaybeShow()

    return () => {
      window.removeEventListener('amgeljodi:native-context', checkAndMaybeShow)
    }
  }, [])

  if (!show) return null

  const handleUpdate = () => {
    // window.open() is dropped inside the Android WebView; navigating the current
    // window is intercepted natively and handed off to the Play Store app.
    window.location.href = PLAY_STORE_URL
    setShow(false)
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center px-6">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-update-title"
        className="relative w-full max-w-sm bg-white rounded-2xl shadow-2xl p-6 text-center"
      >
        <div className="w-12 h-12 bg-gradient-to-br from-myColor-100 to-myColor-200 rounded-full mx-auto mb-4 flex items-center justify-center">
          <svg className="w-6 h-6 text-myColor-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
        </div>

        <h2 id="app-update-title" className="text-xl font-bold text-myColor-900">
          Please update the app
        </h2>
        <p className="mt-2 text-base text-myColor-500">
          A new version of Amgel Jodi is available with important security improvements.
          Please update now to keep logging in smoothly.
        </p>

        <button
          onClick={handleUpdate}
          className="mt-6 w-full py-3.5 rounded-xl font-semibold text-white bg-gradient-to-r from-myColor-600 to-myColor-700 shadow-lg shadow-myColor-500/30 active:scale-[0.98] transition-transform"
        >
          Update on Play Store
        </button>
        <button
          onClick={() => setShow(false)}
          className="mt-3 w-full py-2.5 text-sm font-medium text-myColor-500 hover:text-myColor-700"
        >
          Later
        </button>
      </div>
    </div>
  )
}
