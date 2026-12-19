/**
 * Wire contract shared by the host and browser halves of dsh-notification.
 * Keep this module dependency-free so both faces can import it cleanly.
 */

import {
  MAX_PREVIEW_LENGTH,
  MIN_PREVIEW_LENGTH,
  parseMinimalOnlineEvent,
  type MinimalOnlineEvent,
} from './notification-event.ts'

export const PLUGIN_ID = 'dsh-notification'
export const RPC_CHANNEL = '/dsh-notification'

export const RPC_ENDPOINTS = {
  CONTEXT: 'context',
  TEST: 'test',
  POLL: 'poll',
  EVENT_DETAIL: 'event-detail',
  SESSION_ACCESS: 'session-access',
  PUSH_VAPID_KEY: 'push-vapid-key',
  PUSH_SUBSCRIBE: 'push-subscribe',
  PUSH_UNSUBSCRIBE: 'push-unsubscribe',
  PUSH_DEVICES: 'push-devices',
  ONLINE_ACK: 'online-ack',
  EXTERNAL_CHANNELS: 'external-channels',
  EXTERNAL_CHANNEL_TEST: 'external-channel-test',
} as const

export const NOTIFICATION_CONTEXT_KIND = 'notification-context'
export const NOTIFICATION_TEST_KIND = 'notification-test'
export const NOTIFICATION_EVENTS_KIND = 'notification-events'
export const NOTIFICATION_EVENT_DETAIL_KIND = 'notification-event-detail'
export const NOTIFICATION_SESSION_ACCESS_KIND = 'notification-session-access'
export const NOTIFICATION_PUSH_VAPID_KIND = 'notification-push-vapid'
export const NOTIFICATION_PUSH_SUBSCRIBE_KIND = 'notification-push-subscribe'
export const NOTIFICATION_PUSH_UNSUBSCRIBE_KIND = 'notification-push-unsubscribe'
export const NOTIFICATION_PUSH_DEVICES_KIND = 'notification-push-devices'
export const NOTIFICATION_ONLINE_ACK_KIND = 'notification-online-ack'
export const NOTIFICATION_EXTERNAL_CHANNELS_KIND = 'notification-external-channels'
export const NOTIFICATION_EXTERNAL_CHANNEL_TEST_KIND = 'notification-external-channel-test'

export const MAX_POLL_WAIT_MS = 30_000
export const MAX_POLL_BATCH = 50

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

export interface NotificationPollRequest {
  readonly afterCursor?: number
  readonly waitMs?: number
}

export interface NotificationPollReply {
  readonly kind: typeof NOTIFICATION_EVENTS_KIND
  readonly cursor: number
  readonly events: readonly MinimalOnlineEvent[]
}

export interface NotificationEventDetailRequest {
  readonly eventId: string
  readonly includeTitle?: boolean
  readonly includeWorkspace?: boolean
  readonly includePreview?: boolean
  readonly maxPreviewLength?: number
}

export interface NotificationEventDetailReply {
  readonly kind: typeof NOTIFICATION_EVENT_DETAIL_KIND
  readonly eventId: string
  readonly active: boolean
  readonly title?: string
  readonly workspaceName?: string
  readonly preview?: string
}

export interface NotificationSessionAccessRequest {
  readonly sessionId: string
}

export interface NotificationSessionAccessReply {
  readonly kind: typeof NOTIFICATION_SESSION_ACCESS_KIND
  readonly sessionId: string
  readonly allowed: boolean
}

export type OnlineAckOutcomeWire = 'system-requested' | 'suppressed' | 'expired'

export interface NotificationPushVapidReply {
  readonly kind: typeof NOTIFICATION_PUSH_VAPID_KIND
  readonly publicKey: string
}

export interface NotificationPushSubscribeRequest {
  readonly deviceId: string
  readonly deviceLabel: string
  readonly endpoint: string
  readonly keys: {
    readonly p256dh: string
    readonly auth: string
  }
  readonly allowContentWhenOffline?: boolean
}

export interface NotificationPushSubscribeReply {
  readonly kind: typeof NOTIFICATION_PUSH_SUBSCRIBE_KIND
  readonly deviceId: string
  readonly subscribed: boolean
}

