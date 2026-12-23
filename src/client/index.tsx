/**
 * Browser entry for dsh-notification.
 *
 * Registers localized strings, binds to DSH's authenticated Connection RPC and
 * optional runtime services (configForms, remoteAccess, layout, sessions,
 * workspaces, uiWorkspace, uiSession), runs per-device preference & multi-tab
 * coordination, polls authorized live online events, routes notification clicks,
 * and contributes one settings row to General -> Notifications (with a narrow
 * fallback to `settings.general.item` only if the notifications group slot is
 * absent on older hosts).
 */

import { useSyncExternalStore, type ReactElement } from 'react'
import { buildNotificationContent } from '../notification-content.ts'
import {
  NOTIFICATION_EVENT_KINDS,
  isNotificationEventKind,
  type MinimalOnlineEvent,
  type NotificationDiagnosticEntry,
  type NotificationEventKind,
  type OnlineEvent,
} from '../notification-event.ts'
import {
  DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  clampPreviewLength,
  evaluateNotificationPolicy,
  normalizeSharedDefaults,
  resolveEffectiveNotificationPolicy,
  type DevicePreferenceOverrides,
  type EventNotifyMode,
  type SharedNotificationDefaults,
} from '../notification-policy.ts'
import {
  PLUGIN_ID,
  RPC_CHANNEL,
  RPC_ENDPOINTS,
  parseEventDetailReply,
  parseExternalChannelTestReply,
  parseExternalChannelsReply,
  parsePollReply,
  parsePushDevicesReply,
  parsePushSubscribeReply,
  parsePushUnsubscribeReply,
  parsePushVapidReply,
  parseSessionAccessReply,
  type NotificationEventDetailRequest,
  type NotificationExternalChannelSummary,
  type NotificationPushDeviceSummary,
  type OnlineAckOutcomeWire,
} from '../protocol.ts'
import {
  NOTIFICATION_SW_CLICK_MESSAGE_TYPE,
  displaySystemNotification,
  ensureOwnedNotificationWorker,
  type BrowserNotificationEnv,
  type NotificationClickPayload as BrowserNotificationClickPayload,
} from './browser-notification.ts'
import {
  detectPwaCoexistence,
  dismissPwaRecommendation,
  readPwaRecommendationDismissed,
  shouldShowPwaRecommendation,
} from './pwa-coexistence.ts'
import {
  buildPushDeviceLabel,
  getBrowserPushSubscription,
  getOrCreateDeviceId,
  getWebPushSupportStatus,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
} from './push-manager.ts'
import {
  canSendDeviceNotification,
  getNotificationPermissionState,
  readDevicePreferenceRecord,
  requestDeviceNotificationEnable,
  subscribeDevicePreferenceStorage,
  writeDevicePreference,
  writeDevicePreferenceRecord,
  type NotificationPermissionState,
  type ReadDevicePreferenceV2Result,
  type StorageEventTargetLike,
  type StorageLike,
} from './device-preference.ts'
import { en, zh, type NotificationLocaleKey, type NotificationTranslate } from './locales.ts'
import {
  NotificationClickRouter,
  handlePostReadyPendingSessionOpen,
  parsePendingSessionFromUrl,
  selectClickTarget,
  type NotificationClickPayload as RouterClickPayload,
} from './notification-click.ts'
import {
  appendNotificationHistory,
  clearNotificationHistory,
  readNotificationHistory,
  type NotificationHistoryEntry,
} from './notification-history.ts'
import { playNotificationChime } from './notification-sound.ts'
import {
  PendingInteractionObserver,
  type PendingInteractionLike,
} from './pending-interactions.ts'
import { PermissionRequestCoordinator } from './permission-coordinator.ts'
import {
  NotificationBellIcon,
  SettingsRow,
  type DeviceOverrideRestoreTarget,
  type SettingsViewVariant,
} from './SettingsRow.tsx'
import {
  SETTINGS_SECTION_SLOT,
  mountMainNotificationPanel,
  mountSettingsSectionSlot,
  type SettingsSlotService,
} from './slot-adapter.ts'
import {
  mountSidebarUnreadHighlight,
  readNativeSessionStatusStore,
} from './sidebar-unread-highlight.ts'
import { injectStyles } from './styles.ts'
import {
  TabCoordinator,
  detectLocalMainArea,
  isSettingsModalOpenInDom,
  type TabActionSignal,
  type TabActionSignalInput,
  type TabCoordinatorOptions,
  type TabPresencePatch,
} from './tab-coordination.ts'
import {
  createRequestId,
  displayBrowserNotification,
  requestScopeKey,
  sendTestNotification,
  type RpcCaller,
} from './test-notification.ts'

export const name = PLUGIN_ID
export const NS = PLUGIN_ID
export const inject = ['slots', 'locale'] as const

const MAX_DIAGNOSTICS = 20
const DEFAULT_POLL_WAIT_MS = 25_000
const DEFAULT_POLL_BACKOFF_INITIAL_MS = 1_500
const DEFAULT_POLL_BACKOFF_MAX_MS = 5_000
const DEFAULT_PRESENCE_PROBE_MS = 30
const DEFAULT_TAB_ACTION_ACK_MS = 300
const NOTIFICATION_SW_PUSH_CHANGE_MESSAGE_TYPE = 'dsh-notification:sw-push-change'

export interface LocaleService {
  register(namespace: string, dictionaries: { en: typeof en; zh: typeof zh }): () => void
  bind(namespace: string): NotificationTranslate
  getLocale?(): { readonly active?: string } | undefined
  getSnapshot?(): { readonly active?: string } | undefined
}

export interface ConnectionServiceLike {
  readonly rpc?: RpcCaller
  readonly state?: {
    getSnapshot(): string | undefined
    subscribe(listener: () => void): () => void
  }
}

export interface ConfigFormSnapshotLike {
  readonly status?: string
  readonly value?: unknown
  readonly writable?: boolean
}

export interface ConfigFormLike {
  getSnapshot(): ConfigFormSnapshotLike
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean> | boolean
}

export interface ConfigFormsServiceLike {
  get(entryId: string): ConfigFormLike
}

export interface RemoteAccessServiceLike {
  whenAccess?(
    action: string,
    callback: () => (() => void) | Iterable<() => void>,
  ): () => void
  source?(
    kind: string,
    id: string,
    action: string,
  ): {
    getSnapshot(): boolean
    subscribe(listener: () => void): () => void
  }
}

export interface LayoutServiceLike {
  readonly panelInfo?: {
    getSnapshot(): { readonly activePanelId?: string | null } | undefined
    subscribe(listener: () => void): () => void
  }
}

export interface SessionSummaryLike {
  readonly id: string
  readonly title?: string
  readonly displayTitle?: string
  readonly cwd?: string
  readonly retainedBy?: { readonly mainView?: number }
}

export interface SessionListSnapshotLike {
  readonly ids?: readonly string[]
  readonly byId?: Readonly<Record<string, SessionSummaryLike>>
}

export interface SessionsServiceLike {
  readonly list?: {
    getSnapshot(): SessionListSnapshotLike | undefined
    subscribe(listener: () => void): () => void
  }
}

export interface WorkspaceViewLike {
  readonly id?: string
  readonly title?: string
  readonly name?: string
  readonly sessionIds?: readonly string[]
}

export interface WorkspaceSnapshotLike {
  readonly items?: readonly WorkspaceViewLike[]
}

export interface WorkspacesServiceLike {
  readonly list?: {
    getSnapshot(): WorkspaceSnapshotLike | undefined
    subscribe(listener: () => void): () => void
  }
}

export interface UiWorkspaceServiceLike {
  openSession(target: string): void | boolean | Promise<void | boolean>
}

export interface UiSessionServiceLike {
  readonly pendingInteractions?: {
    getSnapshot(): ReadonlyMap<string, PendingInteractionLike> | undefined
    subscribe(listener: () => void): () => void
  }
  readonly sessionStatus?: unknown
}

export interface ClientContextLike {
  effect(callback: () => (() => void) | void, label?: string): void
  inject?: (services: readonly string[], callback: (scope: ClientContextLike) => void) => void
  on?: (event: string, listener: () => void) => () => void
  get?: (name: string) => unknown
  reflect?: {
    get?(name: string, strict?: boolean): unknown
  }
  slots: SettingsSlotService
  locale: LocaleService
  connection?: ConnectionServiceLike
  configForms?: ConfigFormsServiceLike
  remoteAccess?: RemoteAccessServiceLike
  layout?: LayoutServiceLike
  sessions?: SessionsServiceLike
  workspaces?: WorkspacesServiceLike
  uiWorkspace?: UiWorkspaceServiceLike
  uiSession?: UiSessionServiceLike
}

export interface ControllerSnapshot {
  readonly enabled: boolean
  readonly permission: NotificationPermissionState
  readonly scopeKey: string | undefined
  readonly busy: boolean
  readonly testing: boolean
  readonly errorKey: NotificationLocaleKey | null
  readonly statusKey: NotificationLocaleKey | null
  readonly sharedDefaults: SharedNotificationDefaults
  readonly deviceOverrides: DevicePreferenceOverrides
  readonly configReliable: boolean
  readonly canEditSharedDefaults: boolean
  readonly connectionReady: boolean
  readonly multiTabDedupSupported: boolean
  readonly diagnostics: readonly NotificationDiagnosticEntry[]
  readonly manualOpenSessionId: string | null
  readonly manualOpenUnavailable: boolean
  readonly pushSupported: boolean
  readonly pushSubscribed: boolean
  readonly pushBusy: boolean
  readonly pushStatusKey: NotificationLocaleKey | null
  readonly pushDevices: readonly NotificationPushDeviceSummary[]
  readonly currentDeviceId: string | null
  readonly soundFeedbackKey: NotificationLocaleKey | null
  readonly notificationHistory: readonly NotificationHistoryEntry[]
  readonly externalChannels: readonly NotificationExternalChannelSummary[]
  readonly externalTestStatusKey: NotificationLocaleKey | null
  readonly showPwaRecommendation: boolean
}

export interface DeviceNotificationControllerOptions {
  readonly origin?: string
  readonly storage?: StorageLike | null
  readonly storageEventTarget?: StorageEventTargetLike | null
  readonly env?: BrowserNotificationEnv
  readonly now?: () => number
  readonly getLocale?: () => 'zh' | 'en'
  readonly pollWaitMs?: number
  readonly pollBackoffInitialMs?: number
  readonly pollBackoffMaxMs?: number
  readonly presenceProbeMs?: number
  readonly tabActionAckMs?: number
  readonly createTabCoordinator?: (options: TabCoordinatorOptions) => TabCoordinator
  readonly focusWindow?: () => boolean | Promise<boolean>
  readonly openNewTab?: (url: string) => boolean | Promise<boolean>
  readonly getHref?: () => string | undefined
  readonly replaceState?: (cleanUrl: string) => void
}

type HostPollMode = 'idle' | 'starting' | 'active' | 'unavailable'

