/**
 * Shared online notification event definitions, deterministic event identity,
 * strict input validation, and diagnostic outcome types.
 *
 * Kept dependency-free so both the host and browser halves can share exact
 * validation rules and compute identical event IDs.
 */

export const TURN_EVENT_KINDS = ['completed', 'failed', 'stopped'] as const
export const WAIT_EVENT_KINDS = ['question', 'approval', 'plan-review'] as const
export const NOTIFICATION_EVENT_KINDS = [...TURN_EVENT_KINDS, ...WAIT_EVENT_KINDS] as const

export type TurnEventKind = (typeof TURN_EVENT_KINDS)[number]
export type WaitEventKind = (typeof WAIT_EVENT_KINDS)[number]
export type NotificationEventKind = (typeof NOTIFICATION_EVENT_KINDS)[number]

export type TurnEventCause = {
  readonly kind: TurnEventKind
  readonly turn: number
}

export type WaitEventCause = {
  readonly kind: WaitEventKind
  readonly requestKey: string
}

export type EventCause = TurnEventCause | WaitEventCause

/** Minimal authorized event transmitted on the live poll channel (no title/workspace/preview). */
export type MinimalOnlineEvent = EventCause & {
  readonly version: 1
  readonly eventId: string
  readonly sessionId: string
  readonly occurredAt: number
  readonly durationMs?: number
}

/** Full in-memory event with optional display fields permitted by policy. */
export type OnlineEvent = MinimalOnlineEvent & {
  readonly title?: string
  readonly workspaceName?: string
  readonly preview?: string
}

export type NotificationOutcome =
  | 'suppressed'
  | 'expired'
  | 'duplicate'
  | 'unavailable'
  | 'failed'
  | 'system-requested'

export type NotificationActionOutcome = NotificationOutcome | 'clicked'

/** Privacy-safe diagnostic record; never stores session title, path, ID, raw error, or body text. */
export interface NotificationDiagnosticEntry {
  readonly time: number
  readonly kind: NotificationEventKind | 'test'
  readonly outcome: NotificationActionOutcome
  readonly reasonCode: string
}

export const MAX_PREVIEW_LENGTH = 500
export const MIN_PREVIEW_LENGTH = 20

const TURN_KIND_SET: ReadonlySet<string> = new Set(TURN_EVENT_KINDS)
const WAIT_KIND_SET: ReadonlySet<string> = new Set(WAIT_EVENT_KINDS)

const MINIMAL_EVENT_KEYS: ReadonlySet<string> = new Set([
  'version',
  'eventId',
  'sessionId',
  'kind',
  'turn',
  'requestKey',
  'occurredAt',
  'durationMs',
])

const ONLINE_EVENT_KEYS: ReadonlySet<string> = new Set([
  ...MINIMAL_EVENT_KEYS,
  'title',
  'workspaceName',
  'preview',
])

const EVENT_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/
const SESSION_ID_PATTERN = /^[^\s\x00-\x1f]{1,256}$/
const REQUEST_KEY_PATTERN = /^[^\s\x00-\x1f]{1,256}$/

export function isTurnEventKind(value: unknown): value is TurnEventKind {
  return typeof value === 'string' && TURN_KIND_SET.has(value)
}

export function isWaitEventKind(value: unknown): value is WaitEventKind {
  return typeof value === 'string' && WAIT_KIND_SET.has(value)
}

export function isNotificationEventKind(value: unknown): value is NotificationEventKind {
  return isTurnEventKind(value) || isWaitEventKind(value)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Dependency-free deterministic 128-bit hex digest (4 independent FNV-1a lanes
 * with domain separation and length mixing) for non-secret event identity.
 * Identical across Node.js and browser runtimes.
 */
function deterministicHex128(input: string): string {
  let h0 = 0x811c9dc5 >>> 0
  let h1 = 0x9e3779b1 >>> 0
  let h2 = 0x85ebca77 >>> 0
  let h3 = 0xc2b2ae3d >>> 0

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h0 = Math.imul(h0 ^ code, 0x01000193) >>> 0
    h1 = Math.imul(h1 ^ ((code + i * 31) & 0xffff), 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((code ^ (i & 0xff)) + 17), 0x85ebca6b) >>> 0
    h3 = Math.imul(h3 ^ (code ^ ((i >>> 3) & 0xff)), 0xc2b2ae35) >>> 0
  }

  // Final avalanche across lanes including input length
  const len = input.length >>> 0
  h0 = Math.imul(h0 ^ len ^ (h1 >>> 16), 0x85ebca6b) >>> 0
  h1 = Math.imul(h1 ^ len ^ (h2 >>> 16), 0xc2b2ae35) >>> 0
  h2 = Math.imul(h2 ^ len ^ (h3 >>> 16), 0x01000193) >>> 0
  h3 = Math.imul(h3 ^ len ^ (h0 >>> 16), 0x27d4eb2d) >>> 0

  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
  return `${hex(h0)}${hex(h1)}${hex(h2)}${hex(h3)}`
}

export type ComputeEventIdInput = {
  readonly instanceKey: string
  readonly sessionId: string
} & EventCause

/**
 * Compute deterministic event identity from canonical semantic coordinates only.
 * Never includes arrival timestamps, random values, titles, previews, or tab IDs.
 */