export interface NotificationPushUnsubscribeRequest {
  readonly deviceId: string
}

export interface NotificationPushUnsubscribeReply {
  readonly kind: typeof NOTIFICATION_PUSH_UNSUBSCRIBE_KIND
  readonly deviceId: string
  readonly removed: boolean
}

export interface NotificationPushDeviceSummary {
  readonly deviceId: string
  readonly deviceLabel: string
  readonly createdAt: number
  readonly lastActiveAt: number
  readonly allowContentWhenOffline: boolean
}

export interface NotificationPushDevicesReply {
  readonly kind: typeof NOTIFICATION_PUSH_DEVICES_KIND
  readonly devices: readonly NotificationPushDeviceSummary[]
}

export interface NotificationOnlineAckRequest {
  readonly deviceId: string
  readonly eventId: string
  readonly outcome: OnlineAckOutcomeWire
}

export interface NotificationOnlineAckReply {
  readonly kind: typeof NOTIFICATION_ONLINE_ACK_KIND
  readonly accepted: boolean
}

export interface NotificationExternalChannelSummary {
  readonly id: string
  readonly preset: 'webhook' | 'feishu' | 'dingtalk' | 'wecom' | 'telegram'
  readonly enabled: boolean
  readonly privacyMode: 'status-only' | 'summary'
  readonly configured: boolean
}

export interface NotificationExternalChannelsReply {
  readonly kind: typeof NOTIFICATION_EXTERNAL_CHANNELS_KIND
  readonly channels: readonly NotificationExternalChannelSummary[]
}

export interface NotificationExternalChannelTestRequest {
  readonly channelId: string
}

export interface NotificationExternalChannelTestReply {
  readonly kind: typeof NOTIFICATION_EXTERNAL_CHANNEL_TEST_KIND
  readonly channelId: string
  readonly ok: boolean
  readonly errorCode?: string
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const SCOPE_KEY_PATTERN = /^[0-9a-f]{16,64}$/
const EVENT_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/
const SESSION_ID_PATTERN = /^[^\s\x00-\x1f]{1,256}$/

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

/** Validate browser -> host payload for the `poll` endpoint. */
export function parsePollRequest(
  payload: unknown,
): { ok: true; value: NotificationPollRequest } | { ok: false; reason: string } {
  if (payload === undefined || payload === null) return { ok: true, value: {} }
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }

  for (const key of Object.keys(payload)) {
    if (key !== 'afterCursor' && key !== 'waitMs') {
      return { ok: false, reason: `unexpected field: ${key}` }
    }
  }

  let afterCursor: number | undefined
  if (payload.afterCursor !== undefined) {
    if (typeof payload.afterCursor !== 'number' || !Number.isSafeInteger(payload.afterCursor) || payload.afterCursor < 0) {
      return { ok: false, reason: 'invalid afterCursor' }
    }
    afterCursor = payload.afterCursor
  }

  let waitMs: number | undefined
  if (payload.waitMs !== undefined) {
    if (
      typeof payload.waitMs !== 'number' ||
      !Number.isSafeInteger(payload.waitMs) ||
      payload.waitMs < 0 ||
      payload.waitMs > MAX_POLL_WAIT_MS
    ) {
      return { ok: false, reason: 'invalid waitMs' }
    }
    waitMs = payload.waitMs
  }

  return {
    ok: true,
    value: {
      ...(afterCursor === undefined ? {} : { afterCursor }),
      ...(waitMs === undefined ? {} : { waitMs }),
    },
  }
}

