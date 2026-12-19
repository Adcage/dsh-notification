/**
 * Online / Web Push dual-channel deduplication coordinator (B02).
 *
 * Waits for a short online-acknowledgement window before dispatching Web Push
 * to subscribed devices, cancels pending pushes immediately when an online ack
 * ('system-requested' | 'suppressed' | 'expired') arrives, enforces strict
 * fail-closed ACL and liveness checks at send time, guarantees zero content
 * leakage when offline privacy is not explicitly permitted, and auto-removes
 * expired (404/410) push subscriptions.
 */

import {
  DEFAULT_PREVIEW_LENGTH,
  buildNotificationContent,
} from '../notification-content.ts'
import type {
  MinimalOnlineEvent,
  NotificationEventKind,
} from '../notification-event.ts'
import { PLUGIN_ID } from '../protocol.ts'
import { sendWebPush, type PushSendResult } from './push-sender.ts'
import type {
  PushSubscriptionKeys,
  PushSubscriptionStore,
  StoredPushSubscription,
} from './push-subscriptions.ts'
import type { VapidKeyPair, VapidStore } from './vapid-store.ts'

export type OnlineAckOutcome = 'system-requested' | 'suppressed' | 'expired'

export type OfflinePushClickData = {
  readonly plugin: typeof PLUGIN_ID
  readonly kind: NotificationEventKind
  readonly eventId: string
  readonly sessionId: string
  readonly clickId: string
}

export type OfflinePushPayload = {
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly data: OfflinePushClickData
}

export interface FormatOfflinePayloadParams {
  readonly event: MinimalOnlineEvent
  readonly locale: 'zh' | 'en'
  readonly allowContent: boolean
  readonly tag: string
  readonly data: OfflinePushClickData
  readonly sessionTitle?: string
  readonly workspaceName?: string
  readonly preview?: string
}

export interface ScheduleEventPushParams {
  readonly principalKey: string
  readonly principal: unknown
  readonly event: MinimalOnlineEvent
  readonly locale?: 'zh' | 'en'
  readonly hideContentGlobal?: boolean
  readonly sessionTitle?: string
  readonly workspaceName?: string
  readonly preview?: string
}

export type PushSendFn = (
  subscription: { readonly endpoint: string; readonly keys: PushSubscriptionKeys },
  payload: Record<string, unknown>,
  vapid: VapidKeyPair,
) => Promise<PushSendResult>

export interface PushCoordinatorOptions {
  readonly vapidStore: VapidStore
  readonly subscriptionStore: PushSubscriptionStore
  readonly sendPush?: PushSendFn
  readonly onlineAckWindowMs?: number
  readonly ackTtlMs?: number
  readonly now?: () => number
  readonly canReadSession: (
    principal: unknown,
    sessionId: string,
    kind: NotificationEventKind,
  ) => boolean
  readonly isEventStillActive?: (eventId: string) => boolean
  readonly formatOfflinePayload?: (params: FormatOfflinePayloadParams) => OfflinePushPayload
}

interface AckRecord {
  readonly outcome: OnlineAckOutcome
  readonly expiresAt: number
}

const DEFAULT_ONLINE_ACK_WINDOW_MS = 1500
const DEFAULT_ACK_TTL_MS = 600_000
const MAX_TRACKED_ENTRIES = 5000

const GENERIC_OFFLINE_NOTICE = {
  zh: {
    title: 'DSH 新提醒',
    body: '你有一条新的会话提醒。',
  },
  en: {
    title: 'DSH New Alert',
    body: 'You have a new session notification.',
  },
} as const

function makeTripleKey(principalKey: string, deviceId: string, eventId: string): string {
  return `${principalKey}\0${deviceId}\0${eventId}`
}

function buildClickId(eventId: string, deviceId: string): string {
  return `push:${eventId.slice(0, 64)}:${deviceId.slice(0, 56)}`
}

function defaultFormatOfflinePayload(params: FormatOfflinePayloadParams): OfflinePushPayload {
  if (!params.allowContent) {
    const notice = GENERIC_OFFLINE_NOTICE[params.locale]
    return {
      title: notice.title,
      body: notice.body,
      tag: params.tag,
      data: params.data,
    }
  }

  const formatted = buildNotificationContent(
    {
      ...params.event,
      ...(params.sessionTitle === undefined ? {} : { title: params.sessionTitle }),
      ...(params.workspaceName === undefined ? {} : { workspaceName: params.workspaceName }),
      ...(params.preview === undefined ? {} : { preview: params.preview }),
    },
    {
      hideContent: false,
      showWorkspaceName: Boolean(params.workspaceName),
      showPreview: Boolean(params.preview),
      previewLength: DEFAULT_PREVIEW_LENGTH,
      locale: params.locale,
    },
  )

  return {
    title: formatted.title,
    body: formatted.body,
    tag: params.tag,
    data: params.data,
  }
}

