/**
 * Compatibility adapter for Settings and Main Panel slot registration.
 *
 * - `mountSettingsSectionSlot` prefers the standalone `settings.section` page
 *   (plus optional `settings.section.icon`) and falls back to
 *   `settings.general.group.notifications.item`, then `settings.general.item`
 *   only when higher-priority slots are absent, guaranteeing at most one active
 *   settings surface at every instant.
 * - `mountMainNotificationPanel` registers the standalone `main` panel together
 *   with its `sidebar.panellist` launcher and disposes both cleanly on unload.
 * - `mountSettingsRowSlot` remains exported for backwards compatibility.
 */

export const SETTINGS_SECTION_SLOT = 'settings.section'
export const SETTINGS_SECTION_ICON_SLOT = 'settings.section.icon'
export const SETTINGS_SECTION_ID = 'notifications'
export const MAIN_PANEL_SLOT = 'main'
export const SIDEBAR_PANELLIST_SLOT = 'sidebar.panellist'
export const MAIN_PANEL_KEY = 'dsh-notification'

export const PRIMARY_SETTINGS_SLOT = 'settings.general.group.notifications.item'
export const FALLBACK_SETTINGS_SLOT = 'settings.general.item'
export const SETTINGS_ROW_ID = 'dsh-notification-device'

export interface SlotRegistrationOptions {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly label?: () => string
  readonly locale?: string
  readonly inject?: () => Record<string, unknown>
}

export interface SettingsSlotService {
  inject(key: string, callback: () => (() => void) | void): () => void
  register(options: SlotRegistrationOptions, component: unknown): () => void
}

export interface MountSettingsSlotOptions {
  readonly locale?: string
  readonly order?: number
  readonly inject?: () => Record<string, unknown>
  readonly onTargetChange?: (slot: string | undefined) => void
}

export interface MountSettingsSectionSlotOptions {
  readonly label: () => string
  readonly iconComponent?: unknown
  readonly locale?: string
  readonly order?: number
  readonly inject?: () => Record<string, unknown>
  readonly onTargetChange?: (slot: string | undefined) => void
}

export interface MountMainNotificationPanelOptions {
  readonly label: () => string
  readonly locale?: string
  readonly order?: number
  readonly onMountedChange?: (mounted: boolean) => void
}

export function mountSettingsRowSlot(
  slots: SettingsSlotService,
  component: unknown,
  options: MountSettingsSlotOptions = {},
): () => void {
  const order = options.order ?? 20
  let disposed = false
  let activeSlot: string | undefined
  let activeDispose: (() => void) | undefined
  let fallbackScheduled = false

  const releaseActive = () => {
    if (activeDispose) {
      const fn = activeDispose
      activeDispose = undefined
      activeSlot = undefined
      fn()
      options.onTargetChange?.(undefined)
    }
  }

  const registerInto = (slotName: string): (() => void) => {
    if (disposed) return () => {}
    if (activeSlot === slotName && activeDispose) return activeDispose
    releaseActive()
    const disposeEntry = slots.register(
      {
        name: slotName,
        id: SETTINGS_ROW_ID,
        order,
        ...(options.locale === undefined ? {} : { locale: options.locale }),
        ...(options.inject === undefined ? {} : { inject: options.inject }),
      },
      component,
    )
    activeSlot = slotName
    activeDispose = disposeEntry
    options.onTargetChange?.(slotName)
    return () => {
      if (activeDispose === disposeEntry) {
        activeDispose = undefined
        activeSlot = undefined
        options.onTargetChange?.(undefined)
      }
      disposeEntry()
    }
  }

  const disposePrimaryInject = slots.inject(PRIMARY_SETTINGS_SLOT, () => {
    if (disposed) return
    return registerInto(PRIMARY_SETTINGS_SLOT)
  })

  const disposeFallbackInject = slots.inject(FALLBACK_SETTINGS_SLOT, () => {
    if (disposed || activeSlot === PRIMARY_SETTINGS_SLOT) return
    if (!fallbackScheduled) {
      fallbackScheduled = true
      queueMicrotask(() => {
        fallbackScheduled = false
        if (disposed || activeSlot !== undefined) return
        registerInto(FALLBACK_SETTINGS_SLOT)
      })
    }
    return () => {
      if (activeSlot === FALLBACK_SETTINGS_SLOT) {
        releaseActive()
      }
    }
  })

  return () => {
    if (disposed) return
    disposed = true
    disposePrimaryInject()
    disposeFallbackInject()
    releaseActive()
  }
}

