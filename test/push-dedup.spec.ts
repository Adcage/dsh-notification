import { createECDH, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeEventId, type MinimalOnlineEvent } from '../src/notification-event.ts'
import { VapidStore } from '../src/host/vapid-store.ts'
import {
  PushSubscriptionStore,
  type PushSubscriptionKeys,
} from '../src/host/push-subscriptions.ts'
import type { PushSendResult } from '../src/host/push-sender.ts'
import {
  PushCoordinator,
  type OnlineAckOutcome,
} from '../src/host/push-coordinator.ts'

const activeCoordinators: PushCoordinator[] = []

afterEach(() => {
  while (activeCoordinators.length > 0) {
    activeCoordinators.pop()?.dispose()
  }
  vi.useRealTimers()
})

function makeKeys(): PushSubscriptionKeys {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  }
}

function makeTurnEvent(
  sessionId = 'sess-1',
  turn = 1,
  kind: 'completed' | 'failed' | 'stopped' = 'completed',
): MinimalOnlineEvent {
  return {
    version: 1,
    eventId: computeEventId({ instanceKey: 'inst-1', sessionId, kind, turn }),
    sessionId,
    kind,
    turn,
    occurredAt: 1_700_000_000_000,
    durationMs: 12_000,
  }
}

function makeWaitEvent(
  sessionId = 'sess-wait',
  requestKey = 'req-approval-1',
  kind: 'question' | 'approval' | 'plan-review' = 'approval',
): MinimalOnlineEvent {
  return {
    version: 1,
    eventId: computeEventId({ instanceKey: 'inst-1', sessionId, kind, requestKey }),
    sessionId,
    kind,
    requestKey,
    occurredAt: 1_700_000_000_000,
  }
}

