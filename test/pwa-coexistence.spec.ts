import { describe, expect, it, vi } from 'vitest'
import {
  NOTIFICATION_SW_PATH,
  NOTIFICATION_SW_SCOPE,
  displaySystemNotification,
  ensureOwnedNotificationWorker,
  isOwnedServiceWorkerRegistration,
  unregisterOwnedNotificationWorker,
  type BrowserNotificationCtor,
  type BrowserNotificationEnv,
  type ServiceWorkerRegistrationLike,
} from '../src/client/browser-notification.ts'
import type { StorageLike } from '../src/client/device-preference.ts'
import { computeCoordinationScopeHash } from '../src/client/tab-coordination.ts'
import {
  buildPwaHintStorageKey,
  detectPwaCoexistence,
  dismissPwaRecommendation,
  readPwaRecommendationDismissed,
  shouldShowPwaRecommendation,
  type PwaDetectionEnv,
  type PwaRecommendationSurface,
} from '../src/client/pwa-coexistence.ts'

const ORIGIN = 'https://dsh.example'
const OTHER_ORIGIN = 'https://other.dsh.example'
const SCOPE_KEY = 'a1b2c3d4e5f60718'
const OTHER_SCOPE_KEY = 'f1e2d3c4b5a69788'
const OWNED_SCOPE = `${ORIGIN}${NOTIFICATION_SW_SCOPE}`
const OWNED_SCRIPT = `${ORIGIN}${NOTIFICATION_SW_PATH}`
const PWA_ROOT_SCOPE = `${ORIGIN}/`
const PWA_ROOT_SCRIPT = `${ORIGIN}/sw.js`

interface MockRegistration extends ServiceWorkerRegistrationLike {
  readonly scope: string
  readonly showNotification: ReturnType<typeof vi.fn>
  readonly unregister: ReturnType<typeof vi.fn>
}

interface MockSwHarness {
  readonly registrations: Map<string, MockRegistration>
  readonly registerCalls: Array<{ scriptURL: string; scope: string }>
  readonly serviceWorker: {
    getRegistration: (clientURL?: string) => Promise<ServiceWorkerRegistrationLike | undefined>
    getRegistrations: () => Promise<readonly ServiceWorkerRegistrationLike[]>
    register: (
      scriptURL: string,
      options?: { readonly scope?: string },
    ) => Promise<ServiceWorkerRegistrationLike>
  }
  addRegistration: (scriptURL: string, scope: string) => MockRegistration
  removeRegistration: (scope: string) => boolean
  toBrowserEnv: (Notification?: BrowserNotificationCtor) => BrowserNotificationEnv
  toPwaDetectionEnv: (options?: {
    hasManifest?: boolean
    installedPluginIds?: readonly string[]
    origin?: string
  }) => PwaDetectionEnv
}

function createMemoryStorage(): StorageLike & { readonly store: Map<string, string> } {
  const store = new Map<string, string>()
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  }
}

function makeThrowingNotificationCtor(
  permission: 'default' | 'granted' | 'denied' = 'granted',
): BrowserNotificationCtor {
  class ThrowingNotification {
    static permission = permission
    constructor() {
      throw new TypeError("Failed to construct 'Notification': Illegal constructor.")
    }
  }
  return ThrowingNotification as unknown as BrowserNotificationCtor
}

/**
 * Browser-faithful mock ServiceWorkerContainer implementing W3C longest-prefix
 * scope matching so root `/` (PWA) and `/dsh-notification/` (Notification)
 * registrations interact identically to real browsers.
 */
