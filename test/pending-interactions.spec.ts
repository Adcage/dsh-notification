import { describe, expect, it } from 'vitest'
import { computeEventId, parseMinimalOnlineEvent } from '../src/notification-event.ts'
import {
  PendingInteractionObserver,
  type PendingInteractionLike,
} from '../src/client/pending-interactions.ts'

function mapOf(items: readonly PendingInteractionLike[]): ReadonlyMap<string, PendingInteractionLike> {
  return new Map(items.map((item) => [item.sessionId, item]))
}

describe('T03: PendingInteractionObserver', () => {
  it('establishes baseline on constructor initialSnapshot or first observe without emitting existing items', () => {
    const qExisting: PendingInteractionLike = {
      key: 'q1',
      kind: 'question',
      sessionId: 'sess-1',
    }

    // Variant A: initialSnapshot passed to constructor
    const observerA = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      initialSnapshot: mapOf([qExisting]),
      now: () => 1_000,
    })
    expect(observerA.isStillPending('sess-1', 'q1')).toBe(true)
    expect(observerA.observe(mapOf([qExisting]))).toEqual([])

    // Variant B: no initialSnapshot -> first observe() only establishes baseline
    const observerB = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      now: () => 1_000,
    })
    expect(observerB.observe(mapOf([qExisting]))).toEqual([])
    expect(observerB.isStillPending('sess-1', 'q1')).toBe(true)
    expect(observerB.observe(mapOf([qExisting]))).toEqual([])
  })

  it('handles q1 -> q1 (refresh no-op) and q1 -> q2 (distinct new event with deterministic eventId)', () => {
    let clock = 2_000
    const observer = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      initialSnapshot: mapOf([]),
      now: () => clock,
    })

    const q1: PendingInteractionLike = { key: 'q1', kind: 'question', sessionId: 'sess-1' }
    const q2: PendingInteractionLike = { key: 'q2', kind: 'question', sessionId: 'sess-1' }

    const first = observer.observe(mapOf([q1]))
    expect(first).toHaveLength(1)
    expect(parseMinimalOnlineEvent(first[0]).ok).toBe(true)
    expect(first[0]).toEqual({
      version: 1,
      eventId: computeEventId({ instanceKey: 'inst-1', sessionId: 'sess-1', kind: 'question', requestKey: 'q1' }),
      sessionId: 'sess-1',
      kind: 'question',
      requestKey: 'q1',
      occurredAt: 2_000,
    })

    // Refresh same q1 (even as new object reference) -> does NOT re-emit
    clock = 2_100
    expect(observer.observe(mapOf([{ ...q1 }]))).toEqual([])

    // New q2 -> emits with distinct eventId
    clock = 2_200
    const second = observer.observe(mapOf([q2]))
    expect(second).toHaveLength(1)
    expect(second[0]?.eventId).not.toBe(first[0]?.eventId)
    expect(second[0]?.requestKey).toBe('q2')
    expect(observer.isStillPending('sess-1', 'q1')).toBe(false)
    expect(observer.isStillPending('sess-1', 'q2')).toBe(true)
  })

  it('does NOT re-emit q1 when masked by higher-precedence p2 and later re-exposed (q1 -> p2 -> q1)', () => {
    let clock = 3_000
    const observer = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      initialSnapshot: mapOf([]),
      now: () => clock,
    })

    const q1: PendingInteractionLike = { key: 'q1', kind: 'question', sessionId: 'sess-1' }
    const p2: PendingInteractionLike = { key: 'p2', kind: 'plan-review', sessionId: 'sess-1' }

    const e1 = observer.observe(mapOf([q1]))
    expect(e1.map((e) => e.requestKey)).toEqual(['q1'])

    // Higher-precedence p2 masks q1
    clock = 3_100
    const e2 = observer.observe(mapOf([p2]))
    expect(e2).toHaveLength(1)
    expect(e2[0]?.kind).toBe('plan-review')
    expect(e2[0]?.requestKey).toBe('p2')
    expect(observer.isStillPending('sess-1', 'p2')).toBe(true)
    expect(observer.isStillPending('sess-1', 'q1')).toBe(false)

    // p2 resolves and q1 re-surfaces -> q1 was already seen, MUST NOT re-emit!
    clock = 3_200
    const e3 = observer.observe(mapOf([q1]))
    expect(e3).toEqual([])
    expect(observer.isStillPending('sess-1', 'q1')).toBe(true)
    expect(observer.isStillPending('sess-1', 'p2')).toBe(false)
  })

  it('derives host-aligned requestKey when callId is present and ignores unknown interaction kinds', () => {
    const observer = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      initialSnapshot: mapOf([]),
      now: () => 4_000,
    })

    const approval: PendingInteractionLike = {
      key: 'approval:1',
      kind: 'approval',
      sessionId: 'sess-a',
      callId: 'call-99',
    }
    const planViaIntent: PendingInteractionLike = {
      key: 'question:1',
      kind: 'question',
      sessionId: 'sess-b',
      questions: [{ id: '1', question: 'Review?', intent: { kind: 'plan-review', callId: 'call-plan-7' } }],
    }
    const unknownKind: PendingInteractionLike = {
      key: 'custom:1',
      kind: 'some-other-ui-card',
      sessionId: 'sess-c',
    }

    const events = observer.observe(mapOf([approval, planViaIntent, unknownKind]))
    expect(events).toHaveLength(2)

    const bySession = new Map(events.map((e) => [e.sessionId, e]))
    expect(bySession.get('sess-a')?.requestKey).toBe('approval:call-99')
    expect(bySession.get('sess-a')?.eventId).toBe(
      computeEventId({
        instanceKey: 'inst-1',
        sessionId: 'sess-a',
        kind: 'approval',
        requestKey: 'approval:call-99',
      }),
    )
    expect(bySession.get('sess-b')?.kind).toBe('plan-review')
    expect(bySession.get('sess-b')?.requestKey).toBe('plan-review:call-plan-7')

    // isStillPending matches both canonical requestKey and raw interaction key
    expect(observer.isStillPending('sess-a', 'approval:call-99')).toBe(true)
    expect(observer.isStillPending('sess-a', 'approval:1')).toBe(true)
    expect(observer.isStillPending('sess-b', 'plan-review:call-plan-7')).toBe(true)
  })

  it('resetBaseline resets cleanly on reconnect / identity switch without replaying existing items', () => {
    const observer = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      initialSnapshot: mapOf([]),
      now: () => 5_000,
    })

    const q1: PendingInteractionLike = { key: 'q1', kind: 'question', sessionId: 'sess-1' }
    const q2: PendingInteractionLike = { key: 'q2', kind: 'question', sessionId: 'sess-1' }
    const q3: PendingInteractionLike = { key: 'q3', kind: 'question', sessionId: 'sess-1' }

    expect(observer.observe(mapOf([q1]))).toHaveLength(1)

    // Reconnect without immediate snapshot -> next observe only establishes baseline
    observer.resetBaseline()
    expect(observer.isStillPending('sess-1', 'q1')).toBe(false)
    expect(observer.observe(mapOf([q1, { key: 'q-other', kind: 'approval', sessionId: 'sess-2' }]))).toEqual([])
    expect(observer.isStillPending('sess-1', 'q1')).toBe(true)

    // Subsequent new request emits
    const emitted = observer.observe(mapOf([q2]))
    expect(emitted.map((e) => e.requestKey)).toEqual(['q2'])

    // Identity switch with immediate snapshot -> existing item in snapshot is NOT replayed, next new item IS emitted
    observer.resetBaseline(mapOf([q2]))
    expect(observer.observe(mapOf([q2]))).toEqual([])
    expect(observer.observe(mapOf([q3])).map((e) => e.requestKey)).toEqual(['q3'])
  })

  it('isStillPending returns false once request is resolved or removed', () => {
    const observer = new PendingInteractionObserver({
      instanceKey: 'inst-1',
      initialSnapshot: mapOf([]),
      now: () => 6_000,
    })

    const q1: PendingInteractionLike = { key: 'q1', kind: 'question', sessionId: 'sess-1' }
    observer.observe(mapOf([q1]))
    expect(observer.isStillPending('sess-1', 'q1')).toBe(true)

    // Resolved / cancelled
    expect(observer.observe(mapOf([]))).toEqual([])
    expect(observer.isStillPending('sess-1', 'q1')).toBe(false)
  })
})