/** Validate host -> browser reply for the `poll` endpoint. */
export function parsePollReply(value: unknown): NotificationPollReply | undefined {
  if (!isPlainRecord(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length !== 3) return undefined
  if (value.kind !== NOTIFICATION_EVENTS_KIND) return undefined
  if (typeof value.cursor !== 'number' || !Number.isSafeInteger(value.cursor) || value.cursor < 0) {
    return undefined
  }
  if (!Array.isArray(value.events) || value.events.length > MAX_POLL_BATCH) return undefined

  const events: MinimalOnlineEvent[] = []
  for (const item of value.events) {
    const parsed = parseMinimalOnlineEvent(item)
    if (!parsed.ok) return undefined
    events.push(parsed.value)
  }

  return {
    kind: NOTIFICATION_EVENTS_KIND,
    cursor: value.cursor,
    events,
  }
}

/** Validate browser -> host payload for the `event-detail` endpoint. */
export function parseEventDetailRequest(
  payload: unknown,
): { ok: true; value: NotificationEventDetailRequest } | { ok: false; reason: string } {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }

  const allowed = new Set(['eventId', 'includeTitle', 'includeWorkspace', 'includePreview', 'maxPreviewLength'])
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) {
      return { ok: false, reason: `unexpected field: ${key}` }
    }
  }

  if (typeof payload.eventId !== 'string' || !EVENT_ID_PATTERN.test(payload.eventId)) {
    return { ok: false, reason: 'invalid eventId' }
  }

  const checkBool = (v: unknown, name: string): { ok: true; value?: boolean } | { ok: false; reason: string } => {
    if (v === undefined) return { ok: true, value: undefined }
    if (typeof v !== 'boolean') return { ok: false, reason: `${name} must be boolean` }
    return { ok: true, value: v }
  }

  const includeTitle = checkBool(payload.includeTitle, 'includeTitle')
  if (!includeTitle.ok) return includeTitle
  const includeWorkspace = checkBool(payload.includeWorkspace, 'includeWorkspace')
  if (!includeWorkspace.ok) return includeWorkspace
  const includePreview = checkBool(payload.includePreview, 'includePreview')
  if (!includePreview.ok) return includePreview

  let maxPreviewLength: number | undefined
  if (payload.maxPreviewLength !== undefined) {
    if (
      typeof payload.maxPreviewLength !== 'number' ||
      !Number.isSafeInteger(payload.maxPreviewLength) ||
      payload.maxPreviewLength < MIN_PREVIEW_LENGTH ||
      payload.maxPreviewLength > MAX_PREVIEW_LENGTH
    ) {
      return { ok: false, reason: 'invalid maxPreviewLength' }
    }
    maxPreviewLength = payload.maxPreviewLength
  }

  return {
    ok: true,
    value: {
      eventId: payload.eventId,
      ...(includeTitle.value === undefined ? {} : { includeTitle: includeTitle.value }),
      ...(includeWorkspace.value === undefined ? {} : { includeWorkspace: includeWorkspace.value }),
      ...(includePreview.value === undefined ? {} : { includePreview: includePreview.value }),
      ...(maxPreviewLength === undefined ? {} : { maxPreviewLength }),
    },
  }
}

/** Validate host -> browser reply for the `event-detail` endpoint. */
export function parseEventDetailReply(
  value: unknown,
  expectedEventId: string,
): NotificationEventDetailReply | undefined {
  if (!isPlainRecord(value)) return undefined
  const allowed = new Set(['kind', 'eventId', 'active', 'title', 'workspaceName', 'preview'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return undefined
  }
  if (value.kind !== NOTIFICATION_EVENT_DETAIL_KIND) return undefined
  if (value.eventId !== expectedEventId) return undefined
  if (typeof value.active !== 'boolean') return undefined

  const optStr = (v: unknown, maxLen: number): { valid: boolean; value?: string } => {
    if (v === undefined) return { valid: true }
    if (typeof v !== 'string') return { valid: false }
    const trimmed = v.trim()
    if (trimmed.length === 0) return { valid: true }
    if (trimmed.length > maxLen) return { valid: false }
    return { valid: true, value: trimmed }
  }

  const title = optStr(value.title, 256)
  if (!title.valid) return undefined
  const workspaceName = optStr(value.workspaceName, 256)
  if (!workspaceName.valid) return undefined
  const preview = optStr(value.preview, MAX_PREVIEW_LENGTH * 2)
  if (!preview.valid) return undefined

  return {
    kind: NOTIFICATION_EVENT_DETAIL_KIND,
    eventId: expectedEventId,
    active: value.active,
    ...(title.value === undefined ? {} : { title: title.value }),
    ...(workspaceName.value === undefined ? {} : { workspaceName: workspaceName.value }),
    ...(preview.value === undefined ? {} : { preview: preview.value }),
  }
}

/** Validate browser -> host payload for the `session-access` endpoint. */
export function parseSessionAccessRequest(
  payload: unknown,
): { ok: true; value: NotificationSessionAccessRequest } | { ok: false; reason: string } {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }
  const keys = Object.keys(payload)
  if (keys.length !== 1 || keys[0] !== 'sessionId') {
    return { ok: false, reason: 'session-access requires only sessionId' }
  }
  if (typeof payload.sessionId !== 'string' || !SESSION_ID_PATTERN.test(payload.sessionId)) {
    return { ok: false, reason: 'invalid sessionId' }
  }
  return { ok: true, value: { sessionId: payload.sessionId } }
}

