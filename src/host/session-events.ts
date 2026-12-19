/**
 * Passive host-side session event and wait-request tracker for dsh-notification.
 *
 * Observes DSH host session events and wait requests without mutating DSH state
 * or loading session history, enforces strict fail-closed per-peer session access
 * control, and serves bounded TTL minimal poll events and on-demand event details.
 */

import {
  MAX_PREVIEW_LENGTH,
  MIN_PREVIEW_LENGTH,
  computeEventId,
  isNotificationEventKind,
  isTurnEventKind,
  isWaitEventKind,
  type MinimalOnlineEvent,
  type NotificationEventKind,
  type TurnEventKind,
  type WaitEventKind,
} from '../notification-event.ts'
import {
  MAX_POLL_BATCH,
  MAX_POLL_WAIT_MS,
  NOTIFICATION_EVENT_DETAIL_KIND,
  type NotificationEventDetailReply,
  type NotificationEventDetailRequest,
  type NotificationPollRequest,
} from '../protocol.ts'

export interface RemoteAccessDecisionLike {
  readonly kind: string
}

export interface RemoteAccessLike {
  decide?(request: {
    readonly principal: Record<string, unknown>
    readonly action: string
    readonly resources: readonly { readonly kind: string; readonly id: string }[]
  }): RemoteAccessDecisionLike | undefined
}

export interface HostSessionLike {
  readonly id: string
  readonly header?: {
    readonly origin?: string
    readonly cwd?: string
  }
}

export interface HostSessionEventLike {
  readonly type: string
  readonly time?: number
  readonly data?: unknown
}

export interface HostSessionMeta {
  readonly title?: string
  readonly workspaceName?: string
}

export interface RecordedHostEvent {
  readonly event: MinimalOnlineEvent
  readonly rawTitle?: string
  readonly rawWorkspaceName?: string
  readonly rawFinalText?: string
}

export interface HostNotificationEventTrackerOptions {
  readonly instanceKey: string
  readonly ttlMs?: number
  readonly maxRecords?: number
  readonly now?: () => number
  readonly canReadSession?: (
    principal: unknown,
    sessionId: string,
    kind: NotificationEventKind,
  ) => boolean
  readonly remoteAccess?: RemoteAccessLike
  readonly resolveSessionMeta?: (
    sessionId: string,
    cwd?: string,
  ) => HostSessionMeta | undefined
  readonly onEventRecorded?: (record: RecordedHostEvent) => void
}

export interface TrackApprovalRequestParams {
  readonly sessionId: string
  readonly origin?: string
  readonly callId?: string
  readonly signal?: AbortSignal
  readonly time?: number
  readonly title?: string
  readonly workspaceName?: string
}

export interface TrackedApprovalHandle {
  readonly eventId: string
  readonly requestKey: string
  readonly finish: () => void
}

export interface UserQuestionItemLike {
  readonly id?: string
  readonly question?: string
  readonly header?: string
  readonly intent?: {
    readonly kind?: string
    readonly callId?: string
  }
}

export interface TrackUserQuestionRequestParams {
  readonly sessionId: string
  readonly origin?: string
  readonly questions: readonly UserQuestionItemLike[]
  readonly callId?: string
  readonly signal?: AbortSignal
  readonly time?: number
  readonly title?: string
  readonly workspaceName?: string
}

export interface TrackedUserQuestionHandle {
  readonly eventId: string
  readonly requestKey: string
  readonly kind: WaitEventKind
  readonly finish: () => void
}

export interface PollForPeerResult {
  readonly cursor: number
  readonly events: MinimalOnlineEvent[]
}

export type EventDetailForPeerResult =
  | { readonly ok: true; readonly value: NotificationEventDetailReply }
  | { readonly ok: false; readonly code: 'dsh-notification/forbidden' }

export type PreviewFormatter = (text: string, maxLen: number) => string | undefined

interface TurnRuntimeState {
  startedAt?: number
  latestStep: number
  candidateText?: string
  candidateStep?: number
  lastToolCallStep?: number
}

