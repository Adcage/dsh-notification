/**
 * Standards-compliant Web Push sender with zero external npm dependencies.
 *
 * Implements:
 * - RFC 8292: Voluntary Application Server Identification (VAPID) ES256 JWT
 * - RFC 8291 & RFC 8188: Message Encryption for Web Push (`aes128gcm`)
 *
 * Uses built-in `node:crypto` (ECDH prime256v1, HKDF-SHA256, AES-128-GCM,
 * ECDSA SHA-256 with IEEE P1363 encoding) and never exposes endpoints or
 * private keys in errors or result codes.
 */

import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'
import type { PushSubscriptionKeys } from './push-subscriptions.ts'
import type { VapidKeyPair } from './vapid-store.ts'

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high'

export type PushSendResult =
  | { readonly ok: true; readonly status: number }
  | {
      readonly ok: false
      readonly status?: number
      readonly gone: boolean
      readonly errorCode: string
    }

export interface CreateVapidAuthHeaderOptions {
  readonly expirationSeconds?: number
  readonly nowSeconds?: number
}

export interface SendWebPushOptions {
  readonly fetchImpl?: typeof fetch
  readonly ttlSeconds?: number
  readonly timeoutMs?: number
  readonly urgency?: PushUrgency
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const RECORD_SIZE = 4096
const AES_GCM_TAG_BYTES = 16
const DELIMITER_BYTES = 1
const MAX_SINGLE_RECORD_PLAINTEXT_BYTES = RECORD_SIZE - AES_GCM_TAG_BYTES - DELIMITER_BYTES

const DEFAULT_VAPID_EXPIRATION_SECONDS = 12 * 3600
const MAX_VAPID_EXPIRATION_SECONDS = 24 * 3600
const DEFAULT_TTL_SECONDS = 300
const DEFAULT_TIMEOUT_MS = 10_000

const WEBPUSH_INFO_PREFIX = Buffer.from('WebPush: info\0', 'utf8')
const CEK_INFO = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8')
const NONCE_INFO = Buffer.from('Content-Encoding: nonce\0', 'utf8')

function decodeBase64UrlFixed(
  value: unknown,
  expectedLength: number,
  label: string,
): Buffer {
  if (typeof value !== 'string' || !BASE64URL_RE.test(value)) {
    throw new Error(`Invalid ${label}`)
  }
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length !== expectedLength) {
    throw new Error(`Invalid ${label} length`)
  }
  return bytes
}

function parseVapidOrigin(endpoint: string): string {
  if (typeof endpoint !== 'string' || endpoint.trim().length === 0) {
    throw new Error('Invalid push endpoint')
  }
  let parsed: URL
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new Error('Invalid push endpoint')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Unsupported push endpoint protocol')
  }
  if (!parsed.origin || parsed.origin === 'null') {
    throw new Error('Invalid push endpoint origin')
  }
  return parsed.origin
}

/**
 * Encrypt a Web Push payload according to RFC 8291 / RFC 8188 (`aes128gcm`).
 *
 * Wire layout:
 * `salt (16) || rs=4096 (4 BE) || idlen=65 (1) || as_public (65) || ciphertext || tag (16)`
 */
export function encryptWebPushPayload(
  payload: Uint8Array | string,
  keys: PushSubscriptionKeys,
): Uint8Array {
  const plaintext =
    typeof payload === 'string'
      ? Buffer.from(payload, 'utf8')
      : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)

  if (plaintext.length > MAX_SINGLE_RECORD_PLAINTEXT_BYTES) {
    throw new Error('Web Push payload exceeds maximum single-record size')
  }

  const uaPublic = decodeBase64UrlFixed(keys?.p256dh, 65, 'p256dh')
  if (uaPublic[0] !== 0x04) {
    throw new Error('Invalid p256dh uncompressed point prefix')
  }
  const authSecret = decodeBase64UrlFixed(keys?.auth, 16, 'auth secret')

  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const asPublic = ecdh.getPublicKey()

  let ecdhSecret: Buffer
  try {
    ecdhSecret = ecdh.computeSecret(uaPublic)
  } catch {
    throw new Error('Invalid p256dh EC public key')
  }

  const salt = randomBytes(16)

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
  const keyInfo = Buffer.concat([WEBPUSH_INFO_PREFIX, uaPublic, asPublic])
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32))

  // RFC 8291 Section 3.4 & RFC 8188 Section 2.2-2.3
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, CEK_INFO, 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, NONCE_INFO, 12))

  // RFC 8188 Section 2: final record delimiter 0x02 with zero extra padding
  const paddedPlaintext = Buffer.concat([plaintext, Buffer.from([0x02])])
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const ciphertext = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()])
  const authTag = cipher.getAuthTag()

  const header = Buffer.alloc(16 + 4 + 1 + 65)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, 16)
  header.writeUInt8(asPublic.length, 20)
  asPublic.copy(header, 21)

  const totalLength = header.length + ciphertext.length + authTag.length
  const output = new Uint8Array(totalLength)
  output.set(header, 0)
  output.set(ciphertext, header.length)
  output.set(authTag, header.length + ciphertext.length)
  return output
}

