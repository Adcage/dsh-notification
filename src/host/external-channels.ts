/**
 * Host-side external notification channels (Webhook + IM presets).
 *
 * Security & reliability invariants:
 * - Zero external npm dependencies (built-in `node:crypto` + `fetch`).
 * - Strict HTTPS + SSRF guard (blocks credentials, control chars, private/internal/metadata IPs,
 *   IPv4-mapped IPv6 bypasses, and HTTP redirects).
 * - Privacy floor: defaults to `status-only`, and global `hideContent` ALWAYS overrides `summary`.
 * - Secret redaction: URLs, HMAC secrets, and chat IDs are never returned in summaries, results,
 *   `toJSON()`, `toString()`, or `util.inspect`.
 * - Fault isolation: per-adapter timeout (`AbortController`), consecutive-failure circuit breaker,
 *   and `Promise.allSettled` dispatch so one broken channel never blocks another.
 */

import { createHmac } from 'node:crypto'
import type { NotificationEventKind, OnlineEvent } from '../notification-event.ts'
import { buildNotificationContent, DEFAULT_PREVIEW_LENGTH } from '../notification-content.ts'

export const EXTERNAL_CHANNEL_PRESETS = [
  'webhook',
  'feishu',
  'dingtalk',
  'wecom',
  'telegram',
] as const

export type ExternalChannelPreset = (typeof EXTERNAL_CHANNEL_PRESETS)[number]

export type ExternalPrivacyMode = 'status-only' | 'summary'

export interface ExternalChannelConfig {
  readonly id: string
  readonly preset: ExternalChannelPreset
  readonly enabled: boolean
  readonly url: string
  readonly secret?: string
  readonly chatId?: string
  readonly privacyMode?: ExternalPrivacyMode
  readonly allowedKinds?: readonly NotificationEventKind[]
  readonly allowPrivateNetwork?: boolean
  readonly timeoutMs?: number
}

export interface ExternalChannelPublicSummary {
  readonly id: string
  readonly preset: ExternalChannelPreset
  readonly enabled: boolean
  readonly privacyMode: ExternalPrivacyMode
  readonly configured: boolean
}

export interface ExternalChannelResult {
  readonly channelId: string
  readonly ok: boolean
  readonly status?: number
  readonly skipped?: boolean
  readonly errorCode?: string
}

export interface ExternalChannelSendOptions {
  readonly hideContentGlobal?: boolean
  readonly locale?: 'zh' | 'en'
}

export interface NotificationChannelAdapter {
  readonly id: string
  readonly preset: ExternalChannelPreset
  readonly enabled: boolean
  send(event: OnlineEvent, options?: ExternalChannelSendOptions): Promise<ExternalChannelResult>
  sendTest(locale?: 'zh' | 'en'): Promise<ExternalChannelResult>
  getPublicSummary(): ExternalChannelPublicSummary
}

export interface ValidateExternalWebhookUrlOptions {
  readonly allowPrivateNetwork?: boolean
  readonly allowLoopbackHttp?: boolean
}

export type ValidateExternalWebhookUrlResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly errorCode: string }

export interface CreateExternalChannelAdapterOptions {
  readonly fetchImpl?: typeof fetch
  readonly allowLoopbackHttp?: boolean
  readonly now?: () => number
  readonly circuitThreshold?: number
  readonly circuitCooldownMs?: number
}

const MAX_WEBHOOK_URL_LENGTH = 2048
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_CIRCUIT_THRESHOLD = 5
const DEFAULT_CIRCUIT_COOLDOWN_MS = 60_000

const TEST_MESSAGES: Record<'zh' | 'en', { readonly title: string; readonly body: string }> = {
  zh: {
    title: 'DSH · 测试通知',
    body: '外部通知渠道连接正常。',
  },
  en: {
    title: 'DSH · Test notification',
    body: 'External notification channel is connected.',
  },
}

const INSPECT_CUSTOM_SYMBOL = Symbol.for('nodejs.util.inspect.custom')