/** Validate host -> browser reply for the `session-access` endpoint. */
export function parseSessionAccessReply(
  value: unknown,
  expectedSessionId: string,
): NotificationSessionAccessReply | undefined {
  if (!isPlainRecord(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length !== 3) return undefined
  if (value.kind !== NOTIFICATION_SESSION_ACCESS_KIND) return undefined
  if (value.sessionId !== expectedSessionId) return undefined
  if (typeof value.allowed !== 'boolean') return undefined
  return {
    kind: NOTIFICATION_SESSION_ACCESS_KIND,
    sessionId: expectedSessionId,
    allowed: value.allowed,
  }
}

const DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]{16,256}$/
const ONLINE_ACK_OUTCOMES = new Set<string>(['system-requested', 'suppressed', 'expired'])

/** Validate browser -> host payload for empty push queries (`push-vapid-key`, `push-devices`). */
export function parseEmptyPushRequest(payload: unknown): { ok: true } | { ok: false; reason: string } {
  if (payload === undefined || payload === null) return { ok: true }
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be an empty object' }
  if (Object.keys(payload).length > 0) return { ok: false, reason: 'unexpected arguments' }
  return { ok: true }
}

export function parsePushVapidReply(value: unknown): NotificationPushVapidReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (Object.keys(value).length !== 2) return undefined
  if (value.kind !== NOTIFICATION_PUSH_VAPID_KIND) return undefined
  if (typeof value.publicKey !== 'string' || !BASE64URL_PATTERN.test(value.publicKey)) return undefined
  return { kind: NOTIFICATION_PUSH_VAPID_KIND, publicKey: value.publicKey }
}

export function parsePushSubscribeRequest(
  payload: unknown,
): { ok: true; value: NotificationPushSubscribeRequest } | { ok: false; reason: string } {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }
  const allowed = new Set(['deviceId', 'deviceLabel', 'endpoint', 'keys', 'allowContentWhenOffline'])
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) return { ok: false, reason: `unexpected field: ${key}` }
  }
  if (typeof payload.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(payload.deviceId)) {
    return { ok: false, reason: 'invalid deviceId' }
  }
  if (typeof payload.deviceLabel !== 'string') {
    return { ok: false, reason: 'invalid deviceLabel' }
  }
  const deviceLabel = payload.deviceLabel.trim()
  if (deviceLabel.length === 0 || deviceLabel.length > 80) {
    return { ok: false, reason: 'invalid deviceLabel length' }
  }
  if (typeof payload.endpoint !== 'string' || payload.endpoint.length === 0 || payload.endpoint.length > 2048) {
    return { ok: false, reason: 'invalid endpoint' }
  }
  if (!isPlainRecord(payload.keys)) return { ok: false, reason: 'invalid keys' }
  for (const k of Object.keys(payload.keys)) {
    if (k !== 'p256dh' && k !== 'auth') return { ok: false, reason: `unexpected key field: ${k}` }
  }
  if (typeof payload.keys.p256dh !== 'string' || !BASE64URL_PATTERN.test(payload.keys.p256dh)) {
    return { ok: false, reason: 'invalid p256dh' }
  }
  if (typeof payload.keys.auth !== 'string' || !BASE64URL_PATTERN.test(payload.keys.auth)) {
    return { ok: false, reason: 'invalid auth' }
  }
  let allowContentWhenOffline: boolean | undefined
  if (payload.allowContentWhenOffline !== undefined) {
    if (typeof payload.allowContentWhenOffline !== 'boolean') {
      return { ok: false, reason: 'allowContentWhenOffline must be boolean' }
    }
    allowContentWhenOffline = payload.allowContentWhenOffline
  }
  return {
    ok: true,
    value: {
      deviceId: payload.deviceId,
      deviceLabel,
      endpoint: payload.endpoint,
      keys: { p256dh: payload.keys.p256dh, auth: payload.keys.auth },
      ...(allowContentWhenOffline === undefined ? {} : { allowContentWhenOffline }),
    },
  }
}

