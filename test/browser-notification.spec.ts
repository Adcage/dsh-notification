import { describe, expect, it, vi } from 'vitest'
import {
  NOTIFICATION_SW_PATH,
  NOTIFICATION_SW_SCOPE,
  displaySystemNotification,
  ensureOwnedNotificationWorker,
  getRetainedNotificationCount,
  isOwnedServiceWorkerRegistration,
  unregisterOwnedNotificationWorker,
  type BrowserNotificationCtor,
  type BrowserNotificationEnv,
  type BrowserNotificationInstance,
  type ServiceWorkerRegistrationLike,
} from '../src/client/browser-notification.ts'

const ORIGIN = 'https://dsh.example'
const OWNED_SCRIPT_URL = `${ORIGIN}${NOTIFICATION_SW_PATH}`
const OWNED_SCOPE = `${ORIGIN}${NOTIFICATION_SW_SCOPE}`

function makeOwnedRegistration(overrides?: Partial<ServiceWorkerRegistrationLike>): ServiceWorkerRegistrationLike {
  return {
    scope: OWNED_SCOPE,
    active: { scriptURL: OWNED_SCRIPT_URL, state: 'activated' },
    waiting: null,
    installing: null,
    showNotification: vi.fn().mockResolvedValue(undefined),
    unregister: vi.fn().mockResolvedValue(true),
    ...overrides,
  }
}

function makeForeignRegistration(options?: {
  scriptURL?: string
  scope?: string
}): ServiceWorkerRegistrationLike {
  return {
    scope: options?.scope ?? `${ORIGIN}/`,
    active: { scriptURL: options?.scriptURL ?? `${ORIGIN}/sw.js`, state: 'activated' },
    waiting: null,
    installing: null,
    showNotification: vi.fn().mockResolvedValue(undefined),
    unregister: vi.fn().mockResolvedValue(true),
  }
}

function makeDesktopNotificationCtor(
  permission: 'default' | 'granted' | 'denied' = 'granted',
) {
  const instances: Array<{
    title: string
    options?: { body?: string; tag?: string; data?: unknown }
    instance: BrowserNotificationInstance
    close: ReturnType<typeof vi.fn>
  }> = []

  class FakeNotification implements BrowserNotificationInstance {
    static permission = permission
    onclick: ((event?: unknown) => void) | null = null
    close = vi.fn()

    constructor(title: string, options?: { body?: string; tag?: string; data?: unknown }) {
      instances.push({ title, options, instance: this, close: this.close })
    }
  }

  return {
    Ctor: FakeNotification as unknown as BrowserNotificationCtor,
    instances,
  }
}

function makeThrowingNotificationCtor(permission: 'default' | 'granted' | 'denied' = 'granted'): BrowserNotificationCtor {
  class ThrowingNotification {
    static permission = permission
    constructor() {
      throw new TypeError('Failed to construct \'Notification\': Illegal constructor.')
    }
  }
  return ThrowingNotification as unknown as BrowserNotificationCtor
}

