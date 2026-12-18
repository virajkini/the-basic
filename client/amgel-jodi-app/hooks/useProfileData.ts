'use client'

import { useCallback, useEffect, useState } from 'react'
import { authFetch } from '../app/utils/authFetch'

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001/api'

export interface FullProfile {
  _id: string
  firstName: string
  lastName: string | null  // Only shown when connected
  phone: string | null  // Only shown when connected
  dob?: string
  age: number
  nativePlace: string
  height: string
  workingStatus: 'employed' | 'self-employed' | 'not-working' | boolean  // Support legacy boolean
  company: string | null
  designation: string | null
  workLocation: string | null
  salaryRange: string | null
  education: string | null
  aboutMe: string | null
  verified: boolean
  lastActive?: string | null
  updatedAt?: string
  // Jatak/Kundali fields (optional)
  placeOfBirth?: string | null
  birthTiming?: string | null
  gothra?: string | null
  nakshatra?: string | null
  kuldeva?: string | null
  foodPreference?: 'pure_veg' | 'non_veg' | 'eggetarian' | null
}

/**
 * Profile cache (stale-while-revalidate).
 * Reopening a profile shows the saved copy at once, and the server copy always replaces it.
 * The saved copy never keeps connection-dependent data: last name and phone are dropped,
 * and `isConnected` is only reported from the fresh response (`fresh: true`), so an old
 * "Connect" bar or an old phone number can never flash on screen.
 */
const profileCache = new Map<string, FullProfile>()

function withoutContactDetails(profile: FullProfile): FullProfile {
  return { ...profile, lastName: null, phone: null }
}

export function useProfileData(profileId: string) {
  const [profile, setProfile] = useState<FullProfile | null>(() => profileCache.get(profileId) ?? null)
  const [isConnected, setIsConnected] = useState(false)
  const [fresh, setFresh] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  // Opening a different profile: start from its saved copy (if any), not the previous one
  const [shownId, setShownId] = useState(profileId)
  if (shownId !== profileId) {
    setShownId(profileId)
    setProfile(profileCache.get(profileId) ?? null)
    setIsConnected(false)
    setFresh(false)
    setError(null)
  }

  useEffect(() => {
    let cancelled = false

    const fetchProfile = async () => {
      try {
        const response = await authFetch(`${API_BASE}/profiles/view/${profileId}`)
        if (!response.ok) throw new Error('Failed to load profile')
        const data = await response.json()
        if (cancelled) return
        profileCache.set(profileId, withoutContactDetails(data.profile))
        setProfile(data.profile)
        setIsConnected(data.isConnected)
        setFresh(true)
        setError(null)
      } catch (err) {
        if (cancelled) return
        // The server refused (removed, switched off...): drop the saved copy, show the error
        profileCache.delete(profileId)
        if (err instanceof Error && err.message !== 'Session expired') {
          setProfile(null)
          setError(err.message)
        }
      }
    }

    fetchProfile()
    return () => { cancelled = true }
  }, [profileId, reloadKey])

  const reload = useCallback(() => setReloadKey((k) => k + 1), [])

  return {
    profile,
    /** Nothing to show yet (no saved copy, no response). */
    loading: !profile && !error,
    error,
    /** Only meaningful when `fresh` is true. */
    isConnected,
    /** The server response has arrived; connection-dependent parts can be shown. */
    fresh,
    reload,
  }
}