export function parsePushSubscribeReply(
  value: unknown,
  expectedDeviceId?: string,
): NotificationPushSubscribeReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (Object.keys(value).length !== 3) return undefined
  if (value.kind !== NOTIFICATION_PUSH_SUBSCRIBE_KIND) return undefined
  if (typeof value.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(value.deviceId)) return undefined
  if (expectedDeviceId !== undefined && value.deviceId !== expectedDeviceId) return undefined
  if (typeof value.subscribed !== 'boolean') return undefined
  return { kind: NOTIFICATION_PUSH_SUBSCRIBE_KIND, deviceId: value.deviceId, subscribed: value.subscribed }
}

export function parsePushUnsubscribeRequest(
  payload: unknown,
): { ok: true; value: NotificationPushUnsubscribeRequest } | { ok: false; reason: string } {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }
  const keys = Object.keys(payload)
  if (keys.length !== 1 || keys[0] !== 'deviceId') {
    return { ok: false, reason: 'push-unsubscribe requires only deviceId' }
  }
  if (typeof payload.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(payload.deviceId)) {
    return { ok: false, reason: 'invalid deviceId' }
  }
  return { ok: true, value: { deviceId: payload.deviceId } }
}

export function parsePushUnsubscribeReply(
  value: unknown,
  expectedDeviceId?: string,
): NotificationPushUnsubscribeReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (Object.keys(value).length !== 3) return undefined
  if (value.kind !== NOTIFICATION_PUSH_UNSUBSCRIBE_KIND) return undefined
  if (typeof value.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(value.deviceId)) return undefined
  if (expectedDeviceId !== undefined && value.deviceId !== expectedDeviceId) return undefined
  if (typeof value.removed !== 'boolean') return undefined
  return { kind: NOTIFICATION_PUSH_UNSUBSCRIBE_KIND, deviceId: value.deviceId, removed: value.removed }
}

export function parsePushDevicesReply(value: unknown): NotificationPushDevicesReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (Object.keys(value).length !== 2) return undefined
  if (value.kind !== NOTIFICATION_PUSH_DEVICES_KIND) return undefined
  if (!Array.isArray(value.devices) || value.devices.length > 50) return undefined
  const devices: NotificationPushDeviceSummary[] = []
  for (const item of value.devices) {
    if (!isPlainRecord(item)) return undefined
    const itemKeys = Object.keys(item)
    if (itemKeys.length !== 5) return undefined
    if (typeof item.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(item.deviceId)) return undefined
    if (typeof item.deviceLabel !== 'string' || item.deviceLabel.trim().length === 0 || item.deviceLabel.length > 80) {
      return undefined
    }
    if (typeof item.createdAt !== 'number' || !Number.isFinite(item.createdAt)) return undefined
    if (typeof item.lastActiveAt !== 'number' || !Number.isFinite(item.lastActiveAt)) return undefined
    if (typeof item.allowContentWhenOffline !== 'boolean') return undefined
    devices.push({
      deviceId: item.deviceId,
      deviceLabel: item.deviceLabel,
      createdAt: item.createdAt,
      lastActiveAt: item.lastActiveAt,
      allowContentWhenOffline: item.allowContentWhenOffline,
    })
  }
  return { kind: NOTIFICATION_PUSH_DEVICES_KIND, devices }
}