describe('Phase 07 (B02): PushCoordinator online/push dual-channel dedup', () => {
  const outcomes: readonly OnlineAckOutcome[] = ['system-requested', 'suppressed', 'expired']

  it.each(outcomes)(
    'sends 0 pushes when online ack (%s) arrives BEFORE scheduleEventPush',
    async (outcome) => {
      vi.useFakeTimers()
      const vapidStore = new VapidStore()
      const subscriptionStore = new PushSubscriptionStore()
      subscriptionStore.upsert('p-owner', {
        deviceId: 'dev-1',
        deviceLabel: 'Laptop',
        endpoint: 'https://push.example.test/dev-1',
        keys: makeKeys(),
      })

      const sendPush = vi.fn(async (): Promise<PushSendResult> => ({ ok: true, status: 201 }))
      const coordinator = new PushCoordinator({
        vapidStore,
        subscriptionStore,
        sendPush,
        onlineAckWindowMs: 1500,
        canReadSession: () => true,
      })
      activeCoordinators.push(coordinator)

      const event = makeTurnEvent('sess-1', 1)
      coordinator.recordOnlineAck('p-owner', 'dev-1', event.eventId, outcome)
      coordinator.scheduleEventPush({
        principalKey: 'p-owner',
        principal: { kind: 'owner' },
        event,
      })

      await vi.advanceTimersByTimeAsync(2000)
      await coordinator.waitForIdle()
      expect(sendPush).not.toHaveBeenCalled()
    },
  )

  it.each(outcomes)(
    'cancels pending push timer when online ack (%s) arrives DURING onlineAckWindowMs',
    async (outcome) => {
      vi.useFakeTimers()
      const vapidStore = new VapidStore()
      const subscriptionStore = new PushSubscriptionStore()
      subscriptionStore.upsert('p-owner', {
        deviceId: 'dev-1',
        deviceLabel: 'Laptop',
        endpoint: 'https://push.example.test/dev-1',
        keys: makeKeys(),
      })

      const sendPush = vi.fn(async (): Promise<PushSendResult> => ({ ok: true, status: 201 }))
      const coordinator = new PushCoordinator({
        vapidStore,
        subscriptionStore,
        sendPush,
        onlineAckWindowMs: 1500,
        canReadSession: () => true,
      })
      activeCoordinators.push(coordinator)

      const event = makeTurnEvent('sess-1', 2)
      coordinator.scheduleEventPush({
        principalKey: 'p-owner',
        principal: { kind: 'owner' },
        event,
      })

      await vi.advanceTimersByTimeAsync(750)
      coordinator.recordOnlineAck('p-owner', 'dev-1', event.eventId, outcome)

      await vi.advanceTimersByTimeAsync(2000)
      await coordinator.waitForIdle()
      expect(sendPush).not.toHaveBeenCalled()
    },
  )

  it('sends exactly 1 push to an offline device while skipping an online-acked sibling device', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-online',
      deviceLabel: 'Desktop Chrome',
      endpoint: 'https://push.example.test/dev-online',
      keys: makeKeys(),
    })
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-offline',
      deviceLabel: 'Android Phone',
      endpoint: 'https://push.example.test/dev-offline',
      keys: makeKeys(),
    })

    const sent: Array<{ endpoint: string; payload: Record<string, unknown> }> = []
    const sendPush = vi.fn(
      async (
        sub: { readonly endpoint: string; readonly keys: PushSubscriptionKeys },
        payload: Record<string, unknown>,
      ): Promise<PushSendResult> => {
        sent.push({ endpoint: sub.endpoint, payload })
        return { ok: true, status: 201 }
      },
    )

    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 1500,
      canReadSession: () => true,
    })
    activeCoordinators.push(coordinator)

    const event = makeTurnEvent('sess-42', 3)
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event,
      locale: 'zh',
    })

    // Only dev-online acknowledges
    await vi.advanceTimersByTimeAsync(400)
    coordinator.recordOnlineAck('p-owner', 'dev-online', event.eventId, 'system-requested')

    // Not yet sent before window elapses
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toHaveLength(0)

    // Window elapses -> dev-offline receives exactly 1 push
    await vi.advanceTimersByTimeAsync(200)
    await coordinator.waitForIdle()

    expect(sent).toHaveLength(1)
    expect(sent[0]?.endpoint).toBe('https://push.example.test/dev-offline')
    expect(sent[0]?.payload.tag).toBe(`dsh-notification:${event.eventId}`)
    expect(sent[0]?.payload.data).toEqual({
      plugin: 'dsh-notification',
      kind: 'completed',
      eventId: event.eventId,
      sessionId: 'sess-42',
      clickId: expect.any(String),
    })

    // Re-scheduling the exact same event does not duplicate push
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event,
      locale: 'zh',
    })
    await vi.advanceTimersByTimeAsync(2000)
    await coordinator.waitForIdle()
    expect(sent).toHaveLength(1)
  })

  it('enforces offline privacy: sends generic notice with zero canary leakage unless hideContentGlobal !== true AND allowContentWhenOffline === true', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()

    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-private',
      deviceLabel: 'Default Private Phone',
      endpoint: 'https://push.example.test/private',
      keys: makeKeys(),
      allowContentWhenOffline: false,
    })
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-opted-in',
      deviceLabel: 'Opted-In Phone',
      endpoint: 'https://push.example.test/opted-in',
      keys: makeKeys(),
      allowContentWhenOffline: true,
    })

    const sent: Array<{ endpoint: string; payload: Record<string, unknown> }> = []
    const sendPush = vi.fn(
      async (
        sub: { readonly endpoint: string; readonly keys: PushSubscriptionKeys },
        payload: Record<string, unknown>,
      ): Promise<PushSendResult> => {
        sent.push({ endpoint: sub.endpoint, payload })
        return { ok: true, status: 201 }
      },
    )

    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 100,
      canReadSession: () => true,
    })
    activeCoordinators.push(coordinator)

    const canaryTitle = 'CANARY_SECRET_SESSION_TITLE'
    const canaryWorkspace = 'CANARY_SECRET_WORKSPACE'
    const canaryPreview = 'CANARY_SECRET_PREVIEW_BODY'

    // Case 1: hideContentGlobal = false -> dev-private gets generic ZH notice, dev-opted-in gets formatted content
    const event1 = makeTurnEvent('sess-priv-1', 1)
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: event1,
      locale: 'zh',
      hideContentGlobal: false,
      sessionTitle: canaryTitle,
      workspaceName: canaryWorkspace,
      preview: canaryPreview,
    })
    await vi.advanceTimersByTimeAsync(150)
    await coordinator.waitForIdle()

    expect(sent).toHaveLength(2)
    const privateMsg = sent.find((s) => s.endpoint.endsWith('/private'))
    const optedInMsg = sent.find((s) => s.endpoint.endsWith('/opted-in'))
    expect(privateMsg?.payload.title).toBe('DSH 新提醒')
    expect(privateMsg?.payload.body).toBe('你有一条新的会话提醒。')
    const privateJson = JSON.stringify(privateMsg?.payload)
    expect(privateJson).not.toContain(canaryTitle)
    expect(privateJson).not.toContain(canaryWorkspace)
    expect(privateJson).not.toContain(canaryPreview)

    expect(String(optedInMsg?.payload.title)).toContain(canaryTitle)
    expect(String(optedInMsg?.payload.body)).toContain(canaryPreview)

    // Case 2: hideContentGlobal = true -> EVEN dev-opted-in gets generic EN notice with ZERO canary leakage
    sent.length = 0
    const event2 = makeTurnEvent('sess-priv-2', 2, 'failed')
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: event2,
      locale: 'en',
      hideContentGlobal: true,
      sessionTitle: canaryTitle,
      workspaceName: canaryWorkspace,
      preview: 'Error: CANARY_RAW_ERROR_STACK at C:\\secret\\file.ts:1:1',
    })
    await vi.advanceTimersByTimeAsync(150)
    await coordinator.waitForIdle()

    expect(sent).toHaveLength(2)
    for (const item of sent) {
      const json = JSON.stringify(item.payload)
      expect(json).not.toContain(canaryTitle)
      expect(json).not.toContain(canaryWorkspace)
      expect(json).not.toContain('CANARY_RAW_ERROR_STACK')
      expect(item.payload.title).toBe('DSH New Alert')
      expect(item.payload.body).toBe('You have a new session notification.')
    }
  })

  it('fails closed (0 pushes) when session ACL is revoked or throws at send time', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()
    subscriptionStore.upsert('p-guest', {
      deviceId: 'dev-guest',
      deviceLabel: 'Guest Device',
      endpoint: 'https://push.example.test/guest',
      keys: makeKeys(),
    })

    let allowed = true
    const sendPush = vi.fn(async (): Promise<PushSendResult> => ({ ok: true, status: 201 }))
    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 500,
      canReadSession: () => {
        if (!allowed) return false
        return true
      },
    })
    activeCoordinators.push(coordinator)

    const event = makeTurnEvent('sess-revoked', 1)
    coordinator.scheduleEventPush({
      principalKey: 'p-guest',
      principal: { kind: 'guest' },
      event,
    })

    // Revoke session ACL before ack window expires
    await vi.advanceTimersByTimeAsync(200)
    allowed = false

    await vi.advanceTimersByTimeAsync(500)
    await coordinator.waitForIdle()
    expect(sendPush).not.toHaveBeenCalled()

    // Also fail closed when canReadSession throws
    const throwingCoordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 100,
      canReadSession: () => {
        throw new Error('acl store unavailable')
      },
    })
    activeCoordinators.push(throwingCoordinator)

    throwingCoordinator.scheduleEventPush({
      principalKey: 'p-guest',
      principal: { kind: 'guest' },
      event: makeTurnEvent('sess-revoked', 2),
    })
    await vi.advanceTimersByTimeAsync(200)
    await throwingCoordinator.waitForIdle()
    expect(sendPush).not.toHaveBeenCalled()
  })

  it('fails closed (0 pushes) when a wait event expires before the push timer fires', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-1',
      deviceLabel: 'Phone',
      endpoint: 'https://push.example.test/phone',
      keys: makeKeys(),
    })

    let active = true
    const sendPush = vi.fn(async (): Promise<PushSendResult> => ({ ok: true, status: 201 }))
    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 500,
      canReadSession: () => true,
      isEventStillActive: () => active,
    })
    activeCoordinators.push(coordinator)

    const waitEvent = makeWaitEvent('sess-wait-1', 'req-1', 'approval')
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: waitEvent,
    })

    await vi.advanceTimersByTimeAsync(200)
    active = false

    await vi.advanceTimersByTimeAsync(500)
    await coordinator.waitForIdle()
    expect(sendPush).not.toHaveBeenCalled()

    // Also fail closed when subscription is removed during the ack window
    active = true
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: makeWaitEvent('sess-wait-2', 'req-2', 'question'),
    })
    await vi.advanceTimersByTimeAsync(100)
    subscriptionStore.remove('p-owner', 'dev-1')
    await vi.advanceTimersByTimeAsync(500)
    await coordinator.waitForIdle()
    expect(sendPush).not.toHaveBeenCalled()
  })

  it('automatically removes device subscription from store when sendPush returns gone: true (404/410)', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-stale',
      deviceLabel: 'Stale Browser',
      endpoint: 'https://push.example.test/stale',
      keys: makeKeys(),
    })

    const sendPush = vi.fn(
      async (): Promise<PushSendResult> => ({
        ok: false,
        status: 410,
        gone: true,
        errorCode: 'push_subscription_gone',
      }),
    )

    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 100,
      canReadSession: () => true,
    })
    activeCoordinators.push(coordinator)

    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: makeTurnEvent('sess-1', 1),
    })

    await vi.advanceTimersByTimeAsync(150)
    await coordinator.waitForIdle()

    expect(sendPush).toHaveBeenCalledTimes(1)
    expect(subscriptionStore.listDevices('p-owner')).toEqual([])

    // Subsequent events will not attempt to push to the removed device
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: makeTurnEvent('sess-1', 2),
    })
    await vi.advanceTimersByTimeAsync(150)
    await coordinator.waitForIdle()
    expect(sendPush).toHaveBeenCalledTimes(1)
  })

  it('dispose cancels all pending timers cleanly so no pushes fire afterwards', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-1',
      deviceLabel: 'Phone',
      endpoint: 'https://push.example.test/phone',
      keys: makeKeys(),
    })

    const sendPush = vi.fn(async (): Promise<PushSendResult> => ({ ok: true, status: 201 }))
    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      onlineAckWindowMs: 1500,
      canReadSession: () => true,
    })

    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event: makeTurnEvent('sess-1', 1),
    })

    await vi.advanceTimersByTimeAsync(500)
    coordinator.dispose()

    await vi.advanceTimersByTimeAsync(5000)
    await coordinator.waitForIdle()
    expect(sendPush).not.toHaveBeenCalled()
  })

  it('default onlineAckWindowMs tolerates background-tab throttling (ack at 2500ms cancels push)', async () => {
    vi.useFakeTimers()
    const vapidStore = new VapidStore()
    const subscriptionStore = new PushSubscriptionStore()
    subscriptionStore.upsert('p-owner', {
      deviceId: 'dev-bg',
      deviceLabel: 'Background Chrome',
      endpoint: 'https://push.example.test/bg-tab',
      keys: makeKeys(),
    })

    const sendPush = vi.fn(async (): Promise<PushSendResult> => ({ ok: true, status: 201 }))
    const coordinator = new PushCoordinator({
      vapidStore,
      subscriptionStore,
      sendPush,
      canReadSession: () => true,
    })
    activeCoordinators.push(coordinator)

    const event = makeTurnEvent('sess-bg', 1)
    coordinator.scheduleEventPush({
      principalKey: 'p-owner',
      principal: { kind: 'owner' },
      event,
    })

    await vi.advanceTimersByTimeAsync(2500)
    coordinator.recordOnlineAck('p-owner', 'dev-bg', event.eventId, 'system-requested')

    await vi.advanceTimersByTimeAsync(5000)
    await coordinator.waitForIdle()
    expect(sendPush).not.toHaveBeenCalled()
  })
})
