/**
 * Sidebar unread session row highlight adapter.
 *
 * Strictly reuses DSH's native `uiSession.sessionStatus` (via the official
 * `sidebar.session.row.trailing` root-scope slot and its injected
 * `useSessionStatus` hook, with read-only fallback to `uiSession.sessionStatus`).
 * Never maintains a second unread state machine and never mutates DSH state.
 */

import { createElement, useSyncExternalStore, type ReactElement } from 'react'
import type { SettingsSlotService } from './slot-adapter.ts'

export const SIDEBAR_SESSION_ROW_TRAILING_SLOT = 'sidebar.session.row.trailing'
export const SIDEBAR_UNREAD_MARKER_ID = 'dsh-notification-unread-marker'

export type SidebarUnreadHighlightState = 'completed' | 'waiting' | 'failed'

export interface SessionStatusEntryLike {
  readonly running?: boolean
  readonly pendingInteraction?: unknown
  readonly completionUnread?: boolean
  readonly completionFailed?: boolean
}

export interface SessionStatusStoreLike {
  getSnapshot(): ReadonlyMap<string, SessionStatusEntryLike> | undefined
  subscribe(listener: () => void): () => void
}

export type SessionStatusHookLike = <T>(
  selector: (statuses: ReadonlyMap<string, SessionStatusEntryLike>) => T,
) => T

export interface SidebarTrailingSlotProps {
  readonly sessionId?: string
  readonly useSessionStatus?: SessionStatusHookLike
}

export interface MountSidebarUnreadHighlightOptions {
  readonly isEnabled: () => boolean
  readonly subscribeEnabled: (listener: () => void) => () => void
  readonly getSessionStatusStore?: () => SessionStatusStoreLike | undefined
  readonly order?: number
}

const EMPTY_STATUS_MAP: ReadonlyMap<string, SessionStatusEntryLike> = new Map()
const NOOP_SUBSCRIBE = () => () => {}

/**
 * Pure mapping from a native DSH `SessionStatus` record to the sidebar row
 * highlight state. Mirrors DSH's native priority:
 * waiting (`pendingInteraction`) > active running (suppresses completed highlight)
 * > failed unread > completed unread.
 */
export function resolveSidebarUnreadHighlightState(
  status: SessionStatusEntryLike | undefined,
): SidebarUnreadHighlightState | undefined {
  if (!status || typeof status !== 'object') return undefined
  if (status.pendingInteraction !== undefined && status.pendingInteraction !== null) {
    return 'waiting'
  }
  if (status.running === true) {
    return undefined
  }
  if (status.completionUnread === true) {
    return status.completionFailed === true ? 'failed' : 'completed'
  }
  return undefined
}

/**
 * Safely read DSH's native `uiSession.sessionStatus` store across DSH 0.2.2+
 * and 0.2.3+ / 0.3.x without declaring a hard inject gate that could fail on
 * older hosts.
 */
export function readNativeSessionStatusStore(
  scope: { readonly reflect?: { get?(name: string, strict?: boolean): unknown } } | undefined,
  uiSession: { readonly sessionStatus?: unknown } | undefined,
): SessionStatusStoreLike | undefined {
  if (scope && typeof scope.reflect?.get === 'function') {
    try {
      const service = scope.reflect.get('uiSession.sessionStatus', false) as
        | Partial<SessionStatusStoreLike>
        | undefined
      if (
        service &&
        typeof service.getSnapshot === 'function' &&
        typeof service.subscribe === 'function'
      ) {
        return service as SessionStatusStoreLike
      }
    } catch {
      // Older DSH hosts without separate `uiSession.sessionStatus` service fall through.
    }
  }

  const prop = uiSession?.sessionStatus as Partial<SessionStatusStoreLike> | undefined
  if (prop && typeof prop.getSnapshot === 'function' && typeof prop.subscribe === 'function') {
    return prop as SessionStatusStoreLike
  }
  return undefined
}

function renderMarkerElement(state: SidebarUnreadHighlightState | undefined): ReactElement | null {
  if (!state) return null
  return createElement('span', {
    className: 'dsh-notif-row-marker',
    'data-dsh-notif-unread': state,
    'aria-hidden': 'true',
  })
}

function HookDrivenMarker({
  sessionId,
  useSessionStatus,
}: {
  readonly sessionId: string
  readonly useSessionStatus: SessionStatusHookLike
}): ReactElement | null {
  const status = useSessionStatus((map) =>
    map && typeof map.get === 'function' ? map.get(sessionId) : undefined,
  )
  return renderMarkerElement(resolveSidebarUnreadHighlightState(status))
}

function StoreDrivenMarker({
  sessionId,
  store,
}: {
  readonly sessionId: string
  readonly store: SessionStatusStoreLike | undefined
}): ReactElement | null {
  const statusMap = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => store?.getSnapshot() ?? EMPTY_STATUS_MAP,
    () => EMPTY_STATUS_MAP,
  )
  const status =
    statusMap && typeof statusMap.get === 'function' ? statusMap.get(sessionId) : undefined
  return renderMarkerElement(resolveSidebarUnreadHighlightState(status))
}

/**
 * Mount the unread session row marker into DSH's official
 * `sidebar.session.row.trailing` slot when available.
 * Silently no-ops on older DSH hosts where that slot is not declared.
 */
export function mountSidebarUnreadHighlight(
  slots: SettingsSlotService,
  options: MountSidebarUnreadHighlightOptions,
): () => void {
  const order = options.order ?? 95

  function SidebarUnreadRowMarker(props: SidebarTrailingSlotProps): ReactElement | null {
    const enabled = useSyncExternalStore(
      options.subscribeEnabled,
      options.isEnabled,
      options.isEnabled,
    )
    const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
    if (!enabled || !sessionId) return null

    if (typeof props.useSessionStatus === 'function') {
      return createElement(HookDrivenMarker, {
        sessionId,
        useSessionStatus: props.useSessionStatus,
      })
    }

    return createElement(StoreDrivenMarker, {
      sessionId,
      store: options.getSessionStatusStore?.(),
    })
  }

  return slots.inject(SIDEBAR_SESSION_ROW_TRAILING_SLOT, () =>
    slots.register(
      {
        name: SIDEBAR_SESSION_ROW_TRAILING_SLOT,
        id: SIDEBAR_UNREAD_MARKER_ID,
        order,
      },
      SidebarUnreadRowMarker,
    ),
  )
}
