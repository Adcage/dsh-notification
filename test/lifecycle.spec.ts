import { describe, expect, it, vi } from 'vitest'
import {
  FALLBACK_SETTINGS_SLOT,
  MAIN_PANEL_KEY,
  MAIN_PANEL_SLOT,
  PRIMARY_SETTINGS_SLOT,
  SETTINGS_ROW_ID,
  SETTINGS_SECTION_ICON_SLOT,
  SETTINGS_SECTION_ID,
  SETTINGS_SECTION_SLOT,
  SIDEBAR_PANELLIST_SLOT,
  mountMainNotificationPanel,
  mountSettingsRowSlot,
  mountSettingsSectionSlot,
  type SettingsSlotService,
} from '../src/client/slot-adapter.ts'

interface RegisteredEntry {
  slot: string
  id?: string
  key?: string
  order?: number
  locale?: string
  label?: () => string
  component: unknown
}

const SETTINGS_SURFACE_SLOTS = new Set<string>([
  SETTINGS_SECTION_SLOT,
  PRIMARY_SETTINGS_SLOT,
  FALLBACK_SETTINGS_SLOT,
])

function createMockSlots(initialDeclared: readonly string[]) {
  const declared = new Set<string>(initialDeclared)
  const waiters = new Map<string, Set<() => (() => void) | void>>()
  const active = new Map<string, RegisteredEntry>()
  const slotDisposers = new Map<string, Set<() => void>>()
  let maxConcurrentActive = 0
  let maxConcurrentSettingsSurfaces = 0

  const trackMax = () => {
    if (active.size > maxConcurrentActive) maxConcurrentActive = active.size
    let surfaces = 0
    for (const entry of active.values()) {
      if (SETTINGS_SURFACE_SLOTS.has(entry.slot)) surfaces += 1
    }
    if (surfaces > maxConcurrentSettingsSurfaces) {
      maxConcurrentSettingsSurfaces = surfaces
    }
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
    register(options, component) {
      const uniqueKey = `${options.name}:${options.id ?? options.key ?? 'default'}`
      if (active.has(uniqueKey)) {
        throw new Error(`Duplicate slot registration: ${uniqueKey}`)
      }
      active.set(uniqueKey, {
        slot: options.name,
        id: options.id,
        key: options.key,
        order: options.order,
        locale: options.locale,
        label: options.label,
        component,
      })
      trackMax()

      const dispose = () => {
        active.delete(uniqueKey)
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
    maxConcurrentSettingsSurfaces: () => maxConcurrentSettingsSurfaces,
    pendingWaiterCount: () => [...waiters.values()].reduce((sum, set) => sum + set.size, 0),
  }
}

const DummyComponent = () => null
const DummyIcon = () => null
const DummyMainPage = () => null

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

describe('Phase 05.5 settings.section and main panel slot adapters', () => {
  it('prefers settings.section and settings.section.icon without mounting general fallbacks', async () => {
    const slots = createMockSlots([
      SETTINGS_SECTION_SLOT,
      SETTINGS_SECTION_ICON_SLOT,
      PRIMARY_SETTINGS_SLOT,
      FALLBACK_SETTINGS_SLOT,
    ])
    const onTargetChange = vi.fn()
    const label = () => 'Notifications'

    const dispose = mountSettingsSectionSlot(slots.service, DummyComponent, {
      label,
      iconComponent: DummyIcon,
      locale: 'dsh-notification',
      onTargetChange,
    })

    await Promise.resolve()
    await Promise.resolve()

    expect(slots.maxConcurrentSettingsSurfaces()).toBe(1)
    const section = slots.activeEntries().find((e) => e.slot === SETTINGS_SECTION_SLOT)
    const icon = slots.activeEntries().find((e) => e.slot === SETTINGS_SECTION_ICON_SLOT)
    expect(section).toBeDefined()
    expect(section?.id).toBe(SETTINGS_SECTION_ID)
    expect(section?.order).toBe(25)
    expect(section?.label).toBe(label)
    expect(section?.locale).toBe('dsh-notification')
    expect(section?.component).toBe(DummyComponent)
    expect(icon).toBeDefined()
    expect(icon?.id).toBe(SETTINGS_SECTION_ID)
    expect(icon?.key).toBe(SETTINGS_SECTION_ID)
    expect(icon?.component).toBe(DummyIcon)
    expect(slots.activeEntries().some((e) => e.slot === PRIMARY_SETTINGS_SLOT)).toBe(false)
    expect(slots.activeEntries().some((e) => e.slot === FALLBACK_SETTINGS_SLOT)).toBe(false)
    expect(onTargetChange).toHaveBeenCalledWith(SETTINGS_SECTION_SLOT)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)
    expect(onTargetChange).toHaveBeenLastCalledWith(undefined)
  })

  it('never mounts two settings surfaces when settings.section arrives after general slots', async () => {
    const slots = createMockSlots([PRIMARY_SETTINGS_SLOT, FALLBACK_SETTINGS_SLOT])
    const onTargetChange = vi.fn()

    const dispose = mountSettingsSectionSlot(slots.service, DummyComponent, {
      label: () => 'Notifications',
      iconComponent: DummyIcon,
      locale: 'dsh-notification',
      onTargetChange,
    })

    // Before microtask flushes, settings.section is not yet declared; let fallback mount first.
    await Promise.resolve()
    await Promise.resolve()

    expect(slots.maxConcurrentSettingsSurfaces()).toBe(1)
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(PRIMARY_SETTINGS_SLOT)
    expect(slots.activeEntries()[0]?.id).toBe(SETTINGS_ROW_ID)

    // Now settings.section and its icon slot arrive later; adapter must release fallback BEFORE mounting section.
    slots.declare(SETTINGS_SECTION_SLOT)
    slots.declare(SETTINGS_SECTION_ICON_SLOT)
    await Promise.resolve()

    expect(slots.maxConcurrentSettingsSurfaces()).toBe(1)
    expect(slots.activeEntries().map((e) => e.slot).sort()).toEqual(
      [SETTINGS_SECTION_ICON_SLOT, SETTINGS_SECTION_SLOT].sort(),
    )
    expect(onTargetChange).toHaveBeenLastCalledWith(SETTINGS_SECTION_SLOT)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)
  })

  it('skips general fallback completely when settings.section is declared before microtask flushes', async () => {
    const slots = createMockSlots([PRIMARY_SETTINGS_SLOT, FALLBACK_SETTINGS_SLOT])
    const onTargetChange = vi.fn()

    const dispose = mountSettingsSectionSlot(slots.service, DummyComponent, {
      label: () => 'Notifications',
      locale: 'dsh-notification',
      onTargetChange,
    })

    slots.declare(SETTINGS_SECTION_SLOT)
    await Promise.resolve()
    await Promise.resolve()

    expect(slots.maxConcurrentSettingsSurfaces()).toBe(1)
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(SETTINGS_SECTION_SLOT)
    expect(onTargetChange).toHaveBeenCalledTimes(1)
    expect(onTargetChange).toHaveBeenCalledWith(SETTINGS_SECTION_SLOT)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
  })

  it('falls back to settings.general.item only when both settings.section and notifications group are absent', async () => {
    const slots = createMockSlots([FALLBACK_SETTINGS_SLOT])
    const onTargetChange = vi.fn()

    const dispose = mountSettingsSectionSlot(slots.service, DummyComponent, {
      label: () => 'Notifications',
      iconComponent: DummyIcon,
      locale: 'dsh-notification',
      onTargetChange,
    })

    await Promise.resolve()
    await Promise.resolve()

    expect(slots.maxConcurrentSettingsSurfaces()).toBe(1)
    expect(slots.activeEntries()).toHaveLength(1)
    expect(slots.activeEntries()[0]?.slot).toBe(FALLBACK_SETTINGS_SLOT)
    expect(slots.activeEntries()[0]?.id).toBe(SETTINGS_ROW_ID)
    expect(onTargetChange).toHaveBeenCalledWith(FALLBACK_SETTINGS_SLOT)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)
  })

  it('mountMainNotificationPanel registers main + sidebar.panellist and disposes both cleanly', () => {
    const slots = createMockSlots([MAIN_PANEL_SLOT, SIDEBAR_PANELLIST_SLOT])
    const onMountedChange = vi.fn()
    const label = () => 'Notifications'

    const dispose = mountMainNotificationPanel(slots.service, DummyMainPage, DummyIcon, {
      label,
      locale: 'dsh-notification',
      onMountedChange,
    })

    expect(slots.activeEntries()).toHaveLength(2)
    const mainEntry = slots.activeEntries().find((e) => e.slot === MAIN_PANEL_SLOT)
    const sidebarEntry = slots.activeEntries().find((e) => e.slot === SIDEBAR_PANELLIST_SLOT)
    expect(mainEntry).toBeDefined()
    expect(mainEntry?.key).toBe(MAIN_PANEL_KEY)
    expect(mainEntry?.locale).toBe('dsh-notification')
    expect(mainEntry?.component).toBe(DummyMainPage)

    expect(sidebarEntry).toBeDefined()
    expect(sidebarEntry?.id).toBe(MAIN_PANEL_KEY)
    expect(sidebarEntry?.order).toBe(25)
    expect(sidebarEntry?.locale).toBe('dsh-notification')
    expect(sidebarEntry?.label).toBe(label)
    expect(sidebarEntry?.component).toBe(DummyIcon)

    expect(onMountedChange).toHaveBeenCalledTimes(1)
    expect(onMountedChange).toHaveBeenCalledWith(true)

    dispose()
    dispose() // idempotent
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)
    expect(onMountedChange).toHaveBeenCalledTimes(2)
    expect(onMountedChange).toHaveBeenLastCalledWith(false)
  })

  it('mountMainNotificationPanel handles late slot declaration cleanly', () => {
    const slots = createMockSlots([MAIN_PANEL_SLOT])
    const onMountedChange = vi.fn()

    const dispose = mountMainNotificationPanel(slots.service, DummyMainPage, DummyIcon, {
      label: () => 'Notifications',
      locale: 'dsh-notification',
      order: 30,
      onMountedChange,
    })

    expect(slots.activeEntries()).toHaveLength(1)
    expect(onMountedChange).not.toHaveBeenCalled()

    slots.declare(SIDEBAR_PANELLIST_SLOT)
    expect(slots.activeEntries()).toHaveLength(2)
    expect(slots.activeEntries().find((e) => e.slot === SIDEBAR_PANELLIST_SLOT)?.order).toBe(30)
    expect(onMountedChange).toHaveBeenCalledTimes(1)
    expect(onMountedChange).toHaveBeenCalledWith(true)

    dispose()
    expect(slots.activeEntries()).toHaveLength(0)
    expect(slots.pendingWaiterCount()).toBe(0)
    expect(onMountedChange).toHaveBeenLastCalledWith(false)
  })
})
