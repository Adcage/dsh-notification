/**
 * Per-device browser preference storage and Notification permission helpers.
 *
 * Preferences are intentionally stored locally (never in host-shared settings)
 * and isolated by page origin + server-derived non-secret scopeKey so devices
 * and signed-in identities never overwrite or inherit each other's state.
 */

import { isNotificationEventKind, type NotificationEventKind } from '../notification-event.ts'
import {
  CONSERVATIVE_PRIVACY_OVERRIDES,
  clampPreviewLength,
  isClickBehavior,
  isEventNotifyMode,
  isNotifyWhen,
  parseTimeMinutes,
  type CrossDeviceCompensationConfig,
  type DevicePreferenceOverrides,
  type EventNotifyMode,
  type QuietHoursRule,
  type ScopeNotificationOverride,
} from '../notification-policy.ts'

export type NotificationPermissionState = 'unsupported' | 'default' | 'granted' | 'denied'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface StorageEventLike {
  readonly key: string | null
  readonly newValue?: string | null
  readonly storageArea?: StorageLike | null
}

export interface StorageEventTargetLike {
  addEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void
  removeEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void
}

export interface SubscribeDevicePreferenceOptions {
  readonly target?: StorageEventTargetLike | null
  readonly storage?: StorageLike | null
}

export interface NotificationApiLike {
  readonly permission: 'default' | 'granted' | 'denied'
  requestPermission?: () => Promise<'default' | 'granted' | 'denied'> | 'default' | 'granted' | 'denied'
}

export interface NotificationEnvLike {
  readonly Notification?: NotificationApiLike
}

export interface StoredDevicePreference {
  readonly version: 1
  readonly enabled: boolean
}

export interface StoredDevicePreferenceV2 {
  readonly version: 2
  readonly enabled: boolean
  readonly overrides?: DevicePreferenceOverrides
}

export interface DevicePreferenceRecordInput {
  readonly version?: 2
  readonly enabled: boolean
  readonly overrides?: DevicePreferenceOverrides
}

export interface ReadPreferenceResult {
  readonly enabled: boolean
  readonly explicit: boolean
  readonly valid: boolean
}

export interface ReadDevicePreferenceV2Result {
  readonly enabled: boolean
  readonly explicit: boolean
  readonly overrides: DevicePreferenceOverrides
  readonly valid: boolean
  readonly corrupted: boolean
  readonly migrated?: boolean
  readonly sourceVersion?: 1 | 2
}

export type MigrateDevicePreferenceResult =
  | {
      readonly ok: true
      readonly migrated: boolean
      readonly sourceVersion: 1 | 2
      readonly record: StoredDevicePreferenceV2
    }
  | {
      readonly ok: false
      readonly corrupted: true
      readonly reason: string
      readonly fallback: {
        readonly enabled: false
        readonly overrides: DevicePreferenceOverrides
      }
    }

export type WritePreferenceResult = { readonly ok: true } | { readonly ok: false; readonly error: unknown }

export type EnableDeviceResult =
  | { readonly ok: true; readonly permission: 'granted' }
  | { readonly ok: false; readonly reason: 'unsupported'; readonly permission: 'unsupported' }
  | { readonly ok: false; readonly reason: 'permission-denied'; readonly permission: 'denied' }
  | { readonly ok: false; readonly reason: 'permission-dismissed'; readonly permission: 'default' }
  | { readonly ok: false; readonly reason: 'save-failed'; readonly permission: 'granted'; readonly error: unknown }

const STORAGE_PREFIX = 'dsh-notification.pref.v1.'

const OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'when',
  'showWorkspaceName',
  'showPreview',
  'previewLength',
  'hideContent',
  'clickBehavior',
  'events',
  'quietHours',
  'minDurationSeconds',
  'minIntervalSeconds',
  'soundEnabled',
  'highlightUnreadSessions',
  'titleTemplate',
  'bodyTemplate',
  'workspaceOverrides',
  'sessionOverrides',
  'crossDeviceCompensation',
])

const SCOPE_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'when',
  'showWorkspaceName',
  'showPreview',
  'previewLength',
  'hideContent',
  'events',
  'quietHours',
  'minDurationSeconds',
  'minIntervalSeconds',
  'soundEnabled',
  'titleTemplate',
  'bodyTemplate',
  'mutedUntil',
])

