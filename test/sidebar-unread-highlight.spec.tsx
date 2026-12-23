// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SIDEBAR_SESSION_ROW_TRAILING_SLOT,
  mountSidebarUnreadHighlight,
  resolveSidebarUnreadHighlightState,
  type SessionStatusEntryLike,
  type SessionStatusStoreLike,
} from '../src/client/sidebar-unread-highlight.ts'
import type { SettingsSlotService, SlotRegistrationOptions } from '../src/client/slot-adapter.ts'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createStatusStore(initial: Record<string, SessionStatusEntryLike>) {
  let snapshot = new Map<string, SessionStatusEntryLike>(Object.entries(initial))
  const listeners = new Set<() => void>()
  const store: SessionStatusStoreLike = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return {
    store,
    set(next: Record<string, SessionStatusEntryLike>) {
      snapshot = new Map(Object.entries(next))
      for (const listener of [...listeners]) listener()
    },
  }
}

function createFakeSlots(declaredSlots: readonly string[]) {
  const declared = new Set(declaredSlots)
  const registered: Array<{ options: SlotRegistrationOptions; component: unknown }> = []
  const disposals: number[] = []
  const slots: SettingsSlotService = {
    inject(key, callback) {
      if (!declared.has(key)) return () => {}
      const cleanup = callback()
      return () => {
        if (typeof cleanup === 'function') cleanup()
      }
    },
    register(options, component) {
      const entry = { options, component }
      registered.push(entry)
      return () => {
        const idx = registered.indexOf(entry)
        if (idx >= 0) registered.splice(idx, 1)
        disposals.push(1)
      }
    },
  }
  return { slots, registered, disposals }
}

const activeRoots: Array<{ root: Root; container: HTMLElement }> = []

function renderElement(el: React.ReactElement): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(el)
  })
  activeRoots.push({ root, container })
  return container
}

afterEach(() => {
  while (activeRoots.length > 0) {
    const item = activeRoots.pop()
    if (item) {
      act(() => {
        item.root.unmount()
      })
      item.container.remove()
    }
  }
})

describe('sidebar unread session row highlight', () => {
  it('classifies native DSH sessionStatus entries with waiting > running suppression > failed > completed priority', () => {
    expect(resolveSidebarUnreadHighlightState(undefined)).toBeUndefined()
    expect(resolveSidebarUnreadHighlightState({ running: false, completionUnread: false })).toBeUndefined()
    expect(resolveSidebarUnreadHighlightState({ running: false, completionUnread: true })).toBe('completed')
    expect(
      resolveSidebarUnreadHighlightState({
        running: false,
        completionUnread: true,
        completionFailed: true,
      }),
    ).toBe('failed')
    // Running session without pending interaction should not show completed-unread highlight
    expect(
      resolveSidebarUnreadHighlightState({
        running: true,
        completionUnread: true,
      }),
    ).toBeUndefined()
    // Pending interaction always wins even while running
    expect(
      resolveSidebarUnreadHighlightState({
        running: true,
        pendingInteraction: { kind: 'question' },
        completionUnread: false,
      }),
    ).toBe('waiting')
    expect(
      resolveSidebarUnreadHighlightState({
        running: false,
        pendingInteraction: { kind: 'approval' },
        completionUnread: true,
        completionFailed: true,
      }),
    ).toBe('waiting')
  })

  it('silently no-ops on older DSH hosts that do not declare sidebar.session.row.trailing', () => {
    const fake = createFakeSlots(['settings.section'])
    const dispose = mountSidebarUnreadHighlight(fake.slots, {
      isEnabled: () => true,
      subscribeEnabled: () => () => {},
    })
    expect(fake.registered).toHaveLength(0)
    dispose()
  })

  it('renders a zero-layout marker using DSH native useSessionStatus hook and clears immediately when read or disabled', () => {
    const fake = createFakeSlots([SIDEBAR_SESSION_ROW_TRAILING_SLOT])
    const statusHarness = createStatusStore({
      'sess-1': { running: false, completionUnread: true, completionFailed: false },
    })
    let enabled = true
    const enabledListeners = new Set<() => void>()

    const dispose = mountSidebarUnreadHighlight(fake.slots, {
      isEnabled: () => enabled,
      subscribeEnabled: (listener) => {
        enabledListeners.add(listener)
        return () => enabledListeners.delete(listener)
      },
      getSessionStatusStore: () => statusHarness.store,
    })

    expect(fake.registered).toHaveLength(1)
    expect(fake.registered[0]?.options.name).toBe(SIDEBAR_SESSION_ROW_TRAILING_SLOT)

    const Marker = fake.registered[0]!.component as React.ComponentType<{
      sessionId?: string
      useSessionStatus?: <T>(selector: (map: ReadonlyMap<string, SessionStatusEntryLike>) => T) => T
    }>

    const container = renderElement(<Marker sessionId="sess-1" />)
    let marker = container.querySelector('[data-dsh-notif-unread]')
    expect(marker?.getAttribute('data-dsh-notif-unread')).toBe('completed')
    expect(marker?.getAttribute('aria-hidden')).toBe('true')

    // Transitions to waiting when pending interaction appears
    act(() => {
      statusHarness.set({
        'sess-1': { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: false },
      })
    })
    marker = container.querySelector('[data-dsh-notif-unread]')
    expect(marker?.getAttribute('data-dsh-notif-unread')).toBe('waiting')

    // Clears immediately when DSH marks session read
    act(() => {
      statusHarness.set({
        'sess-1': { running: false, completionUnread: false },
      })
    })
    expect(container.querySelector('[data-dsh-notif-unread]')).toBeNull()

    // Shows failed state when failed unread, then hides immediately when toggle is turned off
    act(() => {
      statusHarness.set({
        'sess-1': { running: false, completionUnread: true, completionFailed: true },
      })
    })
    expect(container.querySelector('[data-dsh-notif-unread]')?.getAttribute('data-dsh-notif-unread')).toBe('failed')

    act(() => {
      enabled = false
      for (const listener of [...enabledListeners]) listener()
    })
    expect(container.querySelector('[data-dsh-notif-unread]')).toBeNull()

    dispose()
    expect(fake.registered).toHaveLength(0)
  })

  it('prefers DSH root-injected useSessionStatus hook over fallback store when provided', () => {
    const fake = createFakeSlots([SIDEBAR_SESSION_ROW_TRAILING_SLOT])
    const fallbackStore = createStatusStore({
      'sess-hook': { running: false, completionUnread: false },
    })
    const hookMap = new Map<string, SessionStatusEntryLike>([
      ['sess-hook', { running: false, completionUnread: true, completionFailed: false }],
    ])

    const dispose = mountSidebarUnreadHighlight(fake.slots, {
      isEnabled: () => true,
      subscribeEnabled: () => () => {},
      getSessionStatusStore: () => fallbackStore.store,
    })

    const Marker = fake.registered[0]!.component as React.ComponentType<{
      sessionId?: string
      useSessionStatus?: <T>(selector: (map: ReadonlyMap<string, SessionStatusEntryLike>) => T) => T
    }>

    const container = renderElement(
      <Marker sessionId="sess-hook" useSessionStatus={(selector) => selector(hookMap)} />,
    )
    expect(container.querySelector('[data-dsh-notif-unread]')?.getAttribute('data-dsh-notif-unread')).toBe(
      'completed',
    )

    dispose()
  })
})