function createMockSwHarness(origin = ORIGIN): MockSwHarness {
  const registrations = new Map<string, MockRegistration>()
  const registerCalls: Array<{ scriptURL: string; scope: string }> = []

  function makeReg(scriptURL: string, scope: string): MockRegistration {
    const resolvedScript = new URL(scriptURL, origin).href
    const resolvedScope = new URL(scope, origin).href
    const reg: MockRegistration = {
      scope: resolvedScope,
      active: { scriptURL: resolvedScript, state: 'activated' },
      waiting: null,
      installing: null,
      showNotification: vi.fn().mockResolvedValue(undefined),
      unregister: vi.fn().mockImplementation(async () => registrations.delete(resolvedScope)),
    }
    return reg
  }

  function addRegistration(scriptURL: string, scope: string): MockRegistration {
    const reg = makeReg(scriptURL, scope)
    registrations.set(reg.scope, reg)
    return reg
  }

  function removeRegistration(scope: string): boolean {
    return registrations.delete(new URL(scope, origin).href)
  }

  const serviceWorker = {
    getRegistration: vi.fn(async (clientURL = '/'): Promise<ServiceWorkerRegistrationLike | undefined> => {
      const targetHref = new URL(clientURL, origin).href
      let best: MockRegistration | undefined
      for (const reg of registrations.values()) {
        if (targetHref.startsWith(reg.scope)) {
          if (!best || reg.scope.length > best.scope.length) {
            best = reg
          }
        }
      }
      return best
    }),
    getRegistrations: vi.fn(async (): Promise<readonly ServiceWorkerRegistrationLike[]> => {
      return [...registrations.values()]
    }),
    register: vi.fn(
      async (
        scriptURL: string,
        options?: { readonly scope?: string },
      ): Promise<ServiceWorkerRegistrationLike> => {
        const resolvedScript = new URL(scriptURL, origin).href
        const defaultScope = new URL('./', resolvedScript).href
        const resolvedScope = options?.scope ? new URL(options.scope, origin).href : defaultScope
        registerCalls.push({ scriptURL: resolvedScript, scope: resolvedScope })
        const reg = makeReg(resolvedScript, resolvedScope)
        registrations.set(reg.scope, reg)
        return reg
      },
    ),
  }

  return {
    registrations,
    registerCalls,
    serviceWorker,
    addRegistration,
    removeRegistration,
    toBrowserEnv: (Notification?: BrowserNotificationCtor): BrowserNotificationEnv => ({
      location: { origin, protocol: new URL(origin).protocol, hostname: new URL(origin).hostname },
      navigator: { serviceWorker },
      ...(Notification ? { Notification } : {}),
    }),
    toPwaDetectionEnv: (options): PwaDetectionEnv => ({
      origin: options?.origin ?? origin,
      navigator: { serviceWorker },
      document: {
        querySelector: (selector: string) =>
          options?.hasManifest && selector === 'link[rel="manifest"]' ? { rel: 'manifest' } : null,
      },
      ...(options?.installedPluginIds !== undefined
        ? { installedPluginIds: options.installedPluginIds }
        : {}),
    }),
  }
}

