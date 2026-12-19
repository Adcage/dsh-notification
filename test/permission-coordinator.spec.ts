import { describe, expect, it, vi } from 'vitest'
import type { NotificationPermissionState } from '../src/client/device-preference.ts'
import { PermissionRequestCoordinator } from '../src/client/permission-coordinator.ts'

type TargetListener = Parameters<EventTarget['addEventListener']>[1]
type TargetAddOptions = Parameters<EventTarget['addEventListener']>[2]
type TargetRemoveOptions = Parameters<EventTarget['removeEventListener']>[2]

function createTrackingEventTarget() {
  const target = new EventTarget()
  const activeListeners = new Map<string, Set<NonNullable<TargetListener>>>()
  const origAdd = target.addEventListener.bind(target)
  const origRemove = target.removeEventListener.bind(target)

  target.addEventListener = (
    type: string,
    listener: TargetListener,
    options?: TargetAddOptions,
  ) => {
    if (listener) {
      let set = activeListeners.get(type)
      if (!set) {
        set = new Set()
        activeListeners.set(type, set)
      }
      set.add(listener)
    }
    origAdd(type, listener, options)
  }

  target.removeEventListener = (
    type: string,
    listener: TargetListener,
    options?: TargetRemoveOptions,
  ) => {
    if (listener) {
      activeListeners.get(type)?.delete(listener)
    }
    origRemove(type, listener, options)
  }

  return {
    target,
    listenerCount: (type?: string) => {
      if (type) return activeListeners.get(type)?.size ?? 0
      let total = 0
      for (const set of activeListeners.values()) total += set.size
      return total
    },
  }
}

