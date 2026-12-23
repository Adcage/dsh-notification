/**
 * Principal-isolated host-side Web Push subscription store.
 *
 * Strictly validates endpoints, device identifiers, labels, and key formats,
 * enforces per-principal capacity bounds, never leaks endpoints or keys in
 * summaries/errors/stringification, and supports atomic JSON persistence.
 */

import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { inspect } from 'node:util'

export interface PushSubscriptionKeys {
  readonly p256dh: string
  readonly auth: string
}

export interface PushSubscriptionInput {
  readonly deviceId: string
  readonly deviceLabel: string
  readonly endpoint: string
  readonly keys: PushSubscriptionKeys
  readonly allowContentWhenOffline?: boolean
}

export interface StoredPushSubscription {
  readonly principalKey: string
  readonly deviceId: string
  readonly deviceLabel: string
  readonly endpoint: string
  readonly keys: PushSubscriptionKeys
  readonly allowContentWhenOffline: boolean
  readonly createdAt: number
  readonly lastActiveAt: number
}

/** Public device metadata returned to clients; strictly excludes endpoint and encryption keys. */
export interface PushDeviceSummary {
  readonly deviceId: string
  readonly deviceLabel: string
  readonly createdAt: number
  readonly lastActiveAt: number
  readonly allowContentWhenOffline: boolean
}

export interface PushSubscriptionStoreOptions {
  readonly filePath?: string
  readonly maxPerPrincipal?: number
  readonly now?: () => number
  readonly allowLoopbackHttp?: boolean
}

interface PersistedSubscriptionStore {
  readonly version: 1
  readonly principals: Record<string, StoredPushSubscription[]>
}

const DEFAULT_MAX_PER_PRINCIPAL = 20
const MAX_ENDPOINT_LENGTH = 2048
const MAX_PRINCIPAL_LENGTH = 256
const MAX_DEVICE_LABEL_LENGTH = 80
const DEVICE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const BASE64URL_RE = /^[A-Za-z0-9_-]{1,512}$/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1f\x7f]/
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validatePrincipalKey(principalKey: unknown): string {
  if (typeof principalKey !== 'string') {
    throw new Error('Invalid principalKey')
  }
  const trimmed = principalKey.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_PRINCIPAL_LENGTH ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    throw new Error('Invalid principalKey')
  }
  return trimmed
}

function validateDeviceId(deviceId: unknown): string {
  if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) {
    throw new Error('Invalid deviceId')
  }
  return deviceId
}

function validateDeviceLabel(deviceLabel: unknown): string {
  if (typeof deviceLabel !== 'string') {
    throw new Error('Invalid deviceLabel')
  }
  const trimmed = deviceLabel.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_DEVICE_LABEL_LENGTH ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    throw new Error('Invalid deviceLabel')
  }
  return trimmed
}

function validateEndpoint(endpoint: unknown, allowLoopbackHttp: boolean): string {
  if (
    typeof endpoint !== 'string' ||
    endpoint.length === 0 ||
    endpoint.length > MAX_ENDPOINT_LENGTH ||
    WHITESPACE_OR_CONTROL_RE.test(endpoint)
  ) {
    throw new Error('Invalid push subscription endpoint')
  }

  let parsed: URL
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new Error('Invalid push subscription endpoint')
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Push subscription endpoint must not contain credentials')
  }

  if (parsed.protocol === 'https:') {
    return endpoint
  }

  if (allowLoopbackHttp && parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return endpoint
  }

  throw new Error('Push subscription endpoint must use https')
}

function validateKeys(keys: unknown): PushSubscriptionKeys {
  if (!isPlainRecord(keys)) {
    throw new Error('Invalid push subscription keys')
  }
  const { p256dh, auth } = keys
  if (typeof p256dh !== 'string' || !BASE64URL_RE.test(p256dh)) {
    throw new Error('Invalid push subscription p256dh key')
  }
  if (typeof auth !== 'string' || !BASE64URL_RE.test(auth)) {
    throw new Error('Invalid push subscription auth key')
  }

  if (Buffer.from(p256dh, 'base64url').length === 0) {
    throw new Error('Invalid push subscription p256dh key')
  }
  if (Buffer.from(auth, 'base64url').length === 0) {
    throw new Error('Invalid push subscription auth key')
  }

  return { p256dh, auth }
}

function toSummary(sub: StoredPushSubscription): PushDeviceSummary {
  return {
    deviceId: sub.deviceId,
    deviceLabel: sub.deviceLabel,
    createdAt: sub.createdAt,
    lastActiveAt: sub.lastActiveAt,
    allowContentWhenOffline: sub.allowContentWhenOffline,
  }
}