describe('T07: isOwnedServiceWorkerRegistration (P04 strict ownership guard)', () => {
  it('accepts ONLY exact same-origin /dsh-notification/sw.js at /dsh-notification/ scope', () => {
    expect(isOwnedServiceWorkerRegistration(makeOwnedRegistration(), ORIGIN)).toBe(true)
    expect(
      isOwnedServiceWorkerRegistration(
        makeOwnedRegistration({
          active: null,
          installing: { scriptURL: OWNED_SCRIPT_URL, state: 'installing' },
        }),
        ORIGIN,
      ),
    ).toBe(true)
    expect(
      isOwnedServiceWorkerRegistration(
        makeOwnedRegistration({
          active: null,
          waiting: { scriptURL: OWNED_SCRIPT_URL, state: 'installed' },
        }),
        ORIGIN,
      ),
    ).toBe(true)
  })

  it('rejects foreign scripts, root scopes, cross-origin scripts, mixed workers, and missing metadata', () => {
    // Foreign root /sw.js
    expect(isOwnedServiceWorkerRegistration(makeForeignRegistration(), ORIGIN)).toBe(false)
    // Foreign root /pwa-sw.js
    expect(
      isOwnedServiceWorkerRegistration(
        makeForeignRegistration({ scriptURL: `${ORIGIN}/pwa-sw.js`, scope: `${ORIGIN}/` }),
        ORIGIN,
      ),
    ).toBe(false)
    // Foreign script occupying /dsh-notification/ scope
    expect(
      isOwnedServiceWorkerRegistration(
        makeForeignRegistration({ scriptURL: `${ORIGIN}/other.js`, scope: OWNED_SCOPE }),
        ORIGIN,
      ),
    ).toBe(false)
    // Owned script registered at root scope (never acceptable)
    expect(
      isOwnedServiceWorkerRegistration(
        makeOwnedRegistration({ scope: `${ORIGIN}/` }),
        ORIGIN,
      ),
    ).toBe(false)
    // Cross-origin script
    expect(
      isOwnedServiceWorkerRegistration(
        makeOwnedRegistration({ active: { scriptURL: `https://evil.example${NOTIFICATION_SW_PATH}` } }),
        ORIGIN,
      ),
    ).toBe(false)
    // Mixed active foreign + installing owned
    expect(
      isOwnedServiceWorkerRegistration(
        makeOwnedRegistration({
          active: { scriptURL: `${ORIGIN}/sw.js` },
          installing: { scriptURL: OWNED_SCRIPT_URL },
        }),
        ORIGIN,
      ),
    ).toBe(false)
    // No worker slots at all
    expect(
      isOwnedServiceWorkerRegistration(
        makeOwnedRegistration({ active: null, waiting: null, installing: null }),
        ORIGIN,
      ),
    ).toBe(false)
    // Null / undefined registration
    expect(isOwnedServiceWorkerRegistration(null, ORIGIN)).toBe(false)
    expect(isOwnedServiceWorkerRegistration(undefined, ORIGIN)).toBe(false)
  })
})

describe('T07: ensureOwnedNotificationWorker & unregisterOwnedNotificationWorker', () => {
  it('refuses unsupported environments and non-https non-loopback or file origins', async () => {
    expect(await ensureOwnedNotificationWorker({ location: { origin: ORIGIN } })).toEqual({
      ok: false,
      reason: 'unsupported',
    })

    for (const origin of ['http://192.168.1.20:3000', 'http://example.com', 'file://', 'null']) {
      const register = vi.fn()
      const getRegistration = vi.fn()
      const result = await ensureOwnedNotificationWorker({
        location: { origin },
        navigator: { serviceWorker: { getRegistration, register } },
      })
      expect(result).toEqual({ ok: false, reason: 'insecure-origin' })
      expect(getRegistration).not.toHaveBeenCalled()
      expect(register).not.toHaveBeenCalled()
    }
  })

  it('allows https and loopback origins (localhost, 127.0.0.1, [::1]) and registers narrow scope', async () => {
    for (const origin of [
      'https://dsh.example',
      'http://localhost:3000',
      'http://127.0.0.1:8080',
      'http://[::1]:3000',
    ]) {
      const owned = makeOwnedRegistration({
        scope: `${origin}${NOTIFICATION_SW_SCOPE}`,
        active: { scriptURL: `${origin}${NOTIFICATION_SW_PATH}`, state: 'activated' },
      })
      const getRegistration = vi.fn().mockResolvedValue(undefined)
      const register = vi.fn().mockResolvedValue(owned)

      const result = await ensureOwnedNotificationWorker({
        location: { origin },
        navigator: { serviceWorker: { getRegistration, register } },
      })

      expect(result).toEqual({ ok: true, registration: owned, status: 'registered' })
      expect(getRegistration).toHaveBeenCalledWith(NOTIFICATION_SW_SCOPE)
      expect(register).toHaveBeenCalledWith(NOTIFICATION_SW_PATH, { scope: NOTIFICATION_SW_SCOPE })
    }
  })

  it('reuses an existing owned registration without calling register again', async () => {
    const owned = makeOwnedRegistration()
    const getRegistration = vi.fn().mockResolvedValue(owned)
    const register = vi.fn()

    const result = await ensureOwnedNotificationWorker({
      location: { origin: ORIGIN },
      navigator: { serviceWorker: { getRegistration, register } },
    })

    expect(result).toEqual({ ok: true, registration: owned, status: 'existing' })
    expect(register).not.toHaveBeenCalled()
  })

  it('P04 negative: NEVER overwrites, unregisters, or borrows a foreign SW at /dsh-notification/', async () => {
    const foreignAtOurScope = makeForeignRegistration({
      scope: OWNED_SCOPE,
      scriptURL: `${ORIGIN}/other-plugin/sw.js`,
    })
    const getRegistration = vi.fn().mockResolvedValue(foreignAtOurScope)
    const register = vi.fn()

    const result = await ensureOwnedNotificationWorker({
      location: { origin: ORIGIN },
      navigator: { serviceWorker: { getRegistration, register } },
    })

    expect(result).toEqual({ ok: false, reason: 'foreign-worker-present' })
    expect(register).not.toHaveBeenCalled()
    expect(foreignAtOurScope.unregister).not.toHaveBeenCalled()
    expect(foreignAtOurScope.showNotification).not.toHaveBeenCalled()
  })

  it('P04 negative: NEVER overwrites or unregisters a foreign SW at root /sw.js; registers only narrow scope alongside it', async () => {
    const foreignRoot = makeForeignRegistration({
      scope: `${ORIGIN}/`,
      scriptURL: `${ORIGIN}/sw.js`,
    })
    const owned = makeOwnedRegistration()
    const getRegistration = vi.fn().mockResolvedValue(foreignRoot)
    const register = vi.fn().mockResolvedValue(owned)

    const result = await ensureOwnedNotificationWorker({
      location: { origin: ORIGIN },
      navigator: { serviceWorker: { getRegistration, register } },
    })

    expect(result).toEqual({ ok: true, registration: owned, status: 'registered' })
    expect(register).toHaveBeenCalledWith(NOTIFICATION_SW_PATH, { scope: NOTIFICATION_SW_SCOPE })
    expect(foreignRoot.unregister).not.toHaveBeenCalled()
    expect(foreignRoot.showNotification).not.toHaveBeenCalled()
  })

  it('P04 negative: unregisterOwnedNotificationWorker unregisters ONLY owned registrations and NEVER foreign ones', async () => {
    const foreignRoot = makeForeignRegistration({ scope: `${ORIGIN}/`, scriptURL: `${ORIGIN}/sw.js` })
    const foreignScoped = makeForeignRegistration({ scope: OWNED_SCOPE, scriptURL: `${ORIGIN}/pwa-sw.js` })
    const owned = makeOwnedRegistration()

    for (const foreign of [foreignRoot, foreignScoped]) {
      const res = await unregisterOwnedNotificationWorker({
        location: { origin: ORIGIN },
        navigator: { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(foreign) } },
      })
      expect(res).toEqual({ ok: false, unregistered: false, reason: 'foreign-worker-present' })
      expect(foreign.unregister).not.toHaveBeenCalled()
    }

    const ownedRes = await unregisterOwnedNotificationWorker({
      location: { origin: ORIGIN },
      navigator: { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(owned) } },
    })
    expect(ownedRes).toEqual({ ok: true, unregistered: true })
    expect(owned.unregister).toHaveBeenCalledTimes(1)
  })
})

