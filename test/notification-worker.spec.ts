import { describe, expect, it, vi } from 'vitest'
import {
  NOTIFICATION_SW_CLICK_MESSAGE_TYPE,
  NOTIFICATION_SW_MARKER,
  NOTIFICATION_SW_PATH,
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
}) {
  const origin = options?.origin ?? 'https://dsh.example'
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const skipWaiting = vi.fn().mockResolvedValue(undefined)
  const claim = vi.fn().mockResolvedValue(undefined)
  const matchAll = vi.fn().mockResolvedValue(options?.clients ?? [])
  const openWindow = options?.openWindow ?? vi.fn().mockResolvedValue(null)

  const mockSelf = {
    location: { origin, href: `${origin}${NOTIFICATION_SW_PATH}` },
    skipWaiting,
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
    dispatch,
  }
}

describe('T07: host notification service worker script and route', () => {
  it('exports the narrow worker path, scope, and marker constants', () => {
    expect(NOTIFICATION_SW_PATH).toBe('/dsh-notification/sw.js')
    expect(NOTIFICATION_SW_SCOPE).toBe('/dsh-notification/')
    expect(NOTIFICATION_SW_MARKER).toBe('dsh-notification-sw-v1')
  })

  it('generates syntactically valid JS containing marker and strictly excluding fetch, caches, claim, and push', () => {
    const script = buildNotificationWorkerScript()

    expect(script).toContain(`/* ${NOTIFICATION_SW_MARKER} */`)
    expect(() => new Function(script)).not.toThrow()

    // P04 strict boundaries: no fetch interception, no Cache Storage, no clients.claim, no Web Push
    expect(script).not.toMatch(/\bfetch\b/i)
    expect(script).not.toMatch(/\bcaches\b/i)
    expect(script).not.toMatch(/clients\.claim/i)
    expect(script).not.toMatch(/\bpushManager\b/i)
    expect(script).not.toMatch(/['"]push['"]/i)
  })

  it('registers ONLY install, activate, and notificationclick listeners; install skips waiting and activate never claims clients', async () => {
    const env = runWorkerScript()

    expect(Array.from(env.listeners.keys()).sort()).toEqual([
      'activate',
      'install',
      'notificationclick',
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
})