function cloneSubscription(sub: StoredPushSubscription): StoredPushSubscription {
  return {
    principalKey: sub.principalKey,
    deviceId: sub.deviceId,
    deviceLabel: sub.deviceLabel,
    endpoint: sub.endpoint,
    keys: {
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
    },
    allowContentWhenOffline: sub.allowContentWhenOffline,
    createdAt: sub.createdAt,
    lastActiveAt: sub.lastActiveAt,
  }
}

async function atomicWriteRestrictedFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmpPath, 0o600).catch(() => undefined)
    await rename(tmpPath, filePath)
    await chmod(filePath, 0o600).catch(() => undefined)
  } catch {
    await unlink(tmpPath).catch(() => undefined)
    throw new Error('Failed to persist push subscriptions')
  }
}

export class PushSubscriptionStore {
  private readonly filePath?: string
  private readonly maxPerPrincipal: number
  private readonly now: () => number
  private readonly allowLoopbackHttp: boolean
  private readonly byPrincipal = new Map<string, Map<string, StoredPushSubscription>>()
  private flushChain: Promise<void> = Promise.resolve()

  constructor(options?: PushSubscriptionStoreOptions) {
    this.filePath = options?.filePath
    const max = options?.maxPerPrincipal ?? DEFAULT_MAX_PER_PRINCIPAL
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new Error('maxPerPrincipal must be a positive integer')
    }
    this.maxPerPrincipal = max
    this.now = options?.now ?? (() => Date.now())
    this.allowLoopbackHttp = options?.allowLoopbackHttp === true
  }

  upsert(principalKey: string, input: PushSubscriptionInput): PushDeviceSummary {
    const validPrincipal = validatePrincipalKey(principalKey)
    if (!isPlainRecord(input)) {
      throw new Error('Invalid push subscription input')
    }

    const deviceId = validateDeviceId(input.deviceId)
    const deviceLabel = validateDeviceLabel(input.deviceLabel)
    const endpoint = validateEndpoint(input.endpoint, this.allowLoopbackHttp)
    const keys = validateKeys(input.keys)
    if (
      input.allowContentWhenOffline !== undefined &&
      typeof input.allowContentWhenOffline !== 'boolean'
    ) {
      throw new Error('Invalid allowContentWhenOffline flag')
    }

    const allowContentWhenOffline = input.allowContentWhenOffline ?? false
    const nowMs = this.now()

    let devices = this.byPrincipal.get(validPrincipal)
    if (!devices) {
      devices = new Map<string, StoredPushSubscription>()
      this.byPrincipal.set(validPrincipal, devices)
    }

    const existing = devices.get(deviceId)
    // Remove stale sibling deviceId entries sharing the exact same push endpoint
    // under this principal so a browser regenerating its deviceId never gets duplicate pushes.
    for (const [otherDeviceId, otherRecord] of devices.entries()) {
      if (otherDeviceId !== deviceId && otherRecord.endpoint === endpoint) {
        devices.delete(otherDeviceId)
      }
    }
    const record: StoredPushSubscription = {
      principalKey: validPrincipal,
      deviceId,
      deviceLabel,
      endpoint,
      keys,
      allowContentWhenOffline,
      createdAt: existing ? existing.createdAt : nowMs,
      lastActiveAt: nowMs,
    }

    devices.set(deviceId, record)
    this.evictOverflow(devices)

    return toSummary(record)
  }

  remove(principalKey: string, deviceId: string): boolean {
    const validPrincipal = validatePrincipalKey(principalKey)
    const devices = this.byPrincipal.get(validPrincipal)
    if (!devices) return false
    const deleted = devices.delete(deviceId)
    if (devices.size === 0) {
      this.byPrincipal.delete(validPrincipal)
    }
    return deleted
  }

  removeByEndpoint(principalKey: string, endpoint: string): boolean {
    const validPrincipal = validatePrincipalKey(principalKey)
    const devices = this.byPrincipal.get(validPrincipal)
    if (!devices) return false

    let removed = false
    for (const [deviceId, record] of devices.entries()) {
      if (record.endpoint === endpoint) {
        devices.delete(deviceId)
        removed = true
      }
    }

    if (devices.size === 0) {
      this.byPrincipal.delete(validPrincipal)
    }
    return removed
  }

  getSubscription(principalKey: string, deviceId: string): StoredPushSubscription | undefined {
    const validPrincipal = validatePrincipalKey(principalKey)
    const record = this.byPrincipal.get(validPrincipal)?.get(deviceId)
    return record ? cloneSubscription(record) : undefined
  }

  listDevices(principalKey: string): PushDeviceSummary[] {
    const validPrincipal = validatePrincipalKey(principalKey)
    const devices = this.byPrincipal.get(validPrincipal)
    if (!devices) return []
    return Array.from(devices.values(), toSummary)
  }

  listSubscriptions(principalKey: string): StoredPushSubscription[] {
    const validPrincipal = validatePrincipalKey(principalKey)
    const devices = this.byPrincipal.get(validPrincipal)
    if (!devices) return []
    return Array.from(devices.values(), cloneSubscription)
  }

  touch(principalKey: string, deviceId: string): boolean {
    const validPrincipal = validatePrincipalKey(principalKey)
    const devices = this.byPrincipal.get(validPrincipal)
    const existing = devices?.get(deviceId)
    if (!devices || !existing) return false

    devices.set(deviceId, {
      ...existing,
      lastActiveAt: this.now(),
    })
    return true
  }

  clearPrincipal(principalKey: string): number {
    const validPrincipal = validatePrincipalKey(principalKey)
    const devices = this.byPrincipal.get(validPrincipal)
    if (!devices) return 0
    const count = devices.size
    this.byPrincipal.delete(validPrincipal)
    return count
  }

  async flush(): Promise<void> {
    if (!this.filePath) return
    const targetPath = this.filePath

    const snapshot: Record<string, StoredPushSubscription[]> = {}
    for (const [principalKey, devices] of this.byPrincipal.entries()) {
      snapshot[principalKey] = Array.from(devices.values(), cloneSubscription)
    }

    const payload: PersistedSubscriptionStore = {
      version: 1,
      principals: snapshot,
    }
    const serialized = `${JSON.stringify(payload, null, 2)}\n`

    const next = this.flushChain.then(() => atomicWriteRestrictedFile(targetPath, serialized))
    this.flushChain = next.catch(() => undefined)
    await next
  }

  async load(): Promise<void> {
    if (!this.filePath) return

    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') {
        this.byPrincipal.clear()
        return
      }
      throw new Error('Failed to read persisted push subscriptions')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error('Failed to parse persisted push subscriptions')
    }

    if (!isPlainRecord(parsed) || parsed.version !== 1 || !isPlainRecord(parsed.principals)) {
      throw new Error('Invalid persisted push subscription store format')
    }

    const nextMap = new Map<string, Map<string, StoredPushSubscription>>()
    for (const [rawPrincipal, rawEntries] of Object.entries(parsed.principals)) {
      const principalKey = validatePrincipalKey(rawPrincipal)
      if (!Array.isArray(rawEntries)) {
        throw new Error('Invalid persisted push subscription list')
      }

      const devices = new Map<string, StoredPushSubscription>()
      for (const item of rawEntries) {
        if (!isPlainRecord(item)) {
          throw new Error('Invalid persisted push subscription record')
        }
        const deviceId = validateDeviceId(item.deviceId)
        const deviceLabel = validateDeviceLabel(item.deviceLabel)
        const endpoint = validateEndpoint(item.endpoint, this.allowLoopbackHttp)
        const keys = validateKeys(item.keys)
        const allowContentWhenOffline =
          typeof item.allowContentWhenOffline === 'boolean' ? item.allowContentWhenOffline : false
        const createdAt =
          typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
            ? item.createdAt
            : this.now()
        const lastActiveAt =
          typeof item.lastActiveAt === 'number' && Number.isFinite(item.lastActiveAt)
            ? item.lastActiveAt
            : createdAt

        devices.set(deviceId, {
          principalKey,
          deviceId,
          deviceLabel,
          endpoint,
          keys,
          allowContentWhenOffline,
          createdAt,
          lastActiveAt,
        })
      }

      this.evictOverflow(devices)
      if (devices.size > 0) {
        nextMap.set(principalKey, devices)
      }
    }

    this.byPrincipal.clear()
    for (const [principalKey, devices] of nextMap.entries()) {
      this.byPrincipal.set(principalKey, devices)
    }
  }

  toJSON(): { readonly principalCount: number } {
    return { principalCount: this.byPrincipal.size }
  }

  toString(): string {
    return '[PushSubscriptionStore]'
  }

  [inspect.custom](): string {
    return '[PushSubscriptionStore]'
  }

  private evictOverflow(devices: Map<string, StoredPushSubscription>): void {
    while (devices.size > this.maxPerPrincipal) {
      let oldestId: string | undefined
      let oldestLastActive = Number.POSITIVE_INFINITY
      let oldestCreated = Number.POSITIVE_INFINITY

      for (const [deviceId, record] of devices.entries()) {
        if (
          record.lastActiveAt < oldestLastActive ||
          (record.lastActiveAt === oldestLastActive && record.createdAt < oldestCreated)
        ) {
          oldestId = deviceId
          oldestLastActive = record.lastActiveAt
          oldestCreated = record.createdAt
        }
      }

      if (oldestId === undefined) break
      devices.delete(oldestId)
    }
  }
}
