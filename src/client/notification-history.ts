/**
 * Bounded per-device local notification history isolated by (origin, scopeKey).
 *
 * Security & privacy invariant:
 * Only allowlisted metadata fields are accepted or persisted. Answer previews,
 * notification body text, raw errors, stack traces, and credentials are never
 * stored. When `hideContent` is true, `sessionTitle` and `workspaceName` are
 * also stripped before persistence.
 */

import { isNotificationEventKind, type NotificationEventKind } from '../notification-event.ts'
import type { StorageLike } from './device-preference.ts'
import { computeCoordinationScopeHash } from './tab-coordination.ts'

export const MAX_NOTIFICATION_HISTORY = 50

export type NotificationHistoryOutcome =
  | 'system-requested'
  | 'clicked'
  | 'suppressed'
  | 'expired'
  | 'failed'

export interface NotificationHistoryEntry {
  readonly id: string
  readonly time: number
  readonly kind: NotificationEventKind | 'test'
  readonly sessionId?: string
  readonly sessionTitle?: string
  readonly workspaceName?: string
  readonly outcome: NotificationHistoryOutcome
}

export type NotificationHistoryAppendInput = Omit<NotificationHistoryEntry, 'id'> & {
  readonly id?: string
  readonly hideContent?: boolean
}

interface StoredNotificationHistoryEnvelope {
  readonly version: 1
  readonly entries: readonly NotificationHistoryEntry[]
}

interface GlobalLocalStorageHost {
  readonly window?: { readonly localStorage?: StorageLike }
  readonly localStorage?: StorageLike
}

const HISTORY_STORAGE_PREFIX = 'dsh-notification.history.v1.'
const MAX_ID_LENGTH = 256
const MAX_TEXT_LENGTH = 200

const OUTCOME_SET: ReadonlySet<string> = new Set<NotificationHistoryOutcome>([
  'system-requested',
  'clicked',
  'suppressed',
  'expired',
  'failed',
])

let fallbackIdCounter = 0

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isHistoryKind(value: unknown): value is NotificationEventKind | 'test' {
  return value === 'test' || isNotificationEventKind(value)
}