/**
 * Create an RFC 8292 VAPID Authorization header (`vapid t=<jwt>, k=<publicKey>`).
 */
export function createVapidAuthHeader(
  endpoint: string,
  vapid: VapidKeyPair,
  options?: CreateVapidAuthHeaderOptions,
): string {
  const audience = parseVapidOrigin(endpoint)

  const pubBytes = decodeBase64UrlFixed(vapid?.publicKey, 65, 'VAPID public key')
  if (pubBytes[0] !== 0x04) {
    throw new Error('Invalid VAPID public key format')
  }
  const privBytes = decodeBase64UrlFixed(vapid?.privateKey, 32, 'VAPID private key')

  if (
    typeof vapid.subject !== 'string' ||
    (!vapid.subject.startsWith('mailto:') && !vapid.subject.startsWith('https://'))
  ) {
    throw new Error('Invalid VAPID subject')
  }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000)
  const expirationSeconds = options?.expirationSeconds ?? DEFAULT_VAPID_EXPIRATION_SECONDS
  if (
    !Number.isSafeInteger(nowSeconds) ||
    !Number.isSafeInteger(expirationSeconds) ||
    expirationSeconds <= 0 ||
    expirationSeconds > MAX_VAPID_EXPIRATION_SECONDS
  ) {
    throw new Error('Invalid VAPID token timing parameters')
  }

  const headerB64 = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8').toString(
    'base64url',
  )
  const payloadB64 = Buffer.from(
    JSON.stringify({
      aud: audience,
      exp: nowSeconds + expirationSeconds,
      sub: vapid.subject,
    }),
    'utf8',
  ).toString('base64url')

  const signingInput = `${headerB64}.${payloadB64}`

  let signature: Buffer
  try {
    const privateKey = createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubBytes.subarray(1, 33).toString('base64url'),
        y: pubBytes.subarray(33, 65).toString('base64url'),
        d: privBytes.toString('base64url'),
      },
      format: 'jwk',
    })
    signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    })
  } catch {
    throw new Error('Failed to sign VAPID JWT')
  }

  const jwt = `${signingInput}.${signature.toString('base64url')}`
  return `vapid t=${jwt}, k=${vapid.publicKey}`
}

function classifyHttpFailure(status: number): PushSendResult {
  if (status === 410) {
    return { ok: false, status, gone: true, errorCode: 'push_subscription_gone' }
  }
  if (status === 404) {
    return { ok: false, status, gone: true, errorCode: 'push_subscription_not_found' }
  }
  if (status === 429) {
    return { ok: false, status, gone: false, errorCode: 'push_rate_limited' }
  }
  if (status === 401 || status === 403) {
    return { ok: false, status, gone: false, errorCode: 'push_auth_rejected' }
  }
  if (status === 413) {
    return { ok: false, status, gone: false, errorCode: 'push_payload_too_large' }
  }
  if (status >= 400 && status < 500) {
    return { ok: false, status, gone: false, errorCode: 'push_client_error' }
  }
  if (status >= 500 && status < 600) {
    return { ok: false, status, gone: false, errorCode: 'push_server_error' }
  }
  return { ok: false, status, gone: false, errorCode: 'push_http_error' }
}

/**
 * Encrypt and send a Web Push message over HTTP POST with VAPID authorization.
 * Never leaks the push endpoint URL or VAPID private key in results or errors.
 */
export async function sendWebPush(
  subscription: { readonly endpoint: string; readonly keys: PushSubscriptionKeys },
  payload: Record<string, unknown>,
  vapid: VapidKeyPair,
  options?: SendWebPushOptions,
): Promise<PushSendResult> {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return { ok: false, gone: false, errorCode: 'push_fetch_unavailable' }
  }

  const ttlSeconds = options?.ttlSeconds ?? DEFAULT_TTL_SECONDS
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 0) {
    return { ok: false, gone: false, errorCode: 'push_invalid_ttl' }
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { ok: false, gone: false, errorCode: 'push_invalid_timeout' }
  }

  let authHeader: string
  let encryptedBody: Uint8Array
  try {
    const serialized = JSON.stringify(payload)
    encryptedBody = encryptWebPushPayload(serialized, subscription.keys)
    authHeader = createVapidAuthHeader(subscription.endpoint, vapid)
  } catch {
    return { ok: false, gone: false, errorCode: 'push_prepare_failed' }
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttlSeconds),
        Urgency: options?.urgency ?? 'normal',
        'Content-Length': String(encryptedBody.byteLength),
      },
      body: encryptedBody as Uint8Array<ArrayBuffer>,
      signal: controller.signal,
    })

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, status: response.status }
    }
    return classifyHttpFailure(response.status)
  } catch (error) {
    if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
      return { ok: false, gone: false, errorCode: 'push_timeout' }
    }
    return { ok: false, gone: false, errorCode: 'push_network_error' }
  } finally {
    clearTimeout(timer)
  }
}