describe('PermissionRequestCoordinator', () => {
  it('requests permission on entry when enabled and default, then notifies onPermissionChanged and stops prompting once granted', async () => {
    let permission: NotificationPermissionState = 'default'
    const onPermissionChanged = vi.fn()
    const requestPermission = vi.fn(async () => {
      permission = 'granted'
      return 'granted' as const
    })

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => permission,
      requestPermission,
      onPermissionChanged,
    })

    const first = await coordinator.tryRequest('entry')
    expect(first).toBe('granted')
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(onPermissionChanged).toHaveBeenCalledTimes(1)
    expect(onPermissionChanged).toHaveBeenCalledWith('granted')

    const second = await coordinator.tryRequest('pre-notify')
    expect(second).toBe('granted')
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })

  it('never requests permission when disabled or when permission is already granted, denied, or unsupported', async () => {
    const requestPermission = vi.fn(async () => 'granted' as const)
    const tracker = createTrackingEventTarget()

    // Disabled device
    const disabledCoordinator = new PermissionRequestCoordinator({
      getEnabled: () => false,
      getPermission: () => 'default',
      requestPermission,
    })
    expect(await disabledCoordinator.tryRequest('entry')).toBe('default')
    expect(await disabledCoordinator.tryRequest('gesture')).toBe('default')
    expect(await disabledCoordinator.tryRequest('pre-notify')).toBe('default')
    disabledCoordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(0)
    expect(requestPermission).not.toHaveBeenCalled()

    // Already decided or unsupported states
    for (const perm of ['granted', 'denied', 'unsupported'] as const) {
      const coord = new PermissionRequestCoordinator({
        getEnabled: () => true,
        getPermission: () => perm,
        requestPermission,
      })
      expect(await coord.tryRequest('entry')).toBe(perm)
      expect(await coord.tryRequest('pre-notify')).toBe(perm)
      coord.attachGestureFallback(tracker.target)
      expect(tracker.listenerCount()).toBe(0)
    }
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('keeps gesture fallback eligible when entry attempt returns default or throws, and grants on first user gesture', async () => {
    let permission: NotificationPermissionState = 'default'
    const onPermissionChanged = vi.fn()
    const requestPermission = vi
      .fn<() => Promise<'default' | 'granted' | 'denied'>>()
      .mockRejectedValueOnce(new Error('Requires user gesture'))
      .mockImplementationOnce(async () => {
        permission = 'granted'
        return 'granted'
      })

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => permission,
      requestPermission,
      onPermissionChanged,
    })

    // Entry throws due to missing user gesture
    expect(await coordinator.tryRequest('entry')).toBe('default')
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(onPermissionChanged).not.toHaveBeenCalled()

    // Attach one-shot gesture fallback on pointerdown + keydown
    const tracker = createTrackingEventTarget()
    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount('pointerdown')).toBe(1)
    expect(tracker.listenerCount('keydown')).toBe(1)

    // First pointerdown detaches BOTH listeners immediately and triggers gesture request
    tracker.target.dispatchEvent(new Event('pointerdown'))
    expect(tracker.listenerCount()).toBe(0)

    await Promise.resolve()
    await Promise.resolve()

    expect(requestPermission).toHaveBeenCalledTimes(2)
    expect(onPermissionChanged).toHaveBeenCalledWith('granted')

    // Subsequent keydown does nothing
    tracker.target.dispatchEvent(new Event('keydown'))
    await Promise.resolve()
    expect(requestPermission).toHaveBeenCalledTimes(2)
  })

  it('allows pre-notify prompt when entry returned default and stops cleanly after reaching maxAutoAttempts', async () => {
    const onPermissionChanged = vi.fn()
    const requestPermission = vi.fn(async () => 'default' as const)
    const tracker = createTrackingEventTarget()

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => 'default',
      requestPermission,
      onPermissionChanged,
      maxAutoAttempts: 2,
    })

    // Attempt 1: entry returns default (not dismissedByUser)
    expect(await coordinator.tryRequest('entry')).toBe('default')
    expect(requestPermission).toHaveBeenCalledTimes(1)

    // Attach gesture fallback while still eligible
    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(2)

    // Attempt 2: pre-notify returns default -> hits maxAutoAttempts (2) and cleans up gesture listener
    expect(await coordinator.tryRequest('pre-notify')).toBe('default')
    expect(requestPermission).toHaveBeenCalledTimes(2)
    expect(tracker.listenerCount()).toBe(0)

    // Further prompts & gesture attachments are suppressed (no loop!)
    expect(await coordinator.tryRequest('pre-notify')).toBe('default')
    expect(await coordinator.tryRequest('gesture')).toBe('default')
    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(0)
    expect(requestPermission).toHaveBeenCalledTimes(2)
    expect(onPermissionChanged).not.toHaveBeenCalled()
  })

  it('trips dismissedByUser circuit breaker immediately on denied and cleans up gesture listeners', async () => {
    // Even if getPermission() lags behind and still reports 'default', dismissedByUser stops further calls.
    const onPermissionChanged = vi.fn()
    const requestPermission = vi.fn(async () => 'denied' as const)
    const tracker = createTrackingEventTarget()

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => 'default',
      requestPermission,
      onPermissionChanged,
      maxAutoAttempts: 5,
    })

    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(2)

    expect(await coordinator.tryRequest('entry')).toBe('denied')
    expect(onPermissionChanged).toHaveBeenCalledWith('denied')
    expect(tracker.listenerCount()).toBe(0)

    // Even with remaining maxAutoAttempts budget, dismissedByUser blocks all further auto-prompts
    expect(await coordinator.tryRequest('gesture')).toBe('default')
    expect(await coordinator.tryRequest('pre-notify')).toBe('default')
    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(0)
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })

  it('deduplicates concurrent in-flight requests so requestPermission is invoked only once', async () => {
    let resolvePrompt!: (value: 'default' | 'granted' | 'denied') => void
    const requestPermission = vi.fn(
      () =>
        new Promise<'default' | 'granted' | 'denied'>((resolve) => {
          resolvePrompt = resolve
        }),
    )
    const onPermissionChanged = vi.fn()

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => 'default',
      requestPermission,
      onPermissionChanged,
    })

    const p1 = coordinator.tryRequest('entry')
    const p2 = coordinator.tryRequest('pre-notify')
    const p3 = coordinator.tryRequest('gesture')

    expect(requestPermission).toHaveBeenCalledTimes(1)
    resolvePrompt('granted')

    expect(await Promise.all([p1, p2, p3])).toEqual(['granted', 'granted', 'granted'])
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(onPermissionChanged).toHaveBeenCalledTimes(1)
  })

  it('resetForNewScope clears session attempts, dismissedByUser, and old gesture listeners', async () => {
    const requestPermission = vi
      .fn<() => Promise<'default' | 'granted' | 'denied'>>()
      .mockResolvedValueOnce('denied')
      .mockResolvedValueOnce('granted')
    const onPermissionChanged = vi.fn()
    const tracker1 = createTrackingEventTarget()
    const tracker2 = createTrackingEventTarget()

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => 'default',
      requestPermission,
      onPermissionChanged,
    })

    coordinator.attachGestureFallback(tracker1.target)
    expect(await coordinator.tryRequest('entry')).toBe('denied')
    expect(await coordinator.tryRequest('pre-notify')).toBe('default')
    expect(requestPermission).toHaveBeenCalledTimes(1)

    // Switch identity/scope
    coordinator.resetForNewScope()
    expect(tracker1.listenerCount()).toBe(0)

    // Attach to new target and trigger via keydown
    coordinator.attachGestureFallback(tracker2.target)
    expect(tracker2.listenerCount()).toBe(2)

    // Old target no longer triggers anything
    tracker1.target.dispatchEvent(new Event('pointerdown'))
    expect(requestPermission).toHaveBeenCalledTimes(1)

    tracker2.target.dispatchEvent(new Event('keydown'))
    await Promise.resolve()
    await Promise.resolve()

    expect(requestPermission).toHaveBeenCalledTimes(2)
    expect(onPermissionChanged).toHaveBeenLastCalledWith('granted')
    expect(tracker2.listenerCount()).toBe(0)
  })

  it('dispose detaches gesture listeners and prevents all further prompts and stale callbacks', async () => {
    let resolvePrompt!: (value: 'default' | 'granted' | 'denied') => void
    const requestPermission = vi.fn(
      () =>
        new Promise<'default' | 'granted' | 'denied'>((resolve) => {
          resolvePrompt = resolve
        }),
    )
    const onPermissionChanged = vi.fn()
    const tracker = createTrackingEventTarget()

    const coordinator = new PermissionRequestCoordinator({
      getEnabled: () => true,
      getPermission: () => 'default',
      requestPermission,
      onPermissionChanged,
    })

    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(2)

    const pending = coordinator.tryRequest('entry')
    coordinator.dispose()

    expect(tracker.listenerCount()).toBe(0)
    resolvePrompt('granted')
    await pending

    // Disposing suppresses stale callback and blocks any new calls
    expect(onPermissionChanged).not.toHaveBeenCalled()
    expect(await coordinator.tryRequest('pre-notify')).toBe('default')
    coordinator.attachGestureFallback(tracker.target)
    expect(tracker.listenerCount()).toBe(0)
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })
})
