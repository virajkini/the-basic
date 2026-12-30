'use client'

import { useEffect, useState } from 'react'
import { authFetch } from '../../app/utils/authFetch'
import { useToast } from '../../context/ToastContext'

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001/api'

type State =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; enabled: boolean; hasPhone: boolean; unreachable: boolean }

/** WhatsApp updates on/off (users.whatsapp.optedOut on the server). */
export default function WhatsAppUpdatesSetting() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [saving, setSaving] = useState(false)
  const { showToast } = useToast()

  useEffect(() => {
    let cancelled = false
    authFetch(`${API_BASE}/users/me/whatsapp`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const data = await res.json()
        if (!cancelled) setState({ kind: 'ready', enabled: data.enabled, hasPhone: data.hasPhone, unreachable: data.unreachable })
      })
      .catch(() => { if (!cancelled) setState({ kind: 'error' }) })
    return () => { cancelled = true }
  }, [])

  const toggle = async () => {
    if (state.kind !== 'ready' || saving) return
    const next = !state.enabled
    setSaving(true)
    setState({ ...state, enabled: next }) // optimistic
    try {
      const res = await authFetch(`${API_BASE}/users/me/whatsapp`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
      if (!res.ok) throw new Error(String(res.status))
      showToast(next ? 'WhatsApp updates turned on.' : 'WhatsApp updates turned off.')
    } catch {
      setState({ ...state, enabled: !next })
      showToast("Couldn't save. Please try again.", { tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="bg-white p-5 rounded-2xl shadow-sm border border-myColor-100" data-testid="whatsapp-setting">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="wa-updates-label" className="text-base font-semibold text-myColor-900">WhatsApp updates</h2>
          <p className="mt-1 text-sm text-gray-600">
            Reminders about interest requests waiting for your reply, sent to your registered number.
          </p>
        </div>
        {state.kind === 'ready' && (
          <button
            type="button"
            role="switch"
            aria-checked={state.enabled}
            aria-labelledby="wa-updates-label"
            disabled={saving}
            onClick={toggle}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
              state.enabled ? 'bg-myColor-600' : 'bg-gray-300'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                state.enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        )}
      </div>
      {state.kind === 'loading' && <p className="mt-3 text-sm text-gray-400">Loading…</p>}
      {state.kind === 'error' && <p className="mt-3 text-sm text-red-600">Couldn&apos;t load this setting.</p>}
      {state.kind === 'ready' && !state.hasPhone && (
        <p className="mt-3 text-sm text-gray-500">Add a phone number to your account to get WhatsApp updates.</p>
      )}
      {state.kind === 'ready' && state.hasPhone && state.unreachable && state.enabled && (
        <p className="mt-3 text-sm text-amber-700">We couldn&apos;t reach your number on WhatsApp.</p>
      )}
    </section>
  )
}
