'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import posthog from 'posthog-js'
import { useRouter, useSearchParams } from 'next/navigation'
import { useAuth } from '../../app/context/AuthContext'
import { useToast } from '../../context/ToastContext'
import { authFetch } from '../../app/utils/authFetch'
import { CONNECTIONS_PATH } from '../../lib/tabRoutes'
import ProfileDetailView from '../ProfileDetailView'

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001/api'

type TabType = 'matches' | 'interested' | 'awaiting'

interface Connection {
  _id: string
  fromUserId: string
  toUserId: string
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED'
  createdAt: string
  updatedAt: string
  profile?: {
    _id: string
    firstName: string
    lastName?: string
    age: number
    nativePlace: string
    height?: string
    designation?: string
    images: string[]
  }
}

/** User-facing copy for the Connections screen — edit here to tune messaging. */
const CONNECTIONS_COPY = {
  pageTitle: 'Connections',
  tabs: {
    matches: 'Unlocked',
    interested: 'Incoming',
    awaiting: 'Pending',
  },
  card: {
    notInterested: 'Not Interested',
    accept: 'Accept',
    awaitingPrimary: 'Awaiting their response',
    awaitingHint: 'Contact details unlock after they accept.',
    contactDetailsUnlocked: 'Contact details unlocked',
  },
  empty: {
    interested: {
      title: 'No incoming requests',
      subtitle:
        'When someone sends you a connection request, it appears here. Accept to view their contact details.',
    },
    awaiting: {
      title: 'No pending requests',
      subtitle:
        "Connection requests you've sent stay here until they respond. After they accept, contact details unlock and they appear under Unlocked.",
    },
    matches: {
      title: 'No unlocked contacts yet',
      subtitle:
        "When you and someone both accept a connection request, you unlock each other's contact details. They'll appear here.",
    },
  },
  listCount: {
    singular: 'profile',
    plural: 'profiles',
  },
  /** Toasts for reminder links (`?r=<code>` from WhatsApp messages). */
  reminderLink: {
    expired: 'This link has expired. Here are your current requests.',
    invalid: "This link isn't valid for this account.",
    profileUnavailable: 'This profile is no longer available.',
    failed: "Couldn't open the link. Here are your requests.",
  },
} as const

