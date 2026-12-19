/**
 * Browser entry for dsh-notification.
 *
 * Registers localized strings, binds to DSH's authenticated Connection RPC
 * (when available) to isolate per-device preferences by authenticated identity,
 * and contributes one settings row to General -> Notifications (with a narrow
 * fallback to `settings.general.item` only if the notifications group slot is
 * absent on older hosts).
 */

import { useSyncExternalStore, type ReactElement } from 'react'
import { PLUGIN_ID } from '../protocol.ts'
import {
  canSendDeviceNotification,
  getNotificationPermissionState,
  readDevicePreference,
  requestDeviceNotificationEnable,
  writeDevicePreference,
  type NotificationPermissionState,
  type StorageLike,
} from './device-preference.ts'
import { en, zh, type NotificationLocaleKey, type NotificationTranslate } from './locales.ts'
import { SettingsRow } from './SettingsRow.tsx'
import { mountSettingsRowSlot, type SettingsSlotService } from './slot-adapter.ts'
import { injectStyles } from './styles.ts'
import { requestScopeKey, sendTestNotification, type RpcCaller } from './test-notification.ts'

export const name = PLUGIN_ID
export const NS = PLUGIN_ID
export const inject = ['slots', 'locale'] as const

interface LocaleService {
  register(namespace: string, dictionaries: { en: typeof en; zh: typeof zh }): () => void
  bind(namespace: string): NotificationTranslate
}

interface ConnectionServiceLike {
  readonly rpc?: RpcCaller
  readonly state?: {
    getSnapshot(): string | undefined
    subscribe(listener: () => void): () => void
  }
}

interface ClientContextLike {
  effect(callback: () => (() => void) | void, label?: string): void
  inject?: (services: readonly string[], callback: (scope: ClientContextLike) => void) => void
  on?: (event: string, listener: () => void) => () => void
  get?: (name: string) => unknown
  slots: SettingsSlotService
  locale: LocaleService
  connection?: ConnectionServiceLike
}

interface ControllerSnapshot {
  readonly enabled: boolean
  readonly permission: NotificationPermissionState
  readonly scopeKey: string | undefined
  readonly busy: boolean
  readonly testing: boolean
  readonly errorKey: NotificationLocaleKey | null
  readonly statusKey: NotificationLocaleKey | null
}

function getBrowserOrigin(): string {
  try {
    return globalThis.window?.location?.origin ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

function getBrowserStorage(): StorageLike | undefined {
  try {
    return globalThis.window?.localStorage
  } catch {
    return undefined
  }
}

class DeviceNotificationController {
  private snapshot: ControllerSnapshot
  private readonly listeners = new Set<() => void>()
  private rpc: RpcCaller | undefined
  private scopeAbort: AbortController | undefined
  private testAbort: AbortController | undefined
  private disposed = false

  constructor() {
    this.snapshot = {
      enabled: false,
      permission: getNotificationPermissionState(),
      scopeKey: undefined,
      busy: false,
      testing: false,
      errorKey: null,
      statusKey: null,
    }
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getSnapshot = (): ControllerSnapshot => this.snapshot

  private update(patch: Partial<ControllerSnapshot>): void {
    if (this.disposed) return
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // Keep other listeners healthy.
      }
    }
  }

  setRpc(rpc: RpcCaller | undefined): void {
    this.rpc = rpc
    this.cancelInFlightTest()
    if (!rpc) {
      this.scopeAbort?.abort()
      this.update({ scopeKey: undefined, enabled: false, errorKey: 'scope.unavailable' })
      return
    }
    void this.refreshScope()
  }

  refreshPermission(): void {
    const permission = getNotificationPermissionState()
    if (permission !== this.snapshot.permission) {
      this.update({ permission })
      if (permission !== 'granted') {
        this.cancelInFlightTest()
      }
    }
  }

  cancelInFlightTest(): void {
    if (this.testAbort) {
      this.testAbort.abort()
      this.testAbort = undefined
    }
    if (this.snapshot.testing) {
      this.update({ testing: false })
    }
  }

  async refreshScope(): Promise<void> {
    if (this.disposed) return
    this.cancelInFlightTest()
    this.scopeAbort?.abort()
    const controller = new AbortController()
    this.scopeAbort = controller

    const rpc = this.rpc
    if (!rpc) {
      this.update({ scopeKey: undefined, enabled: false, errorKey: 'scope.unavailable' })
      return
    }

    const nextScope = await requestScopeKey(rpc, controller.signal)
    if (this.disposed || controller.signal.aborted) return

    if (!nextScope) {
      this.update({ scopeKey: undefined, enabled: false, errorKey: 'scope.unavailable' })
      return
    }

    const pref = readDevicePreference(getBrowserStorage(), getBrowserOrigin(), nextScope)
    this.update({
      scopeKey: nextScope,
      enabled: pref.enabled,
      permission: getNotificationPermissionState(),
      errorKey: null,
    })
  }

  readonly toggle = (nextEnabled: boolean): void => {
    if (this.disposed || this.snapshot.busy) return
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey) {
      this.update({ errorKey: 'scope.unavailable' })
      return
    }

    if (!nextEnabled) {
      this.cancelInFlightTest()
      const saved = writeDevicePreference(getBrowserStorage(), getBrowserOrigin(), scopeKey, false)
      if (!saved.ok) {
        this.update({ errorKey: 'save.failed', statusKey: null })
        return
      }
      this.update({
        enabled: false,
        permission: getNotificationPermissionState(),
        errorKey: null,
        statusKey: null,
      })
      return
    }

    // Must call requestPermission directly inside the user click gesture before any network wait.
    this.update({ busy: true, errorKey: null, statusKey: null })
    void requestDeviceNotificationEnable({
      storage: getBrowserStorage(),
      origin: getBrowserOrigin(),
      scopeKey,
    }).then((result) => {
      if (this.disposed) return
      if (this.snapshot.scopeKey !== scopeKey) {
        this.update({ busy: false })
        return
      }
      if (result.ok) {
        this.update({ busy: false, enabled: true, permission: result.permission, errorKey: null })
        return
      }
      const errorKey: NotificationLocaleKey | null =
        result.reason === 'save-failed' ? 'save.failed' : null
      this.update({
        busy: false,
        enabled: false,
        permission: result.permission,
        errorKey,
      })
    })
  }

  readonly sendTest = (t: NotificationTranslate): void => {
    if (this.disposed || this.snapshot.testing || this.snapshot.busy) return
    const rpc = this.rpc
    const scopeKey = this.snapshot.scopeKey
    if (!rpc || !scopeKey) {
      this.update({ errorKey: 'scope.unavailable', statusKey: null })
      return
    }

    const currentPerm = getNotificationPermissionState()
    if (!canSendDeviceNotification(this.snapshot.enabled, currentPerm)) {
      this.update({ permission: currentPerm, errorKey: 'test.failed.notAllowed', statusKey: null })
      return
    }

    this.cancelInFlightTest()
    const abort = new AbortController()
    this.testAbort = abort
    this.update({ testing: true, errorKey: null, statusKey: null })

    void sendTestNotification({
      rpc,
      title: t('test.title'),
      body: t('test.body'),
      signal: abort.signal,
      isStillAllowed: () => {
        if (this.disposed || abort.signal.aborted) return false
        if (this.snapshot.scopeKey !== scopeKey) return false
        const latestPerm = getNotificationPermissionState()
        return canSendDeviceNotification(this.snapshot.enabled, latestPerm)
      },
    }).then((outcome) => {
      if (this.disposed || this.testAbort !== abort) return
      this.testAbort = undefined
      if (outcome.ok) {
        this.update({ testing: false, errorKey: null, statusKey: 'test.requested' })
        return
      }
      if (outcome.stage === 'cancelled') {
        this.update({ testing: false })
        return
      }
      const errorKey: NotificationLocaleKey =
        outcome.stage === 'not-allowed'
          ? 'test.failed.notAllowed'
          : outcome.stage === 'display-failed'
            ? 'test.failed.display'
            : 'test.failed.host'
      this.update({
        testing: false,
        permission: getNotificationPermissionState(),
        errorKey,
        statusKey: null,
      })
    })
  }

  dispose(): void {
    this.disposed = true
    this.scopeAbort?.abort()
    this.scopeAbort = undefined
    this.testAbort?.abort()
    this.testAbort = undefined
    this.listeners.clear()
  }
}