interface PendingActionAck {
  readonly resolve: (accepted: boolean) => void
  readonly timer: ReturnType<typeof setTimeout>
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

function getBrowserHref(): string | undefined {
  try {
    return globalThis.window?.location?.href
  } catch {
    return undefined
  }
}

function detectInitialMutexSupport(): boolean {
  try {
    const locks = (globalThis.navigator as { locks?: { request?: unknown } } | undefined)?.locks
    return typeof locks?.request === 'function'
  } catch {
    return false
  }
}

function normalizeLocaleTag(value: unknown): 'zh' | 'en' | undefined {
  if (typeof value !== 'string') return undefined
  const lower = value.trim().toLowerCase()
  if (lower.startsWith('zh')) return 'zh'
  if (lower.startsWith('en')) return 'en'
  return undefined
}

function detectActiveLocale(
  localeService?: LocaleService,
  t?: NotificationTranslate,
): 'zh' | 'en' {
  try {
    const fromService =
      normalizeLocaleTag(localeService?.getLocale?.()?.active) ??
      normalizeLocaleTag(localeService?.getSnapshot?.()?.active)
    if (fromService) return fromService
  } catch {
    // Fall through to translate / DOM probes.
  }

  if (typeof t === 'function') {
    try {
      const sample = t('device.title')
      if (sample === zh['device.title']) return 'zh'
      if (sample === en['device.title']) return 'en'
    } catch {
      // Ignore translate errors during locale probe.
    }
  }

  try {
    const docLang = normalizeLocaleTag(globalThis.document?.documentElement?.lang)
    if (docLang) return docLang
  } catch {
    // Ignore non-DOM runtimes.
  }

  try {
    const navLang = normalizeLocaleTag(globalThis.navigator?.language)
    if (navLang) return navLang
  } catch {
    // Ignore missing navigator.
  }

  return 'zh'
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  if (ms <= 0) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(!signal.aborted)
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function extractActiveSessionId(snapshot: SessionListSnapshotLike | undefined): string | undefined {
  if (!snapshot || typeof snapshot !== 'object') return undefined
  const byId = snapshot.byId
  if (!byId || typeof byId !== 'object') return undefined

  if (Array.isArray(snapshot.ids)) {
    for (const id of snapshot.ids) {
      const row = byId[id]
      if (row && (row.retainedBy?.mainView ?? 0) > 0) {
        return id
      }
    }
  }

  for (const row of Object.values(byId)) {
    if (row && typeof row.id === 'string' && (row.retainedBy?.mainView ?? 0) > 0) {
      return row.id
    }
  }

  return undefined
}

function extractSafeFallbackMetadata(
  sessionId: string,
  sessions?: SessionsServiceLike,
  workspaces?: WorkspacesServiceLike,
): { readonly title?: string; readonly workspaceName?: string } {
  let title: string | undefined
  try {
    const row = sessions?.list?.getSnapshot()?.byId?.[sessionId]
    const rawTitle = typeof row?.title === 'string' ? row.title.trim() : ''
    if (rawTitle.length > 0) {
      title = rawTitle.slice(0, 256)
    }
  } catch {
    // Ignore session list read errors.
  }

  let workspaceName: string | undefined
  try {
    const items = workspaces?.list?.getSnapshot()?.items
    if (Array.isArray(items)) {
      for (const item of items) {
        if (!Array.isArray(item?.sessionIds) || !item.sessionIds.includes(sessionId)) continue
        const label =
          (typeof item.title === 'string' && item.title.trim()) ||
          (typeof item.name === 'string' && item.name.trim()) ||
          ''
        if (label.length > 0) {
          workspaceName = label.slice(0, 256)
          break
        }
      }
    }
  } catch {
    // Ignore workspace list read errors.
  }

  return {
    ...(title !== undefined ? { title } : {}),
    ...(workspaceName !== undefined ? { workspaceName } : {}),
  }
}

function mergeDeviceOverrides(
  current: DevicePreferenceOverrides,
  patch: DevicePreferenceOverrides,
): DevicePreferenceOverrides {
  const next: {
    when?: DevicePreferenceOverrides['when']
    showWorkspaceName?: boolean
    showPreview?: boolean
    previewLength?: number
    hideContent?: boolean
    clickBehavior?: DevicePreferenceOverrides['clickBehavior']
    events?: Partial<Record<NotificationEventKind, EventNotifyMode>>
    quietHours?: DevicePreferenceOverrides['quietHours']
    minDurationSeconds?: number
    minIntervalSeconds?: number
    soundEnabled?: boolean
    highlightUnreadSessions?: boolean
    titleTemplate?: string
    bodyTemplate?: string
    workspaceOverrides?: DevicePreferenceOverrides['workspaceOverrides']
    sessionOverrides?: DevicePreferenceOverrides['sessionOverrides']
    crossDeviceCompensation?: DevicePreferenceOverrides['crossDeviceCompensation']
  } = { ...current }

  if (patch.when !== undefined) next.when = patch.when
  if (patch.showWorkspaceName !== undefined) next.showWorkspaceName = patch.showWorkspaceName
  if (patch.showPreview !== undefined) next.showPreview = patch.showPreview
  if (patch.previewLength !== undefined) {
    next.previewLength = clampPreviewLength(patch.previewLength)
  }
  if (patch.hideContent !== undefined) next.hideContent = patch.hideContent
  if (patch.clickBehavior !== undefined) next.clickBehavior = patch.clickBehavior
  if (patch.quietHours !== undefined) next.quietHours = patch.quietHours
  if (patch.minDurationSeconds !== undefined) next.minDurationSeconds = patch.minDurationSeconds
  if (patch.minIntervalSeconds !== undefined) next.minIntervalSeconds = patch.minIntervalSeconds
  if (patch.soundEnabled !== undefined) next.soundEnabled = patch.soundEnabled
  if (patch.highlightUnreadSessions !== undefined) {
    next.highlightUnreadSessions = patch.highlightUnreadSessions
  }
  if (patch.titleTemplate !== undefined) {
    if (patch.titleTemplate.trim().length > 0) {
      next.titleTemplate = patch.titleTemplate
    } else {
      delete next.titleTemplate
    }
  }
  if (patch.bodyTemplate !== undefined) {
    if (patch.bodyTemplate.trim().length > 0) {
      next.bodyTemplate = patch.bodyTemplate
    } else {
      delete next.bodyTemplate
    }
  }
  if (patch.workspaceOverrides !== undefined) next.workspaceOverrides = patch.workspaceOverrides
  if (patch.sessionOverrides !== undefined) next.sessionOverrides = patch.sessionOverrides
  if (patch.crossDeviceCompensation !== undefined) {
    next.crossDeviceCompensation = patch.crossDeviceCompensation
  }

  if (patch.events !== undefined) {
    const mergedEvents: Partial<Record<NotificationEventKind, EventNotifyMode>> = {
      ...(current.events ?? {}),
    }
    for (const kind of NOTIFICATION_EVENT_KINDS) {
      const value = patch.events[kind]
      if (value !== undefined) {
        mergedEvents[kind] = value
      }
    }
    if (Object.keys(mergedEvents).length > 0) {
      next.events = mergedEvents
    } else {
      delete next.events
    }
  }

  return next
}

function removeDeviceOverride(
  current: DevicePreferenceOverrides,
  field: keyof DevicePreferenceOverrides,
  eventKind?: NotificationEventKind,
): DevicePreferenceOverrides {
  const next: Record<string, unknown> = { ...current }
  if (field === 'events') {
    if (!current.events) return current
    if (eventKind === undefined) {
      delete next.events
      return next as DevicePreferenceOverrides
    }
    const nextEvents: Record<string, EventNotifyMode> = { ...current.events }
    delete nextEvents[eventKind]
    if (Object.keys(nextEvents).length === 0) {
      delete next.events
    } else {
      next.events = nextEvents
    }
    return next as DevicePreferenceOverrides
  }

  delete next[field]
  return next as DevicePreferenceOverrides
}

function areEventRulesEqual(
  a: SharedNotificationDefaults['events'],
  b: SharedNotificationDefaults['events'],
): boolean {
  for (const kind of NOTIFICATION_EVENT_KINDS) {
    if (a[kind] !== b[kind]) return false
  }
  return true
}

function extractClickPayloadKind(payload: unknown): NotificationEventKind | 'test' {
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>
    if (rec.isTest === true || rec.kind === 'test') return 'test'
    if (isNotificationEventKind(rec.kind)) return rec.kind
  }
  return 'completed'
}

export class DeviceNotificationController {
  private snapshot: ControllerSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly options: DeviceNotificationControllerOptions
  private readonly now: () => number
  private readonly pollWaitMs: number
  private readonly pollBackoffInitialMs: number
  private readonly pollBackoffMaxMs: number
  private readonly presenceProbeMs: number
  private readonly tabActionAckMs: number

  private rpc: RpcCaller | undefined
  private configForm: ConfigFormLike | undefined
  private remoteAccess: RemoteAccessServiceLike | undefined
  private sessionsService: SessionsServiceLike | undefined
  private workspacesService: WorkspacesServiceLike | undefined
  private uiWorkspace: UiWorkspaceServiceLike | undefined
  private uiSession: UiSessionServiceLike | undefined

  private scopeAbort: AbortController | undefined
  private testAbort: AbortController | undefined
  private pollAbort: AbortController | undefined
  private pollGeneration = 0
  private hostPollMode: HostPollMode = 'idle'
  private readonly lastNotifiedAtBySession = new Map<string, number>()

  private storageUnsubscribe: (() => void) | undefined
  private tabCoordinator: TabCoordinator | undefined
  private tabActionUnsubscribe: (() => void) | undefined
  private clickRouter: NotificationClickRouter | undefined
  private pendingObserver: PendingInteractionObserver | undefined
  private readonly permissionCoordinator: PermissionRequestCoordinator
  private readonly pendingActionAcks = new Map<string, PendingActionAck>()

  private activePanelId: string | null = null
  private activeSessionId: string | undefined
  private settingsModalOpen = false
  private localFocused = false
  private pendingUrlHandledHref: string | undefined
  private pendingUrlInFlight = false
  private lastClickedKind: NotificationEventKind | 'test' = 'completed'
  private disposed = false

  constructor(options: DeviceNotificationControllerOptions = {}) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.pollWaitMs = options.pollWaitMs ?? DEFAULT_POLL_WAIT_MS
    this.pollBackoffInitialMs = options.pollBackoffInitialMs ?? DEFAULT_POLL_BACKOFF_INITIAL_MS
    this.pollBackoffMaxMs = options.pollBackoffMaxMs ?? DEFAULT_POLL_BACKOFF_MAX_MS
    this.presenceProbeMs = options.presenceProbeMs ?? DEFAULT_PRESENCE_PROBE_MS
    this.tabActionAckMs = options.tabActionAckMs ?? DEFAULT_TAB_ACTION_ACK_MS

    const doc = globalThis.document
    this.settingsModalOpen = isSettingsModalOpenInDom(doc)
    try {
      this.localFocused = Boolean(
        doc && doc.visibilityState === 'visible' && (typeof doc.hasFocus === 'function' ? doc.hasFocus() : false),
      )
    } catch {
      this.localFocused = false
    }

    this.snapshot = {
      enabled: true,
      permission: getNotificationPermissionState(this.options.env),
      scopeKey: undefined,
      busy: false,
      testing: false,
      errorKey: null,
      statusKey: null,
      sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
      deviceOverrides: {},
      configReliable: true,
      canEditSharedDefaults: false,
      connectionReady: false,
      multiTabDedupSupported: detectInitialMutexSupport(),
      diagnostics: [],
      manualOpenSessionId: null,
      manualOpenUnavailable: false,
      pushSupported: getWebPushSupportStatus() === 'supported',
      pushSubscribed: false,
      pushBusy: false,
      pushStatusKey: null,
      pushDevices: [],
      currentDeviceId: null,
      soundFeedbackKey: null,
      notificationHistory: [],
      externalChannels: [],
      externalTestStatusKey: null,
      showPwaRecommendation: false,
    }

    this.permissionCoordinator = new PermissionRequestCoordinator({
      getEnabled: () => this.snapshot.enabled,
      getPermission: () => getNotificationPermissionState(this.options.env),
      requestPermission: async () => {
        const api = (this.options.env ?? (globalThis as unknown as BrowserNotificationEnv)).Notification as
          | {
              readonly permission?: 'default' | 'granted' | 'denied'
              requestPermission?: () => Promise<'default' | 'granted' | 'denied'> | 'default' | 'granted' | 'denied'
            }
          | undefined
        if (!api) return 'default'
        if (api.permission === 'granted' || api.permission === 'denied') {
          return api.permission
        }
        if (typeof api.requestPermission !== 'function') {
          return api.permission ?? 'default'
        }
        return await Promise.resolve(api.requestPermission())
      },
      onPermissionChanged: (nextPerm) => {
        if (this.disposed) return
        if (nextPerm !== this.snapshot.permission) {
          this.update({ permission: nextPerm })
        }
        if (nextPerm === 'granted' && this.snapshot.enabled) {
          this.opportunisticEnsureWorker()
        }
      },
    })
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getSnapshot = (): ControllerSnapshot => this.snapshot

