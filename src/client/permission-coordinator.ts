/**
 * Session-scoped notification permission request coordinator with anti-loop
 * circuit breakers and one-shot user-gesture fallback.
 *
 * Trigger chain:
 * 1. `'entry'`      — attempted on page entry / install load (does not trip
 *                     `dismissedByUser` if blocked due to missing user gesture).
 * 2. `'gesture'`    — one-shot capture listener on first `'pointerdown'` or
 *                     `'keydown'` while still eligible.
 * 3. `'pre-notify'` — attempted before displaying a notification if permission
 *                     is still `'default'` and session budget remains.
 */

import type { NotificationPermissionState } from './device-preference.ts'

export type PermissionRequestTrigger = 'entry' | 'gesture' | 'pre-notify'

export interface PermissionRequestCoordinatorOptions {
  readonly getEnabled: () => boolean
  readonly getPermission: () => NotificationPermissionState
  readonly requestPermission: () => Promise<'default' | 'granted' | 'denied'>
  readonly onPermissionChanged?: (perm: NotificationPermissionState) => void
  readonly maxAutoAttempts?: number
}

const DEFAULT_MAX_AUTO_ATTEMPTS = 2

interface GlobalEventTargetHost {
  readonly window?: EventTarget
}

function resolveDefaultGestureTarget(): EventTarget | undefined {
  const host = globalThis as unknown as GlobalEventTargetHost
  if (host.window && typeof host.window.addEventListener === 'function') {
    return host.window
  }
  return undefined
}

export class PermissionRequestCoordinator {
  private readonly options: PermissionRequestCoordinatorOptions
  private readonly maxAutoAttempts: number
  private sessionAttempts = 0
  private inFlight: Promise<NotificationPermissionState> | null = null
  private dismissedByUser = false
  private gestureCleanup: (() => void) | null = null
  private disposed = false
  private generation = 0

  constructor(options: PermissionRequestCoordinatorOptions) {
    this.options = options
    const configured = options.maxAutoAttempts
    this.maxAutoAttempts =
      configured !== undefined && Number.isFinite(configured)
        ? Math.max(0, Math.floor(configured))
        : DEFAULT_MAX_AUTO_ATTEMPTS
  }

  private detachGestureFallback(): void {
    if (this.gestureCleanup) {
      const cleanup = this.gestureCleanup
      this.gestureCleanup = null
      cleanup()
    }
  }

  private canAttemptAutoPrompt(): boolean {
    if (this.disposed) return false
    if (!this.options.getEnabled()) return false
    if (this.options.getPermission() !== 'default') return false
    if (this.dismissedByUser) return false
    if (this.sessionAttempts >= this.maxAutoAttempts) return false
    return true
  }

  tryRequest(trigger: PermissionRequestTrigger): Promise<NotificationPermissionState> {
    const current = this.options.getPermission()
    if (this.disposed || !this.options.getEnabled()) {
      return Promise.resolve(current)
    }
    if (current === 'granted' || current === 'denied' || current === 'unsupported') {
      if (current !== 'unsupported') {
        this.detachGestureFallback()
      }
      return Promise.resolve(current)
    }
    if (this.inFlight) {
      return this.inFlight
    }
    if (this.dismissedByUser || this.sessionAttempts >= this.maxAutoAttempts) {
      return Promise.resolve(current)
    }

    const gen = this.generation
    const promise = (async (): Promise<NotificationPermissionState> => {
      let resolved: NotificationPermissionState
      try {
        const answer = await Promise.resolve(this.options.requestPermission())
        resolved =
          answer === 'granted' || answer === 'denied' || answer === 'default'
            ? answer
            : this.options.getPermission()
      } catch {
        resolved = this.options.getPermission()
      }

      if (this.disposed || gen !== this.generation) {
        return resolved
      }

      if (resolved === 'granted') {
        this.sessionAttempts += 1
        this.detachGestureFallback()
        this.options.onPermissionChanged?.('granted')
        return 'granted'
      }

      if (resolved === 'denied') {
        this.sessionAttempts += 1
        this.dismissedByUser = true
        this.detachGestureFallback()
        this.options.onPermissionChanged?.('denied')
        return 'denied'
      }

      // Result remained 'default' (or threw while permission stayed 'default'/'unsupported').
      // For 'entry', do not mark dismissedByUser because browsers may simply require a user gesture.
      // For 'gesture' / 'pre-notify', stop auto-prompts once sessionAttempts reaches maxAutoAttempts.
      this.sessionAttempts += 1
      if (trigger === 'entry') {
        if (this.sessionAttempts >= this.maxAutoAttempts || resolved === 'unsupported') {
          this.detachGestureFallback()
        }
      } else if (this.sessionAttempts >= this.maxAutoAttempts || resolved === 'unsupported') {
        this.detachGestureFallback()
      }
      return resolved
    })()

    this.inFlight = promise
    void promise.finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null
      }
    })
    return promise
  }

  attachGestureFallback(target?: EventTarget): void {
    if (!this.canAttemptAutoPrompt()) return
    const resolvedTarget = target ?? resolveDefaultGestureTarget()
    if (!resolvedTarget) return

    this.detachGestureFallback()

    let cleanedUp = false
    const onGesture = (): void => {
      if (cleanedUp) return
      cleanup()
      void this.tryRequest('gesture')
    }

    const cleanup = (): void => {
      if (cleanedUp) return
      cleanedUp = true
      if (this.gestureCleanup === cleanup) {
        this.gestureCleanup = null
      }
      resolvedTarget.removeEventListener('pointerdown', onGesture, { capture: true })
      resolvedTarget.removeEventListener('keydown', onGesture, { capture: true })
    }

    this.gestureCleanup = cleanup
    resolvedTarget.addEventListener('pointerdown', onGesture, { capture: true, once: true })
    resolvedTarget.addEventListener('keydown', onGesture, { capture: true, once: true })
  }

  resetForNewScope(): void {
    this.generation += 1
    this.inFlight = null
    this.sessionAttempts = 0
    this.dismissedByUser = false
    this.detachGestureFallback()
  }

  dispose(): void {
    this.disposed = true
    this.generation += 1
    this.inFlight = null
    this.detachGestureFallback()
  }
}