export function apply(ctx: ClientContextLike): void {
  try {
    ctx.effect(() => ctx.locale.register(NS, { en, zh }), `${PLUGIN_ID}: dictionaries`)
    const t = ctx.locale.bind(NS)

    const controller = new DeviceNotificationController()
    ctx.effect(() => () => {
      controller.dispose()
    }, `${PLUGIN_ID}: controller`)

    // Watch browser focus/visibility so manual site permission revocations take effect promptly.
    ctx.effect(() => {
      const win = globalThis.window
      const doc = globalThis.document
      if (!win || !doc) return
      const sync = () => {
        controller.refreshPermission()
      }
      win.addEventListener('focus', sync)
      doc.addEventListener('visibilitychange', sync)
      return () => {
        win.removeEventListener('focus', sync)
        doc.removeEventListener('visibilitychange', sync)
      }
    }, `${PLUGIN_ID}: permission sync`)

    // Secondary gate for DSH Connection service so missing connection never blocks plugin mount.
    const bindConnection = (connCtx: ClientContextLike) => {
      connCtx.effect(() => {
        const conn = connCtx.connection ?? (connCtx.get?.('connection') as ConnectionServiceLike | undefined)
        controller.setRpc(conn?.rpc)

        const disposeReset = connCtx.on?.('connection/reset', () => {
          void controller.refreshScope()
        })
        const disposeState = conn?.state?.subscribe(() => {
          const state = conn.state?.getSnapshot()
          if (state === 'disconnected' || state === 'connecting') {
            controller.cancelInFlightTest()
          } else if (state === 'connected') {
            void controller.refreshScope()
          }
        })

        return () => {
          disposeReset?.()
          disposeState?.()
          controller.setRpc(undefined)
        }
      }, `${PLUGIN_ID}: connection binding`)
    }

    if (typeof ctx.inject === 'function') {
      ctx.inject(['connection'], bindConnection)
    } else if (ctx.connection) {
      bindConnection(ctx)
    }

    function ConnectedSettingsRow(): ReactElement {
      const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
      return (
        <SettingsRow
          enabled={snap.enabled}
          permission={snap.permission}
          scopeReady={snap.scopeKey !== undefined}
          busy={snap.busy}
          testing={snap.testing}
          errorMessage={snap.errorKey ? t(snap.errorKey) : null}
          statusMessage={snap.statusKey ? t(snap.statusKey) : null}
          onToggle={controller.toggle}
          onTest={() => {
            controller.sendTest(t)
          }}
          t={t}
        />
      )
    }

    ctx.effect(
      () => mountSettingsRowSlot(ctx.slots, ConnectedSettingsRow, { locale: NS }),
      `${PLUGIN_ID}: settings slot`,
    )
  } catch (error) {
    console.warn(`[${PLUGIN_ID}] client mount failed`, error)
  }
}

// Materialization runs this so DSH's client module loader owns and cleans up the style tag.
injectStyles()
