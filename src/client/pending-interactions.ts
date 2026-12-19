/**
 * Pure client-side observer for DSH `ctx.uiSession.pendingInteractions`.
 *
 * Establishes baseline on initial snapshot without replaying existing pending
 * interactions, prevents re-emitting requests that were temporarily masked by
 * higher-precedence interactions, and checks whether a request is still pending.
 */

import {
  computeEventId,
  type MinimalOnlineEvent,
  type WaitEventCause,
  type WaitEventKind,
} from '../notification-event.ts'

export type MinimalWaitOnlineEvent = Extract<MinimalOnlineEvent, WaitEventCause>

export interface PendingInteractionQuestionLike {
  readonly id?: string
  readonly question?: string
  readonly header?: string
  readonly intent?: {
    readonly kind?: string
    readonly callId?: string
  }
}

export interface PendingInteractionLike {
  readonly key: string
  readonly kind: string
  readonly sessionId: string
  readonly callId?: string
  readonly questions?: readonly PendingInteractionQuestionLike[]
}

export interface PendingInteractionObserverOptions {
  readonly instanceKey: string
  readonly initialSnapshot?: ReadonlyMap<string, PendingInteractionLike>
  readonly now?: () => number
  readonly maxSeenPerSession?: number
  readonly maxTrackedSessions?: number
}

interface NormalizedPendingEntry {
  readonly sessionId: string
  readonly kind: WaitEventKind
  readonly requestKey: string
  readonly rawKey: string
}

const DEFAULT_MAX_SEEN_PER_SESSION = 64
const DEFAULT_MAX_TRACKED_SESSIONS = 500
const REQUEST_KEY_PATTERN = /^[^\s\x00-\x1f]{1,256}$/

function normalizeNonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function resolveWaitKind(interaction: PendingInteractionLike): WaitEventKind | undefined {
  if (interaction.kind === 'approval') return 'approval'
  if (interaction.kind === 'plan-review') return 'plan-review'
  if (interaction.kind === 'question') {
    if (Array.isArray(interaction.questions)) {
      let hasApproval = false
      for (const item of interaction.questions) {
        const intentKind = item?.intent?.kind
        if (intentKind === 'plan-review') return 'plan-review'
        if (intentKind === 'approval') hasApproval = true
      }
      if (hasApproval) return 'approval'
    }
    return 'question'
  }
  return undefined
}

function normalizeEntry(
  mapKey: string,
  interaction: PendingInteractionLike,
): NormalizedPendingEntry | undefined {
  const sessionId = normalizeNonEmpty(interaction.sessionId) ?? normalizeNonEmpty(mapKey)
  if (!sessionId) return undefined

  const kind = resolveWaitKind(interaction)
  if (!kind) return undefined

  const rawKey = normalizeNonEmpty(interaction.key)
  if (!rawKey) return undefined

  let callId = normalizeNonEmpty(interaction.callId)
  if (callId === undefined && Array.isArray(interaction.questions)) {
    for (const item of interaction.questions) {
      const candidate = normalizeNonEmpty(item?.intent?.callId)
      if (candidate !== undefined) {
        callId = candidate
        break
      }
    }
  }

  const candidateRequestKey = callId !== undefined ? `${kind}:${callId}` : rawKey
  if (!REQUEST_KEY_PATTERN.test(candidateRequestKey)) return undefined

  return {
    sessionId,
    kind,
    requestKey: candidateRequestKey,
    rawKey,
  }
}

/**
 * Passively tracks snapshots of `ctx.uiSession.pendingInteractions` without
 * mutating the snapshot or any interaction object.
 */
export class PendingInteractionObserver {
  private readonly instanceKey: string
  private readonly now: () => number
  private readonly maxSeenPerSession: number
  private readonly maxTrackedSessions: number

  private baselineEstablished = false
  private readonly currentBySession = new Map<string, NormalizedPendingEntry>()
  private readonly seenBySession = new Map<string, Set<string>>()