function isHistoryOutcome(value: unknown): value is NotificationHistoryOutcome {
  return typeof value === 'string' && OUTCOME_SET.has(value)
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function normalizeOptionalString(
  value: unknown,
  maxLength: number,
): { readonly ok: true; readonly value?: string } | { readonly ok: false } {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string') return { ok: false }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { ok: true, value: undefined }
  return { ok: true, value: trimmed.slice(0, maxLength) }
}

function generateHistoryId(): string {
  fallbackIdCounter = (fallbackIdCounter + 1) % 1_000_000
  const randomUuid = globalThis.crypto?.randomUUID
  if (typeof randomUuid === 'function') {
    return `hist-${randomUuid.call(globalThis.crypto)}`
  }
  return `hist-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage === null) return null
  if (storage !== undefined) return storage
  try {
    const host = globalThis as unknown as GlobalLocalStorageHost
    return host.window?.localStorage ?? host.localStorage ?? null
  } catch {
    return null
  }
}

function sanitizeHistoryEntry(
  raw: unknown,
  options?: { readonly hideContent?: boolean; readonly allowGeneratedId?: boolean },
): NotificationHistoryEntry | undefined {
  if (!isPlainRecord(raw)) return undefined

  let id: string
  if (raw.id === undefined) {
    if (!options?.allowGeneratedId) return undefined
    id = generateHistoryId()
  } else if (typeof raw.id === 'string') {
    const trimmed = raw.id.trim()
    if (trimmed.length === 0) {
      if (!options?.allowGeneratedId) return undefined
      id = generateHistoryId()
    } else if (trimmed.length > MAX_ID_LENGTH) {
      return undefined
    } else {
      id = trimmed
    }
  } else {
    return undefined
  }

  if (!isFiniteNonNegativeNumber(raw.time)) return undefined
  if (!isHistoryKind(raw.kind)) return undefined
  if (!isHistoryOutcome(raw.outcome)) return undefined

  const sessionId = normalizeOptionalString(raw.sessionId, MAX_ID_LENGTH)
  if (!sessionId.ok) return undefined

  const hideContent = options?.hideContent === true
  const sessionTitle = hideContent
    ? { ok: true as const, value: undefined }
    : normalizeOptionalString(raw.sessionTitle, MAX_TEXT_LENGTH)
  if (!sessionTitle.ok) return undefined

  const workspaceName = hideContent
    ? { ok: true as const, value: undefined }
    : normalizeOptionalString(raw.workspaceName, MAX_TEXT_LENGTH)
  if (!workspaceName.ok) return undefined

  return {
    id,
    time: raw.time,
    kind: raw.kind,
    ...(sessionId.value !== undefined ? { sessionId: sessionId.value } : {}),
    ...(sessionTitle.value !== undefined ? { sessionTitle: sessionTitle.value } : {}),
    ...(workspaceName.value !== undefined ? { workspaceName: workspaceName.value } : {}),
    outcome: raw.outcome,
  }
}

export function buildNotificationHistoryStorageKey(origin: string, scopeKey: string): string {
  return `${HISTORY_STORAGE_PREFIX}${computeCoordinationScopeHash(origin, scopeKey)}`
}

export function readNotificationHistory(
  origin: string,
  scopeKey: string,
  storage?: StorageLike | null,
): NotificationHistoryEntry[] {
  const resolved = resolveStorage(storage)
  if (!resolved) return []

  let rawText: string | null
  try {
    rawText = resolved.getItem(buildNotificationHistoryStorageKey(origin, scopeKey))
  } catch {
    return []
  }

  if (rawText === null) return []

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return []
  }

  let rawEntries: unknown[]
  if (Array.isArray(parsed)) {
    rawEntries = parsed
  } else if (isPlainRecord(parsed) && parsed.version === 1 && Array.isArray(parsed.entries)) {
    rawEntries = parsed.entries
  } else {
    return []
  }

  const sanitized: NotificationHistoryEntry[] = []
  for (const item of rawEntries) {
    const clean = sanitizeHistoryEntry(item)
    if (clean) {
      sanitized.push(clean)
    }
  }

  // Stable descending order by time so newest entries appear first while
  // preserving insertion order for equal timestamps.
  sanitized.sort((a, b) => b.time - a.time)

  const seen = new Set<string>()
  const deduped: NotificationHistoryEntry[] = []
  for (const entry of sanitized) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    deduped.push(entry)
    if (deduped.length >= MAX_NOTIFICATION_HISTORY) break
  }

  return deduped
}

export function appendNotificationHistory(
  origin: string,
  scopeKey: string,
  entry: NotificationHistoryAppendInput,
  storage?: StorageLike | null,
): NotificationHistoryEntry[] {
  const resolved = resolveStorage(storage)
  const existing = readNotificationHistory(origin, scopeKey, resolved)

  const clean = sanitizeHistoryEntry(entry, {
    hideContent: entry.hideContent === true,
    allowGeneratedId: true,
  })
  if (!clean) {
    return existing
  }

  const next = [clean, ...existing.filter((item) => item.id !== clean.id)].slice(0, MAX_NOTIFICATION_HISTORY)

  if (resolved) {
    const payload: StoredNotificationHistoryEnvelope = {
      version: 1,
      entries: next,
    }
    try {
      resolved.setItem(buildNotificationHistoryStorageKey(origin, scopeKey), JSON.stringify(payload))
    } catch {
      // Swallow storage quota/security errors without interrupting notifications.
    }
  }

  return next
}

export function clearNotificationHistory(
  origin: string,
  scopeKey: string,
  storage?: StorageLike | null,
): void {
  const resolved = resolveStorage(storage)
  if (!resolved) return
  try {
    resolved.removeItem(buildNotificationHistoryStorageKey(origin, scopeKey))
  } catch {
    // Best-effort cleanup; never throw on storage restrictions.
  }
}
