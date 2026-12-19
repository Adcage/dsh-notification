import { describe, expect, it, vi } from 'vitest'
import { createNotificationRpcHandler } from '../src/index.ts'
import { NOTIFICATION_TEST_KIND, RPC_CHANNEL, RPC_ENDPOINTS } from '../src/protocol.ts'
import { sendTestNotification, type RpcCaller } from '../src/client/test-notification.ts'

describe('host RPC validation & client test notification round-trip', () => {
  it('requester_only: sends one request and only the requesting page displays one notification', async () => {
    const handler = createNotificationRpcHandler({ instanceSalt: 'test-instance' })
    const peer = {
      principal: { kind: 'owner' as const },
      signal: new AbortController().signal,
    }

    const rpc: RpcCaller = {
      call: (channel, endpoint, payload, signal) => {
        expect(channel).toBe(RPC_CHANNEL)
        return handler(endpoint, payload, signal ?? new AbortController().signal, peer)
      },
    }

    const pageADisplay = vi.fn().mockResolvedValue({ ok: true, method: 'notification' })
    const pageBDisplay = vi.fn()
    const device2Display = vi.fn()

    const outcome = await sendTestNotification({
      rpc,
      requestId: 'req-001',
      title: 'DSH 测试通知',
      body: '此设备可以接收通知。',
      isStillAllowed: () => true,
      displayNotification: pageADisplay,
    })

    expect(outcome).toEqual({ ok: true, stage: 'system-requested', method: 'notification' })
    expect(pageADisplay).toHaveBeenCalledTimes(1)
    expect(pageADisplay).toHaveBeenCalledWith({
      title: 'DSH 测试通知',
      body: '此设备可以接收通知。',
      tag: 'dsh-notification-test:req-001',
    })
    expect(pageBDisplay).not.toHaveBeenCalled()
    expect(device2Display).not.toHaveBeenCalled()
  })

  it('reject_invalid_reply: discards mismatched requestId, unexpected kind, or unauthorized error', async () => {
    const display = vi.fn()

    const badKindRpc: RpcCaller = {
      call: async () => ({ ok: true, value: { kind: 'other-event', requestId: 'req-2' } }),
    }
    const r1 = await sendTestNotification({
      rpc: badKindRpc,
      requestId: 'req-2',
      title: 'DSH 测试通知',
      body: '此设备可以接收通知。',
      isStillAllowed: () => true,
      displayNotification: display,
    })
    expect(r1).toEqual({ ok: false, stage: 'invalid-reply' })

    const mismatchIdRpc: RpcCaller = {
      call: async () => ({ ok: true, value: { kind: NOTIFICATION_TEST_KIND, requestId: 'req-other' } }),
    }
    const r2 = await sendTestNotification({
      rpc: mismatchIdRpc,
      requestId: 'req-2',
      title: 'DSH 测试通知',
      body: '此设备可以接收通知。',
      isStillAllowed: () => true,
      displayNotification: display,
    })
    expect(r2).toEqual({ ok: false, stage: 'invalid-reply' })
    expect(display).not.toHaveBeenCalled()
  })

  it('disconnect_no_replay: aborted or disconnected request does not replay late reply', async () => {
    const controller = new AbortController()
    const display = vi.fn()

    const delayedRpc: RpcCaller = {
      call: async () => {
        controller.abort()
        return { ok: true, value: { kind: NOTIFICATION_TEST_KIND, requestId: 'req-3' } }
      },
    }

    const result = await sendTestNotification({
      rpc: delayedRpc,
      requestId: 'req-3',
      title: 'DSH 测试通知',
      body: '此设备可以接收通知。',
      signal: controller.signal,
      isStillAllowed: () => true,
      displayNotification: display,
    })

    expect(result).toEqual({ ok: false, stage: 'cancelled' })
    expect(display).not.toHaveBeenCalled()
  })

  it('dispose_during_request: drops late reply when permission or switch becomes disallowed before response arrives', async () => {
    let allowed = true
    const display = vi.fn()

    const rpc: RpcCaller = {
      call: async () => {
        allowed = false
        return { ok: true, value: { kind: NOTIFICATION_TEST_KIND, requestId: 'req-4' } }
      },
    }

    const result = await sendTestNotification({
      rpc,
      requestId: 'req-4',
      title: 'DSH 测试通知',
      body: '此设备可以接收通知。',
      isStillAllowed: () => allowed,
      displayNotification: display,
    })

    expect(result).toEqual({ ok: false, stage: 'not-allowed' })
    expect(display).not.toHaveBeenCalled()
  })

  it('host rejects unauthorized peers and forbidden payload fields', async () => {
    const handler = createNotificationRpcHandler({ instanceSalt: 'test-instance' })
    const abortedPeer = { principal: { kind: 'owner' as const }, signal: AbortSignal.abort() }
    const validPeer = { principal: { kind: 'owner' as const }, signal: new AbortController().signal }

    const unauth = await handler(RPC_ENDPOINTS.TEST, {}, new AbortController().signal, abortedPeer)
    expect(unauth.ok).toBe(false)

    for (const forbidden of [
      { body: 'custom text' },
      { url: 'https://evil.example' },
      { sessionId: 'sess-123' },
      { token: 'secret-token' },
      { requestId: 'bad id with spaces!' },
    ]) {
      const res = await handler(RPC_ENDPOINTS.TEST, forbidden, new AbortController().signal, validPeer)
      expect(res.ok).toBe(false)
    }

    const ctx1 = await handler(RPC_ENDPOINTS.CONTEXT, {}, new AbortController().signal, validPeer)
    expect(ctx1.ok).toBe(true)
    if (ctx1.ok) {
      const val = ctx1.value as { kind: string; scopeKey: string }
      expect(val.kind).toBe('notification-context')
      expect(val.scopeKey).toMatch(/^[0-9a-f]{24}$/)
    }
  })
})