  constructor(options: PendingInteractionObserverOptions) {
    const instanceKey = options.instanceKey.trim()
    if (!instanceKey) {
      throw new Error('PendingInteractionObserver requires a non-empty instanceKey')
    }
    this.instanceKey = instanceKey
    this.now = options.now ?? (() => Date.now())
    this.maxSeenPerSession =
      options.maxSeenPerSession !== undefined &&
      Number.isSafeInteger(options.maxSeenPerSession) &&
      options.maxSeenPerSession > 0
        ? options.maxSeenPerSession
        : DEFAULT_MAX_SEEN_PER_SESSION
    this.maxTrackedSessions =
      options.maxTrackedSessions !== undefined &&
      Number.isSafeInteger(options.maxTrackedSessions) &&
      options.maxTrackedSessions > 0
        ? options.maxTrackedSessions
        : DEFAULT_MAX_TRACKED_SESSIONS

    if (options.initialSnapshot !== undefined) {
      this.seed(options.initialSnapshot)
    }
  }

  /**
   * Establish baseline from a snapshot without emitting any events.
   */
  seed(snapshot: ReadonlyMap<string, PendingInteractionLike>): void {
    this.currentBySession.clear()
    for (const [mapKey, interaction] of snapshot.entries()) {
      const entry = normalizeEntry(mapKey, interaction)
      if (!entry) continue
      this.currentBySession.set(entry.sessionId, entry)
      this.markSeen(entry.sessionId, entry.requestKey)
    }
    this.baselineEstablished = true
  }

  /**
   * Reset baseline (for reconnect or identity switch) without replaying
   * existing pending interactions.
   */
  resetBaseline(snapshot?: ReadonlyMap<string, PendingInteractionLike>): void {
    this.currentBySession.clear()
    this.seenBySession.clear()
    this.baselineEstablished = false
    if (snapshot !== undefined) {
      this.seed(snapshot)
    }
  }

  /**
   * Process a new `pendingInteractions` snapshot and return minimal events for
   * newly observed requests only. The first call without a prior seed establishes
   * the baseline and returns an empty array.
   */
  observe(snapshot: ReadonlyMap<string, PendingInteractionLike>): MinimalWaitOnlineEvent[] {
    if (!this.baselineEstablished) {
      this.seed(snapshot)
      return []
    }

    const nextCurrent = new Map<string, NormalizedPendingEntry>()
    const emitted: MinimalWaitOnlineEvent[] = []
    const occurredAt = this.resolveNow()

    for (const [mapKey, interaction] of snapshot.entries()) {
      const entry = normalizeEntry(mapKey, interaction)
      if (!entry) continue
      nextCurrent.set(entry.sessionId, entry)

      const seen = this.seenBySession.get(entry.sessionId)
      if (seen?.has(entry.requestKey)) {
        continue
      }

      this.markSeen(entry.sessionId, entry.requestKey)
      emitted.push({
        version: 1,
        eventId: computeEventId({
          instanceKey: this.instanceKey,
          sessionId: entry.sessionId,
          kind: entry.kind,
          requestKey: entry.requestKey,
        }),
        sessionId: entry.sessionId,
        kind: entry.kind,
        requestKey: entry.requestKey,
        occurredAt,
      })
    }

    this.currentBySession.clear()
    for (const [sessionId, entry] of nextCurrent.entries()) {
      this.currentBySession.set(sessionId, entry)
    }

    return emitted
  }

  /**
   * Check whether a specific request is still present in the latest snapshot.
   */
  isStillPending(sessionId: string, requestKey: string): boolean {
    const current = this.currentBySession.get(sessionId)
    if (!current) return false
    return current.requestKey === requestKey || current.rawKey === requestKey
  }

  /**
   * Clear all tracked baseline and seen history.
   */
  dispose(): void {
    this.currentBySession.clear()
    this.seenBySession.clear()
    this.baselineEstablished = false
  }

  private resolveNow(): number {
    const value = Math.floor(this.now())
    return Number.isSafeInteger(value) && value >= 0 ? value : 0
  }

  private markSeen(sessionId: string, requestKey: string): void {
    let seen = this.seenBySession.get(sessionId)
    if (!seen) {
      seen = new Set<string>()
      this.seenBySession.set(sessionId, seen)
      while (this.seenBySession.size > this.maxTrackedSessions) {
        const oldestSession = this.seenBySession.keys().next().value
        if (oldestSession === undefined) break
        this.seenBySession.delete(oldestSession)
      }
    } else if (seen.has(requestKey)) {
      // Refresh recency in insertion-ordered Set
      seen.delete(requestKey)
    }

    seen.add(requestKey)
    while (seen.size > this.maxSeenPerSession) {
      const oldestKey = seen.values().next().value
      if (oldestKey === undefined) break
      seen.delete(oldestKey)
    }
  }
}