describe('pwa-coexistence detection, storage, and recommendation policy', () => {
  describe('detectPwaCoexistence', () => {
    it('returns pwaDetected=false when environment is empty or only owned SW is registered', async () => {
      expect(await detectPwaCoexistence({})).toEqual({
        pwaDetected: false,
        source: 'none',
        foreignWorkerScopes: [],
      })

      const harness = createMockSwHarness()
      harness.addRegistration(OWNED_SCRIPT, OWNED_SCOPE)

      const result = await detectPwaCoexistence(
        harness.toPwaDetectionEnv({
          hasManifest: false,
          installedPluginIds: ['dsh-notification', 'other-plugin'],
        }),
      )

      expect(result).toEqual({
        pwaDetected: false,
        source: 'none',
        foreignWorkerScopes: [],
      })
    })

    it('detects PWA via installedPluginIds matching /pwa/i while excluding dsh-notification', async () => {
      const onlySelf = await detectPwaCoexistence({
        origin: ORIGIN,
        installedPluginIds: ['dsh-notification'],
      })
      expect(onlySelf).toEqual({
        pwaDetected: false,
        source: 'none',
        foreignWorkerScopes: [],
      })

      const withPwaPlugin = await detectPwaCoexistence({
        origin: ORIGIN,
        installedPluginIds: ['dsh-notification', '@community/DSH-PWA-Support'],
      })
      expect(withPwaPlugin).toEqual({
        pwaDetected: true,
        source: 'plugin-registry',
        foreignWorkerScopes: [],
      })
    })

    it('detects foreign Service Worker registrations and records their scopes without modifying them', async () => {
      const harness = createMockSwHarness()
      const owned = harness.addRegistration(OWNED_SCRIPT, OWNED_SCOPE)
      const pwa = harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)
      const extra = harness.addRegistration(`${ORIGIN}/app/sw.js`, `${ORIGIN}/app/`)

      const result = await detectPwaCoexistence(harness.toPwaDetectionEnv())

      expect(result).toEqual({
        pwaDetected: true,
        source: 'foreign-sw',
        foreignWorkerScopes: [PWA_ROOT_SCOPE, `${ORIGIN}/app/`],
      })
      // Strictly read-only: never registers or unregisters anything
      expect(harness.registerCalls).toHaveLength(0)
      expect(owned.unregister).not.toHaveBeenCalled()
      expect(pwa.unregister).not.toHaveBeenCalled()
      expect(extra.unregister).not.toHaveBeenCalled()
    })

    it('detects PWA via link[rel="manifest"] when no plugin id or foreign SW is present', async () => {
      const harness = createMockSwHarness()
      const result = await detectPwaCoexistence(harness.toPwaDetectionEnv({ hasManifest: true }))

      expect(result).toEqual({
        pwaDetected: true,
        source: 'manifest',
        foreignWorkerScopes: [],
      })
    })

    it('prefers plugin-registry over foreign-sw over manifest while preserving foreignWorkerScopes', async () => {
      const harness = createMockSwHarness()
      harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)

      const result = await detectPwaCoexistence(
        harness.toPwaDetectionEnv({
          hasManifest: true,
          installedPluginIds: ['dsh-pwa'],
        }),
      )

      expect(result).toEqual({
        pwaDetected: true,
        source: 'plugin-registry',
        foreignWorkerScopes: [PWA_ROOT_SCOPE],
      })
    })

    it('swallows all errors cleanly and returns none', async () => {
      const result = await detectPwaCoexistence({
        origin: ORIGIN,
        navigator: {
          serviceWorker: {
            getRegistrations: async () => {
              throw new Error('SecurityError: SW blocked')
            },
          },
        },
        document: {
          querySelector: () => {
            throw new Error('DOM unavailable')
          },
        },
      })

      expect(result).toEqual({
        pwaDetected: false,
        source: 'none',
        foreignWorkerScopes: [],
      })

      // Even a throwing getter on env itself must be swallowed cleanly.
      const hostileEnv = {} as PwaDetectionEnv
      Object.defineProperty(hostileEnv, 'installedPluginIds', {
        get() {
          throw new Error('getter exploded')
        },
      })
      expect(await detectPwaCoexistence(hostileEnv)).toEqual({
        pwaDetected: false,
        source: 'none',
        foreignWorkerScopes: [],
      })
    })
  })

  describe('dismissal storage helpers', () => {
    it('builds key using dsh-notification.pwa-hint.v1. + computeCoordinationScopeHash(origin, scopeKey)', () => {
      const expected = `dsh-notification.pwa-hint.v1.${computeCoordinationScopeHash(ORIGIN, SCOPE_KEY)}`
      expect(buildPwaHintStorageKey(ORIGIN, SCOPE_KEY)).toBe(expected)
      expect(buildPwaHintStorageKey(ORIGIN, SCOPE_KEY)).not.toBe(
        buildPwaHintStorageKey(ORIGIN, OTHER_SCOPE_KEY),
      )
      expect(buildPwaHintStorageKey(ORIGIN, SCOPE_KEY)).not.toBe(
        buildPwaHintStorageKey(OTHER_ORIGIN, SCOPE_KEY),
      )
    })

    it('persists dismissal per (origin, scopeKey) and returns false on missing or corrupted storage', () => {
      const storage = createMemoryStorage()
      expect(readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage)).toBe(false)

      dismissPwaRecommendation(ORIGIN, SCOPE_KEY, storage)
      expect(storage.store.get(buildPwaHintStorageKey(ORIGIN, SCOPE_KEY))).toBe('1')
      expect(readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage)).toBe(true)
      // Isolated across scopeKey and origin
      expect(readPwaRecommendationDismissed(ORIGIN, OTHER_SCOPE_KEY, storage)).toBe(false)
      expect(readPwaRecommendationDismissed(OTHER_ORIGIN, SCOPE_KEY, storage)).toBe(false)

      // Corrupted value returns false
      storage.setItem(buildPwaHintStorageKey(ORIGIN, OTHER_SCOPE_KEY), 'corrupted-payload')
      expect(readPwaRecommendationDismissed(ORIGIN, OTHER_SCOPE_KEY, storage)).toBe(false)

      // Null storage returns false and dismiss is a safe no-op
      expect(readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, null)).toBe(false)
      expect(() => dismissPwaRecommendation(ORIGIN, SCOPE_KEY, null)).not.toThrow()
    })

    it('swallows storage read/write errors safely', () => {
      const throwingStorage: StorageLike = {
        getItem: () => {
          throw new Error('SecurityError')
        },
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {
          throw new Error('SecurityError')
        },
      }

      expect(readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, throwingStorage)).toBe(false)
      expect(() => dismissPwaRecommendation(ORIGIN, SCOPE_KEY, throwingStorage)).not.toThrow()
    })
  })

  describe('shouldShowPwaRecommendation', () => {
    const ALL_SURFACES: readonly PwaRecommendationSurface[] = [
      'main-page',
      'settings-page',
      'row',
      'system-notification',
      'popup',
    ]

    it('never shows on system-notification or popup even when PWA is absent and not dismissed', () => {
      expect(
        shouldShowPwaRecommendation({
          pwaDetected: false,
          dismissed: false,
          surface: 'system-notification',
        }),
      ).toBe(false)
      expect(
        shouldShowPwaRecommendation({
          pwaDetected: false,
          dismissed: false,
          surface: 'popup',
        }),
      ).toBe(false)
    })

    it('returns false on every surface when pwaDetected=true or dismissed=true', () => {
      for (const surface of ALL_SURFACES) {
        expect(shouldShowPwaRecommendation({ pwaDetected: true, dismissed: false, surface })).toBe(
          false,
        )
        expect(shouldShowPwaRecommendation({ pwaDetected: false, dismissed: true, surface })).toBe(
          false,
        )
        expect(shouldShowPwaRecommendation({ pwaDetected: true, dismissed: true, surface })).toBe(
          false,
        )
      }
    })

    it('returns true on settings/main UI surfaces when !pwaDetected && !dismissed', () => {
      expect(
        shouldShowPwaRecommendation({ pwaDetected: false, dismissed: false, surface: 'main-page' }),
      ).toBe(true)
      expect(
        shouldShowPwaRecommendation({
          pwaDetected: false,
          dismissed: false,
          surface: 'settings-page',
        }),
      ).toBe(true)
      expect(
        shouldShowPwaRecommendation({ pwaDetected: false, dismissed: false, surface: 'row' }),
      ).toBe(true)
    })
  })
})

