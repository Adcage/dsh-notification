/**
 * Per-device browser preference storage and Notification permission helpers.
 *
 * Preferences are intentionally stored locally (never in host-shared settings)
 * and isolated by page origin + server-derived non-secret scopeKey so devices
 * and signed-in identities never overwrite or inherit each other's state.
 */

export type NotificationPermissionState = 'unsupported' | 'default' | 'granted' | 'denied'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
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

export interface ReadPreferenceResult {
  readonly enabled: boolean
  readonly valid: boolean
}

export type WritePreferenceResult = { readonly ok: true } | { readonly ok: false; readonly error: unknown }

export type EnableDeviceResult =
  | { readonly ok: true; readonly permission: 'granted' }
  | { readonly ok: false; readonly reason: 'unsupported'; readonly permission: 'unsupported' }
  | { readonly ok: false; readonly reason: 'permission-denied'; readonly permission: 'denied' }
  | { readonly ok: false; readonly reason: 'permission-dismissed'; readonly permission: 'default' }
  | { readonly ok: false; readonly reason: 'save-failed'; readonly permission: 'granted'; readonly error: unknown }

const STORAGE_PREFIX = 'dsh-notification.pref.v1.'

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

export function readDevicePreference(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
): ReadPreferenceResult {
  if (!storage || !scopeKey) return { enabled: false, valid: false }
  try {
    const raw = storage.getItem(preferenceStorageKey(origin, scopeKey))
    if (raw === null) return { enabled: false, valid: true }
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as Record<string, unknown>).version === 1 &&
      typeof (parsed as Record<string, unknown>).enabled === 'boolean'
    ) {
      return { enabled: (parsed as StoredDevicePreference).enabled, valid: true }
    }
    return { enabled: false, valid: false }
  } catch {
    return { enabled: false, valid: false }
  }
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
  const record: StoredDevicePreference = { version: 1, enabled }
  try {
    storage.setItem(preferenceStorageKey(origin, scopeKey), JSON.stringify(record))
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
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