function clampSeconds(value: number, min: number, max: number): number {
  const floored = Math.floor(value)
  if (floored < min) return min
  if (floored > max) return max
  return floored
}

function parseQuietHours(raw: unknown): QuietHoursRule | undefined {
  if (!isPlainRecord(raw)) return undefined
  for (const key of Object.keys(raw)) {
    if (key !== 'enabled' && key !== 'start' && key !== 'end' && key !== 'allowWaitEvents') {
      return undefined
    }
  }
  if (typeof raw.enabled !== 'boolean') return undefined
  if (typeof raw.start !== 'string' || parseTimeMinutes(raw.start) === undefined) return undefined
  if (typeof raw.end !== 'string' || parseTimeMinutes(raw.end) === undefined) return undefined
  if (typeof raw.allowWaitEvents !== 'boolean') return undefined
  return {
    enabled: raw.enabled,
    start: raw.start,
    end: raw.end,
    allowWaitEvents: raw.allowWaitEvents,
  }
}

function parseCrossDeviceConfig(raw: unknown): CrossDeviceCompensationConfig | undefined {
  if (!isPlainRecord(raw)) return undefined
  for (const key of Object.keys(raw)) {
    if (key !== 'enabled' && key !== 'delaySeconds') return undefined
  }
  if (typeof raw.enabled !== 'boolean') return undefined
  if (typeof raw.delaySeconds !== 'number' || !Number.isFinite(raw.delaySeconds)) return undefined
  return {
    enabled: raw.enabled,
    delaySeconds: clampSeconds(raw.delaySeconds, 5, 600),
  }
}

