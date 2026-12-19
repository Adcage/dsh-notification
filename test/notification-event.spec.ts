import { describe, expect, it } from 'vitest'
import {
  computeEventId,
  isTurnEventKind,
  isWaitEventKind,
  parseOnlineEvent,
} from '../src/notification-event.ts'
import {
  NOTIFICATION_EVENTS_KIND,
  NOTIFICATION_EVENT_DETAIL_KIND,
  NOTIFICATION_SESSION_ACCESS_KIND,
  parseEventDetailReply,
  parseEventDetailRequest,
  parsePollReply,
  parsePollRequest,
  parseSessionAccessReply,
  parseSessionAccessRequest,
} from '../src/protocol.ts'

describe('T02: notification event contract & deterministic identity', () => {
  it('reject_invalid_event: rejects mixed turn/requestKey, unknown version, invalid time, missing sessionId, and raw error/tool objects', () => {
    const baseValid = {
      version: 1,
      eventId: 'v1:evt-001',
      sessionId: 'sess-alpha',
      kind: 'completed',
      turn: 1,
      occurredAt: 1700000000000,
    }

    expect(parseOnlineEvent(baseValid).ok).toBe(true)

    const invalidCases: unknown[] = [
      null,
      undefined,
      'not-an-object',
      [],
      new Error('raw error object'),
      // Unknown version
      { ...baseValid, version: 2 },
      { ...baseValid, version: '1' },
      // Unknown kind
      { ...baseValid, kind: 'max-tokens' },
      { ...baseValid, kind: 'blocked' },
      // Missing / empty sessionId or eventId
      { ...baseValid, sessionId: '' },
      { ...baseValid, sessionId: '   ' },
      { ...baseValid, eventId: '' },
      // Mixed turn and requestKey
      { ...baseValid, requestKey: 'req-1' },
      {
        version: 1,
        eventId: 'v1:evt-002',
        sessionId: 'sess-alpha',
        kind: 'question',
        requestKey: 'req-1',
        turn: 1,
        occurredAt: 1700000000000,
      },
      // Wait event missing requestKey / turn event missing turn
      {
        version: 1,
        eventId: 'v1:evt-003',
        sessionId: 'sess-alpha',
        kind: 'approval',
        occurredAt: 1700000000000,
      },
      {
        version: 1,
        eventId: 'v1:evt-004',
        sessionId: 'sess-alpha',
        kind: 'failed',
        occurredAt: 1700000000000,
      },
      // Invalid occurredAt / turn / durationMs
      { ...baseValid, occurredAt: -1 },
      { ...baseValid, occurredAt: 1.5 },
      { ...baseValid, occurredAt: Number.NaN },
      { ...baseValid, turn: -1 },
      { ...baseValid, turn: 1.2 },
      { ...baseValid, durationMs: -10 },
      { ...baseValid, durationMs: Number.POSITIVE_INFINITY },
      // Forbidden extra fields (raw error, tool payload, thinking, credentials)
      { ...baseValid, rawError: new Error('secret stack') },
      { ...baseValid, error: { stack: 'trace' } },
      { ...baseValid, toolArgs: { command: 'rm -rf' } },
      { ...baseValid, thinking: 'internal chain' },
      { ...baseValid, token: 'secret-token' },
      { ...baseValid, url: 'https://evil.example' },
    ]

    for (const candidate of invalidCases) {
      const parsed = parseOnlineEvent(candidate)
      expect(parsed.ok, `expected invalid for ${JSON.stringify(candidate)}`).toBe(false)
    }

    // Empty preview still produces a valid status event (preview omitted)
    const emptyPreview = parseOnlineEvent({ ...baseValid, preview: '   ' })
    expect(emptyPreview.ok).toBe(true)
    if (emptyPreview.ok) {
      expect(emptyPreview.value.preview).toBeUndefined()
    }
  })

  it('same_round_same_id: produces identical deterministic eventId across observers ignoring timestamps, titles, previews, and tab ids', () => {
    const idFromHost = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 3,
    })
    const idFromSecondObserver = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 3,
    })
    expect(idFromHost).toBe(idFromSecondObserver)
    expect(idFromHost).toMatch(/^v1:[0-9a-f]{32}$/)

    // Same title in different sessions (different sessionId) MUST NOT collide
    const idSameTitleOtherSession = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-a',
      kind: 'completed',
      turn: 3,
    })
    expect(idSameTitleOtherSession).not.toBe(idFromHost)

    // Different instance MUST NOT collide
    const idOtherInstance = computeEventId({
      instanceKey: 'inst-other',
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 3,
    })
    expect(idOtherInstance).not.toBe(idFromHost)
  })

  it('next_round_new_id: produces distinct eventId for the next turn or different turn outcome kind', () => {
    const round1 = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 1,
    })
    const round2 = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 2,
    })
    const round1Failed = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'failed',
      turn: 1,
    })
    expect(round1).not.toBe(round2)
    expect(round1).not.toBe(round1Failed)
  })

  it('new_request_new_id: produces distinct eventId for each new wait request key and kind', () => {
    const q1 = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'question',
      requestKey: 'q-call-1',
    })
    const q1Again = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'question',
      requestKey: 'q-call-1',
    })
    const q2 = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'question',
      requestKey: 'q-call-2',
    })
    const approval1 = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'approval',
      requestKey: 'q-call-1',
    })

    expect(q1).toBe(q1Again)
    expect(q1).not.toBe(q2)
    expect(q1).not.toBe(approval1)
    expect(isTurnEventKind('completed')).toBe(true)
    expect(isTurnEventKind('question')).toBe(false)
    expect(isWaitEventKind('plan-review')).toBe(true)
    expect(isWaitEventKind('stopped')).toBe(false)
  })

  it('validates versioned RPC poll, event-detail, and session-access requests and replies strictly', () => {
    expect(parsePollRequest(undefined)).toEqual({ ok: true, value: {} })
    expect(parsePollRequest({ afterCursor: 12, waitMs: 5000 })).toEqual({
      ok: true,
      value: { afterCursor: 12, waitMs: 5000 },
    })
    expect(parsePollRequest({ afterCursor: -1 }).ok).toBe(false)
    expect(parsePollRequest({ waitMs: 120000 }).ok).toBe(false)
    expect(parsePollRequest({ sessionId: 'forbidden' }).ok).toBe(false)

    const validEventId = computeEventId({
      instanceKey: 'inst-demo',
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 1,
    })

    const pollReply = parsePollReply({
      kind: NOTIFICATION_EVENTS_KIND,
      cursor: 5,
      events: [
        {
          version: 1,
          eventId: validEventId,
          sessionId: 'sess-b',
          kind: 'completed',
          turn: 1,
          occurredAt: 1700000000000,
          durationMs: 4200,
        },
      ],
    })
    expect(pollReply).toBeDefined()
    expect(pollReply?.events).toHaveLength(1)

    // Poll reply MUST reject events that sneak in preview or title
    expect(
      parsePollReply({
        kind: NOTIFICATION_EVENTS_KIND,
        cursor: 5,
        events: [
          {
            version: 1,
            eventId: validEventId,
            sessionId: 'sess-b',
            kind: 'completed',
            turn: 1,
            occurredAt: 1700000000000,
            preview: 'should not be in minimal poll stream',
          },
        ],
      }),
    ).toBeUndefined()

    expect(
      parseEventDetailRequest({
        eventId: validEventId,
        includeTitle: true,
        includeWorkspace: false,
        includePreview: true,
        maxPreviewLength: 120,
      }).ok,
    ).toBe(true)
    expect(parseEventDetailRequest({ eventId: validEventId, body: 'custom' }).ok).toBe(false)
    expect(parseEventDetailRequest({ eventId: validEventId, maxPreviewLength: 99999 }).ok).toBe(false)

    const detailReply = parseEventDetailReply(
      {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: validEventId,
        active: true,
        title: '登录修复',
        preview: '测试已通过。',
      },
      validEventId,
    )
    expect(detailReply).toEqual({
      kind: NOTIFICATION_EVENT_DETAIL_KIND,
      eventId: validEventId,
      active: true,
      title: '登录修复',
      preview: '测试已通过。',
    })
    expect(
      parseEventDetailReply(
        {
          kind: NOTIFICATION_EVENT_DETAIL_KIND,
          eventId: 'v1:00000000000000000000000000000000',
          active: true,
        },
        validEventId,
      ),
    ).toBeUndefined()

    expect(parseSessionAccessRequest({ sessionId: 'sess-b' })).toEqual({
      ok: true,
      value: { sessionId: 'sess-b' },
    })
    expect(parseSessionAccessRequest({ sessionId: 'sess-b', extra: 1 }).ok).toBe(false)

    expect(
      parseSessionAccessReply(
        {
          kind: NOTIFICATION_SESSION_ACCESS_KIND,
          sessionId: 'sess-b',
          allowed: true,
        },
        'sess-b',
      ),
    ).toEqual({
      kind: NOTIFICATION_SESSION_ACCESS_KIND,
      sessionId: 'sess-b',
      allowed: true,
    })
    expect(
      parseSessionAccessReply(
        {
          kind: NOTIFICATION_SESSION_ACCESS_KIND,
          sessionId: 'sess-other',
          allowed: true,
        },
        'sess-b',
      ),
    ).toBeUndefined()
  })
})
