/**
 * Browser Web Push capability detection, PushManager subscription lifecycle,
 * non-sensitive device labeling, and per-(origin, scopeKey) opaque deviceId storage.
 */

import {
  isEligibleServiceWorkerOrigin,
  type BrowserLocationLike,
} from './browser-notification.ts'
import type { StorageLike } from './device-preference.ts'

export type PushSupportStatus =
  | 'supported'
  | 'unsupported-sw'
  | 'unsupported-push'
  | 'insecure-origin'

export interface BrowserPushSubscriptionData {
  readonly endpoint: string
  readonly keys: {
    readonly p256dh: string
    readonly auth: string
  }
}

export interface PushSubscriptionJSONLike {
  readonly endpoint?: string
  readonly keys?: {
    readonly p256dh?: string
    readonly auth?: string
  }
}

export interface PushSubscriptionLike {
  readonly endpoint?: string
  toJSON?: () => PushSubscriptionJSONLike
  getKey?: (name: 'p256dh' | 'auth') => ArrayBuffer | ArrayBufferView | null
  unsubscribe?: () => Promise<boolean>
}

export interface PushManagerLike {
  getSubscription?: () => Promise<PushSubscriptionLike | null>
  subscribe?: (options: {
    readonly userVisibleOnly: boolean
    readonly applicationServerKey: Uint8Array<ArrayBuffer>
  }) => Promise<PushSubscriptionLike>
}

export interface PushServiceWorkerRegistrationLike {
  readonly pushManager?: PushManagerLike | null
}

export interface WebPushEnv {
  readonly location?: BrowserLocationLike
  readonly window?: {
    readonly location?: BrowserLocationLike
    readonly PushManager?: unknown
  }
  readonly navigator?: {
    readonly serviceWorker?: unknown
    readonly userAgent?: string
  }
  readonly PushManager?: unknown
}

export type SubscribeBrowserPushResult =
  | { readonly ok: true; readonly subscription: BrowserPushSubscriptionData }
  | { readonly ok: false; readonly reason: string }

export type UnsubscribeBrowserPushResult =
  | { readonly ok: true; readonly unsubscribed: boolean }
  | { readonly ok: false; readonly reason: string }

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64URL_CHAR_TO_VAL: Readonly<Record<string, number>> = Object.fromEntries(
  Array.from(BASE64URL_ALPHABET).map((ch, idx) => [ch, idx]),
)
const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/
const BASE64_OR_URL_RE = /^[A-Za-z0-9+/_-]+={0,2}$/
const DEVICE_ID_STORAGE_PREFIX = 'dsh-notification.device-id.v1.'
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,128}$/