function parseScopeOverridesMap(
  raw: unknown,
): { readonly ok: true; readonly value?: Readonly<Record<string, ScopeNotificationOverride>> } | { readonly ok: false; readonly reason: string } {
  if (!isPlainRecord(raw)) return { ok: false, reason: 'scope overrides must be an object' }
  const out: Record<string, ScopeNotificationOverride> = {}
  let count = 0
  for (const [scopeId, entry] of Object.entries(raw)) {
    if (scopeId.trim().length === 0 || scopeId.length > 256) {
      return { ok: false, reason: 'invalid scope override key' }
    }
    if (!isPlainRecord(entry)) return { ok: false, reason: 'scope override entry must be an object' }
    for (const k of Object.keys(entry)) {
      if (!SCOPE_OVERRIDE_KEYS.has(k)) {
        return { ok: false, reason: `unexpected scope override field: ${k}` }
      }
    }
    const baseInput: Record<string, unknown> = { ...entry }
    delete baseInput.mutedUntil
    const parsedBase = parseDeviceOverrides(baseInput)
    if (!parsedBase.ok) return parsedBase
    let mutedUntil: number | undefined
    if (entry.mutedUntil !== undefined) {
      if (typeof entry.mutedUntil !== 'number' || !Number.isFinite(entry.mutedUntil) || entry.mutedUntil < 0) {
        return { ok: false, reason: 'invalid mutedUntil' }
      }
      mutedUntil = entry.mutedUntil
    }
    out[scopeId] = {
      ...(parsedBase.value ?? {}),
      ...(mutedUntil === undefined ? {} : { mutedUntil }),
    }
    count += 1
    if (count > 200) break
  }
  return { ok: true, value: count > 0 ? out : undefined }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function makeConservativeOverrides(): DevicePreferenceOverrides {
  return { ...CONSERVATIVE_PRIVACY_OVERRIDES }
}

function makeConservativeReadResult(corrupted: boolean): ReadDevicePreferenceV2Result {
  return {
    enabled: false,
    explicit: false,
    overrides: makeConservativeOverrides(),
    valid: false,
    corrupted,
  }
}

function parseDeviceOverrides(
  raw: unknown,
): { readonly ok: true; readonly value?: DevicePreferenceOverrides } | { readonly ok: false; readonly reason: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isPlainRecord(raw)) return { ok: false, reason: 'overrides must be a plain object' }

  for (const key of Object.keys(raw)) {
    if (!OVERRIDE_KEYS.has(key)) {
      return { ok: false, reason: `unexpected override field: ${key}` }
    }
  }

  const normalized: {
    when?: DevicePreferenceOverrides['when']
    showWorkspaceName?: boolean
    showPreview?: boolean
    previewLength?: number
    hideContent?: boolean
    clickBehavior?: DevicePreferenceOverrides['clickBehavior']
    events?: Partial<Record<NotificationEventKind, EventNotifyMode>>
    quietHours?: QuietHoursRule
    minDurationSeconds?: number
    minIntervalSeconds?: number
    soundEnabled?: boolean
    highlightUnreadSessions?: boolean
    titleTemplate?: string
    bodyTemplate?: string
    workspaceOverrides?: Readonly<Record<string, ScopeNotificationOverride>>
    sessionOverrides?: Readonly<Record<string, ScopeNotificationOverride>>
    crossDeviceCompensation?: CrossDeviceCompensationConfig
  } = {}

  if (raw.when !== undefined) {
    if (!isNotifyWhen(raw.when)) return { ok: false, reason: 'invalid overrides.when' }
    normalized.when = raw.when
  }
  if (raw.showWorkspaceName !== undefined) {
    if (typeof raw.showWorkspaceName !== 'boolean') {
      return { ok: false, reason: 'invalid overrides.showWorkspaceName' }
    }
    normalized.showWorkspaceName = raw.showWorkspaceName
  }
  if (raw.showPreview !== undefined) {
    if (typeof raw.showPreview !== 'boolean') {
      return { ok: false, reason: 'invalid overrides.showPreview' }
    }
    normalized.showPreview = raw.showPreview
  }
  if (raw.previewLength !== undefined) {
    if (typeof raw.previewLength !== 'number' || !Number.isFinite(raw.previewLength)) {
      return { ok: false, reason: 'invalid overrides.previewLength' }
    }
    normalized.previewLength = clampPreviewLength(raw.previewLength)
  }
  if (raw.hideContent !== undefined) {
    if (typeof raw.hideContent !== 'boolean') {
      return { ok: false, reason: 'invalid overrides.hideContent' }
    }
    normalized.hideContent = raw.hideContent
  }
  if (raw.clickBehavior !== undefined) {
    if (!isClickBehavior(raw.clickBehavior)) {
      return { ok: false, reason: 'invalid overrides.clickBehavior' }
    }
    normalized.clickBehavior = raw.clickBehavior
  }
  if (raw.events !== undefined) {
    if (!isPlainRecord(raw.events)) return { ok: false, reason: 'invalid overrides.events' }
    const events: Partial<Record<NotificationEventKind, EventNotifyMode>> = {}
    let hasEvent = false
    for (const [key, value] of Object.entries(raw.events)) {
      if (!isNotificationEventKind(key)) {
        return { ok: false, reason: `unexpected override event kind: ${key}` }
      }
      if (value === undefined) continue
      if (!isEventNotifyMode(value)) {
        return { ok: false, reason: `invalid override event mode for ${key}` }
      }
      events[key] = value
      hasEvent = true
    }
    if (hasEvent) {
      normalized.events = events
    }
  }
  if (raw.quietHours !== undefined) {
    const qh = parseQuietHours(raw.quietHours)
    if (!qh) return { ok: false, reason: 'invalid overrides.quietHours' }
    normalized.quietHours = qh
  }
  if (raw.minDurationSeconds !== undefined) {
    if (typeof raw.minDurationSeconds !== 'number' || !Number.isFinite(raw.minDurationSeconds) || raw.minDurationSeconds < 0) {
      return { ok: false, reason: 'invalid overrides.minDurationSeconds' }
    }
    normalized.minDurationSeconds = clampSeconds(raw.minDurationSeconds, 0, 3600)
  }
  if (raw.minIntervalSeconds !== undefined) {
    if (typeof raw.minIntervalSeconds !== 'number' || !Number.isFinite(raw.minIntervalSeconds) || raw.minIntervalSeconds < 0) {
      return { ok: false, reason: 'invalid overrides.minIntervalSeconds' }
    }
    normalized.minIntervalSeconds = clampSeconds(raw.minIntervalSeconds, 0, 3600)
  }
  if (raw.soundEnabled !== undefined) {
    if (typeof raw.soundEnabled !== 'boolean') {
      return { ok: false, reason: 'invalid overrides.soundEnabled' }
    }
    normalized.soundEnabled = raw.soundEnabled
  }
  if (raw.highlightUnreadSessions !== undefined) {
    if (typeof raw.highlightUnreadSessions !== 'boolean') {
      return { ok: false, reason: 'invalid overrides.highlightUnreadSessions' }
    }
    normalized.highlightUnreadSessions = raw.highlightUnreadSessions
  }
  if (raw.titleTemplate !== undefined) {
    if (typeof raw.titleTemplate !== 'string' || raw.titleTemplate.length > 160) {
      return { ok: false, reason: 'invalid overrides.titleTemplate' }
    }
    normalized.titleTemplate = raw.titleTemplate
  }
  if (raw.bodyTemplate !== undefined) {
    if (typeof raw.bodyTemplate !== 'string' || raw.bodyTemplate.length > 300) {
      return { ok: false, reason: 'invalid overrides.bodyTemplate' }
    }
    normalized.bodyTemplate = raw.bodyTemplate
  }
  if (raw.workspaceOverrides !== undefined) {
    const wsRes = parseScopeOverridesMap(raw.workspaceOverrides)
    if (!wsRes.ok) return wsRes
    if (wsRes.value) normalized.workspaceOverrides = wsRes.value
  }
  if (raw.sessionOverrides !== undefined) {
    const sessRes = parseScopeOverridesMap(raw.sessionOverrides)
    if (!sessRes.ok) return sessRes
    if (sessRes.value) normalized.sessionOverrides = sessRes.value
  }
  if (raw.crossDeviceCompensation !== undefined) {
    const cd = parseCrossDeviceConfig(raw.crossDeviceCompensation)
    if (!cd) return { ok: false, reason: 'invalid overrides.crossDeviceCompensation' }
    normalized.crossDeviceCompensation = cd
  }

  return {
    ok: true,
    value: Object.keys(normalized).length > 0 ? normalized : undefined,
  }
}