function parseIpv4Octets(host: string): readonly [number, number, number, number] | null {
  const match = IPV4_RE.exec(host)
  if (!match) return null
  const a = Number(match[1])
  const b = Number(match[2])
  const c = Number(match[3])
  const d = Number(match[4])
  if (a > 255 || b > 255 || c > 255 || d > 255) return null
  return [a, b, c, d]
}

function isPrivateIpv4(a: number, b: number): boolean {
  if (a === 0) return true // 0.0.0.0/8
  if (a === 127) return true // 127.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local & cloud metadata)
  return false
}

function parseIpv6Groups(raw: string): readonly number[] | null {
  const zoneIndex = raw.indexOf('%')
  const addr = (zoneIndex >= 0 ? raw.slice(0, zoneIndex) : raw).toLowerCase()
  if (addr.length === 0) return null

  const halves = addr.split('::')
  if (halves.length > 2) return null

  const parseSide = (segment: string, allowTrailingIpv4: boolean): number[] | null => {
    if (segment.length === 0) return []
    const parts = segment.split(':')
    const groups: number[] = []
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] ?? ''
      if (allowTrailingIpv4 && i === parts.length - 1 && part.includes('.')) {
        const ipv4 = parseIpv4Octets(part)
        if (!ipv4) return null
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
      } else {
        if (!IPV6_GROUP_RE.test(part)) return null
        groups.push(Number.parseInt(part, 16))
      }
    }
    return groups
  }

  if (halves.length === 1) {
    const groups = parseSide(halves[0] ?? '', true)
    return groups && groups.length === 8 ? groups : null
  }

  const left = parseSide(halves[0] ?? '', false)
  const right = parseSide(halves[1] ?? '', true)
  if (!left || !right) return null

  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null

  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function isPrivateIpv6(bracketedHost: string): boolean {
  const inner = bracketedHost.slice(1, -1)
  const groups = parseIpv6Groups(inner)
  if (!groups) return true // Fail closed on unparseable IPv6

  const g0 = groups[0] ?? 0
  const g1 = groups[1] ?? 0
  const g2 = groups[2] ?? 0
  const g3 = groups[3] ?? 0
  const g4 = groups[4] ?? 0
  const g5 = groups[5] ?? 0
  const g6 = groups[6] ?? 0
  const g7 = groups[7] ?? 0

  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0

  // Unspecified (::) and loopback (::1)
  if (firstFiveZero && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return true
  }

  // Unique Local Addresses (fc00::/7)
  if ((g0 & 0xfe00) === 0xfc00) {
    return true
  }

  // Link-Local Addresses (fe80::/10)
  if ((g0 & 0xffc0) === 0xfe80) {
    return true
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (firstFiveZero && g5 === 0xffff) {
    return isPrivateIpv4(g6 >>> 8, g6 & 0xff)
  }

  // Deprecated IPv4-compatible IPv6 (::a.b.c.d)
  if (firstFiveZero && g5 === 0 && (g6 !== 0 || g7 > 1)) {
    return isPrivateIpv4(g6 >>> 8, g6 & 0xff)
  }

  return false
}

function isExplicitLoopbackHost(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/\.+$/, '')
  return bare === '127.0.0.1' || bare === 'localhost' || bare === '[::1]' || bare === '::1'
}

function isPrivateOrInternalHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase()
  const bare = normalized.replace(/\.+$/, '')

  if (bare.startsWith('[') && bare.endsWith(']')) {
    return isPrivateIpv6(bare)
  }

  if (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    bare.endsWith('.local') ||
    bare.endsWith('.internal')
  ) {
    return true
  }

  const ipv4 = parseIpv4Octets(bare)
  if (ipv4) {
    return isPrivateIpv4(ipv4[0], ipv4[1])
  }

  return false
}

/**
 * Validate an external webhook URL against protocol, credential, length,
 * control-character, and SSRF private-network rules.
 */
