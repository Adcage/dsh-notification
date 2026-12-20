import { describe, expect, it, vi } from 'vitest'
import {
  NOTIFICATION_SW_CLICK_MESSAGE_TYPE,
  NOTIFICATION_SW_MARKER,
  NOTIFICATION_SW_PATH,
  NOTIFICATION_SW_PUSH_CHANGE_MESSAGE_TYPE,
  NOTIFICATION_SW_SCOPE,
  buildNotificationWorkerScript,
  createNotificationWorkerRoute,
} from '../src/host/notification-worker.ts'

interface MockWindowClient {
  url: string
  focused?: boolean
  visibilityState?: 'visible' | 'hidden'
  postMessage: ReturnType<typeof vi.fn>
  focus: ReturnType<typeof vi.fn>
}

function runWorkerScript(options?: {
  origin?: string
  clients?: MockWindowClient[]
  openWindow?: ReturnType<typeof vi.fn>
  showNotification?: ReturnType<typeof vi.fn>
}) {
  const origin = options?.origin ?? 'https://dsh.example'
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const skipWaiting = vi.fn().mockResolvedValue(undefined)
  const claim = vi.fn().mockResolvedValue(undefined)
  const matchAll = vi.fn().mockResolvedValue(options?.clients ?? [])
  const openWindow = options?.openWindow ?? vi.fn().mockResolvedValue(null)
  const showNotification = options?.showNotification ?? vi.fn().mockResolvedValue(undefined)

  const mockSelf = {
    location: { origin, href: `${origin}${NOTIFICATION_SW_PATH}` },
    skipWaiting,
    registration: {
      showNotification,
    },
    clients: {
      claim,
      matchAll,
      openWindow,
    },
    addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    }),
  }

  const script = buildNotificationWorkerScript()
  const runner = new Function('self', script)
  runner(mockSelf)

  async function dispatch(type: string, event: Record<string, unknown> = {}): Promise<void> {
    const waiters: Promise<unknown>[] = []
    const fullEvent = {
      ...event,
      waitUntil: (promise: Promise<unknown>) => {
        waiters.push(Promise.resolve(promise))
      },
    }
    for (const listener of listeners.get(type) ?? []) {
      listener(fullEvent)
    }
    await Promise.all(waiters)
  }

  return {
    script,
    mockSelf,
    listeners,
    skipWaiting,
    claim,
    matchAll,
    openWindow,
    showNotification,
    dispatch,
  }
}

