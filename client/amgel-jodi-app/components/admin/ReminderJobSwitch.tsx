'use client'

import { useEffect, useState } from 'react'
import { authFetch } from '../../app/utils/authFetch'

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001/api'
const ENDPOINT = `${API_BASE}/admin/jobs/request-reminders`

interface JobState {
  paused: boolean
  updatedAt: string | null
  updatedBy: 'admin_panel' | 'whatsapp' | null
}

/**
 * On/off switch for the nightly WhatsApp reminder job (server/lambda/request-reminders).
 * Same switch as replying SKIP JOB / RESUME JOB on WhatsApp from the admin number.
 */
export default function ReminderJobSwitch() {
  const [state, setState] = useState<JobState | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    authFetch(ENDPOINT)
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setState(await res.json())
      })
      .catch(() => setError('Could not load the job status.'))
  }, [])

  const toggle = async () => {
    if (!state) return
    const paused = !state.paused
    const question = paused
      ? 'Switch off the reminder job? Nothing will be sent or expired, and no report will come, until you switch it on.'
      : 'Switch the reminder job back on? It runs tonight at 7:30 PM.'
    if (!window.confirm(question)) return
    setSaving(true)
    setError(null)
    try {
      const res = await authFetch(ENDPOINT, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused }),
      })
      if (!res.ok) throw new Error()
      setState(await res.json())
    } catch {
      setError('Could not change the job status. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const on = state ? !state.paused : false
  const changed = state?.updatedAt
    ? `Last changed ${new Date(state.updatedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` +
      (state.updatedBy === 'whatsapp' ? ' from WhatsApp' : state.updatedBy === 'admin_panel' ? ' from this panel' : '')
    : null

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4 sm:p-6 max-w-xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">WhatsApp request reminders</h2>
          <p className="text-sm text-gray-600 mt-1">
            Runs every night at 7:30 PM: reminds families about pending interest requests, closes requests
            left unanswered for 21 days (the sender gets the credit back), and sends you a report.
          </p>
          <p className="text-sm text-gray-500 mt-2">You can also reply SKIP JOB or RESUME JOB on WhatsApp.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Reminder job"
          onClick={toggle}
          disabled={!state || saving}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
            on ? 'bg-green-600' : 'bg-gray-300'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
              on ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>
      <p className={`mt-4 text-sm font-medium ${on ? 'text-green-700' : 'text-gray-700'}`}>
        {state ? (on ? 'On' : 'Off: nothing will be sent tonight') : 'Loading…'}
      </p>
      {changed && <p className="text-xs text-gray-500 mt-1">{changed}</p>}
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
    </div>
  )
}
