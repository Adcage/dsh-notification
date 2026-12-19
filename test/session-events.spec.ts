import { describe, expect, it, vi } from 'vitest'
import {
  computeEventId,
  parseMinimalOnlineEvent,
  type NotificationEventKind,
} from '../src/notification-event.ts'
import {
  MAX_POLL_BATCH,
  NOTIFICATION_EVENT_DETAIL_KIND,
  parseEventDetailReply,
} from '../src/protocol.ts'
import {
  HostNotificationEventTracker,
  canPeerReadSession,
  type HostSessionLike,
  type RemoteAccessLike,
} from '../src/host/session-events.ts'

const OWNER = { kind: 'owner' } as const
const GUEST = { kind: 'guest', userId: 'u-guest-1' } as const

function makeSession(id: string, opts?: { origin?: string; cwd?: string }): HostSessionLike {
  return {
    id,
    header: {
      ...(opts?.origin === undefined ? {} : { origin: opts.origin }),
      ...(opts?.cwd === undefined ? {} : { cwd: opts.cwd }),
    },
  }
}

describe('T03: canPeerReadSession (strict fail-closed access control)', () => {
  it('returns false when principal is missing or not an object', () => {
    const allowAll: RemoteAccessLike = { decide: () => ({ kind: 'allow' }) }
    expect(canPeerReadSession(undefined, 'sess-1', 'completed', allowAll)).toBe(false)
    expect(canPeerReadSession(null, 'sess-1', 'completed', allowAll)).toBe(false)
    expect(canPeerReadSession('owner', 'sess-1', 'completed', allowAll)).toBe(false)
    expect(canPeerReadSession(123, 'sess-1', 'completed', allowAll)).toBe(false)
    expect(canPeerReadSession([], 'sess-1', 'completed', allowAll)).toBe(false)
  })

  it('allows owner for all turn and wait event kinds even without remoteAccess', () => {
    const kinds: NotificationEventKind[] = [
      'completed',
      'failed',
      'stopped',
      'question',
      'approval',
      'plan-review',
    ]
    for (const kind of kinds) {
      expect(canPeerReadSession(OWNER, 'sess-1', kind, undefined)).toBe(true)
    }
  })

  it('denies non-owner for all wait events even if remoteAccess would allow session/state', () => {
    const decide = vi.fn(() => ({ kind: 'allow' as const }))
    const remoteAccess: RemoteAccessLike = { decide }

    expect(canPeerReadSession(GUEST, 'sess-1', 'question', remoteAccess)).toBe(false)
    expect(canPeerReadSession(GUEST, 'sess-1', 'approval', remoteAccess)).toBe(false)
    expect(canPeerReadSession(GUEST, 'sess-1', 'plan-review', remoteAccess)).toBe(false)
    expect(decide).not.toHaveBeenCalled()
  })

  it('uses remoteAccess.decide with session/state for non-owner turn events and never calls allows()', () => {
    const allows = vi.fn(() => true)
    const decide = vi.fn(({ resources }: { resources: readonly { kind: string; id: string }[] }) => ({
      kind: resources[0]?.id === 'sess-allowed' ? ('allow' as const) : ('deny' as const),
    }))
    const remoteAccess = { decide, allows } as unknown as RemoteAccessLike

    expect(canPeerReadSession(GUEST, 'sess-allowed', 'completed', remoteAccess)).toBe(true)
    expect(canPeerReadSession(GUEST, 'sess-allowed', 'failed', remoteAccess)).toBe(true)
    expect(canPeerReadSession(GUEST, 'sess-allowed', 'stopped', remoteAccess)).toBe(true)
    expect(canPeerReadSession(GUEST, 'sess-denied', 'completed', remoteAccess)).toBe(false)

    expect(allows).not.toHaveBeenCalled()
    expect(decide).toHaveBeenCalledWith({
      principal: GUEST,
      action: 'session/state',
      resources: [{ kind: 'session', id: 'sess-allowed' }],
    })
  })

  it('fails closed when remoteAccess or remoteAccess.decide is absent or throws', () => {
    expect(canPeerReadSession(GUEST, 'sess-1', 'completed', undefined)).toBe(false)
    expect(canPeerReadSession(GUEST, 'sess-1', 'completed', {})).toBe(false)
    expect(
      canPeerReadSession(GUEST, 'sess-1', 'completed', {
        decide: () => {
          throw new Error('policy boom')
        },
      }),
    ).toBe(false)
  })
})