interface StoredEventRecord {
  readonly cursor: number
  readonly event: MinimalOnlineEvent
  active: boolean
  readonly rawTitle?: string
  readonly rawWorkspaceName?: string
  readonly rawFinalText?: string
  readonly expiresAt: number
}

interface PollWaiter {
  readonly principal: unknown
  readonly afterCursor: number
  readonly resolve: (result: PollForPeerResult) => void
  readonly cleanup: () => void
}

const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_RECORDS = 500
const DEFAULT_PREVIEW_LENGTH = 120
const MAX_META_TEXT_LENGTH = 256
const MAX_CACHED_TITLES = 500

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function normalizeNonEmpty(value: unknown, maxLen?: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  if (maxLen !== undefined && trimmed.length > maxLen) {
    return trimmed.slice(0, maxLen)
  }
  return trimmed
}

function normalizeFallbackPreview(text: string, maxLen: number): string | undefined {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) return undefined
  if (collapsed.length <= maxLen) return collapsed
  return collapsed.slice(0, maxLen)
}

function messageHasToolCalls(message: Record<string, unknown>): boolean {
  if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) return true
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return true

  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!isRecord(block)) continue
      const blockType = block.type
      if (
        blockType === 'tool-call' ||
        blockType === 'tool_call' ||
        blockType === 'tool_use' ||
        blockType === 'tool-use'
      ) {
        return true
      }
    }
  }
  return false
}

function extractVisibleText(message: Record<string, unknown>): string | undefined {
  const content = message.content
  if (typeof content === 'string') {
    const trimmed = content.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (!Array.isArray(content)) return undefined

  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }

  const joined = parts.join('').trim()
  return joined.length > 0 ? joined : undefined
}

function classifyTurnEndReason(reason: unknown): TurnEventKind | undefined {
  if (!isRecord(reason)) return undefined
  if (reason.kind === 'completed') return 'completed'
  if (reason.kind === 'error') return 'failed'
  if (reason.kind === 'aborted') {
    const cause = reason.reason
    if (isRecord(cause) && cause.kind === 'user') {
      return 'stopped'
    }
  }
  return undefined
}

function classifyUserQuestionKind(questions: readonly UserQuestionItemLike[]): WaitEventKind {
  let hasApproval = false
  for (const item of questions) {
    const intentKind = item?.intent?.kind
    if (intentKind === 'plan-review') return 'plan-review'
    if (intentKind === 'approval') hasApproval = true
  }
  return hasApproval ? 'approval' : 'question'
}

/**
 * Strict fail-closed session read check for a peer principal.
 *
 * - Missing or non-object principal -> `false`.
 * - `owner` -> `true` for all valid notification event kinds.
 * - Wait events (`question`, `approval`, `plan-review`) -> `owner` only.
 * - Non-owner turn events -> `remoteAccess.decide({ principal, action: 'session/state', resources })`.
 * - Never calls `remoteAccess.allows()`; fails closed if `decide` is absent or throws.
 */
export function canPeerReadSession(
  principal: unknown,
  sessionId: string,
  kind: NotificationEventKind,
  remoteAccess?: RemoteAccessLike,
): boolean {
  if (!isRecord(principal)) return false
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) return false
  if (!isNotificationEventKind(kind)) return false

  if (principal.kind === 'owner') return true

  if (isWaitEventKind(kind)) {
    return false
  }

  if (isTurnEventKind(kind)) {
    if (typeof remoteAccess?.decide !== 'function') return false
    try {
      const decision = remoteAccess.decide({
        principal,
        action: 'session/state',
        resources: [{ kind: 'session', id: sessionId }],
      })
      return decision?.kind === 'allow'
    } catch {
      return false
    }
  }

  return false
}

/**
 * Passively tracks host session lifecycle and wait events, keeping a bounded
 * TTL buffer in memory and serving authorized long-poll and detail queries.
 */
export class HostNotificationEventTracker {
  private readonly instanceKey: string
  private readonly ttlMs: number
  private readonly maxRecords: number
  private readonly now: () => number
  private readonly canReadSession: (
    principal: unknown,
    sessionId: string,
    kind: NotificationEventKind,
  ) => boolean
  private readonly resolveSessionMeta?: (
    sessionId: string,
    cwd?: string,
  ) => HostSessionMeta | undefined
  private readonly onEventRecorded?: (record: RecordedHostEvent) => void