export function validateExternalWebhookUrl(
  rawUrl: string,
  options?: ValidateExternalWebhookUrlOptions,
): ValidateExternalWebhookUrlResult {
  if (typeof rawUrl !== 'string') {
    return { ok: false, errorCode: 'invalid-url' }
  }
  if (rawUrl.length > MAX_WEBHOOK_URL_LENGTH) {
    return { ok: false, errorCode: 'url-too-long' }
  }
  if (CONTROL_CHAR_RE.test(rawUrl)) {
    return { ok: false, errorCode: 'invalid-url-control-char' }
  }

  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    return { ok: false, errorCode: 'invalid-url' }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, errorCode: 'invalid-url' }
  }

  if (parsed.username || parsed.password) {
    return { ok: false, errorCode: 'credentials-not-allowed' }
  }

  if (!parsed.hostname) {
    return { ok: false, errorCode: 'invalid-url' }
  }

  const allowLoopbackHttp = options?.allowLoopbackHttp === true
  const allowPrivateNetwork = options?.allowPrivateNetwork === true
  const loopback = isExplicitLoopbackHost(parsed.hostname)

  if (parsed.protocol === 'https:') {
    // Allowed protocol
  } else if (parsed.protocol === 'http:') {
    if (!(allowLoopbackHttp && loopback)) {
      return { ok: false, errorCode: 'https-required' }
    }
  } else {
    return { ok: false, errorCode: 'unsupported-protocol' }
  }

  if (!allowPrivateNetwork && !(allowLoopbackHttp && loopback)) {
    if (isPrivateOrInternalHost(parsed.hostname)) {
      return { ok: false, errorCode: 'private-network-blocked' }
    }
  }

  return { ok: true, url: parsed }
}

interface PresetPayloadInput {
  readonly preset: ExternalChannelPreset
  readonly kind: NotificationEventKind | 'test'
  readonly eventId: string
  readonly time: number
  readonly title: string
  readonly body: string
  readonly chatId?: string
}

function buildPresetPayload(input: PresetPayloadInput): Record<string, unknown> {
  const combinedText = `${input.title}\n${input.body}`
  switch (input.preset) {
    case 'webhook':
      return {
        plugin: 'dsh-notification',
        kind: input.kind,
        eventId: input.eventId,
        time: input.time,
        title: input.title,
        body: input.body,
      }
    case 'feishu':
      return {
        msg_type: 'text',
        content: {
          text: combinedText,
        },
      }
    case 'dingtalk':
      return {
        msgtype: 'text',
        text: {
          content: combinedText,
        },
      }
    case 'wecom':
      return {
        msgtype: 'text',
        text: {
          content: combinedText,
        },
      }
    case 'telegram': {
      const trimmedChatId = input.chatId?.trim()
      return {
        ...(trimmedChatId ? { chat_id: trimmedChatId } : {}),
        text: combinedText,
      }
    }
  }
}

function classifyHttpErrorCode(status: number): string {
  if (status >= 300 && status < 400) return 'redirect-not-allowed'
  if (status === 401 || status === 403) return 'http-auth-error'
  if (status === 429) return 'http-rate-limited'
  if (status >= 400 && status < 500) return 'http-client-error'
  if (status >= 500 && status < 600) return 'http-server-error'
  return 'http-error'
}

/**
 * Create a single isolated external notification channel adapter with URL/SSRF guard,
 * privacy floor enforcement, optional HMAC-SHA256 signing, timeout, and circuit breaker.
 */