export function computeEventId(input: ComputeEventIdInput): string {
  const instanceKey = input.instanceKey.trim()
  const sessionId = input.sessionId.trim()
  if (!instanceKey) throw new Error('instanceKey must be non-empty')
  if (!sessionId) throw new Error('sessionId must be non-empty')

  let canonical: string
  if (input.kind === 'completed' || input.kind === 'failed' || input.kind === 'stopped') {
    if (!isSafeNonNegativeInt(input.turn)) {
      throw new Error('turn must be a safe non-negative integer')
    }
    canonical = `v1\0turn\0${instanceKey}\0${sessionId}\0${input.kind}\0${input.turn}`
  } else if (input.kind === 'question' || input.kind === 'approval' || input.kind === 'plan-review') {
    const requestKey = input.requestKey.trim()
    if (!requestKey) throw new Error('requestKey must be non-empty')
    canonical = `v1\0wait\0${instanceKey}\0${sessionId}\0${input.kind}\0${requestKey}`
  } else {
    throw new Error(`unsupported event kind: ${String((input as { kind?: unknown }).kind)}`)
  }

  return `v1:${deterministicHex128(canonical)}`
}

function normalizeOptionalText(value: unknown, field: string, maxLen: number): { ok: true; value?: string } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string') return { ok: false, reason: `${field} must be a string` }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { ok: true, value: undefined }
  if (trimmed.length > maxLen) return { ok: false, reason: `${field} exceeds maximum length` }
  return { ok: true, value: trimmed }
}

function parseCoreEvent(
  input: unknown,
  allowedKeys: ReadonlySet<string>,
): { ok: true; value: MinimalOnlineEvent; raw: Record<string, unknown> } | { ok: false; reason: string } {
  if (!isPlainRecord(input)) {
    return { ok: false, reason: 'event must be a plain object' }
  }

  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, reason: `unexpected field: ${key}` }
    }
  }

  if (input.version !== 1) {
    return { ok: false, reason: 'unsupported event version' }
  }

  if (typeof input.eventId !== 'string' || !EVENT_ID_PATTERN.test(input.eventId)) {
    return { ok: false, reason: 'invalid eventId' }
  }

  if (typeof input.sessionId !== 'string' || !SESSION_ID_PATTERN.test(input.sessionId)) {
    return { ok: false, reason: 'invalid sessionId' }
  }

  if (!isSafeNonNegativeInt(input.occurredAt)) {
    return { ok: false, reason: 'invalid occurredAt' }
  }

  let durationMs: number | undefined
  if (input.durationMs !== undefined) {
    if (!isSafeNonNegativeInt(input.durationMs)) {
      return { ok: false, reason: 'invalid durationMs' }
    }
    durationMs = input.durationMs
  }

  const hasTurn = input.turn !== undefined
  const hasRequestKey = input.requestKey !== undefined
  if (hasTurn && hasRequestKey) {
    return { ok: false, reason: 'event cannot contain both turn and requestKey' }
  }

  if (isTurnEventKind(input.kind)) {
    if (!isSafeNonNegativeInt(input.turn)) {
      return { ok: false, reason: 'turn event requires a safe non-negative integer turn' }
    }
    return {
      ok: true,
      raw: input,
      value: {
        version: 1,
        eventId: input.eventId,
        sessionId: input.sessionId,
        kind: input.kind,
        turn: input.turn,
        occurredAt: input.occurredAt,
        ...(durationMs === undefined ? {} : { durationMs }),
      },
    }
  }

  if (isWaitEventKind(input.kind)) {
    if (typeof input.requestKey !== 'string' || !REQUEST_KEY_PATTERN.test(input.requestKey)) {
      return { ok: false, reason: 'wait event requires a valid requestKey' }
    }
    return {
      ok: true,
      raw: input,
      value: {
        version: 1,
        eventId: input.eventId,
        sessionId: input.sessionId,
        kind: input.kind,
        requestKey: input.requestKey,
        occurredAt: input.occurredAt,
        ...(durationMs === undefined ? {} : { durationMs }),
      },
    }
  }

  return { ok: false, reason: 'unknown event kind' }
}

/** Validate a minimal live-poll event (strictly forbids title, workspaceName, preview). */
export function parseMinimalOnlineEvent(
  input: unknown,
): { ok: true; value: MinimalOnlineEvent } | { ok: false; reason: string } {
  const core = parseCoreEvent(input, MINIMAL_EVENT_KEYS)
  if (!core.ok) return core
  return { ok: true, value: core.value }
}

/** Validate a full online notification event before policy evaluation or display. */
export function parseOnlineEvent(
  input: unknown,
): { ok: true; value: OnlineEvent } | { ok: false; reason: string } {
  const core = parseCoreEvent(input, ONLINE_EVENT_KEYS)
  if (!core.ok) return core

  const title = normalizeOptionalText(core.raw.title, 'title', 256)
  if (!title.ok) return title
  const workspaceName = normalizeOptionalText(core.raw.workspaceName, 'workspaceName', 256)
  if (!workspaceName.ok) return workspaceName
  const preview = normalizeOptionalText(core.raw.preview, 'preview', MAX_PREVIEW_LENGTH * 2)
  if (!preview.ok) return preview

  return {
    ok: true,
    value: {
      ...core.value,
      ...(title.value === undefined ? {} : { title: title.value }),
      ...(workspaceName.value === undefined ? {} : { workspaceName: workspaceName.value }),
      ...(preview.value === undefined ? {} : { preview: preview.value }),
    },
  }
}