describe('X01 6-combination coexistence matrix (Notification <-> independent PWA)', () => {
  it('X01-1 (Notification only): registers narrow /dsh-notification/ worker, shows dismissible UI hint only on settings/main surfaces', async () => {
    const harness = createMockSwHarness()
    const storage = createMemoryStorage()
    const browserEnv = harness.toBrowserEnv(makeThrowingNotificationCtor('granted'))

    const ensureResult = await ensureOwnedNotificationWorker(browserEnv)
    expect(ensureResult.ok).toBe(true)
    if (!ensureResult.ok) return
    expect(ensureResult.status).toBe('registered')
    expect(isOwnedServiceWorkerRegistration(ensureResult.registration, ORIGIN)).toBe(true)
    expect(harness.registrations.size).toBe(1)
    expect(harness.registrations.has(OWNED_SCOPE)).toBe(true)

    const displayResult = await displaySystemNotification(
      {
        title: 'Task complete',
        body: 'Finished',
        tag: 'x01-1',
        preferServiceWorker: true,
      },
      browserEnv,
    )
    expect(displayResult).toEqual({ ok: true, method: 'service-worker' })
    expect(harness.registrations.get(OWNED_SCOPE)?.showNotification).toHaveBeenCalledTimes(1)

    const detection = await detectPwaCoexistence(harness.toPwaDetectionEnv())
    expect(detection).toEqual({
      pwaDetected: false,
      source: 'none',
      foreignWorkerScopes: [],
    })

    const initialDismissed = readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage)
    expect(initialDismissed).toBe(false)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: initialDismissed,
        surface: 'main-page',
      }),
    ).toBe(true)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: initialDismissed,
        surface: 'settings-page',
      }),
    ).toBe(true)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: initialDismissed,
        surface: 'system-notification',
      }),
    ).toBe(false)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: initialDismissed,
        surface: 'popup',
      }),
    ).toBe(false)

    // Dismiss hides persistently per (origin, scopeKey)
    dismissPwaRecommendation(ORIGIN, SCOPE_KEY, storage)
    const dismissedAfter = readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage)
    expect(dismissedAfter).toBe(true)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: dismissedAfter,
        surface: 'main-page',
      }),
    ).toBe(false)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: readPwaRecommendationDismissed(ORIGIN, OTHER_SCOPE_KEY, storage),
        surface: 'main-page',
      }),
    ).toBe(true)
  })

  it('X01-2 (PWA only): detects root /sw.js + manifest, suppresses recommendation, never mutates PWA registration', async () => {
    const harness = createMockSwHarness()
    const pwaReg = harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)

    const detection = await detectPwaCoexistence(harness.toPwaDetectionEnv({ hasManifest: true }))
    expect(detection).toEqual({
      pwaDetected: true,
      source: 'foreign-sw',
      foreignWorkerScopes: [PWA_ROOT_SCOPE],
    })

    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: false,
        surface: 'main-page',
      }),
    ).toBe(false)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: detection.pwaDetected,
        dismissed: false,
        surface: 'settings-page',
      }),
    ).toBe(false)

    expect(harness.registerCalls).toHaveLength(0)
    expect(pwaReg.unregister).not.toHaveBeenCalled()
    expect(harness.registrations.get(PWA_ROOT_SCOPE)).toBe(pwaReg)
  })

  it('X01-3 (Notification first, then PWA installs root /sw.js): both coexist cleanly and recommendation auto-hides', async () => {
    const harness = createMockSwHarness()
    const browserEnv = harness.toBrowserEnv(makeThrowingNotificationCtor('granted'))

    // 1. Notification installs first
    const firstEnsure = await ensureOwnedNotificationWorker(browserEnv)
    expect(firstEnsure.ok).toBe(true)
    const notifReg = harness.registrations.get(OWNED_SCOPE)
    expect(notifReg).toBeDefined()

    const beforePwa = await detectPwaCoexistence(harness.toPwaDetectionEnv())
    expect(beforePwa.pwaDetected).toBe(false)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: beforePwa.pwaDetected,
        dismissed: false,
        surface: 'settings-page',
      }),
    ).toBe(true)

    // 2. PWA subsequently installs root /sw.js + manifest
    const pwaReg = harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)
    expect(harness.registrations.size).toBe(2)

    // Notification continues working on /dsh-notification/ without touching PWA
    const secondEnsure = await ensureOwnedNotificationWorker(browserEnv)
    expect(secondEnsure.ok).toBe(true)
    if (secondEnsure.ok) {
      expect(secondEnsure.status).toBe('existing')
      expect(secondEnsure.registration).toBe(notifReg)
    }

    const displayResult = await displaySystemNotification(
      { title: 'Ping', body: 'Hello', tag: 'x01-3', preferServiceWorker: true },
      browserEnv,
    )
    expect(displayResult).toEqual({ ok: true, method: 'service-worker' })
    expect(notifReg?.showNotification).toHaveBeenCalledTimes(1)
    expect(pwaReg.showNotification).not.toHaveBeenCalled()

    // Recommendation auto-hides once PWA appears
    const afterPwa = await detectPwaCoexistence(harness.toPwaDetectionEnv({ hasManifest: true }))
    expect(afterPwa).toEqual({
      pwaDetected: true,
      source: 'foreign-sw',
      foreignWorkerScopes: [PWA_ROOT_SCOPE],
    })
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: afterPwa.pwaDetected,
        dismissed: false,
        surface: 'settings-page',
      }),
    ).toBe(false)
  })

  it('X01-4 (PWA first on root /, then Notification installs): registers /dsh-notification/ without overwriting or unregistering PWA', async () => {
    const harness = createMockSwHarness()
    const pwaReg = harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)
    const browserEnv = harness.toBrowserEnv(makeThrowingNotificationCtor('granted'))

    // getRegistration('/dsh-notification/') initially resolves to parent root `/` PWA SW
    expect(await harness.serviceWorker.getRegistration(NOTIFICATION_SW_SCOPE)).toBe(pwaReg)

    // Notification installs its narrow scope alongside PWA
    const ensureResult = await ensureOwnedNotificationWorker(browserEnv)
    expect(ensureResult.ok).toBe(true)
    if (!ensureResult.ok) return
    expect(ensureResult.status).toBe('registered')
    expect(isOwnedServiceWorkerRegistration(ensureResult.registration, ORIGIN)).toBe(true)

    // PWA registration was NEVER overwritten or unregistered
    expect(pwaReg.unregister).not.toHaveBeenCalled()
    expect(await harness.serviceWorker.getRegistration('/')).toBe(pwaReg)
    expect(harness.registrations.size).toBe(2)
    expect(harness.registerCalls).toEqual([
      { scriptURL: OWNED_SCRIPT, scope: OWNED_SCOPE },
    ])

    // Notification displays through its own SW; PWA SW untouched
    const displayResult = await displaySystemNotification(
      { title: 'Reply ready', body: 'Summary', tag: 'x01-4', preferServiceWorker: true },
      browserEnv,
    )
    expect(displayResult).toEqual({ ok: true, method: 'service-worker' })
    expect(harness.registrations.get(OWNED_SCOPE)?.showNotification).toHaveBeenCalledTimes(1)
    expect(pwaReg.showNotification).not.toHaveBeenCalled()

    // Detection still recognizes coexisting PWA
    const detection = await detectPwaCoexistence(harness.toPwaDetectionEnv({ hasManifest: true }))
    expect(detection.pwaDetected).toBe(true)
    expect(detection.foreignWorkerScopes).toEqual([PWA_ROOT_SCOPE])
  })

  it('X01-5 (Notification disabled/uninstalled while PWA stays): unregisters ONLY /dsh-notification/ and NEVER PWA root /sw.js', async () => {
    const harness = createMockSwHarness()
    const pwaReg = harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)
    const browserEnv = harness.toBrowserEnv()

    const ensureResult = await ensureOwnedNotificationWorker(browserEnv)
    expect(ensureResult.ok).toBe(true)
    const notifReg = harness.registrations.get(OWNED_SCOPE)
    expect(notifReg).toBeDefined()

    // Uninstall / disable Notification plugin
    const removeResult = await unregisterOwnedNotificationWorker(browserEnv)
    expect(removeResult).toEqual({ ok: true, unregistered: true })
    expect(notifReg?.unregister).toHaveBeenCalledTimes(1)
    expect(harness.registrations.has(OWNED_SCOPE)).toBe(false)

    // PWA root SW remains completely untouched
    expect(pwaReg.unregister).not.toHaveBeenCalled()
    expect(harness.registrations.get(PWA_ROOT_SCOPE)).toBe(pwaReg)
    expect(await harness.serviceWorker.getRegistration('/')).toBe(pwaReg)

    // Calling unregister again when only PWA root SW remains must fail closed and NEVER touch PWA
    const secondRemove = await unregisterOwnedNotificationWorker(browserEnv)
    expect(secondRemove).toEqual({
      ok: false,
      unregistered: false,
      reason: 'foreign-worker-present',
    })
    expect(pwaReg.unregister).not.toHaveBeenCalled()
    expect(harness.registrations.get(PWA_ROOT_SCOPE)).toBe(pwaReg)
  })

  it('X01-6 (PWA disabled/uninstalled while Notification stays): /dsh-notification/ remains functional and hint becomes eligible again if not dismissed', async () => {
    const harness = createMockSwHarness()
    const storage = createMemoryStorage()
    const browserEnv = harness.toBrowserEnv(makeThrowingNotificationCtor('granted'))

    const pwaReg = harness.addRegistration(PWA_ROOT_SCRIPT, PWA_ROOT_SCOPE)
    const ensureResult = await ensureOwnedNotificationWorker(browserEnv)
    expect(ensureResult.ok).toBe(true)
    const notifReg = harness.registrations.get(OWNED_SCOPE)
    expect(notifReg).toBeDefined()

    // While PWA is installed, recommendation is hidden
    const whilePwaInstalled = await detectPwaCoexistence(
      harness.toPwaDetectionEnv({ hasManifest: true }),
    )
    expect(whilePwaInstalled.pwaDetected).toBe(true)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: whilePwaInstalled.pwaDetected,
        dismissed: readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage),
        surface: 'main-page',
      }),
    ).toBe(false)

    // PWA is disabled/uninstalled (its root SW and manifest are removed)
    await pwaReg.unregister()
    expect(harness.registrations.has(PWA_ROOT_SCOPE)).toBe(false)
    expect(harness.registrations.get(OWNED_SCOPE)).toBe(notifReg)

    // Notification remains active and functional
    const displayResult = await displaySystemNotification(
      { title: 'Still works', body: 'Independent', tag: 'x01-6', preferServiceWorker: true },
      browserEnv,
    )
    expect(displayResult).toEqual({ ok: true, method: 'service-worker' })
    expect(notifReg?.showNotification).toHaveBeenCalledTimes(1)

    // Recommendation becomes eligible again when not dismissed
    const afterPwaRemoved = await detectPwaCoexistence(
      harness.toPwaDetectionEnv({ hasManifest: false }),
    )
    expect(afterPwaRemoved).toEqual({
      pwaDetected: false,
      source: 'none',
      foreignWorkerScopes: [],
    })
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: afterPwaRemoved.pwaDetected,
        dismissed: readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage),
        surface: 'main-page',
      }),
    ).toBe(true)

    // And stays hidden if the user had dismissed it
    dismissPwaRecommendation(ORIGIN, SCOPE_KEY, storage)
    expect(
      shouldShowPwaRecommendation({
        pwaDetected: afterPwaRemoved.pwaDetected,
        dismissed: readPwaRecommendationDismissed(ORIGIN, SCOPE_KEY, storage),
        surface: 'main-page',
      }),
    ).toBe(false)
  })

  it('Negative safety: foreign worker occupying /dsh-notification/ itself is NEVER overwritten, borrowed, or unregistered', async () => {
    const harness = createMockSwHarness()
    const foreignAtOwnScope = harness.addRegistration(`${ORIGIN}/other-plugin-sw.js`, OWNED_SCOPE)
    const browserEnv = harness.toBrowserEnv(makeThrowingNotificationCtor('granted'))

    const ensureResult = await ensureOwnedNotificationWorker(browserEnv)
    expect(ensureResult).toEqual({ ok: false, reason: 'foreign-worker-present' })
    expect(harness.registerCalls).toHaveLength(0)
    expect(foreignAtOwnScope.unregister).not.toHaveBeenCalled()

    const displayResult = await displaySystemNotification(
      { title: 'Blocked', body: 'Must not hijack', tag: 'x01-neg', preferServiceWorker: true },
      browserEnv,
    )
    expect(displayResult).toEqual({ ok: false, reason: 'foreign-worker-present' })
    expect(foreignAtOwnScope.showNotification).not.toHaveBeenCalled()

    const unregisterResult = await unregisterOwnedNotificationWorker(browserEnv)
    expect(unregisterResult).toEqual({
      ok: false,
      unregistered: false,
      reason: 'foreign-worker-present',
    })
    expect(foreignAtOwnScope.unregister).not.toHaveBeenCalled()
    expect(harness.registrations.get(OWNED_SCOPE)).toBe(foreignAtOwnScope)

    const detection = await detectPwaCoexistence(harness.toPwaDetectionEnv())
    expect(detection).toEqual({
      pwaDetected: true,
      source: 'foreign-sw',
      foreignWorkerScopes: [OWNED_SCOPE],
    })
    expect(foreignAtOwnScope.unregister).not.toHaveBeenCalled()
  })
})
