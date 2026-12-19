/**
 * Wire contract shared by the host and browser halves of dsh-notification.
 * Keep this module dependency-free so both faces can import it cleanly.
 */

export const PLUGIN_ID = 'dsh-notification'
export const RPC_CHANNEL = '/dsh-notification'

export const RPC_ENDPOINTS = {
  CONTEXT: 'context',
  TEST: 'test',
} as const

export const NOTIFICATION_CONTEXT_KIND = 'notification-context'
export const NOTIFICATION_TEST_KIND = 'notification-test'

export interface NotificationContextReply {
  readonly kind: typeof NOTIFICATION_CONTEXT_KIND
  readonly scopeKey: string
}

export interface NotificationTestRequest {
  readonly requestId?: string
}

export interface NotificationTestReply {
  readonly kind: typeof NOTIFICATION_TEST_KIND
  readonly requestId?: string
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const SCOPE_KEY_PATTERN = /^[0-9a-f]{16,64}$/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Validate browser -> host payload for the `context` endpoint.
 * Rejects any unexpected field so callers cannot smuggle arbitrary data.
 */
export function parseContextRequest(payload: unknown): { ok: true } | { ok: false; reason: string } {
  if (payload === undefined || payload === null) return { ok: true }
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be an empty object' }
  if (Object.keys(payload).length > 0) {
    return { ok: false, reason: 'context request does not accept arguments' }
  }
  return { ok: true }
}

/**
 * Validate browser -> host payload for the `test` endpoint.
 * Accepts either no fields or a single safe `requestId`; rejects custom body,
 * target device, arbitrary URLs, session IDs, or credentials.
 */
export function parseTestRequest(
  payload: unknown,
): { ok: true; value: NotificationTestRequest } | { ok: false; reason: string } {
  if (payload === undefined || payload === null) return { ok: true, value: {} }
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }

  const keys = Object.keys(payload)
  for (const key of keys) {
    if (key !== 'requestId') {
      return { ok: false, reason: `unexpected field: ${key}` }
    }
  }

  const rawId = payload.requestId
  if (rawId === undefined) return { ok: true, value: {} }
  if (typeof rawId !== 'string' || !REQUEST_ID_PATTERN.test(rawId)) {
    return { ok: false, reason: 'invalid requestId format' }
  }

  return { ok: true, value: { requestId: rawId } }
}

/** Validate host -> browser reply for the `context` endpoint. */
export function parseContextReply(value: unknown): NotificationContextReply | undefined {
  if (!isPlainRecord(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length !== 2) return undefined
  if (value.kind !== NOTIFICATION_CONTEXT_KIND) return undefined
  if (typeof value.scopeKey !== 'string' || !SCOPE_KEY_PATTERN.test(value.scopeKey)) return undefined
  return { kind: NOTIFICATION_CONTEXT_KIND, scopeKey: value.scopeKey }
}

/** Validate host -> browser reply for the `test` endpoint. */
export function parseTestReply(
  value: unknown,
  expectedRequestId?: string,
): NotificationTestReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (value.kind !== NOTIFICATION_TEST_KIND) return undefined

  for (const key of Object.keys(value)) {
    if (key !== 'kind' && key !== 'requestId') return undefined
  }

  if (expectedRequestId !== undefined) {
    if (value.requestId !== expectedRequestId) return undefined
    return { kind: NOTIFICATION_TEST_KIND, requestId: expectedRequestId }
  }

  if (value.requestId !== undefined) return undefined
  return { kind: NOTIFICATION_TEST_KIND }
}
