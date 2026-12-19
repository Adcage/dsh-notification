/**
 * Optional cross-device compensation coordinator (Phase 08).
 *
 * Default behavior remains strictly per-device independent (OFF unless
 * explicitly enabled in `config`). When enabled, schedules a single delayed
 * compensation timer per `(principalKey, eventId)` and cancels it immediately
 * if the session is viewed or the event is handled before expiry. Re-checks
 * ACL (`canReadSession`) and liveness (`isEventStillActive`) fail-closed at
 * fire time before invoking `onCompensate` once.
 */

import type { MinimalOnlineEvent, NotificationEventKind } from '../notification-event.ts'
import {
  DEFAULT_CROSS_DEVICE_DELAY_SECONDS,
  MAX_CROSS_DEVICE_DELAY_SECONDS,
  MIN_CROSS_DEVICE_DELAY_SECONDS,
  type CrossDeviceCompensationConfig,
} from '../notification-policy.ts'

export interface CrossDeviceCompensationPayload {
  readonly principalKey: string
  readonly event: MinimalOnlineEvent
  readonly originDeviceId?: string
}

export interface CrossDeviceCompensationOptions {
  readonly canReadSession: (
    principal: unknown,
    sessionId: string,
    kind: NotificationEventKind,
  ) => boolean
  readonly isEventStillActive?: (eventId: string) => boolean
  readonly onCompensate: (params: CrossDeviceCompensationPayload) => void | Promise<void>
  readonly defaultDelaySeconds?: number
  readonly now?: () => number
}

export interface ScheduleCrossDeviceCompensationParams {
  readonly principalKey: string
  readonly principal: unknown
  readonly event: MinimalOnlineEvent
  readonly originDeviceId?: string
  readonly config?: CrossDeviceCompensationConfig
}

interface PendingCompensationEntry {
  readonly principalKey: string
  readonly principal: unknown
  readonly event: MinimalOnlineEvent
  readonly originDeviceId?: string
  readonly scheduledAt: number
  readonly timer: ReturnType<typeof setTimeout>
  cancelled: boolean
}

function clampDelaySeconds(value: number | undefined, fallback: number): number {
  const candidate =
    typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
  if (candidate < MIN_CROSS_DEVICE_DELAY_SECONDS) return MIN_CROSS_DEVICE_DELAY_SECONDS
  if (candidate > MAX_CROSS_DEVICE_DELAY_SECONDS) return MAX_CROSS_DEVICE_DELAY_SECONDS
  return candidate
}

function makeEventKey(principalKey: string, eventId: string): string {
  return `${principalKey}\0${eventId}`
}

export class CrossDeviceCompensationCoordinator {
  private readonly canReadSession: CrossDeviceCompensationOptions['canReadSession']
  private readonly isEventStillActive?: CrossDeviceCompensationOptions['isEventStillActive']
  private readonly onCompensate: CrossDeviceCompensationOptions['onCompensate']
  private readonly defaultDelaySeconds: number
  private readonly now: () => number

  private readonly pending = new Map<string, PendingCompensationEntry>()
  private disposed = false

  constructor(options: CrossDeviceCompensationOptions) {
    this.canReadSession = options.canReadSession
    this.isEventStillActive = options.isEventStillActive
    this.onCompensate = options.onCompensate
    this.defaultDelaySeconds = clampDelaySeconds(
      options.defaultDelaySeconds,
      DEFAULT_CROSS_DEVICE_DELAY_SECONDS,
    )
    this.now = options.now ?? (() => Date.now())
  }

  get pendingCount(): number {
    return this.pending.size
  }

  scheduleIfEnabled(params: ScheduleCrossDeviceCompensationParams): boolean {
    if (this.disposed) return false
    if (!params.config?.enabled) return false

    const key = makeEventKey(params.principalKey, params.event.eventId)
    if (this.pending.has(key)) return false

    const delaySeconds = clampDelaySeconds(params.config.delaySeconds, this.defaultDelaySeconds)
    const delayMs = delaySeconds * 1000
    const scheduledAt = this.now()

    const entry: PendingCompensationEntry = {
      principalKey: params.principalKey,
      principal: params.principal,
      event: params.event,
      ...(params.originDeviceId === undefined ? {} : { originDeviceId: params.originDeviceId }),
      scheduledAt,
      cancelled: false,
      timer: setTimeout(() => {
        this.handleTimerFired(key, entry)
      }, delayMs),
    }

    this.pending.set(key, entry)
    return true
  }

  markSessionViewed(principalKey: string, sessionId: string): void {
    for (const [key, entry] of this.pending.entries()) {
      if (entry.principalKey === principalKey && entry.event.sessionId === sessionId) {
        entry.cancelled = true
        clearTimeout(entry.timer)
        this.pending.delete(key)
      }
    }
  }

  markEventHandled(principalKey: string, eventId: string): void {
    const key = makeEventKey(principalKey, eventId)
    const entry = this.pending.get(key)
    if (!entry) return
    entry.cancelled = true
    clearTimeout(entry.timer)
    this.pending.delete(key)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const entry of this.pending.values()) {
      entry.cancelled = true
      clearTimeout(entry.timer)
    }
    this.pending.clear()
  }

  private handleTimerFired(key: string, entry: PendingCompensationEntry): void {
    if (this.disposed || entry.cancelled) {
      this.pending.delete(key)
      return
    }
    if (this.pending.get(key) !== entry) {
      return
    }

    this.pending.delete(key)

    // Re-check ACL fail-closed at fire time.
    let canRead = false
    try {
      canRead =
        this.canReadSession(entry.principal, entry.event.sessionId, entry.event.kind) === true
    } catch {
      canRead = false
    }
    if (!canRead) return

    // Re-check event liveness fail-closed at fire time.
    if (this.isEventStillActive) {
      let active = false
      try {
        active = this.isEventStillActive(entry.event.eventId) === true
      } catch {
        active = false
      }
      if (!active) return
    }

    // Touch scheduledAt so timestamp auditability is preserved and fire once safely.
    void entry.scheduledAt
    try {
      const payload: CrossDeviceCompensationPayload = {
        principalKey: entry.principalKey,
        event: entry.event,
        ...(entry.originDeviceId === undefined ? {} : { originDeviceId: entry.originDeviceId }),
      }
      const result = this.onCompensate(payload)
      if (result && typeof (result as PromiseLike<void>).then === 'function') {
        void Promise.resolve(result).catch(() => {
          // Isolate compensation callback failures from host event loop.
        })
      }
    } catch {
      // Isolate synchronous callback failures from host event loop.
    }
  }
}