  private resolveOrigin(): string {
    return this.options.origin ?? getBrowserOrigin()
  }

  private resolveStorage(): StorageLike | null | undefined {
    return this.options.storage !== undefined ? this.options.storage : getBrowserStorage()
  }

  private resolveActiveLocale(): 'zh' | 'en' {
    if (typeof this.options.getLocale === 'function') {
      try {
        return this.options.getLocale()
      } catch {
        return 'zh'
      }
    }
    return detectActiveLocale()
  }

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

  private appendDiagnostic(entry: NotificationDiagnosticEntry): void {
    if (this.disposed) return
    const next = [entry, ...this.snapshot.diagnostics].slice(0, MAX_DIAGNOSTICS)
    this.update({ diagnostics: next })
  }

  private buildLocalPresencePatch(focusedOverride?: boolean): TabPresencePatch {
    const doc = globalThis.document
    let visible = false
    let focused = this.localFocused
    try {
      visible = doc?.visibilityState === 'visible'
      if (focusedOverride !== undefined) {
        focused = visible && focusedOverride
      } else if (doc && typeof doc.hasFocus === 'function') {
        focused = visible && doc.hasFocus()
      } else {
        focused = visible && this.localFocused
      }
    } catch {
      visible = false
      focused = false
    }

    this.localFocused = focused
    const settingsOpen = isSettingsModalOpenInDom(doc) || this.settingsModalOpen
    const mainArea = detectLocalMainArea({
      activePanelId: this.activePanelId,
      settingsModalOpen: settingsOpen,
    })

    return {
      visible,
      focused,
      mainArea,
      activeSessionId: this.activeSessionId ?? null,
    }
  }

  private pushLocalPresence(focusedOverride?: boolean): void {
    const patch = this.buildLocalPresencePatch(focusedOverride)
    this.tabCoordinator?.updateLocalPresence(patch)
  }

  private clearPendingActionAcks(): void {
    for (const [id, pending] of this.pendingActionAcks) {
      clearTimeout(pending.timer)
      this.pendingActionAcks.delete(id)
      try {
        pending.resolve(false)
      } catch {
        // Ignore settlement errors during teardown.
      }
    }
  }

  private teardownScopeResources(): void {
    this.lastNotifiedAtBySession.clear()
    this.stopPollLoop()
    this.clearPendingActionAcks()

    if (this.storageUnsubscribe) {
      this.storageUnsubscribe()
      this.storageUnsubscribe = undefined
    }
    if (this.tabActionUnsubscribe) {
      this.tabActionUnsubscribe()
      this.tabActionUnsubscribe = undefined
    }
    if (this.tabCoordinator) {
      this.tabCoordinator.dispose()
      this.tabCoordinator = undefined
    }
    if (this.clickRouter) {
      this.clickRouter.clear()
      this.clickRouter = undefined
    }
    if (this.pendingObserver) {
      this.pendingObserver.dispose()
      this.pendingObserver = undefined
    }
  }

  private setupScopeResources(scopeKey: string): void {
    this.teardownScopeResources()

    const origin = this.resolveOrigin()
    const storage = this.resolveStorage()

    this.storageUnsubscribe = subscribeDevicePreferenceStorage(
      origin,
      scopeKey,
      (record) => {
        this.handleStorageSync(scopeKey, record)
      },
      {
        storage: storage ?? null,
        ...(this.options.storageEventTarget !== undefined
          ? { target: this.options.storageEventTarget }
          : {}),
      },
    )

    const coordinatorOptions: TabCoordinatorOptions = {
      origin,
      scopeKey,
      initialPresence: this.buildLocalPresencePatch(),
      storage: storage ?? null,
      now: this.now,
    }
    const coordinator = this.options.createTabCoordinator
      ? this.options.createTabCoordinator(coordinatorOptions)
      : new TabCoordinator(coordinatorOptions)
    this.tabCoordinator = coordinator

    this.tabActionUnsubscribe = coordinator.onActionSignal((signal) => {
      void this.handleTabActionSignal(signal)
    })

    this.clickRouter = new NotificationClickRouter({
      selfTabId: coordinator.tabId,
      origin,
      getScopeKey: () => this.snapshot.scopeKey,
      getClickBehavior: () =>
        resolveEffectiveNotificationPolicy(
          this.snapshot.sharedDefaults,
          this.snapshot.deviceOverrides,
          { configReliable: this.snapshot.configReliable },
        ).clickBehavior,
      getCandidateTabs: async () => {
        if (!this.tabCoordinator || this.tabCoordinator.disposed) return []
        await this.tabCoordinator.refreshPeerPresence(this.presenceProbeMs)
        return this.tabCoordinator.getLiveTabs()
      },
      checkSessionAccess: (sessionId) => this.verifySessionAccess(sessionId),
      openSession: (sessionId) => this.openSessionLocally(sessionId),
      openSessionInTab: (tabId, sessionId) => this.requestPeerOpenSession(tabId, sessionId),
      focusTab: (tabId) => this.focusTargetTab(tabId),
      openNewTab: (url) => this.openSameOriginTab(url),
      onSessionUnavailable: () => {
        this.update({ manualOpenSessionId: null, manualOpenUnavailable: true })
        this.appendDiagnostic({
          time: this.now(),
          kind: this.lastClickedKind,
          outcome: 'unavailable',
          reasonCode: 'session-unavailable',
        })
      },
      onManualOpenAvailable: (sessionId) => {
        this.update({ manualOpenSessionId: sessionId, manualOpenUnavailable: false })
        this.appendDiagnostic({
          time: this.now(),
          kind: this.lastClickedKind,
          outcome: 'clicked',
          reasonCode: 'manual-open',
        })
      },
      now: this.now,
    })

    this.resetPendingObserverBaseline(scopeKey)

    const deviceId = getOrCreateDeviceId(storage ?? null, origin, scopeKey)
    const initialHistory = readNotificationHistory(origin, scopeKey, storage ?? null)
    const pwaDismissed = readPwaRecommendationDismissed(origin, scopeKey, storage ?? null)
    this.update({
      currentDeviceId: deviceId,
      pushSupported: getWebPushSupportStatus() === 'supported',
      notificationHistory: initialHistory,
      soundFeedbackKey: null,
      externalTestStatusKey: null,
      showPwaRecommendation: shouldShowPwaRecommendation({
        pwaDetected: false,
        dismissed: pwaDismissed,
        surface: 'main-page',
      }),
    })
    void this.refreshPushState()
    void this.refreshExternalChannels()
    void this.refreshPwaCoexistence(origin, scopeKey)
  }

  private async refreshPwaCoexistence(origin: string, scopeKey: string): Promise<void> {
    try {
      const detection = await detectPwaCoexistence({ origin })
      if (this.disposed || this.snapshot.scopeKey !== scopeKey) return
      const dismissed = readPwaRecommendationDismissed(
        origin,
        scopeKey,
        this.resolveStorage() ?? null,
      )
      this.update({
        showPwaRecommendation: shouldShowPwaRecommendation({
          pwaDetected: detection.pwaDetected,
          dismissed,
          surface: 'main-page',
        }),
      })
    } catch {
      // Never throw during optional coexistence detection.
    }
  }

  dismissPwaHint(): void {
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey || this.disposed) return
    dismissPwaRecommendation(this.resolveOrigin(), scopeKey, this.resolveStorage() ?? null)
    this.update({ showPwaRecommendation: false })
  }