export function createExternalChannelAdapter(
  config: ExternalChannelConfig,
  options?: CreateExternalChannelAdapterOptions,
): NotificationChannelAdapter {
  // Keep sensitive fields strictly inside closure; never expose them on the returned adapter.
  const channelId = config.id
  const preset = config.preset
  const enabled = config.enabled
  const rawUrl = config.url
  const secret = typeof config.secret === 'string' && config.secret.length > 0 ? config.secret : undefined
  const chatId = config.chatId
  const configuredPrivacyMode: ExternalPrivacyMode =
    config.privacyMode === 'summary' ? 'summary' : 'status-only'
  const allowedKindSet: ReadonlySet<NotificationEventKind> | null = config.allowedKinds
    ? new Set(config.allowedKinds)
    : null
  const allowPrivateNetwork = config.allowPrivateNetwork === true
  const allowLoopbackHttp = options?.allowLoopbackHttp === true
  const configuredTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const now = options?.now ?? Date.now
  const circuitThreshold = Math.max(
    1,
    Math.floor(options?.circuitThreshold ?? DEFAULT_CIRCUIT_THRESHOLD),
  )
  const circuitCooldownMs = Math.max(
    0,
    Math.floor(options?.circuitCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS),
  )

  let consecutiveFailures = 0
  let circuitOpenUntil = 0

  const validateUrl = () =>
    validateExternalWebhookUrl(rawUrl, {
      allowPrivateNetwork,
      allowLoopbackHttp,
    })

  const recordSuccess = () => {
    consecutiveFailures = 0
    circuitOpenUntil = 0
  }

  const recordFailure = () => {
    consecutiveFailures += 1
    if (consecutiveFailures >= circuitThreshold) {
      circuitOpenUntil = now() + circuitCooldownMs
    }
  }

  const deliverPayload = async (
    payload: Record<string, unknown>,
    updateCircuitOnFailure: boolean,
  ): Promise<ExternalChannelResult> => {
    const urlCheck = validateUrl()
    if (!urlCheck.ok) {
      return { channelId, ok: false, errorCode: urlCheck.errorCode }
    }

    if (!Number.isFinite(configuredTimeoutMs) || configuredTimeoutMs <= 0) {
      return { channelId, ok: false, errorCode: 'invalid-timeout' }
    }

    const fetchImpl = options?.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') {
      return { channelId, ok: false, errorCode: 'fetch-unavailable' }
    }

    const bodyJson = JSON.stringify(payload)
    const headers: Record<string, string> = {
      'content-type': 'application/json; charset=utf-8',
    }
    if (secret !== undefined) {
      const digest = createHmac('sha256', secret).update(bodyJson).digest('hex')
      headers['x-dsh-notification-signature'] = `sha256=${digest}`
    }

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, configuredTimeoutMs)

    try {
      const response = await fetchImpl(urlCheck.url.toString(), {
        method: 'POST',
        headers,
        body: bodyJson,
        redirect: 'manual',
        signal: controller.signal,
      })

      if (response.status >= 200 && response.status < 300) {
        recordSuccess()
        return { channelId, ok: true, status: response.status }
      }

      if (updateCircuitOnFailure) {
        recordFailure()
      }
      return {
        channelId,
        ok: false,
        status: response.status,
        errorCode: classifyHttpErrorCode(response.status),
      }
    } catch (error) {
      if (updateCircuitOnFailure) {
        recordFailure()
      }
      if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
        return { channelId, ok: false, errorCode: 'timeout' }
      }
      return { channelId, ok: false, errorCode: 'network-error' }
    } finally {
      clearTimeout(timer)
    }
  }

  const getPublicSummary = (): ExternalChannelPublicSummary => ({
    id: channelId,
    preset,
    enabled,
    privacyMode: configuredPrivacyMode,
    configured: validateUrl().ok,
  })

  const adapter: NotificationChannelAdapter & {
    toJSON(): ExternalChannelPublicSummary
    toString(): string
    [INSPECT_CUSTOM_SYMBOL](): ExternalChannelPublicSummary
  } = {
    id: channelId,
    preset,
    enabled,

    async send(event: OnlineEvent, sendOptions?: ExternalChannelSendOptions): Promise<ExternalChannelResult> {
      if (!enabled) {
        return { channelId, ok: false, skipped: true, errorCode: 'channel-disabled' }
      }

      if (allowedKindSet !== null && !allowedKindSet.has(event.kind)) {
        return { channelId, ok: false, skipped: true, errorCode: 'kind-not-allowed' }
      }

      if (circuitOpenUntil > 0 && now() < circuitOpenUntil) {
        return { channelId, ok: false, skipped: true, errorCode: 'circuit-open' }
      }

      const locale = sendOptions?.locale ?? 'zh'
      const effectivePrivacy: ExternalPrivacyMode =
        sendOptions?.hideContentGlobal === true || configuredPrivacyMode !== 'summary'
          ? 'status-only'
          : 'summary'

      const formatted =
        effectivePrivacy === 'status-only'
          ? buildNotificationContent(event, {
              hideContent: true,
              showWorkspaceName: false,
              showPreview: false,
              previewLength: DEFAULT_PREVIEW_LENGTH,
              locale,
            })
          : buildNotificationContent(event, {
              hideContent: false,
              showWorkspaceName: true,
              showPreview: true,
              previewLength: DEFAULT_PREVIEW_LENGTH,
              locale,
            })

      const payload = buildPresetPayload({
        preset,
        kind: event.kind,
        eventId: event.eventId,
        time: event.occurredAt,
        title: formatted.title,
        body: formatted.body,
        chatId,
      })

      return deliverPayload(payload, true)
    },

    async sendTest(locale: 'zh' | 'en' = 'zh'): Promise<ExternalChannelResult> {
      const copy = TEST_MESSAGES[locale]
      const payload = buildPresetPayload({
        preset,
        kind: 'test',
        eventId: 'test',
        time: now(),
        title: copy.title,
        body: copy.body,
        chatId,
      })
      return deliverPayload(payload, false)
    },

    getPublicSummary,

    toJSON(): ExternalChannelPublicSummary {
      return getPublicSummary()
    },

    toString(): string {
      return `[ExternalChannelAdapter id=${channelId} preset=${preset} enabled=${enabled}]`
    },

    [INSPECT_CUSTOM_SYMBOL](): ExternalChannelPublicSummary {
      return getPublicSummary()
    },
  }

  return adapter
}

