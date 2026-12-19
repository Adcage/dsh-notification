/**
 * Compatibility adapter for General Settings slot registration.
 *
 * Prefers `settings.general.group.notifications.item` (DSH 0.2.3-alpha.3+).
 * Falls back to `settings.general.item` only if the notifications group slot
 * is never declared in an older host, while guaranteeing at most one active
 * registration at every instant and full cleanup on disposal.
 */

export const PRIMARY_SETTINGS_SLOT = 'settings.general.group.notifications.item'
export const FALLBACK_SETTINGS_SLOT = 'settings.general.item'
export const SETTINGS_ROW_ID = 'dsh-notification-device'

export interface SlotRegistrationOptions {
  readonly name: string
  readonly id: string
  readonly order: number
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