export default function ConnectionsTab() {
  const { user } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()

  /** Single source of truth: URL `tab` query. Depends on string primitive — not whole searchParams object — so Next ref churn does not retrigger fetch. */
  const tabQuery = searchParams.get('tab')
  const activeTab = useMemo((): TabType => {
    if (tabQuery === 'matches' || tabQuery === 'interested' || tabQuery === 'awaiting') {
      return tabQuery
    }
    return 'interested'
  }, [tabQuery])

  const [connections, setConnections] = useState<Connection[]>([])
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [selectedProfile, setSelectedProfile] = useState<{ id: string; images: string[] } | null>(null)

  /** Skip duplicate effect runs with the same tab + user (double mount / overlapping updates). */
  const connectionsFetchGuardRef = useRef<string | null>(null)

  const { showToast } = useToast()
  /** Reminder link code from the URL (`?r=`). Read as a string primitive so other param changes don't retrigger. */
  const reminderCode = searchParams.get('r')
  /** Codes already handled in this session, so re-renders and tab switches never resolve one twice. */
  const handledReminderCodesRef = useRef<Set<string>>(new Set())

  /**
   * Reminder links: resolve `?r=<code>` and open that profile on top of the list.
   * Runs in parallel with the list fetch below and never blocks it. The code is
   * removed from the URL straight away (keeping `tab`), so refresh/back don't reopen it.
   */
  useEffect(() => {
    if (!reminderCode || !user?.userId) return
    if (handledReminderCodesRef.current.has(reminderCode)) return
    handledReminderCodesRef.current.add(reminderCode)

    const params = new URLSearchParams(window.location.search)
    params.delete('r')
    const rest = params.toString()
    router.replace(rest ? `${CONNECTIONS_PATH}?${rest}` : CONNECTIONS_PATH, { scroll: false })

    const openFromReminderLink = async () => {
      try {
        const res = await authFetch(`${API_BASE}/links/${encodeURIComponent(reminderCode)}`)
        if (res.status === 410) {
          showToast(CONNECTIONS_COPY.reminderLink.expired)
          return
        }
        if (res.status === 404) {
          showToast(CONNECTIONS_COPY.reminderLink.invalid, { tone: 'error' })
          return
        }
        if (!res.ok) {
          showToast(CONNECTIONS_COPY.reminderLink.failed, { tone: 'error' })
          return
        }
        const data: { targetProfileId: string | null } = await res.json()
        posthog.capture('reminder_link_opened', { has_target_profile: !!data.targetProfileId })
        if (!data.targetProfileId) return // multi-request reminder: the Incoming list is the destination

        const profileRes = await authFetch(`${API_BASE}/profiles/view/${encodeURIComponent(data.targetProfileId)}`)
        if (!profileRes.ok) {
          showToast(CONNECTIONS_COPY.reminderLink.profileUnavailable, { tone: 'error' })
          return
        }
        const profileData = await profileRes.json()
        setSelectedProfile({ id: data.targetProfileId, images: profileData.profile?.images || [] })
      } catch (error) {
        if (error instanceof Error && error.message === 'Session expired') return
        showToast(CONNECTIONS_COPY.reminderLink.failed, { tone: 'error' })
      }
    }

    openFromReminderLink()
  }, [reminderCode, user?.userId, router, showToast])

  useEffect(() => {
    if (!user?.userId) {
      setLoading(false)
      return
    }

    const fetchKey = `${activeTab}:${user.userId}`
    if (connectionsFetchGuardRef.current === fetchKey) {
      return
    }
    connectionsFetchGuardRef.current = fetchKey

    const fetchConnections = async () => {
      setLoading(true)
      try {
        let url = `${API_BASE}/connections?`
        if (activeTab === 'interested') {
          url += 'type=received&status=PENDING'
        } else if (activeTab === 'awaiting') {
          url += 'type=sent&status=PENDING'
        } else {
          url += 'status=ACCEPTED'
        }

        const response = await authFetch(url)
        if (response.ok) {
          const data = await response.json()
          const list: Connection[] = data.connections || []

          const withOther = list.map((conn) => {
            const otherUserId =
              activeTab === 'awaiting'
                ? conn.toUserId
                : activeTab === 'interested'
                  ? conn.fromUserId
                  : conn.fromUserId === user.userId
                    ? conn.toUserId
                    : conn.fromUserId
            return { conn, otherUserId }
          })

          const uniqueIds = Array.from(new Set(withOther.map((x) => x.otherUserId)))

          const profileById = new Map<string, NonNullable<Connection['profile']>>()
          await Promise.all(
            uniqueIds.map(async (id) => {
              try {
                const profileRes = await authFetch(`${API_BASE}/profiles/view/${id}`)
                if (profileRes.ok) {
                  const profileData = await profileRes.json()
                  profileById.set(id, profileData.profile)
                }
              } catch {
                // Profile fetch failed
              }
            })
          )

          const connectionsWithProfiles = withOther.map(({ conn, otherUserId }) => {
            const profile = profileById.get(otherUserId)
            return profile ? { ...conn, profile } : conn
          })

          setConnections(connectionsWithProfiles)
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'Session expired') return
        console.error('Error fetching connections:', error)
      } finally {
        setLoading(false)
      }
    }

    fetchConnections()
  }, [activeTab, user?.userId])

  const handleAccept = async (connectionId: string) => {
    setActionLoading(connectionId)
    try {
      const response = await authFetch(`${API_BASE}/connections/${connectionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'accept' }),
      })

      if (response.ok) {
        posthog.capture('connection_accepted', { connection_id: connectionId })
        setConnections((prev) => prev.filter((c) => c._id !== connectionId))
      }
    } catch (error) {
      console.error('Error accepting request:', error)
    } finally {
      setActionLoading(null)
    }
  }

  const handleReject = async (connectionId: string) => {
    setActionLoading(connectionId)
    try {
      const response = await authFetch(`${API_BASE}/connections/${connectionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reject' }),
      })

      if (response.ok) {
        posthog.capture('connection_declined', { connection_id: connectionId })
        setConnections((prev) => prev.filter((c) => c._id !== connectionId))
      }
    } catch (error) {
      console.error('Error rejecting request:', error)
    } finally {
      setActionLoading(null)
    }
  }

  const tabs: { id: TabType; label: string }[] = [
    { id: 'interested', label: CONNECTIONS_COPY.tabs.interested },
    { id: 'awaiting', label: CONNECTIONS_COPY.tabs.awaiting },
    { id: 'matches', label: CONNECTIONS_COPY.tabs.matches },
  ]

  const formatTimeAgo = (dateString: string) => {
    const date = new Date(dateString)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

    if (diffDays === 0) return 'Today'
    if (diffDays === 1) return 'Yesterday'
    if (diffDays < 7) return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`
    const weeks = Math.floor(diffDays / 7)
    if (diffDays < 30) return `${weeks} week${weeks === 1 ? '' : 's'} ago`
    const months = Math.floor(diffDays / 30)
    return `${months} month${months === 1 ? '' : 's'} ago`
  }

  const renderConnectionCard = (connection: Connection) => {
    const profile = connection.profile
    if (!profile) return null

    return (
      <div
        key={connection._id}
        className="group bg-white rounded-2xl border border-myColor-100 overflow-hidden hover:shadow-lg hover:shadow-myColor-500/10 hover:border-myColor-200 transition-all duration-200"
      >
        <div
          onClick={() => setSelectedProfile({ id: profile._id, images: profile.images })}
          className="flex gap-4 p-4 cursor-pointer"
        >
          {/* Profile Image */}
          <div className="flex-shrink-0 w-24 h-24 rounded-xl overflow-hidden bg-gradient-to-br from-myColor-100 to-myColor-200 relative">
            {profile.images?.[0] && (
              <img
                src={profile.images[0]}
                alt={profile.firstName}
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                onError={(e) => {
                  e.currentTarget.style.display = 'none'
                }}
              />
            )}
            {/* Fallback placeholder - always rendered behind image */}
            <div className="absolute inset-0 flex items-center justify-center -z-10">
              <svg className="w-10 h-10 text-myColor-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            </div>
          </div>

          {/* Profile Info */}
          <div className="flex-1 min-w-0 py-1">
            <h3 className="font-semibold text-myColor-900 text-lg">
              {profile.firstName}{profile.lastName ? ` ${profile.lastName}` : ''}, {profile.age}
            </h3>

            <div className="flex items-center gap-3 mt-1.5 text-sm text-myColor-500">
              <span className="flex items-center gap-1">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                </svg>
                {profile.nativePlace}
              </span>
              {profile.height && (
                <span className="text-myColor-400">•</span>
              )}
              {profile.height && (
                <span>{profile.height.split('(')[0].trim()}</span>
              )}
            </div>

            {profile.designation && (
              <p className="text-sm text-myColor-400 mt-1 truncate">
                {profile.designation}
              </p>
            )}
          </div>

          {/* Arrow indicator */}
          <div className="flex items-center">
            <svg className="w-5 h-5 text-myColor-300 group-hover:text-myColor-500 group-hover:translate-x-0.5 transition-all" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </div>
        </div>

        {/* Action Footer */}
        <div className="px-4 pb-4" onClick={(e) => e.stopPropagation()}>
          {activeTab === 'interested' && (
            <div className="flex gap-2">
              <button
                onClick={() => handleReject(connection._id)}
                disabled={actionLoading === connection._id}
                className="flex-1 py-2.5 text-sm font-medium text-myColor-600 bg-myColor-50 hover:bg-myColor-100 rounded-xl transition-colors disabled:opacity-50"
              >
                {CONNECTIONS_COPY.card.notInterested}
              </button>
              <button
                onClick={() => handleAccept(connection._id)}
                disabled={actionLoading === connection._id}
                className="flex-1 py-2.5 text-sm font-medium text-white bg-gradient-to-r from-myColor-500 to-myColor-600 hover:from-myColor-600 hover:to-myColor-700 rounded-xl shadow-md shadow-myColor-500/20 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {actionLoading === connection._id ? (
                  <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
                  </svg>
                )}
                {CONNECTIONS_COPY.card.accept}
              </button>
            </div>
          )}

          {activeTab === 'awaiting' && (
            <div className="flex items-start justify-between gap-2 py-2 px-3 bg-amber-50 rounded-xl">
              <div className="min-w-0">
                <span className="text-sm text-amber-700 font-medium block">
                  {CONNECTIONS_COPY.card.awaitingPrimary}
                </span>
                <span className="text-xs text-amber-600/90 block mt-0.5">
                  {CONNECTIONS_COPY.card.awaitingHint}
                </span>
              </div>
              <span className="text-xs text-amber-500 shrink-0">{formatTimeAgo(connection.createdAt)}</span>
            </div>
          )}

          {activeTab === 'matches' && (
            <div className="flex items-center justify-between py-2 px-3 bg-green-50 rounded-xl">
              <span className="text-sm text-green-700 font-medium flex items-center gap-1.5">
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                </svg>
                {CONNECTIONS_COPY.card.contactDetailsUnlocked}
              </span>
              <span className="text-xs text-green-500">{formatTimeAgo(connection.updatedAt)}</span>
            </div>
          )}
        </div>
      </div>
    )
  }

  const renderEmptyState = () => {
    const states = {
      interested: {
        title: CONNECTIONS_COPY.empty.interested.title,
        subtitle: CONNECTIONS_COPY.empty.interested.subtitle,
        icon: (
          <svg className="w-12 h-12 text-myColor-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
          </svg>
        ),
      },
      awaiting: {
        title: CONNECTIONS_COPY.empty.awaiting.title,
        subtitle: CONNECTIONS_COPY.empty.awaiting.subtitle,
        icon: (
          <svg className="w-12 h-12 text-myColor-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        ),
      },
      matches: {
        title: CONNECTIONS_COPY.empty.matches.title,
        subtitle: CONNECTIONS_COPY.empty.matches.subtitle,
        icon: (
          <svg className="w-12 h-12 text-myColor-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        ),
      },
    }

    return (
      <div className="text-center py-16 px-4">
        <div className="w-24 h-24 mx-auto mb-6 bg-myColor-50 rounded-full flex items-center justify-center">
          {states[activeTab].icon}
        </div>
        <h3 className="text-xl font-display font-semibold text-myColor-900 mb-2">
          {states[activeTab].title}
        </h3>
        <p className="text-myColor-500 max-w-sm mx-auto leading-relaxed">
          {states[activeTab].subtitle}
        </p>
      </div>
    )
  }

  const renderSkeleton = () => (
    <div className="space-y-4">
      {[1, 2, 3].map((i) => (
        <div key={i} className="bg-white rounded-2xl border border-myColor-100 p-4 animate-pulse">
          <div className="flex gap-4">
            <div className="w-24 h-24 bg-myColor-100 rounded-xl" />
            <div className="flex-1 py-1">
              <div className="h-5 bg-myColor-100 rounded-lg w-36 mb-3" />
              <div className="h-4 bg-myColor-100 rounded w-28 mb-2" />
              <div className="h-4 bg-myColor-100 rounded w-20" />
            </div>
          </div>
          <div className="h-10 bg-myColor-100 rounded-xl mt-4" />
        </div>
      ))}
    </div>
  )

  return (
    <div className="min-h-full">
      {/* Sticky Header */}
      <div className="sticky top-0 z-10 bg-white border-b border-myColor-100">
        <div className="max-w-2xl mx-auto px-4 py-4 flex items-center justify-between gap-3">
          <h1 className="text-2xl font-display font-semibold text-myColor-900">
            {CONNECTIONS_COPY.pageTitle}
          </h1>
          {!loading && connections.length > 0 && (
            <span className="text-sm text-myColor-500 tabular-nums shrink-0">
              {connections.length}{' '}
              {connections.length === 1
                ? CONNECTIONS_COPY.listCount.singular
                : CONNECTIONS_COPY.listCount.plural}
            </span>
          )}
        </div>

        {/* Tabs */}
        <div className="max-w-2xl mx-auto px-4 pb-3">
          <div className="flex gap-2">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => {
                  posthog.capture('connections_tab_changed', { tab: tab.id })
                  const params = new URLSearchParams(searchParams.toString())
                  params.set('tab', tab.id)
                  router.replace(`${CONNECTIONS_PATH}?${params.toString()}`, { scroll: false })
                }}
                className={`flex-1 py-3 px-4 text-center rounded-xl font-medium transition-all duration-200 ${
                  activeTab === tab.id
                    ? 'bg-myColor-600 text-white shadow-lg shadow-myColor-500/25'
                    : 'bg-myColor-50 text-myColor-600 hover:bg-myColor-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-2xl mx-auto px-4 py-6">
        {loading ? renderSkeleton() : connections.length === 0 ? renderEmptyState() : (
          <div className="space-y-4">
            {connections.map(renderConnectionCard)}
          </div>
        )}
      </div>

      {/* Profile Detail Modal */}
      {selectedProfile && (
        <ProfileDetailView
          profileId={selectedProfile.id}
          images={selectedProfile.images}
          onClose={() => setSelectedProfile(null)}
        />
      )}
    </div>
  )
}
