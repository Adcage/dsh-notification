import { describe, expect, it, vi } from 'vitest'
import {
  FALLBACK_SETTINGS_SLOT,
  PRIMARY_SETTINGS_SLOT,
  mountSettingsRowSlot,
  type SettingsSlotService,
} from '../src/client/slot-adapter.ts'

interface RegisteredEntry {
  slot: string
  id: string
  order: number
}

function createMockSlots(initialDeclared: readonly string[]) {
  const declared = new Set<string>(initialDeclared)
  const waiters = new Map<string, Set<() => (() => void) | void>>()
  const active = new Map<string, RegisteredEntry>()
  const slotDisposers = new Map<string, Set<() => void>>()
  let maxConcurrentActive = 0

  const trackMax = () => {
    if (active.size > maxConcurrentActive) maxConcurrentActive = active.size
  }

  const service: SettingsSlotService = {
    inject(key, callback) {
      let innerDispose: (() => void) | undefined
      let disposed = false

      const invoke = () => {
        if (disposed || innerDispose !== undefined) return
        const maybe = callback()
        if (typeof maybe === 'function') innerDispose = maybe
      }

      if (declared.has(key)) {
        invoke()
      } else {
        let set = waiters.get(key)
        if (!set) {
          set = new Set()
          waiters.set(key, set)
        }
        set.add(invoke)
      }

      return () => {
        disposed = true
        waiters.get(key)?.delete(invoke)
        if (innerDispose) {
          const fn = innerDispose
          innerDispose = undefined
          fn()
        }
      }
    },
    register(options) {
      const key = `${options.name}:${options.id}`
      if (active.has(key)) {
        throw new Error(`Duplicate slot registration: ${key}`)
      }
      active.set(key, { slot: options.name, id: options.id, order: options.order })
      trackMax()

      const dispose = () => {
        active.delete(key)
        slotDisposers.get(options.name)?.delete(dispose)
      }
      let set = slotDisposers.get(options.name)
      if (!set) {
        set = new Set()
        slotDisposers.set(options.name, set)
      }
      set.add(dispose)
      return dispose
    },
  }

  return {
    service,
    declare(key: string) {
      if (declared.has(key)) return
      declared.add(key)
      for (const cb of [...(waiters.get(key) ?? [])]) cb()
    },
    activeEntries: () => [...active.values()],
    maxConcurrentActive: () => maxConcurrentActive,
    pendingWaiterCount: () => [...waiters.values()].reduce((sum, set) => sum + set.size, 0),
  }
}

const DummyComponent = () => null

describe('settings slot lifecycle & compatibility adapter', () => {
  it('enable_disable_enable: registers cleanly, disposes completely, and re-enables without duplicates', () => {
    const slots = createMockSlots([PRIMARY_SETTINGS_SLOT, FALLBACK_SETTINGS_SLOT])

    const dispose1 = mountSettingsRowSlot(slots.service, DummyComponent, { locale: 'dsh-notification' })
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(PRIMARY_SETTINGS_SLOT)

    dispose1()
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)

    const dispose2 = mountSettingsRowSlot(slots.service, DummyComponent, { locale: 'dsh-notification' })
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(PRIMARY_SETTINGS_SLOT)

    dispose2()
    expect(slots.activeEntries()).toHaveLength(0)
  })

  it('one_settings_row: never registers twice even when notifications group mounts later than general group', async () => {
    const slots = createMockSlots([FALLBACK_SETTINGS_SLOT])

    const dispose = mountSettingsRowSlot(slots.service, DummyComponent, { locale: 'dsh-notification' })

    // Simulate notifications group being declared later during boot.
    slots.declare(PRIMARY_SETTINGS_SLOT)
    await Promise.resolve()

    expect(slots.maxConcurrentActive()).toBe(1)
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(PRIMARY_SETTINGS_SLOT)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
  })

  it('fallback_settings_row: uses settings.general.item only when notifications group is absent and cleans up on dispose', async () => {
    const slots = createMockSlots([FALLBACK_SETTINGS_SLOT])
    const onFallback = vi.fn()

    const dispose = mountSettingsRowSlot(slots.service, DummyComponent, {
      locale: 'dsh-notification',
      onTargetChange: onFallback,
    })

    await Promise.resolve()
    await Promise.resolve()

    expect(slots.maxConcurrentActive()).toBe(1)
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(FALLBACK_SETTINGS_SLOT)
    expect(onFallback).toHaveBeenCalledWith(FALLBACK_SETTINGS_SLOT)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)
  })
})