export class PushCoordinator {
  private readonly vapidStore: VapidStore
  private readonly subscriptionStore: PushSubscriptionStore
  private readonly sendPush: PushSendFn
  private readonly onlineAckWindowMs: number
  private readonly ackTtlMs: number
  private readonly now: () => number
  private readonly canReadSession: (
    principal: unknown,
    sessionId: string,
    kind: NotificationEventKind,
  ) => boolean
  private readonly isEventStillActive?: (eventId: string) => boolean
  private readonly formatOfflinePayload: (params: FormatOfflinePayloadParams) => OfflinePushPayload

  private readonly acks = new Map<string, AckRecord>()
  private readonly dispatched = new Map<string, number>()
  private readonly pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly idleWaiters = new Set<() => void>()
  private inFlightCount = 0
  private disposed = false

  constructor(options: PushCoordinatorOptions) {
    this.vapidStore = options.vapidStore
    this.subscriptionStore = options.subscriptionStore
    this.sendPush = options.sendPush ?? sendWebPush

    const windowMs = options.onlineAckWindowMs ?? DEFAULT_ONLINE_ACK_WINDOW_MS
    if (!Number.isFinite(windowMs) || windowMs < 0) {
      throw new Error('onlineAckWindowMs must be a non-negative finite number')
    }
    this.onlineAckWindowMs = windowMs

    const ttlMs = options.ackTtlMs ?? DEFAULT_ACK_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error('ackTtlMs must be a positive finite number')
    }
    this.ackTtlMs = ttlMs