export function mountSettingsSectionSlot(
  slots: SettingsSlotService,
  component: unknown,
  options: MountSettingsSectionSlotOptions,
): () => void {
  const order = options.order ?? 25
  let disposed = false
  let activeSlot: string | undefined
  let activeDispose: (() => void) | undefined
  let primaryAvailable = false
  let fallbackAvailable = false
  let fallbackScheduled = false

  const releaseActive = () => {
    if (activeDispose) {
      const fn = activeDispose
      activeDispose = undefined
      activeSlot = undefined
      fn()
      options.onTargetChange?.(undefined)
    }
  }

  const registerInto = (slotName: string): (() => void) => {
    if (disposed) return () => {}
    if (activeSlot === slotName && activeDispose) return activeDispose
    releaseActive()

    const registration: SlotRegistrationOptions =
      slotName === SETTINGS_SECTION_SLOT
        ? {
            name: SETTINGS_SECTION_SLOT,
            id: SETTINGS_SECTION_ID,
            order,
            label: options.label,
            ...(options.locale === undefined ? {} : { locale: options.locale }),
            ...(options.inject === undefined ? {} : { inject: options.inject }),
          }
        : {
            name: slotName,
            id: SETTINGS_ROW_ID,
            order,
            ...(options.locale === undefined ? {} : { locale: options.locale }),
            ...(options.inject === undefined ? {} : { inject: options.inject }),
          }

    const disposeEntry = slots.register(registration, component)
    activeSlot = slotName

    let disposeIconInject: (() => void) | undefined
    if (slotName === SETTINGS_SECTION_SLOT && options.iconComponent !== undefined) {
      disposeIconInject = slots.inject(SETTINGS_SECTION_ICON_SLOT, () => {
        if (disposed || activeSlot !== SETTINGS_SECTION_SLOT) return
        return slots.register(
          {
            name: SETTINGS_SECTION_ICON_SLOT,
            id: SETTINGS_SECTION_ID,
            key: SETTINGS_SECTION_ID,
            ...(options.locale === undefined ? {} : { locale: options.locale }),
          },
          options.iconComponent,
        )
      })
    }

    let entryDisposed = false
    const disposeAll = () => {
      if (entryDisposed) return
      entryDisposed = true
      if (disposeIconInject) {
        const iconFn = disposeIconInject
        disposeIconInject = undefined
        iconFn()
      }
      disposeEntry()
    }

    activeDispose = disposeAll
    options.onTargetChange?.(slotName)

    return () => {
      if (activeDispose === disposeAll) {
        activeDispose = undefined
        activeSlot = undefined
        disposeAll()
        options.onTargetChange?.(undefined)
      } else {
        disposeAll()
      }
    }
  }

  const scheduleFallbackSelection = () => {
    if (fallbackScheduled || disposed || activeSlot === SETTINGS_SECTION_SLOT) return
    fallbackScheduled = true
    queueMicrotask(() => {
      fallbackScheduled = false
      if (disposed || activeSlot === SETTINGS_SECTION_SLOT) return
      if (primaryAvailable) {
        if (activeSlot !== PRIMARY_SETTINGS_SLOT) {
          registerInto(PRIMARY_SETTINGS_SLOT)
        }
        return
      }
      if (fallbackAvailable && activeSlot !== FALLBACK_SETTINGS_SLOT) {
        registerInto(FALLBACK_SETTINGS_SLOT)
      }
    })
  }

  const disposeSectionInject = slots.inject(SETTINGS_SECTION_SLOT, () => {
    if (disposed) return
    return registerInto(SETTINGS_SECTION_SLOT)
  })

  const disposePrimaryInject = slots.inject(PRIMARY_SETTINGS_SLOT, () => {
    if (disposed) return
    primaryAvailable = true
    scheduleFallbackSelection()
    return () => {
      primaryAvailable = false
      if (activeSlot === PRIMARY_SETTINGS_SLOT) {
        releaseActive()
      }
    }
  })

  const disposeFallbackInject = slots.inject(FALLBACK_SETTINGS_SLOT, () => {
    if (disposed) return
    fallbackAvailable = true
    scheduleFallbackSelection()
    return () => {
      fallbackAvailable = false
      if (activeSlot === FALLBACK_SETTINGS_SLOT) {
        releaseActive()
      }
    }
  })

  return () => {
    if (disposed) return
    disposed = true
    disposeSectionInject()
    disposePrimaryInject()
    disposeFallbackInject()
    releaseActive()
  }
}

export function mountMainNotificationPanel(
  slots: SettingsSlotService,
  pageComponent: unknown,
  iconComponent: unknown,
  options: MountMainNotificationPanelOptions,
): () => void {
  const order = options.order ?? 25
  let disposed = false
  let mainMounted = false
  let sidebarMounted = false
  let reportedMounted = false

  const syncMounted = () => {
    const next = !disposed && mainMounted && sidebarMounted
    if (next !== reportedMounted) {
      reportedMounted = next
      options.onMountedChange?.(next)
    }
  }

  const disposeMainInject = slots.inject(MAIN_PANEL_SLOT, () => {
    if (disposed) return
    const disposeEntry = slots.register(
      {
        name: MAIN_PANEL_SLOT,
        key: MAIN_PANEL_KEY,
        ...(options.locale === undefined ? {} : { locale: options.locale }),
      },
      pageComponent,
    )
    mainMounted = true
    syncMounted()
    let entryDisposed = false
    return () => {
      if (entryDisposed) return
      entryDisposed = true
      mainMounted = false
      disposeEntry()
      syncMounted()
    }
  })

  const disposeSidebarInject = slots.inject(SIDEBAR_PANELLIST_SLOT, () => {
    if (disposed) return
    const disposeEntry = slots.register(
      {
        name: SIDEBAR_PANELLIST_SLOT,
        id: MAIN_PANEL_KEY,
        order,
        label: options.label,
        ...(options.locale === undefined ? {} : { locale: options.locale }),
      },
      iconComponent,
    )
    sidebarMounted = true
    syncMounted()
    let entryDisposed = false
    return () => {
      if (entryDisposed) return
      entryDisposed = true
      sidebarMounted = false
      disposeEntry()
      syncMounted()
    }
  })

  return () => {
    if (disposed) return
    disposed = true
    disposeMainInject()
    disposeSidebarInject()
    mainMounted = false
    sidebarMounted = false
    syncMounted()
  }
}