  async refreshExternalChannels(): Promise<void> {
    if (this.disposed || !this.rpc || !this.snapshot.scopeKey) return
    try {
      const res = await this.rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.EXTERNAL_CHANNELS, {})
      const parsed = res.ok ? parseExternalChannelsReply(res.value) : undefined
      if (parsed && !this.disposed) {
        this.update({ externalChannels: parsed.channels })
      }
    } catch {
      // External channels are optional; ignore errors cleanly.
    }
  }

  async testExternalChannel(channelId: string): Promise<void> {
    if (this.disposed || !this.rpc) return
    this.update({ externalTestStatusKey: null })
    try {
      const res = await this.rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.EXTERNAL_CHANNEL_TEST, {
        channelId,
      })
      const parsed = res.ok ? parseExternalChannelTestReply(res.value, channelId) : undefined
      if (!this.disposed) {
        this.update({
          externalTestStatusKey: parsed?.ok ? 'external.status.sent' : 'external.status.failed',
        })
      }
    } catch {
      if (!this.disposed) {
        this.update({ externalTestStatusKey: 'external.status.failed' })
      }
    }
  }

  async previewSound(): Promise<void> {
    if (this.disposed) return
    this.update({ soundFeedbackKey: null })
    const res = await playNotificationChime()
    if (this.disposed) return
    if (!res.ok) {
      this.update({
        soundFeedbackKey:
          res.reason === 'autoplay-blocked' ? 'sound.autoplayBlocked' : 'sound.unsupported',
      })
    }
  }

  clearHistory(): void {
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey || this.disposed) return
    clearNotificationHistory(this.resolveOrigin(), scopeKey, this.resolveStorage() ?? null)
    this.update({ notificationHistory: [] })
  }

  private sendOnlineAck(eventId: string, outcome: OnlineAckOutcomeWire): void {
    const rpc = this.rpc
    const deviceId = this.snapshot.currentDeviceId
    if (!rpc || !deviceId || this.disposed) return
    void rpc
      .call(RPC_CHANNEL, RPC_ENDPOINTS.ONLINE_ACK, { deviceId, eventId, outcome })
      .catch(() => {
        // Best-effort dedup ack; never interrupt local delivery.
      })
  }

  async refreshPushState(): Promise<void> {
    if (this.disposed || !this.rpc || !this.snapshot.scopeKey) return
    const support = getWebPushSupportStatus() === 'supported'
    let devices: readonly NotificationPushDeviceSummary[] = []
    try {
      const res = await this.rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.PUSH_DEVICES, {})
      const parsed = res.ok ? parsePushDevicesReply(res.value) : undefined
      if (parsed) devices = parsed.devices
    } catch {
      // Ignore transient errors while refreshing device list.
    }
    if (this.disposed) return
    const currentDeviceId = this.snapshot.currentDeviceId
    const serverHasDevice = Boolean(
      currentDeviceId && devices.some((d) => d.deviceId === currentDeviceId),
    )
    let localSubscribed = serverHasDevice
    if (support && serverHasDevice) {
      try {
        const reg = await globalThis.navigator?.serviceWorker?.getRegistration?.('/dsh-notification/')
        if (reg) {
          const sub = await getBrowserPushSubscription(reg as never)
          localSubscribed = Boolean(sub)
        }
      } catch {
        // Keep server state if SW lookup is unavailable.
      }
    }
    if (this.disposed) return
    this.update({
      pushSupported: support,
      pushDevices: devices,
      pushSubscribed: serverHasDevice && localSubscribed,
    })
  }

  async toggleBackgroundPush(nextEnabled: boolean): Promise<void> {
    if (this.disposed || this.snapshot.pushBusy) return
    const rpc = this.rpc
    const scopeKey = this.snapshot.scopeKey
    const deviceId = this.snapshot.currentDeviceId
    if (!rpc || !scopeKey || !deviceId) return

    this.update({ pushBusy: true, pushStatusKey: null })
    try {
      if (!nextEnabled) {
        try {
          const reg = await globalThis.navigator?.serviceWorker?.getRegistration?.('/dsh-notification/')
          if (reg) {
            await unsubscribeBrowserPush(reg as never)
          }
        } catch {
          // Proceed with host unsubscribe even if browser subscription was already cleared.
        }
        const res = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.PUSH_UNSUBSCRIBE, { deviceId })
        if (!res.ok || !parsePushUnsubscribeReply(res.value, deviceId)) {
          this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
          return
        }
        this.update({ pushBusy: false, pushSubscribed: false, pushStatusKey: 'push.status.disabled' })
        await this.refreshPushState()
        return
      }

      if (getWebPushSupportStatus() !== 'supported') {
        this.update({ pushBusy: false, pushSupported: false, pushStatusKey: 'push.status.failed' })
        return
      }

      const workerResult = await ensureOwnedNotificationWorker(this.options.env)
      if (!workerResult.ok) {
        this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
        return
      }

      const vapidRes = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.PUSH_VAPID_KEY, {})
      const vapid = vapidRes.ok ? parsePushVapidReply(vapidRes.value) : undefined
      if (!vapid) {
        this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
        return
      }

      const subRes = await subscribeBrowserPush(workerResult.registration as never, vapid.publicKey)
      if (!subRes.ok) {
        this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
        return
      }

      const effective = resolveEffectiveNotificationPolicy(
        this.snapshot.sharedDefaults,
        this.snapshot.deviceOverrides,
        { configReliable: this.snapshot.configReliable },
      )
      const saveRes = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.PUSH_SUBSCRIBE, {
        deviceId,
        deviceLabel: buildPushDeviceLabel(globalThis.navigator?.userAgent),
        endpoint: subRes.subscription.endpoint,
        keys: subRes.subscription.keys,
        allowContentWhenOffline: !effective.hideContent && this.snapshot.configReliable,
      })
      if (!saveRes.ok || !parsePushSubscribeReply(saveRes.value, deviceId)) {
        this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
        return
      }

      this.update({ pushBusy: false, pushSubscribed: true, pushStatusKey: 'push.status.enabled' })
      await this.refreshPushState()
    } catch {
      if (!this.disposed) {
        this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
      }
    }
  }

  async revokePushDevice(targetDeviceId: string): Promise<void> {
    if (this.disposed || this.snapshot.pushBusy || !this.rpc) return
    if (targetDeviceId === this.snapshot.currentDeviceId) {
      await this.toggleBackgroundPush(false)
      return
    }
    this.update({ pushBusy: true, pushStatusKey: null })
    try {
      await this.rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.PUSH_UNSUBSCRIBE, { deviceId: targetDeviceId })
      this.update({ pushBusy: false })
      await this.refreshPushState()
    } catch {
      if (!this.disposed) {
        this.update({ pushBusy: false, pushStatusKey: 'push.status.failed' })
      }
    }
  }

  async handlePushSubscriptionChange(): Promise<void> {
    if (this.disposed || !this.snapshot.pushSubscribed) return
    await this.toggleBackgroundPush(true)
  }

  private resetPendingObserverBaseline(scopeKey: string | undefined): void {
    if (this.pendingObserver) {
      this.pendingObserver.dispose()
      this.pendingObserver = undefined
    }
    if (!scopeKey) return

    const initialSnapshot = this.uiSession?.pendingInteractions?.getSnapshot()
    this.pendingObserver = new PendingInteractionObserver({
      instanceKey: scopeKey,
      initialSnapshot,
      now: this.now,
    })
  }

  private handleStorageSync(scopeKey: string, record: ReadDevicePreferenceV2Result): void {
    if (this.disposed || this.snapshot.scopeKey !== scopeKey) return
    const permission = getNotificationPermissionState(this.options.env)
    if (!record.enabled) {
      this.cancelInFlightTest()
    }
    this.update({
      enabled: record.enabled,
      deviceOverrides: record.overrides,
      permission,
    })
    if (canSendDeviceNotification(record.enabled, permission)) {
      this.opportunisticEnsureWorker()
    }
  }

  private opportunisticEnsureWorker(): void {
    try {
      void ensureOwnedNotificationWorker(this.options.env).catch(() => {
        // Best-effort registration; failures never break online notifications.
      })
    } catch {
      // Ignore sync errors in non-SW runtimes.
    }
  }

  setRpc(rpc: RpcCaller | undefined): void {
    this.rpc = rpc
    this.cancelInFlightTest()
    if (!rpc) {
      this.scopeAbort?.abort()
      this.scopeAbort = undefined
      this.teardownScopeResources()
      this.update({
        scopeKey: undefined,
        enabled: false,
        deviceOverrides: {},
        connectionReady: false,
        errorKey: 'scope.unavailable',
        manualOpenSessionId: null,
        manualOpenUnavailable: false,
      })
      return
    }
    this.update({ connectionReady: true })
    void this.refreshScope()
  }

  setConnectionReady(ready: boolean): void {
    if (this.disposed) return
    if (!ready) {
      this.cancelInFlightTest()
      this.stopPollLoop()
    }
    if (this.snapshot.connectionReady !== ready) {
      this.update({ connectionReady: ready })
    }
  }

  handleConnectionReset(): void {
    if (this.disposed) return
    this.cancelInFlightTest()
    this.stopPollLoop()
    this.resetPendingObserverBaseline(this.snapshot.scopeKey)
    void this.refreshScope()
  }

  setConfigForm(form: ConfigFormLike | undefined): void {
    this.configForm = form
    this.syncConfigForm()
  }

  syncConfigForm(): void {
    if (this.disposed) return
    if (!this.configForm) {
      this.update({
        sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        configReliable: true,
      })
      return
    }

    let formSnap: ConfigFormSnapshotLike | undefined
    try {
      formSnap = this.configForm.getSnapshot()
    } catch {
      this.update({
        sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        configReliable: false,
      })
      return
    }

    if (formSnap?.status === 'unavailable') {
      this.update({
        sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        configReliable: true,
      })
      return
    }

    if (formSnap?.status === 'loading' && formSnap.value === undefined) {
      this.update({
        sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        configReliable: false,
      })
      return
    }

    const normalized = normalizeSharedDefaults(formSnap?.value)
    this.update({
      sharedDefaults: normalized.value,
      configReliable: normalized.reliable,
    })
  }

  setRemoteAccess(remoteAccess: RemoteAccessServiceLike | undefined): void {
    this.remoteAccess = remoteAccess
  }

  setCanEditSharedDefaults(allowed: boolean): void {
    if (this.disposed) return
    const next = allowed === true
    if (this.snapshot.canEditSharedDefaults !== next) {
      this.update({ canEditSharedDefaults: next })
    }
  }

  setActivePanelId(panelId: string | null | undefined): void {
    if (this.disposed) return
    const normalized = typeof panelId === 'string' && panelId.length > 0 ? panelId : null
    if (this.activePanelId !== normalized) {
      this.activePanelId = normalized
      this.pushLocalPresence()
    }
  }

  setSettingsModalOpen(open: boolean): void {
    if (this.disposed) return
    const next = Boolean(open)
    if (this.settingsModalOpen !== next) {
      this.settingsModalOpen = next
      this.pushLocalPresence()
    }
  }

  setSessionsService(sessions: SessionsServiceLike | undefined): void {
    this.sessionsService = sessions
    this.syncSessionsSnapshot()
  }

  syncSessionsSnapshot(): void {
    if (this.disposed) return
    let nextActive: string | undefined
    try {
      nextActive = extractActiveSessionId(this.sessionsService?.list?.getSnapshot())
    } catch {
      nextActive = undefined
    }
    if (this.activeSessionId !== nextActive) {
      this.activeSessionId = nextActive
      this.pushLocalPresence()
    }
  }

  setWorkspacesService(workspaces: WorkspacesServiceLike | undefined): void {
    this.workspacesService = workspaces
  }

  setUiWorkspace(uiWorkspace: UiWorkspaceServiceLike | undefined): void {
    this.uiWorkspace = uiWorkspace
    if (uiWorkspace && this.snapshot.scopeKey) {
      void this.maybeRunPendingSessionOpen()
    }
  }

  setUiSession(uiSession: UiSessionServiceLike | undefined): void {
    this.uiSession = uiSession
    if (!uiSession) {
      this.pendingObserver?.dispose()
      this.pendingObserver = undefined
      return
    }
    if (this.snapshot.scopeKey) {
      this.resetPendingObserverBaseline(this.snapshot.scopeKey)
    }
  }

  handlePendingInteractionsUpdate(): void {
    if (this.disposed) return
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey || !this.uiSession?.pendingInteractions) return

    let currentMap: ReadonlyMap<string, PendingInteractionLike> | undefined
    try {
      currentMap = this.uiSession.pendingInteractions.getSnapshot()
    } catch {
      return
    }
    if (!currentMap) return

    if (!this.pendingObserver) {
      this.pendingObserver = new PendingInteractionObserver({
        instanceKey: scopeKey,
        initialSnapshot: currentMap,
        now: this.now,
      })
      return
    }

    // Always advance observer state so switching to fallback never replays seen requests.
    const events = this.pendingObserver.observe(currentMap)
    if (events.length === 0) return

    // Secondary fallback ONLY when host poll is confirmed unavailable.
    if (this.hostPollMode !== 'unavailable') return

    for (const event of events) {
      void this.handleIncomingOnlineEvent(event, {
        source: 'pending-fallback',
        scopeKey,
      })
    }
  }

  syncBrowserVisibility(options?: { readonly focused?: boolean }): void {
    if (this.disposed) return
    this.refreshPermission()
    this.pushLocalPresence(options?.focused)
  }

  refreshPermission(): void {
    if (this.disposed) return
    const permission = getNotificationPermissionState(this.options.env)
    if (permission !== this.snapshot.permission) {
      this.update({ permission })
      if (permission !== 'granted') {
        this.cancelInFlightTest()
      } else if (this.snapshot.enabled) {
        this.opportunisticEnsureWorker()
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

  stopPollLoop(): void {
    this.pollGeneration += 1
    if (this.pollAbort) {
      this.pollAbort.abort()
      this.pollAbort = undefined
    }
    this.hostPollMode = 'idle'
  }

  async refreshScope(): Promise<void> {
    if (this.disposed) return
    this.cancelInFlightTest()
    this.stopPollLoop()
    this.scopeAbort?.abort()
    const controller = new AbortController()
    this.scopeAbort = controller

    const rpc = this.rpc
    if (!rpc) {
      this.teardownScopeResources()
      this.update({
        scopeKey: undefined,
        enabled: false,
        deviceOverrides: {},
        errorKey: 'scope.unavailable',
        manualOpenSessionId: null,
        manualOpenUnavailable: false,
      })
      return
    }

    const nextScope = await requestScopeKey(rpc, controller.signal)
    if (this.disposed || controller.signal.aborted) return

    if (!nextScope) {
      this.teardownScopeResources()
      this.update({
        scopeKey: undefined,
        enabled: false,
        deviceOverrides: {},
        errorKey: 'scope.unavailable',
        manualOpenSessionId: null,
        manualOpenUnavailable: false,
      })
      return
    }

    const scopeChanged = this.snapshot.scopeKey !== nextScope
    const pref = readDevicePreferenceRecord(this.resolveStorage(), this.resolveOrigin(), nextScope)

    if (scopeChanged || !this.tabCoordinator || this.tabCoordinator.disposed) {
      this.setupScopeResources(nextScope)
    } else {
      this.resetPendingObserverBaseline(nextScope)
    }

    const permission = getNotificationPermissionState(this.options.env)
    this.update({
      scopeKey: nextScope,
      enabled: pref.enabled,
      deviceOverrides: pref.overrides,
      permission,
      errorKey: null,
      multiTabDedupSupported: this.tabCoordinator?.mutexSupported ?? detectInitialMutexSupport(),
      ...(scopeChanged ? { manualOpenSessionId: null, manualOpenUnavailable: false } : {}),
    })

    if (canSendDeviceNotification(pref.enabled, permission)) {
      this.opportunisticEnsureWorker()
    } else if (pref.enabled && permission === 'default') {
      if (scopeChanged) {
        this.permissionCoordinator.resetForNewScope()
      }
      void this.permissionCoordinator.tryRequest('entry').then((nextPerm) => {
        if (!this.disposed && this.snapshot.enabled && nextPerm === 'default') {
          this.permissionCoordinator.attachGestureFallback(globalThis.window)
        }
      })
    }

    this.startPollLoop(nextScope)
    void this.maybeRunPendingSessionOpen()
  }

  private startPollLoop(scopeKey: string): void {
    this.stopPollLoop()
    const rpc = this.rpc
    if (this.disposed || !rpc || !scopeKey) return

    const generation = ++this.pollGeneration
    const abort = new AbortController()
    this.pollAbort = abort
    this.hostPollMode = 'starting'

    void this.runPollLoop(rpc, scopeKey, generation, abort.signal)
  }

  private async runPollLoop(
    rpc: RpcCaller,
    scopeKey: string,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    let cursor: number | undefined
    let backoffMs = this.pollBackoffInitialMs

    const isStillCurrent = (): boolean =>
      !this.disposed &&
      !signal.aborted &&
      this.pollGeneration === generation &&
      this.rpc === rpc &&
      this.snapshot.scopeKey === scopeKey

    while (isStillCurrent()) {
      const payload =
        cursor === undefined ? {} : { afterCursor: cursor, waitMs: this.pollWaitMs }

      let res
      try {
        res = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.POLL, payload, signal)
      } catch {
        if (!isStillCurrent()) return
        const waited = await abortableDelay(backoffMs, signal)
        if (!waited) return
        backoffMs = Math.min(this.pollBackoffMaxMs, Math.max(backoffMs * 2, this.pollBackoffInitialMs))
        continue
      }

      if (!isStillCurrent()) return

      if (!res.ok) {
        if (res.error?.code === 'dsh-notification/not-found') {
          this.hostPollMode = 'unavailable'
          return
        }
        const waited = await abortableDelay(backoffMs, signal)
        if (!waited) return
        backoffMs = Math.min(this.pollBackoffMaxMs, Math.max(backoffMs * 2, this.pollBackoffInitialMs))
        continue
      }

      const reply = parsePollReply(res.value)
      if (!reply) {
        const waited = await abortableDelay(backoffMs, signal)
        if (!waited) return
        backoffMs = Math.min(this.pollBackoffMaxMs, Math.max(backoffMs * 2, this.pollBackoffInitialMs))
        continue
      }

      backoffMs = this.pollBackoffInitialMs
      this.hostPollMode = 'active'

      if (cursor === undefined) {
        // Baseline call only establishes the cursor; never replay historical events.
        cursor = reply.cursor
        continue
      }

      if (reply.cursor > cursor) {
        cursor = reply.cursor
      }

      for (const event of reply.events) {
        if (!isStillCurrent()) return
        await this.handleIncomingOnlineEvent(event, {
          source: 'poll',
          scopeKey,
          signal,
        })
      }
    }
  }

  private getLastSessionNotifiedAt(sessionId: string): number | undefined {
    const local = this.lastNotifiedAtBySession.get(sessionId)
    const shared = this.tabCoordinator?.getLastSessionNotifiedAt(sessionId)
    if (local === undefined) return shared
    if (shared === undefined) return local
    return Math.max(local, shared)
  }

  private recordSessionNotifiedAt(sessionId: string, timestamp: number): void {
    this.lastNotifiedAtBySession.set(sessionId, timestamp)
    this.tabCoordinator?.recordSessionNotifiedAt(sessionId, timestamp)
  }

  private async handleIncomingOnlineEvent(
    event: MinimalOnlineEvent,
    context: {
      readonly source: 'poll' | 'pending-fallback'
      readonly scopeKey: string
      readonly signal?: AbortSignal
    },
  ): Promise<void> {
    const { source, scopeKey, signal } = context
    if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) return

    this.pushLocalPresence()
    const coordinator = this.tabCoordinator
    if (!coordinator || coordinator.disposed) return

    await coordinator.refreshPeerPresence(this.presenceProbeMs)
    if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) return

    const eventActive = this.isEventStillActive(event, source)
    const hasSessionAccess =
      source === 'poll' ? true : await this.verifySessionAccess(event.sessionId)
    if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) return

    const foregroundState = coordinator.getAggregatedForegroundState(event.sessionId)
    let initialPermission = getNotificationPermissionState(this.options.env)
    if (initialPermission === 'default' && this.snapshot.enabled && this.snapshot.scopeKey === scopeKey) {
      initialPermission = await this.permissionCoordinator.tryRequest('pre-notify')
      if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) return
    }
    const evalNowMs = this.now()
    const lastSessionNotifiedAtMs = this.getLastSessionNotifiedAt(event.sessionId)
    const decision = evaluateNotificationPolicy({
      event,
      deviceEnabled: this.snapshot.enabled,
      permission: initialPermission,
      scopeReady: this.snapshot.scopeKey === scopeKey,
      hasSessionAccess,
      eventActive,
      foregroundState,
      sharedDefaults: this.snapshot.sharedDefaults,
      deviceOverrides: this.snapshot.deviceOverrides,
      configReliable: this.snapshot.configReliable,
      nowMs: evalNowMs,
      ...(lastSessionNotifiedAtMs === undefined ? {} : { lastSessionNotifiedAtMs }),
    })

    if (!decision.deliver) {
      this.sendOnlineAck(
        event.eventId,
        decision.outcome === 'expired' ? 'expired' : 'suppressed',
      )
      this.appendDiagnostic({
        time: this.now(),
        kind: event.kind,
        outcome: decision.outcome,
        reasonCode: decision.reasonCode,
      })
      return
    }

    const evaluateFresh = () => {
      const freshPerm = getNotificationPermissionState(this.options.env)
      const freshForeground = coordinator.disposed
        ? 'unknown'
        : coordinator.getAggregatedForegroundState(event.sessionId)
      const freshLastNotified = this.getLastSessionNotifiedAt(event.sessionId)
      return evaluateNotificationPolicy({
        event,
        deviceEnabled: this.snapshot.enabled,
        permission: freshPerm,
        scopeReady: !this.disposed && this.snapshot.scopeKey === scopeKey,
        hasSessionAccess,
        eventActive: this.isEventStillActive(event, source),
        foregroundState: freshForeground,
        sharedDefaults: this.snapshot.sharedDefaults,
        deviceOverrides: this.snapshot.deviceOverrides,
        configReliable: this.snapshot.configReliable,
        nowMs: this.now(),
        ...(freshLastNotified === undefined ? {} : { lastSessionNotifiedAtMs: freshLastNotified }),
      })
    }

    const exclusiveResult = await coordinator.runExclusiveEventDelivery({
      eventId: event.eventId,
      isStillAllowed: () => {
        if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) return false
        return evaluateFresh().deliver === true
      },
      deliver: async () => {
        if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) {
          return 'skipped'
        }

        const freshDecision = evaluateFresh()
        if (!freshDecision.deliver) {
          this.sendOnlineAck(
            event.eventId,
            freshDecision.outcome === 'expired' ? 'expired' : 'suppressed',
          )
          this.appendDiagnostic({
            time: this.now(),
            kind: event.kind,
            outcome: freshDecision.outcome,
            reasonCode: freshDecision.reasonCode,
          })
          return 'skipped'
        }

        let fullEvent: OnlineEvent = event
        if (source === 'poll') {
          const rpc = this.rpc
          if (!rpc) return 'skipped'

          const detailReq: NotificationEventDetailRequest = {
            eventId: event.eventId,
            includeTitle: freshDecision.allowedFields.includeTitle,
            includeWorkspace: freshDecision.allowedFields.includeWorkspace,
            includePreview: freshDecision.allowedFields.includePreview,
            ...(freshDecision.allowedFields.includePreview
              ? { maxPreviewLength: freshDecision.allowedFields.maxPreviewLength }
              : {}),
          }

          let detailRes
          try {
            detailRes = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.EVENT_DETAIL, detailReq, signal)
          } catch {
            return 'skipped'
          }

          if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) {
            return 'skipped'
          }

          const detail = detailRes.ok
            ? parseEventDetailReply(detailRes.value, event.eventId)
            : undefined
          if (!detail || !detail.active) {
            this.sendOnlineAck(event.eventId, 'expired')
            this.appendDiagnostic({
              time: this.now(),
              kind: event.kind,
              outcome: 'expired',
              reasonCode: 'event-expired',
            })
            return 'skipped'
          }

          fullEvent = {
            ...event,
            ...(freshDecision.allowedFields.includeTitle && detail.title !== undefined
              ? { title: detail.title }
              : {}),
            ...(freshDecision.allowedFields.includeWorkspace && detail.workspaceName !== undefined
              ? { workspaceName: detail.workspaceName }
              : {}),
            ...(freshDecision.allowedFields.includePreview && detail.preview !== undefined
              ? { preview: detail.preview }
              : {}),
          }
        } else {
          if (!this.isEventStillActive(event, source)) {
            this.appendDiagnostic({
              time: this.now(),
              kind: event.kind,
              outcome: 'expired',
              reasonCode: 'event-expired',
            })
            return 'skipped'
          }
          const meta = extractSafeFallbackMetadata(
            event.sessionId,
            this.sessionsService,
            this.workspacesService,
          )
          fullEvent = {
            ...event,
            ...(freshDecision.allowedFields.includeTitle && meta.title !== undefined
              ? { title: meta.title }
              : {}),
            ...(freshDecision.allowedFields.includeWorkspace && meta.workspaceName !== undefined
              ? { workspaceName: meta.workspaceName }
              : {}),
          }
        }

        const effectiveForFormat = resolveEffectiveNotificationPolicy(
          this.snapshot.sharedDefaults,
          this.snapshot.deviceOverrides,
          { configReliable: this.snapshot.configReliable, sessionId: event.sessionId, nowMs: this.now() },
        )
        const formatted = buildNotificationContent(fullEvent, {
          hideContent: freshDecision.allowedFields.hideContent,
          showWorkspaceName: freshDecision.allowedFields.includeWorkspace,
          showPreview: freshDecision.allowedFields.includePreview,
          previewLength: freshDecision.allowedFields.maxPreviewLength,
          locale: this.resolveActiveLocale(),
          ...(effectiveForFormat.titleTemplate === undefined
            ? {}
            : { titleTemplate: effectiveForFormat.titleTemplate }),
          ...(effectiveForFormat.bodyTemplate === undefined
            ? {}
            : { bodyTemplate: effectiveForFormat.bodyTemplate }),
        })

        const clickPayload: BrowserNotificationClickPayload = {
          plugin: 'dsh-notification',
          kind: event.kind,
          clickId: createRequestId(),
          eventId: event.eventId,
          sessionId: event.sessionId,
          scopeKey,
          clickBehavior: effectiveForFormat.clickBehavior,
        }

        const shown = await displaySystemNotification(
          {
            title: formatted.title,
            body: formatted.body,
            tag: formatted.tag,
            data: clickPayload,
            preferServiceWorkerIfReady: true,
            isStillAllowed: () => {
              if (this.disposed || signal?.aborted || this.snapshot.scopeKey !== scopeKey) {
                return false
              }
              return evaluateFresh().deliver === true
            },
            onClick: (payload) => {
              if (payload) {
                this.focusWindowSynchronouslyIfSelfTarget(payload)
                void this.handleNotificationClick(payload)
              }
            },
          },
          this.options.env,
        )

        if (shown.ok) {
          const shownTime = this.now()
          this.recordSessionNotifiedAt(event.sessionId, shownTime)
          this.sendOnlineAck(event.eventId, 'system-requested')
          if (effectiveForFormat.soundEnabled) {
            void playNotificationChime()
          }
          const updatedHistory = appendNotificationHistory(
            this.resolveOrigin(),
            scopeKey,
            {
              id: event.eventId,
              time: shownTime,
              kind: event.kind,
              sessionId: event.sessionId,
              ...(fullEvent.title === undefined ? {} : { sessionTitle: fullEvent.title }),
              ...(fullEvent.workspaceName === undefined
                ? {}
                : { workspaceName: fullEvent.workspaceName }),
              outcome: 'system-requested',
              hideContent: freshDecision.allowedFields.hideContent,
            },
            this.resolveStorage() ?? null,
          )
          this.update({ notificationHistory: updatedHistory })
          this.appendDiagnostic({
            time: shownTime,
            kind: event.kind,
            outcome: 'system-requested',
            reasonCode: 'system-requested',
          })
          return 'delivered'
        }

        if (shown.reason === 'not-allowed') {
          const latestDecision = evaluateFresh()
          if (!latestDecision.deliver) {
            this.sendOnlineAck(
              event.eventId,
              latestDecision.outcome === 'expired' ? 'expired' : 'suppressed',
            )
          }
          this.appendDiagnostic({
            time: this.now(),
            kind: event.kind,
            outcome: latestDecision.deliver ? 'failed' : latestDecision.outcome,
            reasonCode: latestDecision.deliver ? 'display-failed' : latestDecision.reasonCode,
          })
          return 'skipped'
        }

        if (shown.reason === 'permission-not-granted' || shown.reason === 'unsupported') {
          this.refreshPermission()
          this.sendOnlineAck(event.eventId, 'suppressed')
          this.appendDiagnostic({
            time: this.now(),
            kind: event.kind,
            outcome: 'unavailable',
            reasonCode:
              shown.reason === 'unsupported'
                ? 'permission-unsupported'
                : 'permission-not-granted',
          })
          return 'skipped'
        }

        this.appendDiagnostic({
          time: this.now(),
          kind: event.kind,
          outcome: 'failed',
          reasonCode: 'display-failed',
        })
        return 'skipped'
      },
    })

    if (exclusiveResult.degradedMutex && this.snapshot.multiTabDedupSupported) {
      this.update({ multiTabDedupSupported: false })
    }

    if (exclusiveResult.status === 'duplicate') {
      this.appendDiagnostic({
        time: this.now(),
        kind: event.kind,
        outcome: 'duplicate',
        reasonCode: 'duplicate',
      })
    } else if (exclusiveResult.status === 'skipped' && exclusiveResult.reason === 'not-leader') {
      this.appendDiagnostic({
        time: this.now(),
        kind: event.kind,
        outcome: 'duplicate',
        reasonCode: 'mutex-degraded',
      })
    }
  }

  private isEventStillActive(
    event: MinimalOnlineEvent,
    source: 'poll' | 'pending-fallback',
  ): boolean {
    if (source === 'poll') return true
    if (event.kind === 'question' || event.kind === 'approval' || event.kind === 'plan-review') {
      return this.pendingObserver?.isStillPending(event.sessionId, event.requestKey) ?? false
    }
    return false
  }

  async verifySessionAccess(sessionId: string): Promise<boolean> {
    if (this.disposed) return false
    const rpc = this.rpc
    const scopeKey = this.snapshot.scopeKey
    if (!rpc || !scopeKey) return false

    if (typeof this.remoteAccess?.source === 'function') {
      try {
        const localSource = this.remoteAccess.source('session', sessionId, 'session/state')
        if (localSource && localSource.getSnapshot() === false) {
          return false
        }
      } catch {
        // Fall through to host-authoritative RPC check.
      }
    }

    try {
      const res = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.SESSION_ACCESS, { sessionId })
      if (this.disposed || this.snapshot.scopeKey !== scopeKey) return false
      if (!res.ok) return false
      return parseSessionAccessReply(res.value, sessionId)?.allowed === true
    } catch {
      return false
    }
  }

  private async openSessionLocally(sessionId: string): Promise<boolean> {
    if (!this.uiWorkspace || typeof this.uiWorkspace.openSession !== 'function') {
      return false
    }
    try {
      const res = await this.uiWorkspace.openSession(sessionId)
      return res !== false
    } catch {
      return false
    }
  }

  private focusWindowSynchronouslyIfSelfTarget(payload: BrowserNotificationClickPayload): void {
    // Respect injected async focusWindow mocks used in tests that verify strict RPC ordering.
    if (typeof this.options.focusWindow === 'function') return
    if (this.disposed) return

    const coordinator = this.tabCoordinator
    let shouldFocusSelf = true
    if (coordinator && !coordinator.disposed && payload.isTest !== true && payload.sessionId) {
      const liveTabs = coordinator.getLiveTabs()
      if (liveTabs.length > 1) {
        const behavior = resolveEffectiveNotificationPolicy(
          this.snapshot.sharedDefaults,
          this.snapshot.deviceOverrides,
          { configReliable: this.snapshot.configReliable },
        ).clickBehavior
        const selection = selectClickTarget({
          behavior,
          tabs: liveTabs,
          targetSessionId: payload.sessionId,
        })
        shouldFocusSelf =
          selection.strategy !== 'open-new-tab' && selection.tab.tabId === coordinator.tabId
      }
    }

    if (!shouldFocusSelf) return

    const focusFn = this.options.env?.window?.focus ?? globalThis.window?.focus
    if (typeof focusFn !== 'function') return
    try {
      const targetWin = this.options.env?.window ?? globalThis.window
      focusFn.call(targetWin)
    } catch {
      // Ignore browser focus refusal; async click router will surface manual fallback if needed.
    }
  }

  private async tryFocusSelfWindow(): Promise<boolean> {
    if (typeof this.options.focusWindow === 'function') {
      try {
        return (await this.options.focusWindow()) === true
      } catch {
        return false
      }
    }

    const win = globalThis.window
    const doc = globalThis.document
    if (!win || typeof win.focus !== 'function') return false
    try {
      win.focus()
      if (!doc) return true
      const isFocusedNow = () =>
        typeof doc.hasFocus === 'function'
          ? doc.visibilityState === 'visible' && doc.hasFocus()
          : doc.visibilityState === 'visible'

      if (isFocusedNow()) return true

      // OS window activation on Windows/macOS completes asynchronously after `window.focus()`.
      // Wait briefly for the focus event before declaring focus refused.
      if (typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function') {
        await new Promise<void>((resolve) => {
          let settled = false
          const done = () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            win.removeEventListener('focus', onFocus)
            resolve()
          }
          const onFocus = () => done()
          const timer = setTimeout(done, 60)
          win.addEventListener('focus', onFocus, { once: true })
        })
      }

      return isFocusedNow()
    } catch {
      return false
    }
  }

  private async focusTargetTab(tabId: string): Promise<boolean> {
    const coordinator = this.tabCoordinator
    if (!coordinator || coordinator.disposed) return false
    if (tabId === coordinator.tabId) {
      return this.tryFocusSelfWindow()
    }

    return this.sendTabActionWithAck({
      type: 'focus-tab',
      actionId: createRequestId(),
      targetTabId: tabId,
    })
  }

  private async requestPeerOpenSession(tabId: string, sessionId: string): Promise<boolean> {
    const coordinator = this.tabCoordinator
    if (!coordinator || coordinator.disposed) return false
    return this.sendTabActionWithAck({
      type: 'open-session-in-tab',
      actionId: createRequestId(),
      targetTabId: tabId,
      sessionId,
    })
  }

  private sendTabActionWithAck(input: TabActionSignalInput): Promise<boolean> {
    const coordinator = this.tabCoordinator
    if (!coordinator || coordinator.disposed || coordinator.capability.broadcast !== 'broadcast-channel') {
      return Promise.resolve(false)
    }

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingActionAcks.delete(input.actionId)
        resolve(false)
      }, this.tabActionAckMs)

      this.pendingActionAcks.set(input.actionId, { resolve, timer })

      const sent = coordinator.sendActionSignal(input)
      if (!sent) {
        clearTimeout(timer)
        this.pendingActionAcks.delete(input.actionId)
        resolve(false)
      }
    })
  }

  private openSameOriginTab(url: string): boolean | Promise<boolean> {
    if (typeof this.options.openNewTab === 'function') {
      return this.options.openNewTab(url)
    }
    const win = globalThis.window
    if (!win || typeof win.open !== 'function') return false
    try {
      const opened = win.open(url, '_blank', 'noopener,noreferrer')
      return opened !== null && opened !== undefined
    } catch {
      return false
    }
  }

  private async handleTabActionSignal(signal: TabActionSignal): Promise<void> {
    if (this.disposed) return
    const coordinator = this.tabCoordinator
    if (!coordinator || coordinator.disposed) return

    if (signal.type === 'action-ack') {
      if (signal.targetTabId !== undefined && signal.targetTabId !== coordinator.tabId) return
      const pending = this.pendingActionAcks.get(signal.actionId)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pendingActionAcks.delete(signal.actionId)
      pending.resolve(signal.accepted)
      return
    }

    if (signal.type === 'focus-tab') {
      if (signal.targetTabId !== coordinator.tabId) return
      const focused = await this.tryFocusSelfWindow()
      coordinator.sendActionSignal({
        type: 'action-ack',
        actionId: signal.actionId,
        targetTabId: signal.fromTabId,
        accepted: focused,
        reason: focused ? 'focused' : 'focus-denied',
      })
      return
    }

    if (signal.type === 'open-session-in-tab') {
      if (signal.targetTabId !== coordinator.tabId) return
      const allowed = await this.verifySessionAccess(signal.sessionId)
      const opened = allowed ? await this.openSessionLocally(signal.sessionId) : false
      coordinator.sendActionSignal({
        type: 'action-ack',
        actionId: signal.actionId,
        targetTabId: signal.fromTabId,
        accepted: opened,
        reason: opened ? 'opened' : allowed ? 'navigation-unavailable' : 'session-unavailable',
      })
    }
  }

  async handleNotificationClick(rawPayload: RouterClickPayload): Promise<void> {
    if (this.disposed || !this.clickRouter) return
    this.lastClickedKind = extractClickPayloadKind(rawPayload)
    const result = await this.clickRouter.handleClick(rawPayload)
    if (this.disposed) return
    if (result.ok) {
      const focusGranted = 'focusGranted' in result ? result.focusGranted : true
      if (focusGranted) {
        this.appendDiagnostic({
          time: this.now(),
          kind: this.lastClickedKind,
          outcome: 'clicked',
          reasonCode: 'clicked',
        })
      }
    }
  }

  private replaceBrowserUrl(cleanUrl: string): void {
    if (typeof this.options.replaceState === 'function') {
      this.options.replaceState(cleanUrl)
      return
    }
    try {
      globalThis.window?.history?.replaceState?.(null, '', cleanUrl)
    } catch {
      // Ignore history.replaceState failures in restricted contexts.
    }
  }

  private async maybeRunPendingSessionOpen(): Promise<void> {
    if (this.disposed || this.pendingUrlInFlight) return
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey) return

    const href = this.options.getHref ? this.options.getHref() : getBrowserHref()
    if (!href || this.pendingUrlHandledHref === href) return

    const origin = this.resolveOrigin()
    if (!parsePendingSessionFromUrl(href, origin)) return
    if (!this.uiWorkspace) return

    this.pendingUrlInFlight = true
    try {
      const result = await handlePostReadyPendingSessionOpen({
        href,
        expectedOrigin: origin,
        isIdentityConfirmed: () => !this.disposed && this.snapshot.scopeKey === scopeKey,
        checkSessionAccess: (sessionId) => this.verifySessionAccess(sessionId),
        openSession: (sessionId) => this.openSessionLocally(sessionId),
        replaceState: (cleanUrl) => this.replaceBrowserUrl(cleanUrl),
        onSessionUnavailable: () => {
          this.update({ manualOpenSessionId: null, manualOpenUnavailable: true })
          this.appendDiagnostic({
            time: this.now(),
            kind: 'completed',
            outcome: 'unavailable',
            reasonCode: 'session-unavailable',
          })
        },
      })

      if (result.status !== 'identity-unconfirmed') {
        this.pendingUrlHandledHref = href
      }
      if (result.status === 'opened') {
        this.appendDiagnostic({
          time: this.now(),
          kind: 'completed',
          outcome: 'clicked',
          reasonCode: 'clicked',
        })
      }
    } finally {
      this.pendingUrlInFlight = false
    }
  }

  readonly toggle = (nextEnabled: boolean): void => {
    if (this.disposed || this.snapshot.busy) return
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey) {
      this.update({ errorKey: 'scope.unavailable' })
      return
    }

    const storage = this.resolveStorage()
    const origin = this.resolveOrigin()

    if (!nextEnabled) {
      this.cancelInFlightTest()
      const hasOverrides = Object.keys(this.snapshot.deviceOverrides).length > 0
      const saved = hasOverrides
        ? writeDevicePreferenceRecord(storage, origin, scopeKey, {
            version: 2,
            enabled: false,
            overrides: this.snapshot.deviceOverrides,
          })
        : writeDevicePreference(storage, origin, scopeKey, false)
      if (!saved.ok) {
        this.update({ errorKey: 'save.failed', statusKey: null })
        return
      }
      this.update({
        enabled: false,
        permission: getNotificationPermissionState(this.options.env),
        errorKey: null,
        statusKey: null,
      })
      return
    }

    // Must call requestPermission directly inside the user click gesture before any network wait.
    this.update({ busy: true, errorKey: null, statusKey: null })
    void requestDeviceNotificationEnable({
      storage,
      origin,
      scopeKey,
      env: this.options.env,
    }).then((result) => {
      if (this.disposed) return
      if (this.snapshot.scopeKey !== scopeKey) {
        this.update({ busy: false })
        return
      }
      if (result.ok) {
        const latestPref = readDevicePreferenceRecord(storage, origin, scopeKey)
        this.update({
          busy: false,
          enabled: latestPref.enabled,
          deviceOverrides: latestPref.overrides,
          permission: result.permission,
          errorKey: null,
        })
        this.opportunisticEnsureWorker()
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

  readonly updateDeviceOverride = (patch: DevicePreferenceOverrides): boolean => {
    if (this.disposed) return false
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey) {
      this.update({ errorKey: 'scope.unavailable', statusKey: null })
      return false
    }

    const nextOverrides = mergeDeviceOverrides(this.snapshot.deviceOverrides, patch)
    const saved = writeDevicePreferenceRecord(
      this.resolveStorage(),
      this.resolveOrigin(),
      scopeKey,
      {
        version: 2,
        enabled: this.snapshot.enabled,
        overrides: nextOverrides,
      },
    )

    if (!saved.ok) {
      this.update({ errorKey: 'save.failed', statusKey: null })
      return false
    }

    this.update({
      deviceOverrides: nextOverrides,
      errorKey: null,
    })
    return true
  }

  readonly restoreDeviceDefault = (
    field: keyof DevicePreferenceOverrides,
    eventKind?: NotificationEventKind,
  ): boolean => {
    if (this.disposed) return false
    const scopeKey = this.snapshot.scopeKey
    if (!scopeKey) {
      this.update({ errorKey: 'scope.unavailable', statusKey: null })
      return false
    }

    const nextOverrides = removeDeviceOverride(this.snapshot.deviceOverrides, field, eventKind)
    const saved = writeDevicePreferenceRecord(
      this.resolveStorage(),
      this.resolveOrigin(),
      scopeKey,
      {
        version: 2,
        enabled: this.snapshot.enabled,
        overrides: nextOverrides,
      },
    )

    if (!saved.ok) {
      this.update({ errorKey: 'save.failed', statusKey: null })
      return false
    }

    this.update({
      deviceOverrides: nextOverrides,
      errorKey: null,
    })
    return true
  }

  readonly updateSharedDefault = async (
    patch: Partial<SharedNotificationDefaults>,
  ): Promise<boolean> => {
    if (this.disposed) return false
    if (this.snapshot.canEditSharedDefaults !== true) return false
    const form = this.configForm
    if (!form) return false

    let formSnap: ConfigFormSnapshotLike
    try {
      formSnap = form.getSnapshot()
    } catch {
      return false
    }
    if (formSnap.status !== 'ready' || formSnap.writable === false) return false

    const current = this.snapshot.sharedDefaults
    const entries: Array<[string, unknown]> = []

    if (patch.when !== undefined && patch.when !== current.when) {
      entries.push(['when', patch.when])
    }
    if (
      patch.showWorkspaceName !== undefined &&
      patch.showWorkspaceName !== current.showWorkspaceName
    ) {
      entries.push(['showWorkspaceName', patch.showWorkspaceName])
    }
    if (patch.showPreview !== undefined && patch.showPreview !== current.showPreview) {
      entries.push(['showPreview', patch.showPreview])
    }
    if (patch.previewLength !== undefined) {
      const clamped = clampPreviewLength(patch.previewLength)
      if (clamped !== current.previewLength) {
        entries.push(['previewLength', clamped])
      }
    }
    if (patch.hideContent !== undefined && patch.hideContent !== current.hideContent) {
      entries.push(['hideContent', patch.hideContent])
    }
    if (patch.clickBehavior !== undefined && patch.clickBehavior !== current.clickBehavior) {
      entries.push(['clickBehavior', patch.clickBehavior])
    }
    if (patch.events !== undefined && !areEventRulesEqual(patch.events, current.events)) {
      entries.push(['events', patch.events])
    }

    if (entries.length === 0) return true

    for (const [key, value] of entries) {
      try {
        const ok = await form.set(key, value)
        if (this.disposed) return false
        if (ok === false) {
          this.update({ errorKey: 'save.failed', statusKey: null })
          this.syncConfigForm()
          return false
        }
      } catch {
        if (!this.disposed) {
          this.update({ errorKey: 'save.failed', statusKey: null })
          this.syncConfigForm()
        }
        return false
      }
    }

    this.syncConfigForm()
    return true
  }

  readonly manualOpenSession = async (sessionId: string): Promise<boolean> => {
    if (this.disposed) return false
    const allowed = await this.verifySessionAccess(sessionId)
    if (this.disposed) return false

    if (!allowed) {
      this.update({ manualOpenSessionId: null, manualOpenUnavailable: true })
      this.appendDiagnostic({
        time: this.now(),
        kind: this.lastClickedKind,
        outcome: 'unavailable',
        reasonCode: 'session-unavailable',
      })
      return false
    }

    const opened = await this.openSessionLocally(sessionId)
    if (this.disposed) return false
    if (opened) {
      this.update({ manualOpenSessionId: null, manualOpenUnavailable: false })
      this.appendDiagnostic({
        time: this.now(),
        kind: this.lastClickedKind,
        outcome: 'clicked',
        reasonCode: 'clicked',
      })
    }
    return opened
  }

  readonly dismissManualOpen = (): void => {
    if (this.disposed) return
    if (this.snapshot.manualOpenSessionId !== null || this.snapshot.manualOpenUnavailable) {
      this.update({ manualOpenSessionId: null, manualOpenUnavailable: false })
    }
  }

  readonly sendTest = (t: NotificationTranslate): void => {
    if (this.disposed || this.snapshot.testing || this.snapshot.busy) return
    const rpc = this.rpc
    const scopeKey = this.snapshot.scopeKey
    if (!rpc || !scopeKey) {
      this.update({ errorKey: 'scope.unavailable', statusKey: null })
      return
    }

    const currentPerm = getNotificationPermissionState(this.options.env)
    if (!canSendDeviceNotification(this.snapshot.enabled, currentPerm)) {
      this.update({ permission: currentPerm, errorKey: 'test.failed.notAllowed', statusKey: null })
      return
    }

    this.cancelInFlightTest()
    const abort = new AbortController()
    this.testAbort = abort
    this.update({ testing: true, errorKey: null, statusKey: null })

    const isStillAllowed = () => {
      if (this.disposed || abort.signal.aborted) return false
      if (this.snapshot.scopeKey !== scopeKey) return false
      const latestPerm = getNotificationPermissionState(this.options.env)
      return canSendDeviceNotification(this.snapshot.enabled, latestPerm)
    }

    void sendTestNotification({
      rpc,
      title: t('test.title'),
      body: t('test.body'),
      signal: abort.signal,
      isStillAllowed,
      ...(this.options.env
        ? {
            displayNotification: (payload) =>
              displayBrowserNotification(payload, this.options.env, isStillAllowed),
          }
        : {}),
    }).then((outcome) => {
      if (this.disposed || this.testAbort !== abort) return
      this.testAbort = undefined
      if (outcome.ok) {
        this.update({ testing: false, errorKey: null, statusKey: 'test.requested' })
        this.appendDiagnostic({
          time: this.now(),
          kind: 'test',
          outcome: 'system-requested',
          reasonCode: 'system-requested',
        })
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
        permission: getNotificationPermissionState(this.options.env),
        errorKey,
        statusKey: null,
      })
      if (outcome.stage === 'display-failed') {
        this.appendDiagnostic({
          time: this.now(),
          kind: 'test',
          outcome: 'failed',
          reasonCode: 'display-failed',
        })
      } else if (outcome.stage === 'not-allowed') {
        this.appendDiagnostic({
          time: this.now(),
          kind: 'test',
          outcome: this.snapshot.enabled ? 'unavailable' : 'suppressed',
          reasonCode: this.snapshot.enabled ? 'permission-not-granted' : 'device-disabled',
        })
      }
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.permissionCoordinator.dispose()
    this.scopeAbort?.abort()
    this.scopeAbort = undefined
    this.testAbort?.abort()
    this.testAbort = undefined
    this.teardownScopeResources()
    this.listeners.clear()
  }
}

function getOptionalService<T>(scope: ClientContextLike, serviceName: keyof ClientContextLike): T | undefined {
  const direct = scope[serviceName]
  if (direct !== undefined) return direct as T
  return scope.get?.(serviceName) as T | undefined
}

function bindOptionalService(
  ctx: ClientContextLike,
  serviceName: keyof ClientContextLike & string,
  callback: (scope: ClientContextLike) => void,
): void {
  if (typeof ctx.inject === 'function') {
    ctx.inject([serviceName], callback)
    return
  }
  if (getOptionalService(ctx, serviceName) !== undefined) {
    callback(ctx)
  }
}

export function apply(ctx: ClientContextLike): void {
  try {
    ctx.effect(() => ctx.locale.register(NS, { en, zh }), `${PLUGIN_ID}: dictionaries`)
    const t = ctx.locale.bind(NS)

    const controller = new DeviceNotificationController({
      getLocale: () => detectActiveLocale(ctx.locale, t),
    })
    ctx.effect(() => () => {
      controller.dispose()
    }, `${PLUGIN_ID}: controller`)

    // Watch browser focus/blur/visibility so permission revocations and foreground state stay fresh.
    ctx.effect(() => {
      const win = globalThis.window
      const doc = globalThis.document
      if (!win || !doc) return
      const onFocus = () => {
        controller.syncBrowserVisibility({ focused: true })
      }
      const onBlur = () => {
        controller.syncBrowserVisibility({ focused: false })
      }
      const onVisibility = () => {
        controller.syncBrowserVisibility()
      }
      win.addEventListener('focus', onFocus)
      win.addEventListener('blur', onBlur)
      doc.addEventListener('visibilitychange', onVisibility)
      return () => {
        win.removeEventListener('focus', onFocus)
        win.removeEventListener('blur', onBlur)
        doc.removeEventListener('visibilitychange', onVisibility)
      }
    }, `${PLUGIN_ID}: permission and visibility sync`)

    // Observe native DSH Settings modal open/close state in DOM so mainArea distinguishes settings.
    ctx.effect(() => {
      const doc = globalThis.document
      const root = doc?.body ?? doc?.documentElement
      if (!doc || !root || typeof MutationObserver !== 'function') return
      let lastOpen = isSettingsModalOpenInDom(doc)
      controller.setSettingsModalOpen(lastOpen)

      const observer = new MutationObserver(() => {
        const nextOpen = isSettingsModalOpenInDom(doc)
        if (nextOpen !== lastOpen) {
          lastOpen = nextOpen
          controller.setSettingsModalOpen(nextOpen)
        }
      })
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-shortcut-modal'],
      })
      return () => {
        observer.disconnect()
      }
    }, `${PLUGIN_ID}: settings modal observer`)

    // Route notification clicks relayed from the owned Service Worker.
    ctx.effect(() => {
      const sw = globalThis.navigator?.serviceWorker
      if (!sw || typeof sw.addEventListener !== 'function') return
      const onMessage = (event: MessageEvent) => {
        const data = event?.data as { type?: unknown; payload?: unknown } | undefined
        if (!data) return
        if (data.type === NOTIFICATION_SW_PUSH_CHANGE_MESSAGE_TYPE) {
          void controller.handlePushSubscriptionChange()
          return
        }
        if (data.type !== NOTIFICATION_SW_CLICK_MESSAGE_TYPE) return
        if (!data.payload || typeof data.payload !== 'object') return
        void controller.handleNotificationClick(data.payload as RouterClickPayload)
      }
      sw.addEventListener('message', onMessage)
      return () => {
        sw.removeEventListener('message', onMessage)
      }
    }, `${PLUGIN_ID}: service worker click listener`)

    // Optional binding: DSH authenticated Connection service.
    bindOptionalService(ctx, 'connection', (connCtx) => {
      connCtx.effect(() => {
        const conn = getOptionalService<ConnectionServiceLike>(connCtx, 'connection')
        let lastState = conn?.state?.getSnapshot()
        controller.setRpc(conn?.rpc)
        if (lastState === 'disconnected' || lastState === 'connecting') {
          controller.setConnectionReady(false)
        }

        const disposeReset = connCtx.on?.('connection/reset', () => {
          controller.handleConnectionReset()
        })
        const disposeState = conn?.state?.subscribe(() => {
          const nextState = conn.state?.getSnapshot()
          const prevState = lastState
          lastState = nextState
          if (nextState === 'disconnected' || nextState === 'connecting') {
            controller.setConnectionReady(false)
          } else if (nextState === 'connected' && prevState !== 'connected') {
            controller.setConnectionReady(true)
            void controller.refreshScope()
          }
        })

        return () => {
          disposeReset?.()
          disposeState?.()
          controller.setConnectionReady(false)
          controller.setRpc(undefined)
        }
      }, `${PLUGIN_ID}: connection binding`)
    })

    // Optional binding: Host shared default settings via ctx.configForms.
    bindOptionalService(ctx, 'configForms', (cfgCtx) => {
      cfgCtx.effect(() => {
        const configForms = getOptionalService<ConfigFormsServiceLike>(cfgCtx, 'configForms')
        if (!configForms || typeof configForms.get !== 'function') return
        const form = configForms.get(PLUGIN_ID)
        controller.setConfigForm(form)
        const dispose = form.subscribe(() => {
          controller.syncConfigForm()
        })
        return () => {
          dispose?.()
          controller.setConfigForm(undefined)
        }
      }, `${PLUGIN_ID}: configForms binding`)
    })

    // Optional binding: Remote access write gate & session read checks.
    bindOptionalService(ctx, 'remoteAccess', (accessCtx) => {
      accessCtx.effect(() => {
        const remoteAccess = getOptionalService<RemoteAccessServiceLike>(accessCtx, 'remoteAccess')
        if (!remoteAccess) return
        controller.setRemoteAccess(remoteAccess)
        const disposeAccess = remoteAccess.whenAccess?.('settings/mutate', () => {
          controller.setCanEditSharedDefaults(true)
          return () => {
            controller.setCanEditSharedDefaults(false)
          }
        })
        return () => {
          disposeAccess?.()
          controller.setCanEditSharedDefaults(false)
          controller.setRemoteAccess(undefined)
        }
      }, `${PLUGIN_ID}: remoteAccess binding`)
    })

    // Optional binding: Layout active panel observation.
    bindOptionalService(ctx, 'layout', (layoutCtx) => {
      layoutCtx.effect(() => {
        const layout = getOptionalService<LayoutServiceLike>(layoutCtx, 'layout')
        const panelInfo = layout?.panelInfo
        if (!panelInfo) return
        const syncPanel = () => {
          controller.setActivePanelId(panelInfo.getSnapshot()?.activePanelId ?? null)
        }
        syncPanel()
        const dispose = panelInfo.subscribe(syncPanel)
        return () => {
          dispose?.()
          controller.setActivePanelId(null)
        }
      }, `${PLUGIN_ID}: layout binding`)
    })

    // Optional binding: Sessions list observation (mainView active session + fallback metadata).
    bindOptionalService(ctx, 'sessions', (sessionsCtx) => {
      sessionsCtx.effect(() => {
        const sessions = getOptionalService<SessionsServiceLike>(sessionsCtx, 'sessions')
        if (!sessions) return
        controller.setSessionsService(sessions)
        const dispose = sessions.list?.subscribe(() => {
          controller.syncSessionsSnapshot()
        })
        return () => {
          dispose?.()
          controller.setSessionsService(undefined)
        }
      }, `${PLUGIN_ID}: sessions binding`)
    })

    // Optional binding: Workspaces metadata lookup.
    bindOptionalService(ctx, 'workspaces', (wsCtx) => {
      wsCtx.effect(() => {
        const workspaces = getOptionalService<WorkspacesServiceLike>(wsCtx, 'workspaces')
        if (!workspaces) return
        controller.setWorkspacesService(workspaces)
        return () => {
          controller.setWorkspacesService(undefined)
        }
      }, `${PLUGIN_ID}: workspaces binding`)
    })

    // Optional binding: Native session navigation via uiWorkspace.openSession.
    bindOptionalService(ctx, 'uiWorkspace', (uiWsCtx) => {
      uiWsCtx.effect(() => {
        const uiWorkspace = getOptionalService<UiWorkspaceServiceLike>(uiWsCtx, 'uiWorkspace')
        if (!uiWorkspace) return
        controller.setUiWorkspace(uiWorkspace)
        return () => {
          controller.setUiWorkspace(undefined)
        }
      }, `${PLUGIN_ID}: uiWorkspace binding`)
    })

    // Optional binding: Secondary fallback observer on uiSession.pendingInteractions.
    bindOptionalService(ctx, 'uiSession', (uiSessionCtx) => {
      uiSessionCtx.effect(() => {
        const uiSession = getOptionalService<UiSessionServiceLike>(uiSessionCtx, 'uiSession')
        if (!uiSession) return
        controller.setUiSession(uiSession)
        const dispose = uiSession.pendingInteractions?.subscribe(() => {
          controller.handlePendingInteractionsUpdate()
        })
        return () => {
          dispose?.()
          controller.setUiSession(undefined)
        }
      }, `${PLUGIN_ID}: uiSession pending interactions binding`)
    })

    let activeSettingsSlot: string | undefined
    const settingsSlotListeners = new Set<() => void>()

    function renderNotificationSurface(variant: SettingsViewVariant): ReactElement {
      const snap = useSyncExternalStore(
        controller.subscribe,
        controller.getSnapshot,
        controller.getSnapshot,
      )
      return (
        <SettingsRow
          variant={variant}
          enabled={snap.enabled}
          permission={snap.permission}
          scopeReady={snap.scopeKey !== undefined}
          busy={snap.busy}
          testing={snap.testing}
          errorMessage={snap.errorKey ? t(snap.errorKey) : null}
          statusMessage={snap.statusKey ? t(snap.statusKey) : null}
          sharedDefaults={snap.sharedDefaults}
          deviceOverrides={snap.deviceOverrides}
          configReliable={snap.configReliable}
          canEditSharedDefaults={snap.canEditSharedDefaults}
          connectionReady={snap.connectionReady}
          multiTabDedupSupported={snap.multiTabDedupSupported}
          diagnostics={snap.diagnostics}
          manualOpenSessionId={snap.manualOpenSessionId}
          manualOpenUnavailable={snap.manualOpenUnavailable}
          onToggle={controller.toggle}
          onRequestPermission={() => {
            controller.toggle(true)
          }}
          onTest={() => {
            controller.sendTest(t)
          }}
          onUpdateDeviceOverrides={(next) => {
            controller.updateDeviceOverride(next)
          }}
          onRestoreDeviceDefault={(target: DeviceOverrideRestoreTarget) => {
            if (typeof target === 'string') {
              controller.restoreDeviceDefault(target)
            } else {
              controller.restoreDeviceDefault('events', target.eventKind)
            }
          }}
          onUpdateSharedDefaults={(next) => {
            void controller.updateSharedDefault(next)
          }}
          onManualOpenSession={(sessionId) => {
            void controller.manualOpenSession(sessionId)
          }}
          onDismissManualOpen={controller.dismissManualOpen}
          pushSupported={snap.pushSupported}
          pushSubscribed={snap.pushSubscribed}
          pushBusy={snap.pushBusy}
          pushStatusMessage={snap.pushStatusKey ? t(snap.pushStatusKey) : null}
          pushDevices={snap.pushDevices}
          currentDeviceId={snap.currentDeviceId}
          onToggleBackgroundPush={(next) => {
            void controller.toggleBackgroundPush(next)
          }}
          onRevokePushDevice={(deviceId) => {
            void controller.revokePushDevice(deviceId)
          }}
          soundFeedbackMessage={snap.soundFeedbackKey ? t(snap.soundFeedbackKey) : null}
          onPreviewSound={() => {
            void controller.previewSound()
          }}
          notificationHistory={snap.notificationHistory}
          onClearNotificationHistory={() => {
            controller.clearHistory()
          }}
          onOpenHistorySession={(sessionId) => {
            void controller.manualOpenSession(sessionId)
          }}
          externalChannels={snap.externalChannels}
          externalTestStatusMessage={
            snap.externalTestStatusKey ? t(snap.externalTestStatusKey) : null
          }
          onTestExternalChannel={(channelId) => {
            void controller.testExternalChannel(channelId)
          }}
          showPwaRecommendation={snap.showPwaRecommendation}
          onDismissPwaRecommendation={() => {
            controller.dismissPwaHint()
          }}
          t={t}
        />
      )
    }

    function ConnectedSettingsPage(): ReactElement {
      const slot = useSyncExternalStore(
        (listener) => {
          settingsSlotListeners.add(listener)
          return () => {
            settingsSlotListeners.delete(listener)
          }
        },
        () => activeSettingsSlot,
        () => activeSettingsSlot,
      )
      return renderNotificationSurface(slot === SETTINGS_SECTION_SLOT ? 'settings-page' : 'row')
    }

    function ConnectedMainPage(): ReactElement {
      return renderNotificationSurface('main-page')
    }

    ctx.effect(
      () =>
        mountSettingsSectionSlot(ctx.slots, ConnectedSettingsPage, {
          label: () => t('nav.label'),
          iconComponent: NotificationBellIcon,
          locale: NS,
          onTargetChange: (slot) => {
            activeSettingsSlot = slot
            for (const listener of [...settingsSlotListeners]) {
              listener()
            }
          },
        }),
      `${PLUGIN_ID}: settings section`,
    )

    ctx.effect(
      () =>
        mountMainNotificationPanel(ctx.slots, ConnectedMainPage, NotificationBellIcon, {
          label: () => t('nav.label'),
          locale: NS,
        }),
      `${PLUGIN_ID}: main panel`,
    )

    ctx.effect(
      () =>
        mountSidebarUnreadHighlight(ctx.slots, {
          isEnabled: () => controller.getSnapshot().deviceOverrides.highlightUnreadSessions !== false,
          subscribeEnabled: controller.subscribe,
          getSessionStatusStore: () =>
            readNativeSessionStatusStore(ctx, getOptionalService<UiSessionServiceLike>(ctx, 'uiSession')),
        }),
      `${PLUGIN_ID}: sidebar unread highlight`,
    )
  } catch (error) {
    console.warn(`[${PLUGIN_ID}] client mount failed`, error)
  }
}

// Materialization runs this so DSH's client module loader owns and cleans up the style tag.
injectStyles()