    this.now = options.now ?? (() => Date.now())
    this.canReadSession = options.canReadSession
    this.isEventStillActive = options.isEventStillActive
    this.formatOfflinePayload = options.formatOfflinePayload ?? defaultFormatOfflinePayload
  }

  recordOnlineAck(
    principalKey: string,
    deviceId: string,
    eventId: string,
    outcome: OnlineAckOutcome,
  ): void {
    const nowMs = this.now()
    this.pruneExpired(nowMs)

    const key = makeTripleKey(principalKey, deviceId, eventId)
    this.acks.set(key, {
      outcome,
      expiresAt: nowMs + this.ackTtlMs,
    })
    this.trimMap(this.acks)

    const pending = this.pendingTimers.get(key)
    if (pending !== undefined) {
      clearTimeout(pending)
      this.pendingTimers.delete(key)
      this.notifyIdleIfReady()
    }
  }

  scheduleEventPush(params: ScheduleEventPushParams): void {
    if (this.disposed) return

    const nowMs = this.now()
    this.pruneExpired(nowMs)

    const subscriptions = this.subscriptionStore.listSubscriptions(params.principalKey)
    if (subscriptions.length === 0) return

    for (const sub of subscriptions) {
      const key = makeTripleKey(params.principalKey, sub.deviceId, params.event.eventId)
      if (this.isAcked(key, nowMs)) continue
      if (this.isDispatched(key, nowMs)) continue
      if (this.pendingTimers.has(key)) continue

      const timer = setTimeout(() => {
        this.pendingTimers.delete(key)
        this.startDispatch(key, sub.deviceId, params)
      }, this.onlineAckWindowMs)

      this.pendingTimers.set(key, timer)
    }
  }

  waitForIdle(): Promise<void> {
    if (this.pendingTimers.size === 0 && this.inFlightCount === 0) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.add(resolve)
    })
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.pendingTimers.values()) {
      clearTimeout(timer)
    }
    this.pendingTimers.clear()
    this.notifyIdleIfReady()
  }

  private startDispatch(
    key: string,
    deviceId: string,
    params: ScheduleEventPushParams,
  ): void {
    this.inFlightCount += 1
    void this.dispatchToDevice(key, deviceId, params).finally(() => {
      this.inFlightCount -= 1
      this.notifyIdleIfReady()
    })
  }

  private async dispatchToDevice(
    key: string,
    deviceId: string,
    params: ScheduleEventPushParams,
  ): Promise<void> {
    if (this.disposed) return

    const nowMs = this.now()
    this.pruneExpired(nowMs)

    // 1. Re-check online acknowledgement and prior dispatch
    if (this.isAcked(key, nowMs) || this.isDispatched(key, nowMs)) {
      return
    }

    // 2. Re-check subscription still exists in store
    const currentSub = this.subscriptionStore.getSubscription(params.principalKey, deviceId)
    if (!currentSub) {
      return
    }

    // 3. Re-check session ACL (strict fail-closed)
    if (!this.safeCanReadSession(params.principal, params.event.sessionId, params.event.kind)) {
      return
    }

    // 4. Re-check event liveness (strict fail-closed)
    if (!this.safeIsEventStillActive(params.event.eventId)) {
      return
    }

    // 5. Load VAPID keypair
    let vapid: VapidKeyPair
    try {
      vapid = await this.vapidStore.getKeyPair()
    } catch {
      return
    }

    // 6. Re-check disposal, ack, and subscription after async boundary
    const postLoadNow = this.now()
    if (this.disposed || this.isAcked(key, postLoadNow)) {
      return
    }
    const freshSub = this.subscriptionStore.getSubscription(params.principalKey, deviceId)
    if (!freshSub) {
      return
    }

    // 7. Build privacy-enforced payload
    const payload = this.buildPayload(params, freshSub)

    // Mark dispatched before sending to prevent duplicate sends from concurrent triggers
    this.dispatched.set(key, postLoadNow + this.ackTtlMs)
    this.trimMap(this.dispatched)

    let result: PushSendResult
    try {
      result = await this.sendPush(freshSub, payload, vapid)
    } catch {
      return
    }

    // 8. Auto-remove gone (404/410) subscriptions
    if (!result.ok && result.gone) {
      const latest = this.subscriptionStore.getSubscription(params.principalKey, deviceId)
      if (latest && latest.endpoint === freshSub.endpoint) {
        this.subscriptionStore.remove(params.principalKey, deviceId)
      }
    }
  }

  private buildPayload(
    params: ScheduleEventPushParams,
    subscription: StoredPushSubscription,
  ): OfflinePushPayload {
    const locale: 'zh' | 'en' = params.locale === 'en' ? 'en' : 'zh'
    const allowContent =
      params.hideContentGlobal !== true && subscription.allowContentWhenOffline === true

    const tag = `${PLUGIN_ID}:${params.event.eventId}`
    const data: OfflinePushClickData = {
      plugin: PLUGIN_ID,
      kind: params.event.kind,
      eventId: params.event.eventId,
      sessionId: params.event.sessionId,
      clickId: buildClickId(params.event.eventId, subscription.deviceId),
    }

    return this.formatOfflinePayload({
      event: params.event,
      locale,
      allowContent,
      tag,
      data,
      ...(allowContent && params.sessionTitle !== undefined
        ? { sessionTitle: params.sessionTitle }
        : {}),
      ...(allowContent && params.workspaceName !== undefined
        ? { workspaceName: params.workspaceName }
        : {}),
      ...(allowContent && params.preview !== undefined ? { preview: params.preview } : {}),
    })
  }

  private safeCanReadSession(
    principal: unknown,
    sessionId: string,
    kind: NotificationEventKind,
  ): boolean {
    try {
      return this.canReadSession(principal, sessionId, kind) === true
    } catch {
      return false
    }
  }

  private safeIsEventStillActive(eventId: string): boolean {
    if (!this.isEventStillActive) return true
    try {
      return this.isEventStillActive(eventId) === true
    } catch {
      return false
    }
  }

  private isAcked(key: string, nowMs: number): boolean {
    const record = this.acks.get(key)
    if (!record) return false
    if (record.expiresAt <= nowMs) {
      this.acks.delete(key)
      return false
    }
    return true
  }

  private isDispatched(key: string, nowMs: number): boolean {
    const expiresAt = this.dispatched.get(key)
    if (expiresAt === undefined) return false
    if (expiresAt <= nowMs) {
      this.dispatched.delete(key)
      return false
    }
    return true
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, record] of this.acks.entries()) {
      if (record.expiresAt <= nowMs) {
        this.acks.delete(key)
      }
    }
    for (const [key, expiresAt] of this.dispatched.entries()) {
      if (expiresAt <= nowMs) {
        this.dispatched.delete(key)
      }
    }
  }

  private trimMap<V>(map: Map<string, V>): void {
    while (map.size > MAX_TRACKED_ENTRIES) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }

  private notifyIdleIfReady(): void {
    if (this.pendingTimers.size !== 0 || this.inFlightCount !== 0) return
    if (this.idleWaiters.size === 0) return
    const waiters = Array.from(this.idleWaiters)
    this.idleWaiters.clear()
    for (const resolve of waiters) {
      resolve()
    }
  }
}
