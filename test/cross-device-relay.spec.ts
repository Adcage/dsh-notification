import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MinimalOnlineEvent, NotificationEventKind } from '../src/notification-event.ts'
import {
  CrossDeviceCompensationCoordinator,
  type CrossDeviceCompensationOptions,
} from '../src/host/cross-device-relay.ts'

function makeEvent(
  eventId: string,
  sessionId = 'sess-1',
  kind: NotificationEventKind = 'completed',
): MinimalOnlineEvent {
  if (kind === 'question' || kind === 'approval' || kind === 'plan-review') {
    return {
      version: 1,
      eventId,
      sessionId,
      kind,
      requestKey: `req-${eventId}`,
      occurredAt: 1_700_000_000_000,
    }
  }
  return {
    version: 1,
    eventId,
    sessionId,
    kind,
    turn: 1,
    occurredAt: 1_700_000_000_000,
  }
}

describe('Phase 08: CrossDeviceCompensationCoordinator', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does NOTHING when config is omitted or enabled is false (default OFF)', () => {
    const onCompensate = vi.fn()
    const coordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => true,
      onCompensate,
    })

    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: makeEvent('v1:evt-off-1'),
      originDeviceId: 'dev-pc',
    })
    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: makeEvent('v1:evt-off-2'),
      originDeviceId: 'dev-pc',
      config: { enabled: false, delaySeconds: 10 },
    })

    vi.advanceTimersByTime(600_000)
    expect(onCompensate).not.toHaveBeenCalled()
    coordinator.dispose()
  })

  it('triggers onCompensate once after the configured delay and clamps delaySeconds into 5..600s', () => {
    const onCompensate = vi.fn()
    const coordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => true,
      onCompensate,
    })

    const evtLow = makeEvent('v1:evt-low')
    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: evtLow,
      originDeviceId: 'dev-pc',
      config: { enabled: true, delaySeconds: 1 }, // clamped to 5s
    })

    // Duplicate schedule for the same (principalKey, eventId) must not create a second trigger
    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: evtLow,
      originDeviceId: 'dev-pc',
      config: { enabled: true, delaySeconds: 5 },
    })

    vi.advanceTimersByTime(4_999)
    expect(onCompensate).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onCompensate).toHaveBeenCalledTimes(1)
    expect(onCompensate).toHaveBeenCalledWith({
      principalKey: 'user:alice',
      event: evtLow,
      originDeviceId: 'dev-pc',
    })

    // High value clamped to 600s
    const evtHigh = makeEvent('v1:evt-high')
    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: evtHigh,
      config: { enabled: true, delaySeconds: 9_999 }, // clamped to 600s
    })

    vi.advanceTimersByTime(599_999)
    expect(onCompensate).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    expect(onCompensate).toHaveBeenCalledTimes(2)
    expect(onCompensate).toHaveBeenLastCalledWith({
      principalKey: 'user:alice',
      event: evtHigh,
    })

    coordinator.dispose()
  })

  it('cancels all pending compensations for (principalKey, sessionId) on markSessionViewed without touching others', () => {
    const onCompensate = vi.fn()
    const coordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => true,
      onCompensate,
    })

    const aliceSess1A = makeEvent('v1:evt-a1', 'sess-1')
    const aliceSess1B = makeEvent('v1:evt-a2', 'sess-1')
    const aliceSess2 = makeEvent('v1:evt-a3', 'sess-2')
    const bobSess1 = makeEvent('v1:evt-b1', 'sess-1')

    for (const [principalKey, event] of [
      ['user:alice', aliceSess1A],
      ['user:alice', aliceSess1B],
      ['user:alice', aliceSess2],
      ['user:bob', bobSess1],
    ] as const) {
      coordinator.scheduleIfEnabled({
        principalKey,
        principal: { id: principalKey },
        event,
        config: { enabled: true, delaySeconds: 30 },
      })
    }

    vi.advanceTimersByTime(10_000)
    coordinator.markSessionViewed('user:alice', 'sess-1')

    vi.advanceTimersByTime(25_000)
    expect(onCompensate).toHaveBeenCalledTimes(2)
    const calledIds = onCompensate.mock.calls.map((c) => c[0].event.eventId).sort()
    expect(calledIds).toEqual(['v1:evt-a3', 'v1:evt-b1'])

    coordinator.dispose()
  })

  it('cancels only the specific pending compensation on markEventHandled (e.g. notification clicked)', () => {
    const onCompensate = vi.fn()
    const coordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => true,
      onCompensate,
    })

    const evt1 = makeEvent('v1:evt-1', 'sess-1')
    const evt2 = makeEvent('v1:evt-2', 'sess-1')

    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: evt1,
      config: { enabled: true, delaySeconds: 20 },
    })
    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: evt2,
      config: { enabled: true, delaySeconds: 20 },
    })

    vi.advanceTimersByTime(5_000)
    coordinator.markEventHandled('user:alice', 'v1:evt-1')

    vi.advanceTimersByTime(20_000)
    expect(onCompensate).toHaveBeenCalledTimes(1)
    expect(onCompensate).toHaveBeenCalledWith({
      principalKey: 'user:alice',
      event: evt2,
    })

    coordinator.dispose()
  })

  it('fails closed when canReadSession denies or throws at timer fire time', () => {
    let allowRead = true
    const onCompensate = vi.fn()
    const coordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => {
        if (!allowRead) return false
        return true
      },
      onCompensate,
    })

    coordinator.scheduleIfEnabled({
      principalKey: 'user:guest',
      principal: { id: 'guest' },
      event: makeEvent('v1:evt-acl', 'sess-secret', 'approval'),
      config: { enabled: true, delaySeconds: 10 },
    })

    // Access revoked before timer fires
    allowRead = false
    vi.advanceTimersByTime(15_000)
    expect(onCompensate).not.toHaveBeenCalled()

    // Throwing ACL check also fails closed
    const throwingCoordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => {
        throw new Error('acl failure')
      },
      onCompensate,
    })
    throwingCoordinator.scheduleIfEnabled({
      principalKey: 'user:guest',
      principal: { id: 'guest' },
      event: makeEvent('v1:evt-acl-throw', 'sess-secret'),
      config: { enabled: true, delaySeconds: 10 },
    })
    vi.advanceTimersByTime(15_000)
    expect(onCompensate).not.toHaveBeenCalled()

    coordinator.dispose()
    throwingCoordinator.dispose()
  })

  it('fails closed when isEventStillActive returns false or throws at timer fire time', () => {
    let active = true
    const onCompensate = vi.fn()
    const options: CrossDeviceCompensationOptions = {
      canReadSession: () => true,
      isEventStillActive: () => active,
      onCompensate,
      defaultDelaySeconds: 15,
      now: () => Date.now(),
    }
    const coordinator = new CrossDeviceCompensationCoordinator(options)

    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: makeEvent('v1:evt-exp', 'sess-1', 'question'),
      config: { enabled: true, delaySeconds: 10 },
    })

    active = false
    vi.advanceTimersByTime(15_000)
    expect(onCompensate).not.toHaveBeenCalled()

    // Throwing liveness check also fails closed
    const throwingCoordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => true,
      isEventStillActive: () => {
        throw new Error('liveness error')
      },
      onCompensate,
    })
    throwingCoordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: makeEvent('v1:evt-exp-throw', 'sess-1', 'question'),
      config: { enabled: true, delaySeconds: 10 },
    })
    vi.advanceTimersByTime(15_000)
    expect(onCompensate).not.toHaveBeenCalled()

    coordinator.dispose()
    throwingCoordinator.dispose()
  })

  it('clears all pending timers on dispose and ignores subsequent schedules', () => {
    const onCompensate = vi.fn()
    const coordinator = new CrossDeviceCompensationCoordinator({
      canReadSession: () => true,
      onCompensate,
    })

    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: makeEvent('v1:evt-d1', 'sess-1'),
      config: { enabled: true, delaySeconds: 10 },
    })
    coordinator.scheduleIfEnabled({
      principalKey: 'user:bob',
      principal: { id: 'bob' },
      event: makeEvent('v1:evt-d2', 'sess-2'),
      config: { enabled: true, delaySeconds: 20 },
    })

    coordinator.dispose()

    // Scheduling after dispose must be ignored
    coordinator.scheduleIfEnabled({
      principalKey: 'user:alice',
      principal: { id: 'alice' },
      event: makeEvent('v1:evt-d3', 'sess-1'),
      config: { enabled: true, delaySeconds: 5 },
    })

    vi.advanceTimersByTime(600_000)
    expect(onCompensate).not.toHaveBeenCalled()
  })
})