export function parseOnlineAckRequest(
  payload: unknown,
): { ok: true; value: NotificationOnlineAckRequest } | { ok: false; reason: string } {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }
  const allowed = new Set(['deviceId', 'eventId', 'outcome'])
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) return { ok: false, reason: `unexpected field: ${key}` }
  }
  if (typeof payload.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(payload.deviceId)) {
    return { ok: false, reason: 'invalid deviceId' }
  }
  if (typeof payload.eventId !== 'string' || !EVENT_ID_PATTERN.test(payload.eventId)) {
    return { ok: false, reason: 'invalid eventId' }
  }
  if (typeof payload.outcome !== 'string' || !ONLINE_ACK_OUTCOMES.has(payload.outcome)) {
    return { ok: false, reason: 'invalid outcome' }
  }
  return {
    ok: true,
    value: {
      deviceId: payload.deviceId,
      eventId: payload.eventId,
      outcome: payload.outcome as OnlineAckOutcomeWire,
    },
  }
}

export function parseOnlineAckReply(value: unknown): NotificationOnlineAckReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (Object.keys(value).length !== 2) return undefined
  if (value.kind !== NOTIFICATION_ONLINE_ACK_KIND) return undefined
  if (typeof value.accepted !== 'boolean') return undefined
  return { kind: NOTIFICATION_ONLINE_ACK_KIND, accepted: value.accepted }
}

const CHANNEL_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/
const EXTERNAL_PRESETS = new Set<string>(['webhook', 'feishu', 'dingtalk', 'wecom', 'telegram'])
const EXTERNAL_PRIVACY_MODES = new Set<string>(['status-only', 'summary'])

export function parseExternalChannelTestRequest(
  payload: unknown,
): { ok: true; value: NotificationExternalChannelTestRequest } | { ok: false; reason: string } {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'payload must be a plain object' }
  const keys = Object.keys(payload)
  if (keys.length !== 1 || keys[0] !== 'channelId') {
    return { ok: false, reason: 'external-channel-test requires only channelId' }
  }
  if (typeof payload.channelId !== 'string' || !CHANNEL_ID_PATTERN.test(payload.channelId)) {
    return { ok: false, reason: 'invalid channelId' }
  }
  return { ok: true, value: { channelId: payload.channelId } }
}

export function parseExternalChannelsReply(value: unknown): NotificationExternalChannelsReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (Object.keys(value).length !== 2) return undefined
  if (value.kind !== NOTIFICATION_EXTERNAL_CHANNELS_KIND) return undefined
  if (!Array.isArray(value.channels) || value.channels.length > 50) return undefined
  const channels: NotificationExternalChannelSummary[] = []
  for (const item of value.channels) {
    if (!isPlainRecord(item)) return undefined
    if (Object.keys(item).length !== 5) return undefined
    if (typeof item.id !== 'string' || !CHANNEL_ID_PATTERN.test(item.id)) return undefined
    if (typeof item.preset !== 'string' || !EXTERNAL_PRESETS.has(item.preset)) return undefined
    if (typeof item.enabled !== 'boolean') return undefined
    if (typeof item.privacyMode !== 'string' || !EXTERNAL_PRIVACY_MODES.has(item.privacyMode)) return undefined
    if (typeof item.configured !== 'boolean') return undefined
    channels.push({
      id: item.id,
      preset: item.preset as NotificationExternalChannelSummary['preset'],
      enabled: item.enabled,
      privacyMode: item.privacyMode as NotificationExternalChannelSummary['privacyMode'],
      configured: item.configured,
    })
  }
  return { kind: NOTIFICATION_EXTERNAL_CHANNELS_KIND, channels }
}

export function parseExternalChannelTestReply(
  value: unknown,
  expectedChannelId?: string,
): NotificationExternalChannelTestReply | undefined {
  if (!isPlainRecord(value)) return undefined
  if (value.kind !== NOTIFICATION_EXTERNAL_CHANNEL_TEST_KIND) return undefined
  if (typeof value.channelId !== 'string' || !CHANNEL_ID_PATTERN.test(value.channelId)) return undefined
  if (expectedChannelId !== undefined && value.channelId !== expectedChannelId) return undefined
  if (typeof value.ok !== 'boolean') return undefined
  if (value.errorCode !== undefined && (typeof value.errorCode !== 'string' || value.errorCode.length > 64)) {
    return undefined
  }
  return {
    kind: NOTIFICATION_EXTERNAL_CHANNEL_TEST_KIND,
    channelId: value.channelId,
    ok: value.ok,
    ...(value.errorCode === undefined ? {} : { errorCode: value.errorCode }),
  }
}