/**
 * Decode a base64url string (unpadded or validly padded) into a `Uint8Array`
 * backed by a plain `ArrayBuffer`. Throws on empty or malformed input.
 */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  if (typeof base64Url !== 'string' || base64Url.length === 0) {
    throw new Error('Invalid base64url input: must be a non-empty string')
  }
  if (!STRICT_BASE64URL_RE.test(base64Url)) {
    throw new Error('Invalid base64url input: contains illegal characters')
  }
  const hasPadding = base64Url.includes('=')
  if (hasPadding && base64Url.length % 4 !== 0) {
    throw new Error('Invalid base64url input: invalid padding length')
  }

  const unpadded = hasPadding ? base64Url.replace(/=+$/, '') : base64Url
  const remainder = unpadded.length % 4
  if (unpadded.length === 0 || remainder === 1) {
    throw new Error('Invalid base64url input: invalid length')
  }

  const fullQuads = Math.floor(unpadded.length / 4)
  const extraBytes = remainder === 0 ? 0 : remainder === 2 ? 1 : 2
  const byteLength = fullQuads * 3 + extraBytes
  const output = new Uint8Array(new ArrayBuffer(byteLength))

  let outIdx = 0
  let inIdx = 0
  for (let i = 0; i < fullQuads; i += 1) {
    const c0 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const c1 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const c2 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const c3 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3
    output[outIdx++] = (triple >>> 16) & 0xff
    output[outIdx++] = (triple >>> 8) & 0xff
    output[outIdx++] = triple & 0xff
  }

  if (remainder === 2) {
    const c0 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const c1 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    output[outIdx++] = ((c0 << 2) | (c1 >>> 4)) & 0xff
  } else if (remainder === 3) {
    const c0 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const c1 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    const c2 = BASE64URL_CHAR_TO_VAL[unpadded.charAt(inIdx++)]!
    output[outIdx++] = ((c0 << 2) | (c1 >>> 4)) & 0xff
    output[outIdx++] = (((c1 & 0x0f) << 4) | (c2 >>> 2)) & 0xff
  }

  return output
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let result = ''
  let i = 0
  const len = bytes.length
  while (i + 2 < len) {
    const triple = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    result +=
      BASE64URL_ALPHABET.charAt((triple >>> 18) & 0x3f) +
      BASE64URL_ALPHABET.charAt((triple >>> 12) & 0x3f) +
      BASE64URL_ALPHABET.charAt((triple >>> 6) & 0x3f) +
      BASE64URL_ALPHABET.charAt(triple & 0x3f)
    i += 3
  }
  const remaining = len - i
  if (remaining === 1) {
    const b0 = bytes[i]!
    result +=
      BASE64URL_ALPHABET.charAt((b0 >>> 2) & 0x3f) +
      BASE64URL_ALPHABET.charAt((b0 << 4) & 0x3f)
  } else if (remaining === 2) {
    const b0 = bytes[i]!
    const b1 = bytes[i + 1]!
    result +=
      BASE64URL_ALPHABET.charAt((b0 >>> 2) & 0x3f) +
      BASE64URL_ALPHABET.charAt(((b0 << 4) | (b1 >>> 4)) & 0x3f) +
      BASE64URL_ALPHABET.charAt((b1 << 2) & 0x3f)
  }
  return result
}