/**
 * Pure, idempotent schema v1 -> v2 migration and validation.
 * Accepts either a raw JSON string or a parsed object.
 * Never mutates storage; returns conservative fallback on corruption or unknown versions.
 */
export function migrateDevicePreference(raw: unknown): MigrateDevicePreferenceResult {
  const fail = (reason: string): MigrateDevicePreferenceResult => ({
    ok: false,
    corrupted: true,
    reason,
    fallback: {
      enabled: false,
      overrides: makeConservativeOverrides(),
    },
  })

  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return fail('invalid JSON')
    }
  }

  if (!isPlainRecord(parsed)) {
    return fail('preference record must be a plain object')
  }

  if (parsed.version === 1) {
    for (const key of Object.keys(parsed)) {
      if (key !== 'version' && key !== 'enabled') {
        return fail(`unexpected v1 field: ${key}`)
      }
    }
    if (typeof parsed.enabled !== 'boolean') {
      return fail('v1 enabled must be a boolean')
    }
    return {
      ok: true,
      migrated: true,
      sourceVersion: 1,
      record: {
        version: 2,
        enabled: parsed.enabled,
      },
    }
  }

  if (parsed.version === 2) {
    for (const key of Object.keys(parsed)) {
      if (key !== 'version' && key !== 'enabled' && key !== 'overrides') {
        return fail(`unexpected v2 field: ${key}`)
      }
    }
    if (typeof parsed.enabled !== 'boolean') {
      return fail('v2 enabled must be a boolean')
    }
    const overridesResult = parseDeviceOverrides(parsed.overrides)
    if (!overridesResult.ok) {
      return fail(overridesResult.reason)
    }
    const record: StoredDevicePreferenceV2 =
      overridesResult.value !== undefined
        ? { version: 2, enabled: parsed.enabled, overrides: overridesResult.value }
        : { version: 2, enabled: parsed.enabled }
    return {
      ok: true,
      migrated: false,
      sourceVersion: 2,
      record,
    }
  }

  return fail('unsupported preference version')
}