describe('T03: HostNotificationEventTracker turn & message tracking', () => {
  it('handles interleaved A/B multi-step turns and uses only final text block for completed turns', async () => {
    let clock = 10_000
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => clock,
      resolveSessionMeta: (sessionId) => ({
        title: sessionId === 'sess-a' ? 'Session A' : 'Session B',
        workspaceName: 'ws-demo',
      }),
    })

    const baseline = await tracker.pollForPeer(OWNER, {})
    expect(baseline).toEqual({ cursor: 0, events: [] })

    const sessA = makeSession('sess-a', { cwd: '/repo/a' })
    const sessB = makeSession('sess-b', { cwd: '/repo/b' })

    // Interleaved turns for A and B
    tracker.handleSessionEvent(sessA, { type: 'turn/start', time: 10_000, data: { turn: 1 } })
    tracker.handleSessionEvent(sessB, { type: 'turn/start', time: 10_500, data: { turn: 1 } })

    // Session B step 1: process message + tool call
    tracker.handleSessionEvent(sessB, { type: 'step/start', time: 10_600, data: { turn: 1, step: 1 } })
    tracker.handleSessionEvent(sessB, {
      type: 'assistant/message',
      time: 10_700,
      data: {
        turn: 1,
        step: 1,
        message: {
          content: [
            { type: 'reasoning', text: 'SECRET_REASONING_SHOULD_NEVER_LEAK' },
            { type: 'text', text: '我先检查一下文件。' },
          ],
        },
      },
    })
    tracker.handleSessionEvent(sessB, {
      type: 'tool/call',
      time: 10_750,
      data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' },
    })

    // Session A step 1: pure text answer
    tracker.handleSessionEvent(sessA, { type: 'step/start', time: 10_800, data: { turn: 1, step: 1 } })
    tracker.handleSessionEvent(sessA, {
      type: 'assistant/message',
      time: 10_900,
      data: {
        turn: 1,
        step: 1,
        message: {
          content: [
            { type: 'thinking', text: 'SECRET_THINKING_A' },
            { type: 'text', text: 'A 的最终回答。' },
          ],
        },
      },
    })

    // Session B step 2: final answer
    tracker.handleSessionEvent(sessB, { type: 'step/start', time: 11_000, data: { turn: 1, step: 2 } })
    tracker.handleSessionEvent(sessB, {
      type: 'assistant/message',
      time: 11_200,
      data: {
        turn: 1,
        step: 2,
        message: {
          content: [
            { type: 'reasoning', text: 'SECRET_REASONING_B2' },
            { type: 'text', text: 'B 已完成修复。' },
          ],
        },
      },
    })

    // Title update on B
    tracker.handleSessionEvent(sessB, {
      type: 'session/title',
      time: 11_250,
      data: { title: '修复支付回调' },
    })

    // B ends first, then A
    clock = 11_500
    tracker.handleSessionEvent(sessB, {
      type: 'turn/end',
      time: 11_500,
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    clock = 12_000
    tracker.handleSessionEvent(sessA, {
      type: 'turn/end',
      time: 12_000,
      data: { turn: 1, reason: { kind: 'completed' } },
    })

    const polled = await tracker.pollForPeer(OWNER, { afterCursor: baseline.cursor, waitMs: 0 })
    expect(polled.events).toHaveLength(2)

    const [evtB, evtA] = polled.events
    expect(evtB).toBeDefined()
    expect(evtA).toBeDefined()
    expect(parseMinimalOnlineEvent(evtB).ok).toBe(true)
    expect(parseMinimalOnlineEvent(evtA).ok).toBe(true)

    expect(evtB).toEqual({
      version: 1,
      eventId: computeEventId({ instanceKey: 'inst-alpha', sessionId: 'sess-b', kind: 'completed', turn: 1 }),
      sessionId: 'sess-b',
      kind: 'completed',
      turn: 1,
      occurredAt: 11_500,
      durationMs: 1_000,
    })
    expect(evtA).toEqual({
      version: 1,
      eventId: computeEventId({ instanceKey: 'inst-alpha', sessionId: 'sess-a', kind: 'completed', turn: 1 }),
      sessionId: 'sess-a',
      kind: 'completed',
      turn: 1,
      occurredAt: 12_000,
      durationMs: 2_000,
    })

    // Minimal poll event must NEVER contain title, workspaceName, or preview
    expect('title' in (evtB as object)).toBe(false)
    expect('preview' in (evtB as object)).toBe(false)

    // Detail fetch returns updated title, workspace, and ONLY final text (no reasoning/process text)
    const detailB = tracker.getEventDetailForPeer(OWNER, {
      eventId: evtB!.eventId,
      includeTitle: true,
      includeWorkspace: true,
      includePreview: true,
    })
    expect(detailB).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: evtB!.eventId,
        active: true,
        title: '修复支付回调',
        workspaceName: 'ws-demo',
        preview: 'B 已完成修复。',
      },
    })
    expect(parseEventDetailReply(detailB.ok ? detailB.value : undefined, evtB!.eventId)).toBeDefined()

    const detailA = tracker.getEventDetailForPeer(OWNER, {
      eventId: evtA!.eventId,
      includePreview: true,
    })
    expect(detailA).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: evtA!.eventId,
        active: true,
        preview: 'A 的最终回答。',
      },
    })
  })

  it('never falls back to earlier process text when final step has only tool calls, empty text, or interrupted flag', async () => {
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 20_000,
    })
    const sess = makeSession('sess-tool-end')

    // Turn 1: step 1 has process text + tool/call, step 2 has only tool call (no text)
    tracker.handleSessionEvent(sess, { type: 'turn/start', time: 20_000, data: { turn: 1 } })
    tracker.handleSessionEvent(sess, { type: 'step/start', time: 20_010, data: { turn: 1, step: 1 } })
    tracker.handleSessionEvent(sess, {
      type: 'assistant/message',
      time: 20_020,
      data: { turn: 1, step: 1, message: { content: '我先检查一下。' } },
    })
    tracker.handleSessionEvent(sess, {
      type: 'tool/call',
      time: 20_030,
      data: { turn: 1, step: 1, callId: 'c-1', name: 'read', arguments: '{}' },
    })
    tracker.handleSessionEvent(sess, { type: 'step/start', time: 20_040, data: { turn: 1, step: 2 } })
    tracker.handleSessionEvent(sess, {
      type: 'assistant/message',
      time: 20_050,
      data: {
        turn: 1,
        step: 2,
        message: {
          content: [{ type: 'tool-call', id: 'c-2', name: 'write' }],
        },
      },
    })
    tracker.handleSessionEvent(sess, {
      type: 'turn/end',
      time: 20_100,
      data: { turn: 1, reason: { kind: 'completed' } },
    })

    // Turn 2: step 1 has text, step 2 has interrupted: true
    tracker.handleSessionEvent(sess, { type: 'turn/start', time: 20_200, data: { turn: 2 } })
    tracker.handleSessionEvent(sess, { type: 'step/start', time: 20_210, data: { turn: 2, step: 1 } })
    tracker.handleSessionEvent(sess, {
      type: 'assistant/message',
      time: 20_220,
      data: { turn: 2, step: 1, message: { content: '早期过程文本' } },
    })
    tracker.handleSessionEvent(sess, { type: 'step/start', time: 20_230, data: { turn: 2, step: 2 } })
    tracker.handleSessionEvent(sess, {
      type: 'assistant/message',
      time: 20_240,
      data: { turn: 2, step: 2, message: { content: '被中断的半句话' }, interrupted: true },
    })
    tracker.handleSessionEvent(sess, {
      type: 'turn/end',
      time: 20_300,
      data: { turn: 2, reason: { kind: 'completed' } },
    })

    // Turn 3: assistant/message has text + toolCalls inline, then turn/end
    tracker.handleSessionEvent(sess, { type: 'turn/start', time: 20_400, data: { turn: 3 } })
    tracker.handleSessionEvent(sess, {
      type: 'assistant/message',
      time: 20_410,
      data: {
        turn: 3,
        step: 1,
        message: {
          content: '我准备调用工具',
          toolCalls: [{ id: 'tc-1', name: 'shell' }],
        },
      },
    })
    tracker.handleSessionEvent(sess, {
      type: 'turn/end',
      time: 20_450,
      data: { turn: 3, reason: { kind: 'completed' } },
    })

    const polled = await tracker.pollForPeer(OWNER, { afterCursor: 0, waitMs: 0 })
    expect(polled.events).toHaveLength(3)

    for (const evt of polled.events) {
      const detail = tracker.getEventDetailForPeer(OWNER, {
        eventId: evt.eventId,
        includePreview: true,
      })
      expect(detail.ok).toBe(true)
      if (detail.ok) {
        expect(detail.value.preview).toBeUndefined()
      }
    }
  })

  it('strictly classifies turn/end reasons: only completed, error->failed, user abort->stopped; ignores all others and hides raw errors/stopped text', async () => {
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 30_000,
    })
    const sess = makeSession('sess-reasons')

    const emitTurn = (turn: number, reason: unknown, text = 'some text') => {
      tracker.handleSessionEvent(sess, { type: 'turn/start', time: 30_000, data: { turn } })
      tracker.handleSessionEvent(sess, {
        type: 'assistant/message',
        time: 30_050,
        data: { turn, step: 1, message: { content: text } },
      })
      tracker.handleSessionEvent(sess, {
        type: 'turn/end',
        time: 30_100,
        data: { turn, reason },
      })
    }

    emitTurn(1, { kind: 'completed' }, 'Done!')
    emitTurn(2, { kind: 'error', error: { code: 'PROVIDER_500', message: 'SECRET_API_KEY_LEAK_STACK' } }, 'partial')
    emitTurn(3, { kind: 'aborted', reason: { kind: 'user' } }, 'stopped partial text')
    // Non-notifiable reasons:
    emitTurn(4, { kind: 'aborted', reason: { kind: 'parent' } })
    emitTurn(5, { kind: 'aborted', reason: { kind: 'hook', reason: 'policy' } })
    emitTurn(6, { kind: 'aborted', reason: { kind: 'disposed' } })
    emitTurn(7, { kind: 'aborted', reason: { kind: 'legacy' } })
    emitTurn(8, { kind: 'max-tokens' })
    emitTurn(9, { kind: 'blocked' })
    emitTurn(10, { kind: 'interrupted' })
    emitTurn(11, { kind: 'forked' })
    emitTurn(12, { kind: 'unknown-future-reason' })

    const polled = await tracker.pollForPeer(OWNER, { afterCursor: 0, waitMs: 0 })
    expect(polled.events.map((e) => ({ kind: e.kind, turn: 'turn' in e ? e.turn : -1 }))).toEqual([
      { kind: 'completed', turn: 1 },
      { kind: 'failed', turn: 2 },
      { kind: 'stopped', turn: 3 },
    ])

    // Failed event must NEVER store raw error message or partial text
    const failedDetail = tracker.getEventDetailForPeer(OWNER, {
      eventId: polled.events[1]!.eventId,
      includePreview: true,
    })
    expect(failedDetail.ok).toBe(true)
    if (failedDetail.ok) {
      expect(failedDetail.value.preview).toBeUndefined()
      expect(JSON.stringify(failedDetail.value)).not.toContain('SECRET_API_KEY_LEAK_STACK')
    }

    // Stopped event must NOT store finalText
    const stoppedDetail = tracker.getEventDetailForPeer(OWNER, {
      eventId: polled.events[2]!.eventId,
      includePreview: true,
    })
    expect(stoppedDetail.ok).toBe(true)
    if (stoppedDetail.ok) {
      expect(stoppedDetail.value.preview).toBeUndefined()
    }
  })

  it('ignores subagent and side sessions completely', async () => {
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 40_000,
    })

    const subagent = makeSession('sess-sub', { origin: 'subagent' })
    const side = makeSession('sess-side', { origin: 'side' })

    tracker.handleSessionEvent(subagent, { type: 'turn/start', time: 40_000, data: { turn: 1 } })
    tracker.handleSessionEvent(subagent, {
      type: 'turn/end',
      time: 40_100,
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    tracker.handleSessionEvent(side, {
      type: 'turn/end',
      time: 40_200,
      data: { turn: 1, reason: { kind: 'completed' } },
    })

    expect(tracker.trackApprovalRequest({ sessionId: 'sess-sub', origin: 'subagent', callId: 'c1' })).toBeUndefined()
    expect(
      tracker.trackUserQuestionRequest({
        sessionId: 'sess-side',
        origin: 'side',
        questions: [{ id: 'q1', question: 'Confirm?' }],
      }),
    ).toBeUndefined()

    const polled = await tracker.pollForPeer(OWNER, { afterCursor: 0, waitMs: 0 })
    expect(polled.events).toEqual([])
    expect(polled.cursor).toBe(0)
  })
})