describe('T07: host notification service worker script and route', () => {
  it('exports the narrow worker path, scope, marker, and message type constants', () => {
    expect(NOTIFICATION_SW_PATH).toBe('/dsh-notification/sw.js')
    expect(NOTIFICATION_SW_SCOPE).toBe('/dsh-notification/')
    expect(NOTIFICATION_SW_MARKER).toBe('dsh-notification-sw-v1')
    expect(NOTIFICATION_SW_CLICK_MESSAGE_TYPE).toBe('dsh-notification:sw-click')
    expect(NOTIFICATION_SW_PUSH_CHANGE_MESSAGE_TYPE).toBe('dsh-notification:sw-push-change')
  })

  it('generates syntactically valid JS containing marker and strictly excluding fetch, caches, claim, and pushManager', () => {
    const script = buildNotificationWorkerScript()

    expect(script).toContain(`/* ${NOTIFICATION_SW_MARKER} */`)
    expect(() => new Function(script)).not.toThrow()

    // Strict boundaries: no fetch interception, no Cache Storage, no clients.claim, no pushManager inside SW
    expect(script).not.toMatch(/\bfetch\b/i)
    expect(script).not.toMatch(/\bcaches\b/i)
    expect(script).not.toMatch(/clients\.claim/i)
    expect(script).not.toMatch(/\bpushManager\b/i)
  })

  it('registers ONLY install, activate, notificationclick, push, and pushsubscriptionchange listeners; install skips waiting and activate never claims clients', async () => {
    const env = runWorkerScript()

    expect(Array.from(env.listeners.keys()).sort()).toEqual([
      'activate',
      'install',
      'notificationclick',
      'push',
      'pushsubscriptionchange',
    ])

    await env.dispatch('install')
    expect(env.skipWaiting).toHaveBeenCalledTimes(1)

    await env.dispatch('activate')
    expect(env.claim).not.toHaveBeenCalled()
  })

  it('on notificationclick closes notification, posts safe payload to ONE same-origin window client, strips sensitive fields, and attempts focus', async () => {
    const crossOriginClient: MockWindowClient = {
      url: 'https://evil.example/session',
      focused: true,
      visibilityState: 'visible',
      postMessage: vi.fn(),
      focus: vi.fn().mockResolvedValue(undefined),
    }
    const tabA: MockWindowClient = {
      url: 'https://dsh.example/?tab=a',
      focused: false,
      visibilityState: 'hidden',
      postMessage: vi.fn(),
      focus: vi.fn().mockResolvedValue(undefined),
    }
    const tabB: MockWindowClient = {
      url: 'https://dsh.example/?tab=b',
      focused: true,
      visibilityState: 'visible',
      postMessage: vi.fn(),
      focus: vi.fn().mockRejectedValue(new Error('focus blocked')),
    }

    const env = runWorkerScript({
      origin: 'https://dsh.example',
      clients: [crossOriginClient, tabA, tabB],
    })
    const close = vi.fn()

    await env.dispatch('notificationclick', {
      notification: {
        close,
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          eventId: 'v1:abc123',
          sessionId: 'sess-42',
          clickId: 'click-9',
          scopeKey: 'abcdef0123456789abcdef01',
          isTest: false,
          // Forbidden sensitive / smuggled fields that MUST be stripped:
          body: 'secret reply body',
          preview: 'secret preview text',
          title: 'secret title',
          url: 'https://evil.example/steal',
          token: 'sk-secret-token',
        },
      },
    })

    expect(close).toHaveBeenCalledTimes(1)
    expect(env.matchAll).toHaveBeenCalledWith({
      type: 'window',
      includeUncontrolled: true,
    })

    // Cross-origin client is never messaged or focused
    expect(crossOriginClient.postMessage).not.toHaveBeenCalled()
    expect(crossOriginClient.focus).not.toHaveBeenCalled()

    // Exactly ONE same-origin client receives the message (preferring focused/visible tabB)
    const totalMessages = tabA.postMessage.mock.calls.length + tabB.postMessage.mock.calls.length
    expect(totalMessages).toBe(1)
    expect(tabB.postMessage).toHaveBeenCalledTimes(1)
    expect(tabB.postMessage).toHaveBeenCalledWith({
      type: NOTIFICATION_SW_CLICK_MESSAGE_TYPE,
      payload: {
        plugin: 'dsh-notification',
        kind: 'completed',
        eventId: 'v1:abc123',
        sessionId: 'sess-42',
        clickId: 'click-9',
        scopeKey: 'abcdef0123456789abcdef01',
        isTest: false,
      },
    })
    expect(tabB.focus).toHaveBeenCalledTimes(1)
    expect(env.openWindow).not.toHaveBeenCalled()
  })

  it('opens same-origin session URL ONLY when zero same-origin clients exist, not test, and sessionId is valid', async () => {
    const env = runWorkerScript({
      origin: 'https://dsh.example',
      clients: [],
    })
    const close = vi.fn()

    await env.dispatch('notificationclick', {
      notification: {
        close,
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          sessionId: 'sess/123?x=1',
          clickId: 'click 1',
          isTest: false,
          url: 'https://evil.example/hijack',
        },
      },
    })

    expect(close).toHaveBeenCalledTimes(1)
    expect(env.openWindow).toHaveBeenCalledTimes(1)
    expect(env.openWindow).toHaveBeenCalledWith(
      'https://dsh.example/?dsh_notif_session=sess%2F123%3Fx%3D1&dsh_notif_click=click%201',
    )
  })

  it('never calls openWindow for test notifications or invalid sessionIds or foreign notifications', async () => {
    const env = runWorkerScript({
      origin: 'https://dsh.example',
      clients: [],
    })

    // Test notification with zero clients
    await env.dispatch('notificationclick', {
      notification: {
        close: vi.fn(),
        data: {
          plugin: 'dsh-notification',
          kind: 'test',
          sessionId: 'sess-should-not-open',
          clickId: 'req-1',
          isTest: true,
        },
      },
    })
    expect(env.openWindow).not.toHaveBeenCalled()

    // Business notification with invalid sessionId (whitespace)
    await env.dispatch('notificationclick', {
      notification: {
        close: vi.fn(),
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          sessionId: 'bad session id',
          clickId: 'click-2',
          isTest: false,
        },
      },
    })
    expect(env.openWindow).not.toHaveBeenCalled()

    // Foreign notification (not belonging to dsh-notification)
    env.matchAll.mockClear()
    await env.dispatch('notificationclick', {
      notification: {
        close: vi.fn(),
        data: {
          plugin: 'other-plugin',
          kind: 'completed',
          sessionId: 'sess-1',
          clickId: 'click-3',
        },
      },
    })
    expect(env.openWindow).not.toHaveBeenCalled()
    expect(env.matchAll).not.toHaveBeenCalled()
  })

  it('createNotificationWorkerRoute returns an anonymous exact WebResourceRoute with required security headers', async () => {
    const route = createNotificationWorkerRoute()

    expect(route.kind).toBe('exact')
    expect(route.path).toBe(NOTIFICATION_SW_PATH)
    expect(route.auth).toBe('anonymous')

    const response = await route.resource(new Request('https://dsh.example/dsh-notification/sw.js'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('service-worker-allowed')).toBe(NOTIFICATION_SW_SCOPE)
    expect(await response.text()).toBe(buildNotificationWorkerScript())

    const headResponse = await route.resource(
      new Request('https://dsh.example/dsh-notification/sw.js', { method: 'HEAD' }),
    )
    expect(headResponse.status).toBe(200)
    expect(headResponse.headers.get('service-worker-allowed')).toBe(NOTIFICATION_SW_SCOPE)
    expect(await headResponse.text()).toBe('')
  })

  it('on push event with valid payload calls showNotification with title, body, deterministic tag, and sanitized data', async () => {
    const env = runWorkerScript()

    await env.dispatch('push', {
      data: {
        json: () => ({
          title: '任务已完成',
          body: '项目 dsh-notification 的回答已生成。',
          tag: 'dsh-notification:evt-1',
          data: {
            plugin: 'dsh-notification',
            kind: 'completed',
            eventId: 'evt-1',
            sessionId: 'sess-77',
            clickId: 'push-click-1',
            scopeKey: 'abcdef0123456789abcdef01',
            isTest: false,
            // Forbidden fields must be stripped
            token: 'secret-token',
            url: 'https://evil.example/hijack',
            endpoint: 'https://push.example/sub/secret',
          },
        }),
      },
    })

    expect(env.showNotification).toHaveBeenCalledTimes(1)
    expect(env.showNotification).toHaveBeenCalledWith('任务已完成', {
      body: '项目 dsh-notification 的回答已生成。',
      tag: 'dsh-notification:evt-1',
      data: {
        plugin: 'dsh-notification',
        kind: 'completed',
        eventId: 'evt-1',
        sessionId: 'sess-77',
        clickId: 'push-click-1',
        scopeKey: 'abcdef0123456789abcdef01',
        isTest: false,
      },
    })
  })

  it('on push event derives deterministic tag from eventId when parsed.tag is absent or invalid', async () => {
    const env = runWorkerScript()

    await env.dispatch('push', {
      data: {
        json: () => ({
          title: '等待确认',
          body: '需要你的审批。',
          tag: 'invalid tag with spaces!',
          data: {
            plugin: 'dsh-notification',
            kind: 'approval',
            eventId: 'v1:approval-99',
            clickId: 'push-click-2',
          },
        }),
      },
    })

    expect(env.showNotification).toHaveBeenCalledTimes(1)
    expect(env.showNotification).toHaveBeenCalledWith('等待确认', {
      body: '需要你的审批。',
      tag: 'dsh-notification:v1:approval-99',
      data: {
        plugin: 'dsh-notification',
        kind: 'approval',
        eventId: 'v1:approval-99',
        clickId: 'push-click-2',
      },
    })
  })

  it('on push event with malformed, empty, or oversized payload falls back to safe generic notification', async () => {
    const env = runWorkerScript()

    // Case 1: event.data.json throws
    await env.dispatch('push', {
      data: {
        json: () => {
          throw new SyntaxError('Unexpected token')
        },
      },
    })

    expect(env.showNotification).toHaveBeenCalledTimes(1)
    const [firstTitle, firstOptions] = env.showNotification.mock.calls[0] as [
      string,
      { body: string; tag: string; data: Record<string, unknown> },
    ]
    expect(firstTitle).toBe('DSH 新提醒')
    expect(firstOptions.body).toBe('你有一条新的会话提醒。')
    expect(firstOptions.tag).toBe('dsh-notification:push')
    expect(firstOptions.data).toMatchObject({
      plugin: 'dsh-notification',
      kind: 'push',
    })
    expect(typeof firstOptions.data.clickId).toBe('string')
    expect(String(firstOptions.data.clickId)).toMatch(/^sw-push-/)

    // Case 2: missing event.data entirely
    env.showNotification.mockClear()
    await env.dispatch('push', {})
    expect(env.showNotification).toHaveBeenCalledTimes(1)
    expect(env.showNotification.mock.calls[0]?.[0]).toBe('DSH 新提醒')
    expect((env.showNotification.mock.calls[0]?.[1] as { body: string; tag: string }).body).toBe(
      '你有一条新的会话提醒。',
    )
    expect((env.showNotification.mock.calls[0]?.[1] as { body: string; tag: string }).tag).toBe(
      'dsh-notification:push',
    )

    // Case 3: oversized title (>160) and body (>300) and foreign data
    env.showNotification.mockClear()
    await env.dispatch('push', {
      data: {
        json: () => ({
          title: 'x'.repeat(161),
          body: 'y'.repeat(301),
          data: {
            plugin: 'other-plugin',
            kind: 'completed',
            secret: 'leak',
          },
        }),
      },
    })
    expect(env.showNotification).toHaveBeenCalledTimes(1)
    const [thirdTitle, thirdOptions] = env.showNotification.mock.calls[0] as [
      string,
      { body: string; tag: string; data: Record<string, unknown> },
    ]
    expect(thirdTitle).toBe('DSH 新提醒')
    expect(thirdOptions.body).toBe('你有一条新的会话提醒。')
    expect(thirdOptions.tag).toBe('dsh-notification:push')
    expect(thirdOptions.data.plugin).toBe('dsh-notification')
    expect(thirdOptions.data.kind).toBe('push')
    expect(thirdOptions.data).not.toHaveProperty('secret')
  })

  it('on pushsubscriptionchange notifies ONLY same-origin window clients with zero secrets', async () => {
    const crossOriginClient: MockWindowClient = {
      url: 'https://evil.example/app',
      focused: true,
      visibilityState: 'visible',
      postMessage: vi.fn(),
      focus: vi.fn(),
    }
    const tabA: MockWindowClient = {
      url: 'https://dsh.example/?tab=a',
      focused: false,
      visibilityState: 'hidden',
      postMessage: vi.fn(),
      focus: vi.fn(),
    }
    const tabB: MockWindowClient = {
      url: 'https://dsh.example/session/1',
      focused: true,
      visibilityState: 'visible',
      postMessage: vi.fn(),
      focus: vi.fn(),
    }

    const env = runWorkerScript({
      origin: 'https://dsh.example',
      clients: [crossOriginClient, tabA, tabB],
    })

    await env.dispatch('pushsubscriptionchange', {
      oldSubscription: { endpoint: 'https://push.example/old-secret-endpoint' },
      newSubscription: { endpoint: 'https://push.example/new-secret-endpoint' },
    })

    expect(env.matchAll).toHaveBeenCalledWith({
      type: 'window',
      includeUncontrolled: true,
    })
    expect(crossOriginClient.postMessage).not.toHaveBeenCalled()
    expect(tabA.postMessage).toHaveBeenCalledTimes(1)
    expect(tabA.postMessage).toHaveBeenCalledWith({
      type: NOTIFICATION_SW_PUSH_CHANGE_MESSAGE_TYPE,
    })
    expect(tabB.postMessage).toHaveBeenCalledTimes(1)
    expect(tabB.postMessage).toHaveBeenCalledWith({
      type: NOTIFICATION_SW_PUSH_CHANGE_MESSAGE_TYPE,
    })
    // Ensure zero secrets/endpoints leaked in any posted message
    const serialized = JSON.stringify([tabA.postMessage.mock.calls, tabB.postMessage.mock.calls])
    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('endpoint')
  })

  it('on notificationclick focuses the chosen client BEFORE posting sw-click and opens a new window directly for always-new-tab', async () => {
    const order: string[] = []
    const tabA: MockWindowClient = {
      url: 'https://dsh.example/',
      focused: false,
      visibilityState: 'visible',
      focus: vi.fn().mockImplementation(async () => {
        order.push('focus')
      }),
      postMessage: vi.fn().mockImplementation(() => {
        order.push('postMessage')
      }),
    }

    const env = runWorkerScript({
      origin: 'https://dsh.example',
      clients: [tabA],
    })

    await env.dispatch('notificationclick', {
      notification: {
        close: vi.fn(),
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          sessionId: 'sess-focus-order',
          clickId: 'click-order-1',
          clickBehavior: 'reuse-session-tab',
        },
      },
    })

    expect(order).toEqual(['focus', 'postMessage'])
    expect(env.openWindow).not.toHaveBeenCalled()

    // When clickBehavior is always-new-tab, SW opens a new same-origin tab directly inside notificationclick.
    const envAlwaysNew = runWorkerScript({
      origin: 'https://dsh.example',
      clients: [tabA],
    })
    await envAlwaysNew.dispatch('notificationclick', {
      notification: {
        close: vi.fn(),
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          sessionId: 'sess-new-tab',
          clickId: 'click-new-1',
          clickBehavior: 'always-new-tab',
        },
      },
    })

    expect(envAlwaysNew.openWindow).toHaveBeenCalledTimes(1)
    expect(envAlwaysNew.openWindow).toHaveBeenCalledWith(
      'https://dsh.example/?dsh_notif_session=sess-new-tab&dsh_notif_click=click-new-1',
    )
  })
})