/**
 * Dispatcher managing multiple external notification channel adapters with
 * strict fault isolation (`Promise.allSettled`) and public-only metadata listing.
 */
export class ExternalChannelDispatcher {
  private readonly adapters = new Map<string, NotificationChannelAdapter>()

  constructor(adapters: readonly NotificationChannelAdapter[] = []) {
    for (const adapter of adapters) {
      this.adapters.set(adapter.id, adapter)
    }
  }

  register(adapter: NotificationChannelAdapter): void {
    this.adapters.set(adapter.id, adapter)
  }

  remove(channelId: string): boolean {
    return this.adapters.delete(channelId)
  }

  get(channelId: string): NotificationChannelAdapter | undefined {
    return this.adapters.get(channelId)
  }

  async dispatch(
    event: OnlineEvent,
    options?: ExternalChannelSendOptions,
  ): Promise<ExternalChannelResult[]> {
    const list = Array.from(this.adapters.values())
    if (list.length === 0) return []

    const settled = await Promise.allSettled(
      list.map((adapter) => Promise.resolve().then(() => adapter.send(event, options))),
    )

    return settled.map((outcome, index) => {
      const adapter = list[index]!
      if (outcome.status === 'fulfilled') {
        return outcome.value
      }
      return {
        channelId: adapter.id,
        ok: false,
        errorCode: 'adapter-error',
      }
    })
  }

  async testChannel(
    channelId: string,
    locale?: 'zh' | 'en',
  ): Promise<ExternalChannelResult> {
    const adapter = this.adapters.get(channelId)
    if (!adapter) {
      return { channelId, ok: false, errorCode: 'channel-not-found' }
    }

    try {
      return await adapter.sendTest(locale)
    } catch {
      return { channelId, ok: false, errorCode: 'adapter-error' }
    }
  }

  listPublicSummaries(): ExternalChannelPublicSummary[] {
    return Array.from(this.adapters.values(), (adapter) => adapter.getPublicSummary())
  }

  toJSON(): ExternalChannelPublicSummary[] {
    return this.listPublicSummaries()
  }

  toString(): string {
    return `[ExternalChannelDispatcher channels=${this.adapters.size}]`
  }
}