describe('T03: HostNotificationEventTracker passive wait tracking & lifecycle', () => {
  it('tracks approvals with stable callId or host-minted monotonic keys, omits command text, and marks inactive on finish/abort', async () => {
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 50_000,
    })

    const ac = new AbortController()
    const h1 = tracker.trackApprovalRequest({
      sessionId: 'sess-b',
      callId: 'call-42',
      time: 50_000,
      title: '部署脚本',
      workspaceName: 'ops',
    })
    const h2 = tracker.trackApprovalRequest({
      sessionId: 'sess-b',
      signal: ac.signal,
      time: 50_100,
    })
    const h3 = tracker.trackApprovalRequest({
      sessionId: 'sess-b',
      time: 50_200,
    })

    expect(h1?.requestKey).toBe('approval:call-42')
    expect(h2?.requestKey).toMatch(/^approval:host:\d+$/)
    expect(h3?.requestKey).toMatch(/^approval:host:\d+$/)
    expect(h2?.requestKey).not.toBe(h3?.requestKey)
    expect(h1?.eventId).toBe(
      computeEventId({ instanceKey: 'inst-alpha', sessionId: 'sess-b', kind: 'approval', requestKey: 'approval:call-42' }),
    )

    // Abort h2 before polling -> h2 must NOT be returned as an active wait event in poll
    ac.abort()

    const polled = await tracker.pollForPeer(OWNER, { afterCursor: 0, waitMs: 0 })
    expect(polled.events.map((e) => e.eventId)).toEqual([h1!.eventId, h3!.eventId])

    // Detail for aborted h2 must report active: false and omit title/preview
    const detailH2 = tracker.getEventDetailForPeer(OWNER, {
      eventId: h2!.eventId,
      includeTitle: true,
      includePreview: true,
    })
    expect(detailH2).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: h2!.eventId,
        active: false,
      },
    })

    // Detail for active h1 must have NO preview (never stores commands/args)
    const detailH1Active = tracker.getEventDetailForPeer(OWNER, {
      eventId: h1!.eventId,
      includeTitle: true,
      includeWorkspace: true,
      includePreview: true,
    })
    expect(detailH1Active).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: h1!.eventId,
        active: true,
        title: '部署脚本',
        workspaceName: 'ops',
      },
    })

    // Finish h1 -> immediately becomes inactive
    h1!.finish()
    const detailH1Done = tracker.getEventDetailForPeer(OWNER, {
      eventId: h1!.eventId,
      includeTitle: true,
    })
    expect(detailH1Done).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: h1!.eventId,
        active: false,
      },
    })
  })

  it('classifies user-questions into question, plan-review, and approval and stores only safe question summary', async () => {
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 60_000,
    })

    const qHandle = tracker.trackUserQuestionRequest({
      sessionId: 'sess-1',
      questions: [{ id: 'q1', question: '请选择要部署的环境？', header: '环境' }],
      callId: 'q-call-1',
      time: 60_000,
    })
    const planHandle = tracker.trackUserQuestionRequest({
      sessionId: 'sess-1',
      questions: [
        {
          id: 'p1',
          question: 'SECRET_PLAN_BODY_SHOULD_NOT_BE_STORED',
          intent: { kind: 'plan-review', callId: 'plan-call-9' },
        },
      ],
      time: 60_100,
    })
    const approvalHandle = tracker.trackUserQuestionRequest({
      sessionId: 'sess-1',
      questions: [
        {
          id: 'a1',
          question: 'SECRET_COMMAND_SHOULD_NOT_BE_STORED',
          intent: { kind: 'approval' },
        },
      ],
      time: 60_200,
    })

    expect(qHandle?.kind).toBe('question')
    expect(qHandle?.requestKey).toBe('question:q-call-1')
    expect(planHandle?.kind).toBe('plan-review')
    expect(planHandle?.requestKey).toBe('plan-review:plan-call-9')
    expect(approvalHandle?.kind).toBe('approval')
    expect(approvalHandle?.requestKey).toMatch(/^approval:host:\d+$/)

    const qDetail = tracker.getEventDetailForPeer(OWNER, {
      eventId: qHandle!.eventId,
      includePreview: true,
    })
    expect(qDetail).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: qHandle!.eventId,
        active: true,
        preview: '请选择要部署的环境？',
      },
    })

    const planDetail = tracker.getEventDetailForPeer(OWNER, {
      eventId: planHandle!.eventId,
      includePreview: true,
    })
    expect(planDetail).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: planHandle!.eventId,
        active: true,
      },
    })

    const approvalDetail = tracker.getEventDetailForPeer(OWNER, {
      eventId: approvalHandle!.eventId,
      includePreview: true,
    })
    expect(approvalDetail).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: approvalHandle!.eventId,
        active: true,
      },
    })
  })
})