  private currentCursor = 0
  private waitSeq = 0
  private disposed = false

  private readonly records: StoredEventRecord[] = []
  private readonly recordsByEventId = new Map<string, StoredEventRecord>()
  private readonly turns = new Map<string, Map<number, TurnRuntimeState>>()
  private readonly cachedTitles = new Map<string, string>()
  private readonly waiters = new Set<PollWaiter>()
  private readonly abortCleanups = new Set<() => void>()

  constructor(options: HostNotificationEventTrackerOptions) {
    const instanceKey = options.instanceKey.trim()
    if (!instanceKey) {
      throw new Error('HostNotificationEventTracker requires a non-empty instanceKey')
    }
    this.instanceKey = instanceKey
    this.ttlMs =
      options.ttlMs !== undefined && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? Math.floor(options.ttlMs)
        : DEFAULT_TTL_MS
    this.maxRecords =
      options.maxRecords !== undefined && Number.isSafeInteger(options.maxRecords) && options.maxRecords > 0
        ? options.maxRecords
        : DEFAULT_MAX_RECORDS
    this.now = options.now ?? (() => Date.now())
    this.canReadSession =
      options.canReadSession ??
      ((principal, sessionId, kind) => canPeerReadSession(principal, sessionId, kind, options.remoteAccess))
    this.resolveSessionMeta = options.resolveSessionMeta
    this.onEventRecorded = options.onEventRecorded
  }

  /** Check whether a previously recorded event is still present and active. */
  isEventActive(eventId: string): boolean {
    if (this.disposed) return false
    this.pruneExpired()
    const record = this.recordsByEventId.get(eventId)
    return Boolean(record && record.active)
  }