/** Deterministic FNV-1a 64-bit-like hex digest for origin scoping (non-secret). */
function hashOrigin(origin: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < origin.length; i += 1) {
    const c = origin.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c ^ (i & 0xff)
    h2 = Math.imul(h2, 0x01000193)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export function preferenceStorageKey(origin: string, scopeKey: string): string {
  return `${STORAGE_PREFIX}${hashOrigin(origin)}.${scopeKey}`
}

export function getNotificationPermissionState(
  env: NotificationEnvLike = globalThis as unknown as NotificationEnvLike,
): NotificationPermissionState {
  const api = env.Notification
  if (!api) return 'unsupported'
  const perm = api.permission
  if (perm === 'granted' || perm === 'denied' || perm === 'default') return perm
  return 'unsupported'
}

export function canSendDeviceNotification(
  preferenceEnabled: boolean,
  permission: NotificationPermissionState,
): boolean {
  return preferenceEnabled && permission === 'granted'
}

function readRawPreferenceItem(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
): { readonly ok: true; readonly raw: string | null } | { readonly ok: false } {
  if (!storage || !scopeKey) return { ok: false }
  try {
    return { ok: true, raw: storage.getItem(preferenceStorageKey(origin, scopeKey)) }
  } catch {
    return { ok: false }
  }
}

function decodePreferenceRecordFromRaw(raw: string | null): ReadDevicePreferenceV2Result {
  if (raw === null) {
    return {
      enabled: true,
      explicit: false,
      overrides: {},
      valid: true,
      corrupted: false,
    }
  }
  const migrated = migrateDevicePreference(raw)
  if (!migrated.ok) {
    return makeConservativeReadResult(true)
  }
  return {
    enabled: migrated.record.enabled,
    explicit: true,
    overrides: migrated.record.overrides ?? {},
    valid: true,
    corrupted: false,
    migrated: migrated.migrated,
    sourceVersion: migrated.sourceVersion,
  }
}

/**
 * Read the full v2 device preference record (including per-device overrides).
 * Supports transparent, idempotent v1 -> v2 migration without mutating storage.
 * Corrupted JSON or unknown future versions return conservative privacy defaults
 * and NEVER overwrite or erase the original stored value.
 */
export function readDevicePreferenceRecord(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
): ReadDevicePreferenceV2Result {
  const fetched = readRawPreferenceItem(storage, origin, scopeKey)
  if (!fetched.ok) return makeConservativeReadResult(false)
  return decodePreferenceRecordFromRaw(fetched.raw)
}

export function writeDevicePreferenceRecord(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
  record: DevicePreferenceRecordInput,
): WritePreferenceResult {
  if (!storage || !scopeKey) {
    return { ok: false, error: new Error('device preference storage is unavailable') }
  }
  if (typeof record.enabled !== 'boolean') {
    return { ok: false, error: new Error('device preference enabled must be a boolean') }
  }
  const parsedOverrides = parseDeviceOverrides(record.overrides)
  if (!parsedOverrides.ok) {
    return { ok: false, error: new Error(parsedOverrides.reason) }
  }
  const payload: StoredDevicePreferenceV2 =
    parsedOverrides.value !== undefined
      ? { version: 2, enabled: record.enabled, overrides: parsedOverrides.value }
      : { version: 2, enabled: record.enabled }
  try {
    storage.setItem(preferenceStorageKey(origin, scopeKey), JSON.stringify(payload))
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

export function readDevicePreference(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
): ReadPreferenceResult {
  const fetched = readRawPreferenceItem(storage, origin, scopeKey)
  if (!fetched.ok) return { enabled: false, explicit: false, valid: false }
  if (fetched.raw === null) return { enabled: true, explicit: false, valid: true }
  const migrated = migrateDevicePreference(fetched.raw)
  if (!migrated.ok) return { enabled: false, explicit: false, valid: false }
  return { enabled: migrated.record.enabled, explicit: true, valid: true }
}

export function writeDevicePreference(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
  enabled: boolean,
): WritePreferenceResult {
  if (!storage || !scopeKey) {
    return { ok: false, error: new Error('device preference storage is unavailable') }
  }

  // Preserve existing v2 overrides if the current stored record is already schema v2.
  const fetched = readRawPreferenceItem(storage, origin, scopeKey)
  if (fetched.ok && fetched.raw !== null) {
    const existing = migrateDevicePreference(fetched.raw)
    if (existing.ok && existing.sourceVersion === 2) {
      return writeDevicePreferenceRecord(storage, origin, scopeKey, {
        version: 2,
        enabled,
        ...(existing.record.overrides !== undefined ? { overrides: existing.record.overrides } : {}),
      })
    }
  }

  const record: StoredDevicePreference = { version: 1, enabled }
  try {
    storage.setItem(preferenceStorageKey(origin, scopeKey), JSON.stringify(record))
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

interface GlobalStorageHost {
  readonly window?: StorageEventTargetLike & { readonly localStorage?: StorageLike }
  readonly addEventListener?: StorageEventTargetLike['addEventListener']
  readonly removeEventListener?: StorageEventTargetLike['removeEventListener']
  readonly localStorage?: StorageLike
}

function resolveDefaultStorageTarget(): {
  readonly target: StorageEventTargetLike | null
  readonly storage: StorageLike | null
} {
  const host = globalThis as unknown as GlobalStorageHost
  if (
    host.window &&
    typeof host.window.addEventListener === 'function' &&
    typeof host.window.removeEventListener === 'function'
  ) {
    return { target: host.window, storage: host.window.localStorage ?? host.localStorage ?? null }
  }
  if (typeof host.addEventListener === 'function' && typeof host.removeEventListener === 'function') {
    return {
      target: host as StorageEventTargetLike,
      storage: host.localStorage ?? null,
    }
  }
  return { target: null, storage: host.localStorage ?? null }
}

/**
 * Subscribe to cross-tab `storage` events for the exact `preferenceStorageKey(origin, scopeKey)`.
 * Returns an idempotent unsubscribe function.
 */
export function subscribeDevicePreferenceStorage(
  origin: string,
  scopeKey: string,
  onChange: (record: ReadDevicePreferenceV2Result) => void,
  options?: SubscribeDevicePreferenceOptions,
): () => void {
  if (!scopeKey) return () => {}

  const defaults = resolveDefaultStorageTarget()
  const target = options?.target !== undefined ? options.target : defaults.target
  const expectedStorage = options?.storage !== undefined ? options.storage : defaults.storage

  if (!target || typeof target.addEventListener !== 'function') {
    return () => {}
  }

  const expectedKey = preferenceStorageKey(origin, scopeKey)
  let disposed = false

  const listener = (event: StorageEventLike): void => {
    if (disposed) return
    if (event.key !== expectedKey) return
    if (
      event.storageArea !== undefined &&
      event.storageArea !== null &&
      expectedStorage !== null &&
      event.storageArea !== expectedStorage
    ) {
      return
    }
    if (event.newValue !== undefined) {
      onChange(decodePreferenceRecordFromRaw(event.newValue))
      return
    }
    const sourceStorage = event.storageArea ?? expectedStorage
    onChange(readDevicePreferenceRecord(sourceStorage, origin, scopeKey))
  }

  target.addEventListener('storage', listener)

  return () => {
    if (disposed) return
    disposed = true
    target.removeEventListener('storage', listener)
  }
}

/**
 * Enable notifications on this device. Must be called directly inside a user
 * gesture handler so `Notification.requestPermission()` is allowed by browsers.
 */
export async function requestDeviceNotificationEnable(options: {
  readonly storage: StorageLike | null | undefined
  readonly origin: string
  readonly scopeKey: string
  readonly env?: NotificationEnvLike
}): Promise<EnableDeviceResult> {
  const env = options.env ?? (globalThis as unknown as NotificationEnvLike)
  const current = getNotificationPermissionState(env)

  if (current === 'unsupported') {
    return { ok: false, reason: 'unsupported', permission: 'unsupported' }
  }
  if (current === 'denied') {
    return { ok: false, reason: 'permission-denied', permission: 'denied' }
  }

  let resolved: NotificationPermissionState = current
  if (current === 'default') {
    const requester = env.Notification?.requestPermission
    if (typeof requester !== 'function') {
      return { ok: false, reason: 'unsupported', permission: 'unsupported' }
    }
    try {
      const answer = await Promise.resolve(requester.call(env.Notification))
      resolved = answer === 'granted' || answer === 'denied' || answer === 'default' ? answer : 'denied'
    } catch {
      resolved = getNotificationPermissionState(env)
    }
  }

  if (resolved === 'denied') {
    return { ok: false, reason: 'permission-denied', permission: 'denied' }
  }
  if (resolved !== 'granted') {
    return { ok: false, reason: 'permission-dismissed', permission: 'default' }
  }

  const saved = writeDevicePreference(options.storage, options.origin, options.scopeKey, true)
  if (!saved.ok) {
    return { ok: false, reason: 'save-failed', permission: 'granted', error: saved.error }
  }

  return { ok: true, permission: 'granted' }
}