describe('T07: displaySystemNotification', () => {
  it('displays via desktop Notification constructor and invokes onClick at most once + closes notification', async () => {
    const { Ctor, instances } = makeDesktopNotificationCtor('granted')
    const onClick = vi.fn()

    const result = await displaySystemNotification(
      {
        title: '会话 B · 回答完成',
        body: '所有测试已通过。',
        tag: 'dsh-notification:v1:abc',
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          eventId: 'v1:abc',
          sessionId: 'sess-b',
          clickId: 'click-1',
          scopeKey: '0123456789abcdef01234567',
          // Simulate accidental extra sensitive fields via cast:
          ...({ preview: 'secret', url: 'https://evil.example' } as Record<string, unknown>),
        },
        onClick,
      },
      { Notification: Ctor, location: { origin: ORIGIN } },
    )

    expect(result).toEqual({ ok: true, method: 'notification' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.title).toBe('会话 B · 回答完成')
    expect(instances[0]?.options).toEqual({
      body: '所有测试已通过。',
      tag: 'dsh-notification:v1:abc',
      data: {
        plugin: 'dsh-notification',
        kind: 'completed',
        eventId: 'v1:abc',
        sessionId: 'sess-b',
        clickId: 'click-1',
        scopeKey: '0123456789abcdef01234567',
      },
    })

    // Fire onclick twice — callback must run AT MOST ONCE
    instances[0]?.instance.onclick?.()
    instances[0]?.instance.onclick?.()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith({
      plugin: 'dsh-notification',
      kind: 'completed',
      eventId: 'v1:abc',
      sessionId: 'sess-b',
      clickId: 'click-1',
      scopeKey: '0123456789abcdef01234567',
    })
    expect(instances[0]?.close).toHaveBeenCalledTimes(1)
  })

  it('exits safely when Notification is unsupported, permission is not granted, or isStillAllowed returns false', async () => {
    expect(
      await displaySystemNotification(
        { title: 't', body: 'b', tag: 'tag' },
        { location: { origin: ORIGIN } },
      ),
    ).toEqual({ ok: false, reason: 'unsupported' })

    const denied = makeDesktopNotificationCtor('denied')
    expect(
      await displaySystemNotification(
        { title: 't', body: 'b', tag: 'tag' },
        { Notification: denied.Ctor, location: { origin: ORIGIN } },
      ),
    ).toEqual({ ok: false, reason: 'permission-not-granted' })
    expect(denied.instances).toHaveLength(0)

    const granted = makeDesktopNotificationCtor('granted')
    expect(
      await displaySystemNotification(
        { title: 't', body: 'b', tag: 'tag', isStillAllowed: () => false },
        { Notification: granted.Ctor, location: { origin: ORIGIN } },
      ),
    ).toEqual({ ok: false, reason: 'not-allowed' })
    expect(granted.instances).toHaveLength(0)
  })

  it('re-checks isStillAllowed right before SW showNotification after async getRegistration', async () => {
    let allowed = true
    const owned = makeOwnedRegistration()
    const getRegistration = vi.fn().mockImplementation(async () => {
      allowed = false
      return owned
    })

    const env: BrowserNotificationEnv = {
      Notification: makeThrowingNotificationCtor('granted'),
      location: { origin: ORIGIN },
      navigator: { serviceWorker: { getRegistration } },
    }

    const result = await displaySystemNotification(
      {
        title: 't',
        body: 'b',
        tag: 'tag',
        isStillAllowed: () => allowed,
      },
      env,
    )

    expect(result).toEqual({ ok: false, reason: 'not-allowed' })
    expect(owned.showNotification).not.toHaveBeenCalled()
  })

  it('falls back to ONLY owned active /dsh-notification/sw.js when new Notification() throws (Android Chrome)', async () => {
    const owned = makeOwnedRegistration()
    const getRegistration = vi.fn().mockResolvedValue(owned)

    const result = await displaySystemNotification(
      {
        title: '会话 B · 回答完成',
        body: '完成摘要',
        tag: 'dsh-notification:v1:xyz',
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          eventId: 'v1:xyz',
          sessionId: 'sess-b',
          clickId: 'click-sw',
        },
      },
      {
        Notification: makeThrowingNotificationCtor('granted'),
        location: { origin: ORIGIN },
        navigator: { serviceWorker: { getRegistration } },
      },
    )

    expect(result).toEqual({ ok: true, method: 'service-worker' })
    expect(getRegistration).toHaveBeenCalledWith(NOTIFICATION_SW_SCOPE)
    expect(owned.showNotification).toHaveBeenCalledWith('会话 B · 回答完成', {
      body: '完成摘要',
      tag: 'dsh-notification:v1:xyz',
      data: {
        plugin: 'dsh-notification',
        kind: 'completed',
        eventId: 'v1:xyz',
        sessionId: 'sess-b',
        clickId: 'click-sw',
      },
    })
  })

  it('P04 negative: NEVER calls showNotification on foreign /sw.js, /pwa-sw.js, or foreign /dsh-notification/ registrations', async () => {
    const foreignCases = [
      makeForeignRegistration({ scope: `${ORIGIN}/`, scriptURL: `${ORIGIN}/sw.js` }),
      makeForeignRegistration({ scope: `${ORIGIN}/`, scriptURL: `${ORIGIN}/pwa-sw.js` }),
      makeForeignRegistration({ scope: OWNED_SCOPE, scriptURL: `${ORIGIN}/other-sw.js` }),
    ]

    for (const foreign of foreignCases) {
      const getRegistration = vi.fn().mockResolvedValue(foreign)
      const result = await displaySystemNotification(
        { title: 't', body: 'b', tag: 'tag' },
        {
          Notification: makeThrowingNotificationCtor('granted'),
          location: { origin: ORIGIN },
          navigator: { serviceWorker: { getRegistration } },
        },
      )

      expect(result).toEqual({ ok: false, reason: 'foreign-worker-present' })
      expect(getRegistration).toHaveBeenCalledWith(NOTIFICATION_SW_SCOPE)
      expect(foreign.showNotification).not.toHaveBeenCalled()
      expect(foreign.unregister).not.toHaveBeenCalled()
    }
  })

  it('exits safely when owned SW is not active yet (only installing or waiting or redundant)', async () => {
    const inactiveCases = [
      makeOwnedRegistration({
        active: null,
        installing: { scriptURL: OWNED_SCRIPT_URL, state: 'installing' },
      }),
      makeOwnedRegistration({
        active: null,
        waiting: { scriptURL: OWNED_SCRIPT_URL, state: 'installed' },
      }),
      makeOwnedRegistration({
        active: { scriptURL: OWNED_SCRIPT_URL, state: 'redundant' },
      }),
    ]

    for (const reg of inactiveCases) {
      const result = await displaySystemNotification(
        { title: 't', body: 'b', tag: 'tag' },
        {
          Notification: makeThrowingNotificationCtor('granted'),
          location: { origin: ORIGIN },
          navigator: { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(reg) } },
        },
      )

      expect(result).toEqual({ ok: false, reason: 'service-worker-not-active' })
      expect(reg.showNotification).not.toHaveBeenCalled()
    }
  })

  it('uses owned active SW directly when preferServiceWorker is true without calling new Notification()', async () => {
    const owned = makeOwnedRegistration()
    const desktop = makeDesktopNotificationCtor('granted')

    const result = await displaySystemNotification(
      {
        title: 't',
        body: 'b',
        tag: 'tag',
        preferServiceWorker: true,
      },
      {
        Notification: desktop.Ctor,
        location: { origin: ORIGIN },
        navigator: { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(owned) } },
      },
    )

    expect(result).toEqual({ ok: true, method: 'service-worker' })
    expect(desktop.instances).toHaveLength(0)
    expect(owned.showNotification).toHaveBeenCalledTimes(1)
  })

  it('preferServiceWorkerIfReady uses owned active SW when ready, falls back to Notification when SW unavailable/foreign, and aborts if disallowed', async () => {
    const owned = makeOwnedRegistration()
    const desktop = makeDesktopNotificationCtor('granted')

    const swRes = await displaySystemNotification(
      {
        title: '会话 A · 回答完成',
        body: '已完成',
        tag: 'dsh-notification:sw-ready',
        preferServiceWorkerIfReady: true,
        data: {
          plugin: 'dsh-notification',
          kind: 'completed',
          clickId: 'c-sw-1',
          sessionId: 'sess-a',
          clickBehavior: 'reuse-session-tab',
        },
      },
      {
        Notification: desktop.Ctor,
        location: { origin: ORIGIN },
        navigator: { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(owned) } },
      },
    )
    expect(swRes).toEqual({ ok: true, method: 'service-worker' })
    expect(desktop.instances).toHaveLength(0)
    expect(owned.showNotification).toHaveBeenCalledWith('会话 A · 回答完成', {
      body: '已完成',
      tag: 'dsh-notification:sw-ready',
      data: {
        plugin: 'dsh-notification',
        kind: 'completed',
        clickId: 'c-sw-1',
        sessionId: 'sess-a',
        clickBehavior: 'reuse-session-tab',
      },
    })

    // Foreign worker: never calls foreign showNotification, falls back cleanly to desktop Notification
    const foreign = makeForeignRegistration()
    const fallbackRes = await displaySystemNotification(
      {
        title: '回退桌面通知',
        body: '内容',
        tag: 'dsh-notification:fallback',
        preferServiceWorkerIfReady: true,
      },
      {
        Notification: desktop.Ctor,
        location: { origin: ORIGIN },
        navigator: { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(foreign) } },
      },
    )
    expect(fallbackRes).toEqual({ ok: true, method: 'notification' })
    expect(foreign.showNotification).not.toHaveBeenCalled()
    expect(desktop.instances).toHaveLength(1)

    // Retained against GC until onclose/onclick fires
    expect(getRetainedNotificationCount()).toBeGreaterThanOrEqual(1)
    desktop.instances[0]?.instance.onclose?.()

    // If isStillAllowed turns false during async getRegistration, must NOT fall through to Notification
    let allowed = true
    const blockedRes = await displaySystemNotification(
      {
        title: '不应展示',
        body: '内容',
        tag: 'dsh-notification:disallowed',
        preferServiceWorkerIfReady: true,
        isStillAllowed: () => allowed,
      },
      {
        Notification: desktop.Ctor,
        location: { origin: ORIGIN },
        navigator: {
          serviceWorker: {
            getRegistration: vi.fn().mockImplementation(async () => {
              allowed = false
              return undefined
            }),
          },
        },
      },
    )
    expect(blockedRes).toEqual({ ok: false, reason: 'not-allowed' })
    expect(desktop.instances).toHaveLength(1)
  })
})