  /**
   * Passively handle a DSH `session/event` notification without mutating the
   * session or reading historical logs.
   */
  handleSessionEvent(
    session: HostSessionLike,
    event: HostSessionEventLike,
  ): MinimalOnlineEvent | undefined {
    if (this.disposed) return undefined
    if (!session || typeof session.id !== 'string') return undefined
    const sessionId = session.id.trim()
    if (!sessionId) return undefined

    // Ignore subagent and side conversations completely.
    if (session.header?.origin !== undefined) return undefined
    if (!event || typeof event.type !== 'string') return undefined

    const data = isRecord(event.data) ? event.data : undefined

    switch (event.type) {
      case 'session/title': {
        const title = normalizeNonEmpty(data?.title, MAX_META_TEXT_LENGTH)
        if (title !== undefined) {
          this.setCachedTitle(sessionId, title)
        }
        return undefined
      }

      case 'turn/start': {
        const turn = data?.turn
        if (!isSafeNonNegativeInt(turn)) return undefined
        const sessionTurns = this.getOrCreateSessionTurns(sessionId)
        const startedAt = isSafeNonNegativeInt(event.time) ? event.time : undefined
        sessionTurns.set(turn, {
          ...(startedAt === undefined ? {} : { startedAt }),
          latestStep: -1,
        })
        return undefined
      }

      case 'step/start': {
        const turn = data?.turn
        const step = data?.step
        if (!isSafeNonNegativeInt(turn) || !isSafeNonNegativeInt(step)) return undefined
        const state = this.getOrCreateTurnState(sessionId, turn)
        if (step >= state.latestStep) {
          state.latestStep = step
          state.candidateText = undefined
          state.candidateStep = undefined
        }
        return undefined
      }

      case 'tool/call': {
        const turn = data?.turn
        if (!isSafeNonNegativeInt(turn)) return undefined
        const state = this.getOrCreateTurnState(sessionId, turn)
        const step = isSafeNonNegativeInt(data?.step) ? data.step : undefined
        if (step !== undefined) {
          state.lastToolCallStep = Math.max(state.lastToolCallStep ?? -1, step)
          if (state.candidateStep === undefined || step >= state.candidateStep) {
            state.candidateText = undefined
            state.candidateStep = undefined
          }
        } else {
          state.candidateText = undefined
          state.candidateStep = undefined
        }
        return undefined
      }

      case 'assistant/message': {
        const turn = data?.turn
        const step = data?.step
        if (!isSafeNonNegativeInt(turn) || !isSafeNonNegativeInt(step)) return undefined
        const state = this.getOrCreateTurnState(sessionId, turn)
        if (step < state.latestStep) return undefined
        state.latestStep = step

        if (data?.interrupted === true) {
          state.candidateText = undefined
          state.candidateStep = undefined
          return undefined
        }

        const message = isRecord(data?.message) ? data.message : undefined
        if (!message) {
          state.candidateText = undefined
          state.candidateStep = undefined
          return undefined
        }

        if (
          messageHasToolCalls(message) ||
          (state.lastToolCallStep !== undefined && state.lastToolCallStep >= step)
        ) {
          state.candidateText = undefined
          state.candidateStep = undefined
          return undefined
        }

        const extracted = extractVisibleText(message)
        if (extracted !== undefined) {
          state.candidateText = extracted
          state.candidateStep = step
        } else {
          state.candidateText = undefined
          state.candidateStep = undefined
        }
        return undefined
      }

      case 'turn/end': {
        const turn = data?.turn
        if (!isSafeNonNegativeInt(turn)) return undefined

        // Always clean up transient per-turn state before returning.
        const state = this.takeTurnState(sessionId, turn)
        const kind = classifyTurnEndReason(data?.reason)
        if (!kind) return undefined

        const occurredAt = this.resolveEventTime(event.time)
        const durationMs =
          state?.startedAt !== undefined && occurredAt >= state.startedAt
            ? occurredAt - state.startedAt
            : undefined

        const eventId = computeEventId({
          instanceKey: this.instanceKey,
          sessionId,
          kind,
          turn,
        })

        const minimalEvent: MinimalOnlineEvent = {
          version: 1,
          eventId,
          sessionId,
          kind,
          turn,
          occurredAt,
          ...(durationMs === undefined ? {} : { durationMs }),
        }

        const meta = this.safeResolveSessionMeta(sessionId, session.header?.cwd)
        const rawTitle = this.cachedTitles.get(sessionId) ?? normalizeNonEmpty(meta?.title, MAX_META_TEXT_LENGTH)
        const rawWorkspaceName = normalizeNonEmpty(meta?.workspaceName, MAX_META_TEXT_LENGTH)
        const rawFinalText = kind === 'completed' ? state?.candidateText : undefined

        this.appendRecord({
          event: minimalEvent,
          active: true,
          rawTitle,
          rawWorkspaceName,
          rawFinalText,
        })

        return minimalEvent
      }

      default:
        return undefined
    }
  }

  /**
   * Passively record an approval wait request. Never stores command or tool args.
   * Returns `undefined` when ignored (e.g., subagent/side session or disposed).
   */
  trackApprovalRequest(params: TrackApprovalRequestParams): TrackedApprovalHandle | undefined {
    if (this.disposed) return undefined
    if (params.origin !== undefined) return undefined
    const sessionId = normalizeNonEmpty(params.sessionId)
    if (!sessionId) return undefined

    const callId = normalizeNonEmpty(params.callId)
    const requestKey = callId !== undefined ? `approval:${callId}` : `approval:host:${++this.waitSeq}`

    const tracked = this.recordWaitEvent({
      sessionId,
      kind: 'approval',
      requestKey,
      signal: params.signal,
      time: params.time,
      title: params.title,
      workspaceName: params.workspaceName,
      rawFinalText: undefined,
    })

    return {
      eventId: tracked.eventId,
      requestKey,
      finish: tracked.finish,
    }
  }