function resolveOrigin(env: WebPushEnv): string | undefined {
  const loc = env.location ?? env.window?.location
  if (!loc) return undefined
  if (typeof loc.origin === 'string' && loc.origin.length > 0 && loc.origin !== 'null') {
    return loc.origin
  }
  if (typeof loc.href === 'string' && loc.href.length > 0) {
    try {
      const parsed = new URL(loc.href)
      if (parsed.origin !== 'null') return parsed.origin
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * Determine whether the current browser environment supports Web Push:
 * checks origin eligibility (`https:` or loopback), `navigator.serviceWorker`,
 * and `PushManager`.
 */
export function getWebPushSupportStatus(env?: WebPushEnv): PushSupportStatus {
  const resolvedEnv = env ?? (globalThis as unknown as WebPushEnv)
  const origin = resolveOrigin(resolvedEnv)
  if (!isEligibleServiceWorkerOrigin(origin)) {
    return 'insecure-origin'
  }
  if (!resolvedEnv.navigator || !resolvedEnv.navigator.serviceWorker) {
    return 'unsupported-sw'
  }
  const pushManagerCtor = resolvedEnv.PushManager ?? resolvedEnv.window?.PushManager
  if (!pushManagerCtor) {
    return 'unsupported-push'
  }
  return 'supported'
}

function normalizeBase64UrlKey(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  if (!BASE64_OR_URL_RE.test(raw)) return null
  const normalized = raw.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  if (normalized.length === 0) return null
  return normalized
}

function extractKeyViaGetKey(sub: PushSubscriptionLike, name: 'p256dh' | 'auth'): string | null {
  if (typeof sub.getKey !== 'function') return null
  try {
    const keyBuf = sub.getKey(name)
    if (!keyBuf) return null
    const bytes =
      keyBuf instanceof ArrayBuffer
        ? new Uint8Array(keyBuf)
        : new Uint8Array(keyBuf.buffer, keyBuf.byteOffset, keyBuf.byteLength)
    if (bytes.length === 0) return null
    return uint8ArrayToBase64Url(bytes)
  } catch {
    return null
  }
}

function extractSubscriptionData(
  sub: PushSubscriptionLike | null | undefined,
): BrowserPushSubscriptionData | null {
  if (!sub || typeof sub !== 'object') return null

  let json: PushSubscriptionJSONLike | undefined
  if (typeof sub.toJSON === 'function') {
    try {
      json = sub.toJSON()
    } catch {
      json = undefined
    }
  }

  const endpointCandidate =
    typeof sub.endpoint === 'string' && sub.endpoint.trim().length > 0
      ? sub.endpoint.trim()
      : typeof json?.endpoint === 'string' && json.endpoint.trim().length > 0
        ? json.endpoint.trim()
        : null

  if (!endpointCandidate) return null
  try {
    const parsedUrl = new URL(endpointCandidate)
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return null
    }
  } catch {
    return null
  }

  const p256dh =
    normalizeBase64UrlKey(json?.keys?.p256dh) ?? extractKeyViaGetKey(sub, 'p256dh')
  const auth = normalizeBase64UrlKey(json?.keys?.auth) ?? extractKeyViaGetKey(sub, 'auth')

  if (!p256dh || !auth) return null

  return {
    endpoint: endpointCandidate,
    keys: {
      p256dh,
      auth,
    },
  }
}

/**
 * Read the current browser push subscription from a Service Worker registration.
 * Returns `null` when unavailable, absent, or incomplete.
 */
export async function getBrowserPushSubscription(
  registration: PushServiceWorkerRegistrationLike | null | undefined,
): Promise<BrowserPushSubscriptionData | null> {
  const pushManager = registration?.pushManager
  if (!pushManager || typeof pushManager.getSubscription !== 'function') {
    return null
  }
  try {
    const sub = await pushManager.getSubscription()
    return extractSubscriptionData(sub)
  } catch {
    return null
  }
}

function classifySubscribeError(error: unknown): string {
  const name =
    error && typeof error === 'object' && 'name' in error && typeof error.name === 'string'
      ? error.name
      : ''
  if (name === 'NotAllowedError') return 'permission-denied'
  if (name === 'InvalidStateError') return 'invalid-state'
  if (name === 'AbortError') return 'subscribe-aborted'
  return 'subscribe-failed'
}

/**
 * Subscribe this browser to Web Push using the given base64url VAPID public key.
 * Reuses an existing valid subscription when present and never leaks subscription
 * endpoints or key material in failure reasons.
 */
export async function subscribeBrowserPush(
  registration: PushServiceWorkerRegistrationLike | null | undefined,
  vapidPublicKey: string,
): Promise<SubscribeBrowserPushResult> {
  const pushManager = registration?.pushManager
  if (!pushManager) {
    return { ok: false, reason: 'push-manager-unavailable' }
  }

  let applicationServerKey: Uint8Array<ArrayBuffer>
  try {
    applicationServerKey = urlBase64ToUint8Array(vapidPublicKey)
  } catch {
    return { ok: false, reason: 'invalid-vapid-key' }
  }

  const existing = await getBrowserPushSubscription(registration)
  if (existing) {
    return { ok: true, subscription: existing }
  }

  if (typeof pushManager.subscribe !== 'function') {
    return { ok: false, reason: 'push-manager-unavailable' }
  }

  try {
    const created = await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    })
    const extracted = extractSubscriptionData(created)
    if (!extracted) {
      return { ok: false, reason: 'invalid-subscription' }
    }
    return { ok: true, subscription: extracted }
  } catch (error) {
    return { ok: false, reason: classifySubscribeError(error) }
  }
}

/**
 * Unsubscribe the current browser push subscription from a Service Worker registration.
 * Never leaks subscription endpoints or key material in failure reasons.
 */
export async function unsubscribeBrowserPush(
  registration: PushServiceWorkerRegistrationLike | null | undefined,
): Promise<UnsubscribeBrowserPushResult> {
  const pushManager = registration?.pushManager
  if (!pushManager || typeof pushManager.getSubscription !== 'function') {
    return { ok: false, reason: 'push-manager-unavailable' }
  }

  let existing: PushSubscriptionLike | null
  try {
    existing = await pushManager.getSubscription()
  } catch {
    return { ok: false, reason: 'unsubscribe-failed' }
  }

  if (!existing) {
    return { ok: true, unsubscribed: false }
  }

  if (typeof existing.unsubscribe !== 'function') {
    return { ok: false, reason: 'unsubscribe-unavailable' }
  }

  try {
    const removed = await existing.unsubscribe()
    return { ok: true, unsubscribed: Boolean(removed) }
  } catch {
    return { ok: false, reason: 'unsubscribe-failed' }
  }
}