describe('T03: HostNotificationEventTracker long-poll, authorization, revocation, TTL & dispose', () => {
  it('enforces baseline without historical replay, per-peer filtering, mid-flight revocation, and detail authorization', async () => {
    let guestAllowed = true
    const remoteAccess: RemoteAccessLike = {
      decide: ({ resources }) => ({
        kind: guestAllowed && resources[0]?.id === 'sess-shared' ? 'allow' : 'deny',
      }),
    }
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 70_000,
      remoteAccess,
    })

    // Historical event BEFORE baseline
    tracker.handleSessionEvent(makeSession('sess-shared'), {
      type: 'turn/end',
      time: 69_000,
      data: { turn: 1, reason: { kind: 'completed' } },
    })

    // Baseline establishes cursor without replaying turn 1
    const guestBaseline = await tracker.pollForPeer(GUEST, {})
    expect(guestBaseline).toEqual({ cursor: 1, events: [] })

    // Start a long-poll for GUEST
    const guestPollPromise = tracker.pollForPeer(GUEST, {
      afterCursor: guestBaseline.cursor,
      waitMs: 5_000,
    })

    // Unauthorized session event & owner-only wait event should NOT wake GUEST prematurely
    tracker.handleSessionEvent(makeSession('sess-private'), {
      type: 'turn/end',
      time: 70_010,
      data: { turn: 1, reason: { kind: 'completed' } },
    })
    tracker.trackApprovalRequest({ sessionId: 'sess-shared', callId: 'ap-1', time: 70_020 })

    // Authorized turn event wakes GUEST
    tracker.handleSessionEvent(makeSession('sess-shared'), {
      type: 'assistant/message',
      time: 70_030,
      data: { turn: 2, step: 1, message: { content: '共享会话的新回答' } },
    })
    tracker.handleSessionEvent(makeSession('sess-shared'), {
      type: 'turn/end',
      time: 70_040,
      data: { turn: 2, reason: { kind: 'completed' } },
    })

    const guestEvents = await guestPollPromise
    expect(guestEvents.events).toHaveLength(1)
    expect(guestEvents.events[0]?.sessionId).toBe('sess-shared')
    expect(guestEvents.events[0]?.kind).toBe('completed')

    // Detail succeeds while guest is still authorized, returning ONLY requested fields
    const detailAllowed = tracker.getEventDetailForPeer(
      GUEST,
      {
        eventId: guestEvents.events[0]!.eventId,
        includeTitle: false,
        includeWorkspace: false,
        includePreview: true,
        maxPreviewLength: 50,
      },
      (text, maxLen) => `fmt(${maxLen}):${text}`,
    )
    expect(detailAllowed).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: guestEvents.events[0]!.eventId,
        active: true,
        preview: 'fmt(50):共享会话的新回答',
      },
    })

    // Mid-flight revocation: revoke guest access
    guestAllowed = false

    // Detail fetch for previously received eventId must now return forbidden (no leakage!)
    const detailRevoked = tracker.getEventDetailForPeer(GUEST, {
      eventId: guestEvents.events[0]!.eventId,
      includeTitle: true,
      includePreview: true,
    })
    expect(detailRevoked).toEqual({ ok: false, code: 'dsh-notification/forbidden' })

    // Mid-flight revocation during an active long-poll
    const ac = new AbortController()
    const revokedPoll = tracker.pollForPeer(
      GUEST,
      { afterCursor: guestEvents.cursor, waitMs: 5_000 },
      ac.signal,
    )
    tracker.handleSessionEvent(makeSession('sess-shared'), {
      type: 'turn/end',
      time: 70_100,
      data: { turn: 3, reason: { kind: 'completed' } },
    })
    ac.abort()
    const afterRevoke = await revokedPoll
    expect(afterRevoke.events).toEqual([])
  })

  it('prunes expired records by TTL, enforces maxRecords/MAX_POLL_BATCH, and resolves waiters cleanly on dispose()', async () => {
    let clock = 100_000
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      ttlMs: 1_000,
      maxRecords: 60,
      now: () => clock,
    })

    const sess = makeSession('sess-bulk')
    for (let turn = 1; turn <= 55; turn += 1) {
      tracker.handleSessionEvent(sess, {
        type: 'turn/end',
        time: clock + turn,
        data: { turn, reason: { kind: 'completed' } },
      })
    }

    // First batch capped at MAX_POLL_BATCH (50)
    const batch1 = await tracker.pollForPeer(OWNER, { afterCursor: 0, waitMs: 0 })
    expect(batch1.events).toHaveLength(MAX_POLL_BATCH)
    const batch2 = await tracker.pollForPeer(OWNER, { afterCursor: batch1.cursor, waitMs: 0 })
    expect(batch2.events).toHaveLength(5)

    // Advance clock past TTL -> records expire
    const firstId = batch1.events[0]!.eventId
    clock = 102_000
    const expiredDetail = tracker.getEventDetailForPeer(OWNER, {
      eventId: firstId,
      includeTitle: true,
    })
    expect(expiredDetail).toEqual({
      ok: true,
      value: {
        kind: NOTIFICATION_EVENT_DETAIL_KIND,
        eventId: firstId,
        active: false,
      },
    })

    // Pending long-poll resolves cleanly on dispose()
    const waiting = tracker.pollForPeer(OWNER, { afterCursor: batch2.cursor, waitMs: 10_000 })
    tracker.dispose()
    const disposedResult = await waiting
    expect(disposedResult.events).toEqual([])
  })

  it('does not wake a long-polling peer when access is revoked mid-flight and resolves cleanly on timeout', async () => {
    let allowed = true
    const tracker = new HostNotificationEventTracker({
      instanceKey: 'inst-alpha',
      now: () => 200_000,
      remoteAccess: {
        decide: () => ({ kind: allowed ? 'allow' : 'deny' }),
      },
    })

    const baseline = await tracker.pollForPeer(GUEST, {})
    const pollPromise = tracker.pollForPeer(GUEST, {
      afterCursor: baseline.cursor,
      waitMs: 40,
    })

    // Revoke BEFORE the event arrives
    allowed = false
    tracker.handleSessionEvent(Object.freeze(makeSession('sess-revoked')), Object.freeze({
      type: 'turn/end',
      time: 200_010,
      data: Object.freeze({ turn: 1, reason: Object.freeze({ kind: 'completed' }) }),
    }))

    const result = await pollPromise
    expect(result.events).toEqual([])
    expect(result.cursor).toBe(1)
  })
})