  /**
   * Passively record a user-question / plan-review / approval wait request.
   * For `question`, stores only `questions[0]?.question`; never stores plan body,
   * command text, or raw options.
   */
  trackUserQuestionRequest(
    params: TrackUserQuestionRequestParams,
  ): TrackedUserQuestionHandle | undefined {
    if (this.disposed) return undefined
    if (params.origin !== undefined) return undefined
    const sessionId = normalizeNonEmpty(params.sessionId)
    if (!sessionId) return undefined

    const questions = Array.isArray(params.questions) ? params.questions : []
    const kind = classifyUserQuestionKind(questions)

    let effectiveCallId = normalizeNonEmpty(params.callId)
    if (effectiveCallId === undefined) {
      for (const item of questions) {
        const candidate = normalizeNonEmpty(item?.intent?.callId)
        if (candidate !== undefined) {
          effectiveCallId = candidate
          break
        }
      }
    }

    const requestKey =
      effectiveCallId !== undefined ? `${kind}:${effectiveCallId}` : `${kind}:host:${++this.waitSeq}`

    const rawFinalText =
      kind === 'question' ? normalizeNonEmpty(questions[0]?.question) : undefined

    const tracked = this.recordWaitEvent({
      sessionId,
      kind,
      requestKey,
      signal: params.signal,
      time: params.time,
      title: params.title,
      workspaceName: params.workspaceName,
      rawFinalText,
    })

    return {
      eventId: tracked.eventId,
      requestKey,
      kind,
      finish: tracked.finish,
    }
  }