/**
 * Produce a clean, human-readable, non-sensitive device label such as
 * `'Chrome · Windows'`, `'Edge · Windows'`, `'Chrome · Android'`, `'Safari · macOS'`,
 * or `'此浏览器'`. Never returns raw User-Agent strings.
 */
export function buildPushDeviceLabel(userAgent?: string): string {
  const raw =
    typeof userAgent === 'string'
      ? userAgent
      : typeof (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ===
          'string'
        ? (globalThis as { navigator?: { userAgent?: string } }).navigator!.userAgent!
        : ''

  if (!raw.trim()) return '此浏览器'

  let browser: string | null = null
  if (/Edg(?:A|iOS)?\//i.test(raw)) {
    browser = 'Edge'
  } else if (/(?:Firefox|FxiOS)\//i.test(raw)) {
    browser = 'Firefox'
  } else if (/(?:OPR|Opera)\//i.test(raw)) {
    browser = 'Opera'
  } else if (/SamsungBrowser\//i.test(raw)) {
    browser = 'Samsung Internet'
  } else if (/(?:Chrome|CriOS)\//i.test(raw)) {
    browser = 'Chrome'
  } else if (/Safari\//i.test(raw)) {
    browser = 'Safari'
  }

  let os: string | null = null
  if (/Android/i.test(raw)) {
    os = 'Android'
  } else if (/iPhone|iPad|iPod/i.test(raw)) {
    os = 'iOS'
  } else if (/Windows/i.test(raw)) {
    os = 'Windows'
  } else if (/Macintosh|Mac OS X/i.test(raw)) {
    os = 'macOS'
  } else if (/CrOS/i.test(raw)) {
    os = 'ChromeOS'
  } else if (/Linux/i.test(raw)) {
    os = 'Linux'
  }

  if (browser && os) return `${browser} · ${os}`
  if (browser) return browser
  return '此浏览器'
}

/** Deterministic FNV-1a 64-bit-like hex digest for (origin, scopeKey) isolation. */
function hashScope(origin: string, scopeKey: string): string {
  const input = `${origin}\0${scopeKey}`
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c ^ (i & 0xff)
    h2 = Math.imul(h2, 0x01000193)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

function generateOpaqueDeviceId(): string {
  const cryptoObj = (
    globalThis as {
      crypto?: {
        randomUUID?: () => string
        getRandomValues?: (array: Uint8Array) => Uint8Array
      }
    }
  ).crypto

  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }

  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  }

  const partA = Math.random().toString(16).slice(2).padEnd(12, '0')
  const partB = Math.random().toString(16).slice(2).padEnd(12, '0')
  return `${Date.now().toString(16)}-${partA}-${partB}`
}

/**
 * Retrieve or generate a stable random opaque `deviceId` scoped to `(origin, scopeKey)`
 * under `'dsh-notification.device-id.v1.' + scopeHash`. Returns a volatile UUID when
 * storage is unavailable or throws.
 */
export function getOrCreateDeviceId(
  storage: StorageLike | null | undefined,
  origin: string,
  scopeKey: string,
): string {
  const key = `${DEVICE_ID_STORAGE_PREFIX}${hashScope(origin, scopeKey)}`

  if (storage && typeof storage.getItem === 'function') {
    try {
      const existing = storage.getItem(key)
      if (typeof existing === 'string' && DEVICE_ID_RE.test(existing)) {
        return existing
      }
    } catch {
      return generateOpaqueDeviceId()
    }
  }

  const created = generateOpaqueDeviceId()

  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(key, created)
    } catch {
      // Return the volatile ID when storage persistence is unavailable.
    }
  }

  return created
}