  /**
   * Long-poll minimal authorized events for a specific peer principal.
   * Calling without `afterCursor` immediately establishes baseline without
   * replaying historical events.
   */
  async pollForPeer(
    principal: unknown,
    request: NotificationPollRequest,
    signal?: AbortSignal,
  ): Promise<PollForPeerResult> {
    this.pruneExpired()

    if (request.afterCursor === undefined) {
      return { cursor: this.currentCursor, events: [] }
    }

    const afterCursor = request.afterCursor
    const immediate = this.collectAuthorized(principal, afterCursor)
    const rawWaitMs = request.waitMs ?? 0
    const waitMs = Math.min(Math.max(0, rawWaitMs), MAX_POLL_WAIT_MS)

    if (immediate.events.length > 0 || waitMs === 0 || signal?.aborted || this.disposed) {
      return immediate
    }

    return new Promise<PollForPeerResult>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const onAbort = () => {
        finish({ cursor: this.currentCursor, events: [] })
      }

      const cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort)
        }
        this.waiters.delete(waiter)
      }

      const finish = (result: PollForPeerResult) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }

      const waiter: PollWaiter = {
        principal,
        afterCursor,
        resolve: finish,
        cleanup,
      }

      this.waiters.add(waiter)

      if (signal) {
        if (signal.aborted) {
          finish({ cursor: this.currentCursor, events: [] })
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }

      timer = setTimeout(() => {
        finish({ cursor: this.currentCursor, events: [] })
      }, waitMs)
    })
  }

  /**
   * On-demand detail lookup for a single eventId, re-checking peer authorization
   * and returning only explicitly requested fields while the record is active.
   */
  getEventDetailForPeer(
    principal: unknown,
    request: NotificationEventDetailRequest,
    formatPreview?: PreviewFormatter,
  ): EventDetailForPeerResult {
    if (!isRecord(principal)) {
      return { ok: false, code: 'dsh-notification/forbidden' }
    }

    this.pruneExpired()
    const record = this.recordsByEventId.get(request.eventId)
    if (!record) {
      return {
        ok: true,
        value: {
          kind: NOTIFICATION_EVENT_DETAIL_KIND,
          eventId: request.eventId,
          active: false,
        },
      }
    }

    if (!this.canReadSession(principal, record.event.sessionId, record.event.kind)) {
      return { ok: false, code: 'dsh-notification/forbidden' }
    }

    if (!record.active) {
      return {
        ok: true,
        value: {
          kind: NOTIFICATION_EVENT_DETAIL_KIND,
          eventId: request.eventId,
          active: false,
        },
      }
    }

    let preview: string | undefined
    if (request.includePreview === true && record.rawFinalText !== undefined) {
      const requestedLen = request.maxPreviewLength ?? DEFAULT_PREVIEW_LENGTH
      const maxLen = Math.min(Math.max(requestedLen, MIN_PREVIEW_LENGTH), MAX_PREVIEW_LENGTH)
      const formatted = formatPreview
        ? formatPreview(record.rawFinalText, maxLen)
        : normalizeFallbackPreview(record.rawFinalText, maxLen)
      preview = normalizeNonEmpty(formatted, MAX_PREVIEW_LENGTH * 2)
    }

    const title =
      request.includeTitle === true
        ? normalizeNonEmpty(record.rawTitle, MAX_META_TEXT_LENGTH)
        : undefined
    const workspaceName =
      request.includeWorkspace === true
        ? normalizeNonEmpty(record.rawWorkspaceName, MAX_META_TEXT_LENGTH)
        : undefined

    return {
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: request.eventId,
        active: true,
        ...(title === undefined ? {} : { title }),
        ...(workspaceName === undefined ? {} : { workspaceName }),
        ...(preview === undefined ? {} : { preview }),
      },
    }
  }

  /**
   * Release all waiting long-pollers, abort listeners, and in-memory buffers.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    for (const waiter of [...this.waiters]) {
      waiter.resolve({ cursor: this.currentCursor, events: [] })
    }
    this.waiters.clear()

    for (const cleanup of [...this.abortCleanups]) {
      cleanup()
    }
    this.abortCleanups.clear()

    this.records.length = 0
    this.recordsByEventId.clear()
    this.turns.clear()
    this.cachedTitles.clear()
  }

  private recordWaitEvent(params: {
    readonly sessionId: string
    readonly kind: WaitEventKind
    readonly requestKey: string
    readonly signal?: AbortSignal
    readonly time?: number
    readonly title?: string
    readonly workspaceName?: string
    readonly rawFinalText?: string
  }): { readonly eventId: string; readonly finish: () => void } {
    const occurredAt = this.resolveEventTime(params.time)
    const eventId = computeEventId({
      instanceKey: this.instanceKey,
      sessionId: params.sessionId,
      kind: params.kind,
      requestKey: params.requestKey,
    })

    const minimalEvent: MinimalOnlineEvent = {
      version: 1,
      eventId,
      sessionId: params.sessionId,
      kind: params.kind,
      requestKey: params.requestKey,
      occurredAt,
    }

    const meta = this.safeResolveSessionMeta(params.sessionId)
    const rawTitle =
      normalizeNonEmpty(params.title, MAX_META_TEXT_LENGTH) ??
      this.cachedTitles.get(params.sessionId) ??
      normalizeNonEmpty(meta?.title, MAX_META_TEXT_LENGTH)
    const rawWorkspaceName =
      normalizeNonEmpty(params.workspaceName, MAX_META_TEXT_LENGTH) ??
      normalizeNonEmpty(meta?.workspaceName, MAX_META_TEXT_LENGTH)

    const initiallyActive = !params.signal?.aborted
    const record = this.appendRecord({
      event: minimalEvent,
      active: initiallyActive,
      rawTitle,
      rawWorkspaceName,
      rawFinalText: params.rawFinalText,
    })

    let finished = !initiallyActive
    let detachAbort: (() => void) | undefined

    const finish = () => {
      if (finished) return
      finished = true
      record.active = false
      if (detachAbort) {
        const fn = detachAbort
        detachAbort = undefined
        fn()
      }
    }

    if (initiallyActive && params.signal) {
      const sig = params.signal
      const onAbort = () => {
        finish()
      }
      const detach = () => {
        sig.removeEventListener('abort', onAbort)
        this.abortCleanups.delete(detach)
      }
      detachAbort = detach
      this.abortCleanups.add(detach)
      sig.addEventListener('abort', onAbort, { once: true })
    }

    return { eventId, finish }
  }

  private appendRecord(input: {
    readonly event: MinimalOnlineEvent
    readonly active: boolean
    readonly rawTitle?: string
    readonly rawWorkspaceName?: string
    readonly rawFinalText?: string
  }): StoredEventRecord {
    this.pruneExpired()
    this.currentCursor += 1

    const record: StoredEventRecord = {
      cursor: this.currentCursor,
      event: input.event,
      active: input.active,
      rawTitle: input.rawTitle,
      rawWorkspaceName: input.rawWorkspaceName,
      rawFinalText: input.rawFinalText,
      expiresAt: this.now() + this.ttlMs,
    }

    this.records.push(record)
    this.recordsByEventId.set(record.event.eventId, record)

    while (this.records.length > this.maxRecords) {
      const evicted = this.records.shift()
      if (evicted && this.recordsByEventId.get(evicted.event.eventId) === evicted) {
        this.recordsByEventId.delete(evicted.event.eventId)
      }
    }

    if (record.active) {
      this.notifyWaiters()
      if (this.onEventRecorded) {
        try {
          this.onEventRecorded({
            event: record.event,
            ...(record.rawTitle === undefined ? {} : { rawTitle: record.rawTitle }),
            ...(record.rawWorkspaceName === undefined ? {} : { rawWorkspaceName: record.rawWorkspaceName }),
            ...(record.rawFinalText === undefined ? {} : { rawFinalText: record.rawFinalText }),
          })
        } catch {
          // Never allow observer errors to disrupt session tracking.
        }
      }
    }

    return record
  }

  private notifyWaiters(): void {
    if (this.waiters.size === 0) return
    this.pruneExpired()

    for (const waiter of [...this.waiters]) {
      const result = this.collectAuthorized(waiter.principal, waiter.afterCursor)
      if (result.events.length > 0) {
        waiter.resolve(result)
      }
    }
  }

  private collectAuthorized(principal: unknown, afterCursor: number): PollForPeerResult {
    const events: MinimalOnlineEvent[] = []
    let lastIncludedCursor = this.currentCursor

    for (const record of this.records) {
      if (record.cursor <= afterCursor) continue
      if (isWaitEventKind(record.event.kind) && !record.active) continue
      if (!this.canReadSession(principal, record.event.sessionId, record.event.kind)) continue

      events.push(record.event)
      lastIncludedCursor = record.cursor
      if (events.length >= MAX_POLL_BATCH) {
        return { cursor: lastIncludedCursor, events }
      }
    }

    return { cursor: this.currentCursor, events }
  }

  private pruneExpired(): void {
    const current = this.now()
    while (this.records.length > 0) {
      const head = this.records[0]
      if (!head || head.expiresAt > current) break
      this.records.shift()
      if (this.recordsByEventId.get(head.event.eventId) === head) {
        this.recordsByEventId.delete(head.event.eventId)
      }
    }
  }

  private resolveEventTime(time: unknown): number {
    if (isSafeNonNegativeInt(time)) return time
    const current = Math.floor(this.now())
    return Number.isSafeInteger(current) && current >= 0 ? current : 0
  }

  private safeResolveSessionMeta(sessionId: string, cwd?: string): HostSessionMeta | undefined {
    if (!this.resolveSessionMeta) return undefined
    try {
      return this.resolveSessionMeta(sessionId, cwd)
    } catch {
      return undefined
    }
  }

  private getOrCreateSessionTurns(sessionId: string): Map<number, TurnRuntimeState> {
    let sessionTurns = this.turns.get(sessionId)
    if (!sessionTurns) {
      sessionTurns = new Map<number, TurnRuntimeState>()
      this.turns.set(sessionId, sessionTurns)
    }
    return sessionTurns
  }

  private getOrCreateTurnState(sessionId: string, turn: number): TurnRuntimeState {
    const sessionTurns = this.getOrCreateSessionTurns(sessionId)
    let state = sessionTurns.get(turn)
    if (!state) {
      state = { latestStep: -1 }
      sessionTurns.set(turn, state)
    }
    return state
  }

  private takeTurnState(sessionId: string, turn: number): TurnRuntimeState | undefined {
    const sessionTurns = this.turns.get(sessionId)
    if (!sessionTurns) return undefined
    const state = sessionTurns.get(turn)
    sessionTurns.delete(turn)
    if (sessionTurns.size === 0) {
      this.turns.delete(sessionId)
    }
    return state
  }

  private setCachedTitle(sessionId: string, title: string): void {
    if (this.cachedTitles.has(sessionId)) {
      this.cachedTitles.delete(sessionId)
    }
    this.cachedTitles.set(sessionId, title)
    if (this.cachedTitles.size > MAX_CACHED_TITLES) {
      const oldestKey = this.cachedTitles.keys().next().value
      if (oldestKey !== undefined) {
        this.cachedTitles.delete(oldestKey)
      }
    }
  }
}
