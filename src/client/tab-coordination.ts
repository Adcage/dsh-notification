/**
 * Multi-tab presence aggregation, single-presenter event deduplication, and
 * lightweight tab-to-tab action signaling scoped strictly by (origin, scopeKey).
 *
 * Security & privacy invariant:
 * Never writes or broadcasts session titles, previews, workspace names, paths,
 * raw errors, or credentials into BroadcastChannel messages, Web Lock names,
 * or browser storage. Only non-sensitive IDs, enums, booleans, and timestamps
 * cross tab boundaries.
 */

import type { DeviceForegroundState } from '../notification-policy.ts'
import type { StorageLike } from './device-preference.ts'

export type TabMainArea = 'conversation' | 'settings' | 'other-panel'

export interface TabPresenceRecord {
  readonly tabId: string
  readonly visible: boolean
  readonly focused: boolean
  readonly mainArea: TabMainArea
  readonly activeSessionId?: string
  readonly lastActiveAt: number
  readonly updatedAt: number
}

export interface TabPresencePatch {
  readonly visible?: boolean
  readonly focused?: boolean
  readonly mainArea?: TabMainArea
  readonly activeSessionId?: string | null
  readonly lastActiveAt?: number
}

export interface DocumentQueryLike {
  querySelector(selectors: string): unknown
}

export interface LockManagerLike {
  request<T>(name: string, cb: () => Promise<T> | T): Promise<T>
  request<T>(name: string, options: { mode?: 'exclusive' }, cb: () => Promise<T> | T): Promise<T>
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void
  close(): void
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void
  removeEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void
}

export interface LifecycleEventTargetLike {
  addEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void
  removeEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void
}

export interface TabCoordinatorCapability {
  readonly broadcast: 'broadcast-channel' | 'unavailable'
  readonly mutex: 'web-locks' | 'unavailable'
  readonly storage: 'available' | 'unavailable'
}

export type TabActionSignal =
  | {
      readonly type: 'click-claim'
      readonly actionId: string
      readonly sessionId: string
      readonly eventId?: string
      readonly fromTabId: string
      readonly targetTabId?: string
      readonly sentAt: number
    }
  | {
      readonly type: 'focus-tab'
      readonly actionId: string
      readonly fromTabId: string
      readonly targetTabId: string
      readonly sessionId?: string
      readonly sentAt: number
    }
  | {
      readonly type: 'open-session-in-tab'
      readonly actionId: string
      readonly fromTabId: string
      readonly targetTabId: string
      readonly sessionId: string
      readonly sentAt: number
    }
  | {
      readonly type: 'action-ack'
      readonly actionId: string
      readonly fromTabId: string
      readonly targetTabId?: string
      readonly accepted: boolean
      readonly reason?: string
      readonly sentAt: number
    }

export type TabActionSignalInput =
  | {
      readonly type: 'click-claim'
      readonly actionId: string
      readonly sessionId: string
      readonly eventId?: string
      readonly targetTabId?: string
    }
  | {
      readonly type: 'focus-tab'
      readonly actionId: string
      readonly targetTabId: string
      readonly sessionId?: string
    }
  | {
      readonly type: 'open-session-in-tab'
      readonly actionId: string
      readonly targetTabId: string
      readonly sessionId: string
    }
  | {
      readonly type: 'action-ack'
      readonly actionId: string
      readonly targetTabId?: string
      readonly accepted: boolean
      readonly reason?: string
    }

export interface ExclusiveEventDeliveryInput {
  readonly eventId: string
  readonly isStillAllowed: () => boolean
  readonly deliver: () => Promise<'delivered' | 'skipped'>
}

export interface ExclusiveEventDeliveryResult {
  readonly status: 'delivered' | 'duplicate' | 'skipped'
  readonly degradedMutex: boolean
  readonly reason?:
    | 'disposed'
    | 'invalid-event-id'
    | 'already-delivered'
    | 'not-allowed'
    | 'delivery-skipped'
    | 'not-leader'
}

export interface TabCoordinatorOptions {
  readonly origin: string
  readonly scopeKey: string
  readonly tabId?: string
  readonly initialPresence?: TabPresencePatch
  readonly storage?: StorageLike | null
  readonly locks?: LockManagerLike | null
  readonly channel?: BroadcastChannelLike | null
  readonly createChannel?: (name: string) => BroadcastChannelLike | null
  readonly lifecycleTarget?: LifecycleEventTargetLike | null
  readonly now?: () => number
  readonly staleMs?: number
  readonly dedupTtlMs?: number
  readonly dedupMaxEntries?: number
}

const DEFAULT_STALE_MS = 15_000
const DEFAULT_DEDUP_TTL_MS = 10 * 60_000
const DEFAULT_DEDUP_MAX_ENTRIES = 200
const DEFAULT_COOLDOWN_TTL_MS = 60 * 60_000
const DEFAULT_COOLDOWN_MAX_ENTRIES = 200
const DEGRADED_CLAIM_TTL_MS = 15_000
const DEFAULT_PROBE_TIMEOUT_MS = 40
const SETTINGS_MODAL_SELECTOR = '[data-shortcut-modal="settings"]'

const TAB_MAIN_AREA_SET: ReadonlySet<string> = new Set(['conversation', 'settings', 'other-panel'])
const SAFE_ID_PATTERN = /^[^\s\x00-\x1f]{1,256}$/
const SAFE_EVENT_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/
const SAFE_REASON_PATTERN = /^[A-Za-z0-9:._-]{1,64}$/

interface DedupLedgerRecord {
  readonly version: 1
  readonly entries: Record<string, number>
}

interface DegradedClaimEntry {
  readonly owner: string
  readonly expiresAt: number
}

interface DegradedClaimRecord {
  readonly version: 1
  readonly claims: Record<string, DegradedClaimEntry>
}

interface GlobalTabCoordinationHost {
  readonly BroadcastChannel?: new (name: string) => BroadcastChannelLike
  readonly navigator?: {
    readonly locks?: LockManagerLike
  }
  readonly localStorage?: StorageLike
  readonly window?: LifecycleEventTargetLike & {
    readonly localStorage?: StorageLike
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isTabMainArea(value: unknown): value is TabMainArea {
  return typeof value === 'string' && TAB_MAIN_AREA_SET.has(value)
}

function normalizeSafeId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || !SAFE_ID_PATTERN.test(trimmed)) return undefined
  return trimmed
}

function normalizeSafeEventId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || !SAFE_EVENT_ID_PATTERN.test(trimmed)) return undefined
  return trimmed
}

function normalizeSafeReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || !SAFE_REASON_PATTERN.test(trimmed)) return undefined
  return trimmed
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Deterministic dependency-free 128-bit hex digest (4 FNV-1a lanes with length
 * mixing) used to isolate BroadcastChannel, Web Locks, and storage keys per
 * (origin, scopeKey) without exposing raw origin strings in key names.
 */
function deterministicHex128(input: string): string {
  let h0 = 0x811c9dc5 >>> 0
  let h1 = 0x9e3779b1 >>> 0
  let h2 = 0x85ebca77 >>> 0
  let h3 = 0xc2b2ae3d >>> 0

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h0 = Math.imul(h0 ^ code, 0x01000193) >>> 0
    h1 = Math.imul(h1 ^ ((code + i * 31) & 0xffff), 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((code ^ (i & 0xff)) + 17), 0x85ebca6b) >>> 0
    h3 = Math.imul(h3 ^ (code ^ ((i >>> 3) & 0xff)), 0xc2b2ae35) >>> 0
  }

  const len = input.length >>> 0
  h0 = Math.imul(h0 ^ len ^ (h1 >>> 16), 0x85ebca6b) >>> 0
  h1 = Math.imul(h1 ^ len ^ (h2 >>> 16), 0xc2b2ae35) >>> 0
  h2 = Math.imul(h2 ^ len ^ (h3 >>> 16), 0x01000193) >>> 0
  h3 = Math.imul(h3 ^ len ^ (h0 >>> 16), 0x27d4eb2d) >>> 0

  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
  return `${hex(h0)}${hex(h1)}${hex(h2)}${hex(h3)}`
}

export function computeCoordinationScopeHash(origin: string, scopeKey: string): string {
  return deterministicHex128(`dsh-notification:scope:v1\0${origin.length}:${origin}\0${scopeKey.length}:${scopeKey}`)
}

export function tabChannelName(origin: string, scopeKey: string): string {
  return `dsh-notification:tabs:${computeCoordinationScopeHash(origin, scopeKey)}`
}

export function dedupStorageKey(origin: string, scopeKey: string): string {
  return `dsh-notification.dedup.v1.${computeCoordinationScopeHash(origin, scopeKey)}`
}

export function eventLockName(origin: string, scopeKey: string, eventId: string): string {
  return `dsh-notification:event:${computeCoordinationScopeHash(origin, scopeKey)}:${eventId}`
}

function generateId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID
  if (typeof randomUuid === 'function') {
    return `${prefix}-${randomUuid.call(globalThis.crypto)}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function sanitizePresenceRecord(raw: unknown): TabPresenceRecord | undefined {
  if (!isPlainRecord(raw)) return undefined
  const tabId = normalizeSafeId(raw.tabId)
  if (!tabId) return undefined
  if (typeof raw.visible !== 'boolean') return undefined
  if (typeof raw.focused !== 'boolean') return undefined
  if (!isTabMainArea(raw.mainArea)) return undefined
  if (!isFiniteNonNegativeNumber(raw.lastActiveAt)) return undefined
  if (!isFiniteNonNegativeNumber(raw.updatedAt)) return undefined

  let activeSessionId: string | undefined
  if (raw.activeSessionId !== undefined) {
    activeSessionId = normalizeSafeId(raw.activeSessionId)
    if (!activeSessionId) return undefined
  }

  return activeSessionId !== undefined
    ? {
        tabId,
        visible: raw.visible,
        focused: raw.focused,
        mainArea: raw.mainArea,
        activeSessionId,
        lastActiveAt: raw.lastActiveAt,
        updatedAt: raw.updatedAt,
      }
    : {
        tabId,
        visible: raw.visible,
        focused: raw.focused,
        mainArea: raw.mainArea,
        lastActiveAt: raw.lastActiveAt,
        updatedAt: raw.updatedAt,
      }
}

function clonePresenceRecord(record: TabPresenceRecord, updatedAtOverride?: number): TabPresenceRecord {
  const updatedAt = updatedAtOverride ?? record.updatedAt
  return record.activeSessionId !== undefined
    ? {
        tabId: record.tabId,
        visible: record.visible,
        focused: record.focused,
        mainArea: record.mainArea,
        activeSessionId: record.activeSessionId,
        lastActiveAt: record.lastActiveAt,
        updatedAt,
      }
    : {
        tabId: record.tabId,
        visible: record.visible,
        focused: record.focused,
        mainArea: record.mainArea,
        lastActiveAt: record.lastActiveAt,
        updatedAt,
      }
}

function parseActionSignal(raw: unknown): TabActionSignal | undefined {
  if (!isPlainRecord(raw)) return undefined
  if (raw.version !== 1) return undefined

  const actionId = normalizeSafeId(raw.actionId)
  const fromTabId = normalizeSafeId(raw.fromTabId)
  if (!actionId || !fromTabId || !isFiniteNonNegativeNumber(raw.sentAt)) return undefined

  if (raw.type === 'click-claim') {
    const sessionId = normalizeSafeId(raw.sessionId)
    if (!sessionId) return undefined
    const eventId = raw.eventId !== undefined ? normalizeSafeEventId(raw.eventId) : undefined
    if (raw.eventId !== undefined && !eventId) return undefined
    const targetTabId = raw.targetTabId !== undefined ? normalizeSafeId(raw.targetTabId) : undefined
    if (raw.targetTabId !== undefined && !targetTabId) return undefined
    return {
      type: 'click-claim',
      actionId,
      sessionId,
      fromTabId,
      sentAt: raw.sentAt,
      ...(eventId !== undefined ? { eventId } : {}),
      ...(targetTabId !== undefined ? { targetTabId } : {}),
    }
  }

  if (raw.type === 'focus-tab') {
    const targetTabId = normalizeSafeId(raw.targetTabId)
    if (!targetTabId) return undefined
    const sessionId = raw.sessionId !== undefined ? normalizeSafeId(raw.sessionId) : undefined
    if (raw.sessionId !== undefined && !sessionId) return undefined
    return {
      type: 'focus-tab',
      actionId,
      fromTabId,
      targetTabId,
      sentAt: raw.sentAt,
      ...(sessionId !== undefined ? { sessionId } : {}),
    }
  }

  if (raw.type === 'open-session-in-tab') {
    const targetTabId = normalizeSafeId(raw.targetTabId)
    const sessionId = normalizeSafeId(raw.sessionId)
    if (!targetTabId || !sessionId) return undefined
    return {
      type: 'open-session-in-tab',
      actionId,
      fromTabId,
      targetTabId,
      sessionId,
      sentAt: raw.sentAt,
    }
  }

  if (raw.type === 'action-ack') {
    if (typeof raw.accepted !== 'boolean') return undefined
    const targetTabId = raw.targetTabId !== undefined ? normalizeSafeId(raw.targetTabId) : undefined
    if (raw.targetTabId !== undefined && !targetTabId) return undefined
    const reason = raw.reason !== undefined ? normalizeSafeReason(raw.reason) : undefined
    if (raw.reason !== undefined && !reason) return undefined
    return {
      type: 'action-ack',
      actionId,
      fromTabId,
      accepted: raw.accepted,
      sentAt: raw.sentAt,
      ...(targetTabId !== undefined ? { targetTabId } : {}),
      ...(reason !== undefined ? { reason } : {}),
    }
  }

  return undefined
}

function buildWireActionSignal(
  input: TabActionSignalInput,
  fromTabId: string,
  sentAt: number,
): (TabActionSignal & { readonly version: 1 }) | undefined {
  const actionId = normalizeSafeId(input.actionId)
  if (!actionId) return undefined

  if (input.type === 'click-claim') {
    const sessionId = normalizeSafeId(input.sessionId)
    if (!sessionId) return undefined
    const eventId = input.eventId !== undefined ? normalizeSafeEventId(input.eventId) : undefined
    if (input.eventId !== undefined && !eventId) return undefined
    const targetTabId = input.targetTabId !== undefined ? normalizeSafeId(input.targetTabId) : undefined
    if (input.targetTabId !== undefined && !targetTabId) return undefined
    return {
      version: 1,
      type: 'click-claim',
      actionId,
      sessionId,
      fromTabId,
      sentAt,
      ...(eventId !== undefined ? { eventId } : {}),
      ...(targetTabId !== undefined ? { targetTabId } : {}),
    }
  }

  if (input.type === 'focus-tab') {
    const targetTabId = normalizeSafeId(input.targetTabId)
    if (!targetTabId) return undefined
    const sessionId = input.sessionId !== undefined ? normalizeSafeId(input.sessionId) : undefined
    if (input.sessionId !== undefined && !sessionId) return undefined
    return {
      version: 1,
      type: 'focus-tab',
      actionId,
      fromTabId,
      targetTabId,
      sentAt,
      ...(sessionId !== undefined ? { sessionId } : {}),
    }
  }

  if (input.type === 'open-session-in-tab') {
    const targetTabId = normalizeSafeId(input.targetTabId)
    const sessionId = normalizeSafeId(input.sessionId)
    if (!targetTabId || !sessionId) return undefined
    return {
      version: 1,
      type: 'open-session-in-tab',
      actionId,
      fromTabId,
      targetTabId,
      sessionId,
      sentAt,
    }
  }

  if (input.type === 'action-ack') {
    if (typeof input.accepted !== 'boolean') return undefined
    const targetTabId = input.targetTabId !== undefined ? normalizeSafeId(input.targetTabId) : undefined
    if (input.targetTabId !== undefined && !targetTabId) return undefined
    const reason = input.reason !== undefined ? normalizeSafeReason(input.reason) : undefined
    if (input.reason !== undefined && !reason) return undefined
    return {
      version: 1,
      type: 'action-ack',
      actionId,
      fromTabId,
      accepted: input.accepted,
      sentAt,
      ...(targetTabId !== undefined ? { targetTabId } : {}),
      ...(reason !== undefined ? { reason } : {}),
    }
  }

  return undefined
}

/**
 * Pure detector for which main area the local DSH tab is currently displaying.
 * Accounts for DSH rendering Settings as a modal (`[data-shortcut-modal="settings"]`)
 * while `activePanelId` remains `null`.
 */
export function detectLocalMainArea(options: {
  readonly activePanelId: string | null | undefined
  readonly settingsModalOpen: boolean
}): TabMainArea {
  if (options.settingsModalOpen) return 'settings'
  if (options.activePanelId === null || options.activePanelId === undefined) return 'conversation'
  return 'other-panel'
}

/**
 * Pure DOM helper checking whether the native DSH Settings modal is open.
 */
export function isSettingsModalOpenInDom(doc?: DocumentQueryLike | null): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false
  try {
    return Boolean(doc.querySelector(SETTINGS_MODAL_SELECTOR))
  } catch {
    return false
  }
}

/**
 * Pure multi-tab foreground state aggregator for a given target session.
 */
export function aggregateDeviceForegroundState(
  tabs: readonly TabPresenceRecord[],
  targetSessionId: string,
  now: number,
  staleMs = DEFAULT_STALE_MS,
): DeviceForegroundState {
  const effectiveStaleMs = Number.isFinite(staleMs) && staleMs >= 0 ? staleMs : DEFAULT_STALE_MS
  const liveTabs = tabs.filter(
    (tab) => isFiniteNonNegativeNumber(tab.updatedAt) && now - tab.updatedAt <= effectiveStaleMs,
  )

  if (liveTabs.length === 0) {
    return 'unknown'
  }

  const foregroundTabs = liveTabs.filter((tab) => tab.visible && tab.focused)
  if (foregroundTabs.length === 0) {
    return 'away'
  }

  if (
    foregroundTabs.some(
      (tab) => tab.mainArea === 'conversation' && tab.activeSessionId === targetSessionId,
    )
  ) {
    return 'viewing-target-session'
  }

  if (
    foregroundTabs.some(
      (tab) =>
        tab.mainArea === 'conversation' &&
        tab.activeSessionId !== undefined &&
        tab.activeSessionId !== targetSessionId,
    )
  ) {
    return 'viewing-other-session'
  }

  if (
    foregroundTabs.some(
      (tab) =>
        tab.mainArea === 'settings' ||
        tab.mainArea === 'other-panel' ||
        (tab.mainArea === 'conversation' && tab.activeSessionId === undefined),
    )
  ) {
    return 'in-settings-or-other-area'
  }

  return 'away'
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    const host = globalThis as unknown as GlobalTabCoordinationHost
    const candidate = host.window?.localStorage ?? host.localStorage
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function' &&
      typeof candidate.removeItem === 'function'
    ) {
      return candidate
    }
  } catch {
    // Accessing localStorage can throw SecurityError in restricted browsing contexts.
  }
  return null
}

function resolveDefaultLocks(): LockManagerLike | null {
  try {
    const host = globalThis as unknown as GlobalTabCoordinationHost
    const candidate = host.navigator?.locks
    if (candidate && typeof candidate.request === 'function') {
      return candidate
    }
  } catch {
    // Ignore restricted navigator access.
  }
  return null
}

function resolveDefaultLifecycleTarget(): LifecycleEventTargetLike | null {
  try {
    const host = globalThis as unknown as GlobalTabCoordinationHost
    const win = host.window
    if (
      win &&
      typeof win.addEventListener === 'function' &&
      typeof win.removeEventListener === 'function'
    ) {
      return win
    }
  } catch {
    // Ignore non-DOM runtimes.
  }
  return null
}

function resolveDefaultChannel(name: string): BroadcastChannelLike | null {
  try {
    const host = globalThis as unknown as GlobalTabCoordinationHost
    const Ctor = host.BroadcastChannel
    if (typeof Ctor === 'function') {
      return new Ctor(name)
    }
  } catch {
    // BroadcastChannel may throw in opaque origins or restricted contexts.
  }
  return null
}

function pruneDedupMap(
  entries: Map<string, number>,
  now: number,
  ttlMs: number,
  maxEntries: number,
): boolean {
  let changed = false

  for (const [eventId, ts] of Array.from(entries.entries())) {
    if (!SAFE_EVENT_ID_PATTERN.test(eventId) || !isFiniteNonNegativeNumber(ts) || now - ts > ttlMs) {
      entries.delete(eventId)
      changed = true
    }
  }

  if (entries.size > maxEntries) {
    const sorted = Array.from(entries.entries()).sort((a, b) => {
      if (a[1] !== b[1]) return a[1] - b[1]
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
    })
    const excess = entries.size - maxEntries
    for (let i = 0; i < excess; i += 1) {
      const oldest = sorted[i]
      if (oldest) {
        entries.delete(oldest[0])
        changed = true
      }
    }
  }

  return changed
}

/**
 * Coordinates multi-tab foreground presence, single-presenter mutex
 * deduplication, and lightweight non-sensitive click routing signals within
 * a single `(origin, scopeKey)` partition.
 */
export class TabCoordinator {
  readonly tabId: string
  readonly origin: string
  readonly scopeKey: string
  readonly scopeHash: string
  readonly channelName: string
  readonly dedupStorageKey: string
  readonly degradedClaimStorageKey: string
  readonly cooldownStorageKey: string
  readonly capability: TabCoordinatorCapability
  readonly mutexSupported: boolean

  private readonly storage: StorageLike | null
  private readonly locks: LockManagerLike | null
  private readonly channel: BroadcastChannelLike | null
  private readonly lifecycleTarget: LifecycleEventTargetLike | null
  private readonly now: () => number
  private readonly staleMs: number
  private readonly dedupTtlMs: number
  private readonly dedupMaxEntries: number

  private localPresence: TabPresenceRecord
  private readonly peers = new Map<string, TabPresenceRecord>()
  private readonly localDelivered = new Map<string, number>()
  private readonly localSessionCooldowns = new Map<string, number>()
  private readonly inFlightEvents = new Map<string, Promise<void>>()
  private readonly actionListeners = new Set<(signal: TabActionSignal) => void>()
  private readonly pendingProbeCancels = new Set<() => void>()
  private _disposed = false

  private readonly handleChannelMessage = (ev: { data: unknown }): void => {
    if (this._disposed) return
    const data = ev?.data
    if (!isPlainRecord(data) || data.version !== 1) return

    const type = data.type
    if (type === 'presence-update' || type === 'presence-pong') {
      const tab = sanitizePresenceRecord(data.tab)
      if (!tab || tab.tabId === this.tabId) return
      this.peers.set(tab.tabId, tab)
      return
    }

    if (type === 'presence-ping') {
      const fromTabId = normalizeSafeId(data.fromTabId)
      const pingId = normalizeSafeId(data.pingId)
      if (!fromTabId || !pingId || fromTabId === this.tabId) return
      this.postSafe({
        version: 1,
        type: 'presence-pong',
        fromTabId: this.tabId,
        pingId,
        tab: this.buildFreshLocalPresence(),
      })
      return
    }

    if (type === 'presence-bye') {
      const tabId = normalizeSafeId(data.tabId)
      if (!tabId || tabId === this.tabId) return
      this.peers.delete(tabId)
      return
    }

    if (
      type === 'click-claim' ||
      type === 'focus-tab' ||
      type === 'open-session-in-tab' ||
      type === 'action-ack'
    ) {
      const signal = parseActionSignal(data)
      if (!signal || signal.fromTabId === this.tabId) return
      for (const listener of Array.from(this.actionListeners)) {
        try {
          listener(signal)
        } catch {
          // Isolate listener errors so other subscribers continue receiving signals.
        }
      }
    }
  }

  private readonly handleLifecycleUnload = (): void => {
    this.dispose()
  }

  constructor(options: TabCoordinatorOptions) {
    this.origin = options.origin
    this.scopeKey = options.scopeKey
    this.scopeHash = computeCoordinationScopeHash(options.origin, options.scopeKey)
    this.channelName = `dsh-notification:tabs:${this.scopeHash}`
    this.dedupStorageKey = `dsh-notification.dedup.v1.${this.scopeHash}`
    this.degradedClaimStorageKey = `dsh-notification.dedup-claim.v1.${this.scopeHash}`
    this.cooldownStorageKey = `dsh-notification.cooldown.v1.${this.scopeHash}`
    this.now = options.now ?? (() => Date.now())
    this.staleMs =
      options.staleMs !== undefined && Number.isFinite(options.staleMs) && options.staleMs >= 0
        ? options.staleMs
        : DEFAULT_STALE_MS
    this.dedupTtlMs =
      options.dedupTtlMs !== undefined && Number.isFinite(options.dedupTtlMs) && options.dedupTtlMs >= 0
        ? options.dedupTtlMs
        : DEFAULT_DEDUP_TTL_MS
    this.dedupMaxEntries =
      options.dedupMaxEntries !== undefined &&
      Number.isInteger(options.dedupMaxEntries) &&
      options.dedupMaxEntries > 0
        ? options.dedupMaxEntries
        : DEFAULT_DEDUP_MAX_ENTRIES

    const explicitTabId = normalizeSafeId(options.tabId)
    this.tabId = explicitTabId ?? generateId('tab')

    this.storage = options.storage !== undefined ? options.storage : resolveDefaultStorage()
    this.locks = options.locks !== undefined ? options.locks : resolveDefaultLocks()
    this.lifecycleTarget =
      options.lifecycleTarget !== undefined ? options.lifecycleTarget : resolveDefaultLifecycleTarget()

    if (options.channel !== undefined) {
      this.channel = options.channel
    } else if (typeof options.createChannel === 'function') {
      let created: BroadcastChannelLike | null = null
      try {
        created = options.createChannel(this.channelName)
      } catch {
        created = null
      }
      this.channel = created
    } else {
      this.channel = resolveDefaultChannel(this.channelName)
    }

    this.capability = Object.freeze({
      broadcast: this.channel ? 'broadcast-channel' : 'unavailable',
      mutex: this.locks ? 'web-locks' : 'unavailable',
      storage: this.storage ? 'available' : 'unavailable',
    })
    this.mutexSupported = this.capability.mutex === 'web-locks'

    const initialNow = this.now()
    const initial = options.initialPresence
    const initialSessionId =
      initial?.activeSessionId !== undefined && initial.activeSessionId !== null
        ? normalizeSafeId(initial.activeSessionId)
        : undefined
    const initialMainArea = initial?.mainArea && isTabMainArea(initial.mainArea) ? initial.mainArea : 'conversation'
    const initialLastActive =
      initial?.lastActiveAt !== undefined && isFiniteNonNegativeNumber(initial.lastActiveAt)
        ? initial.lastActiveAt
        : initialNow

    this.localPresence =
      initialSessionId !== undefined
        ? {
            tabId: this.tabId,
            visible: initial?.visible ?? false,
            focused: initial?.focused ?? false,
            mainArea: initialMainArea,
            activeSessionId: initialSessionId,
            lastActiveAt: initialLastActive,
            updatedAt: initialNow,
          }
        : {
            tabId: this.tabId,
            visible: initial?.visible ?? false,
            focused: initial?.focused ?? false,
            mainArea: initialMainArea,
            lastActiveAt: initialLastActive,
            updatedAt: initialNow,
          }

    if (this.lifecycleTarget) {
      this.lifecycleTarget.addEventListener('pagehide', this.handleLifecycleUnload)
      this.lifecycleTarget.addEventListener('beforeunload', this.handleLifecycleUnload)
    }

    if (this.channel) {
      this.channel.addEventListener('message', this.handleChannelMessage)
      this.postSafe({
        version: 1,
        type: 'presence-update',
        tab: clonePresenceRecord(this.localPresence),
      })
      this.postSafe({
        version: 1,
        type: 'presence-ping',
        fromTabId: this.tabId,
        pingId: generateId('ping'),
        sentAt: initialNow,
      })
    }
  }

  get disposed(): boolean {
    return this._disposed
  }

  getLocalPresence(): TabPresenceRecord {
    return this.buildFreshLocalPresence()
  }

  updateLocalPresence(patch: TabPresencePatch): TabPresenceRecord {
    const currentNow = this.now()
    const nextVisible = typeof patch.visible === 'boolean' ? patch.visible : this.localPresence.visible
    const nextFocused = typeof patch.focused === 'boolean' ? patch.focused : this.localPresence.focused
    const nextMainArea = isTabMainArea(patch.mainArea) ? patch.mainArea : this.localPresence.mainArea

    let nextSessionId = this.localPresence.activeSessionId
    if ('activeSessionId' in patch) {
      nextSessionId =
        patch.activeSessionId !== null && patch.activeSessionId !== undefined
          ? normalizeSafeId(patch.activeSessionId)
          : undefined
    }

    let nextLastActiveAt = this.localPresence.lastActiveAt
    if (patch.lastActiveAt !== undefined && isFiniteNonNegativeNumber(patch.lastActiveAt)) {
      nextLastActiveAt = patch.lastActiveAt
    } else if (nextVisible && nextFocused) {
      nextLastActiveAt = currentNow
    }

    this.localPresence =
      nextSessionId !== undefined
        ? {
            tabId: this.tabId,
            visible: nextVisible,
            focused: nextFocused,
            mainArea: nextMainArea,
            activeSessionId: nextSessionId,
            lastActiveAt: nextLastActiveAt,
            updatedAt: currentNow,
          }
        : {
            tabId: this.tabId,
            visible: nextVisible,
            focused: nextFocused,
            mainArea: nextMainArea,
            lastActiveAt: nextLastActiveAt,
            updatedAt: currentNow,
          }

    const snapshot = clonePresenceRecord(this.localPresence)
    if (!this._disposed) {
      this.postSafe({
        version: 1,
        type: 'presence-update',
        tab: snapshot,
      })
    }
    return snapshot
  }

  getLiveTabs(): TabPresenceRecord[] {
    if (this._disposed) return []

    const currentNow = this.now()
    const selfRecord = this.buildFreshLocalPresence(currentNow)
    const live: TabPresenceRecord[] = [selfRecord]

    for (const [peerId, peer] of Array.from(this.peers.entries())) {
      if (currentNow - peer.updatedAt > this.staleMs) {
        this.peers.delete(peerId)
        continue
      }
      live.push(clonePresenceRecord(peer))
    }

    live.sort((a, b) => {
      if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt
      return a.tabId < b.tabId ? -1 : a.tabId > b.tabId ? 1 : 0
    })

    return live
  }

  async refreshPeerPresence(probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS): Promise<TabPresenceRecord[]> {
    if (this._disposed) return []
    const currentNow = this.now()
    this.localPresence = clonePresenceRecord(this.localPresence, currentNow)

    if (!this.channel) {
      return this.getLiveTabs()
    }

    this.postSafe({
      version: 1,
      type: 'presence-ping',
      fromTabId: this.tabId,
      pingId: generateId('ping'),
      sentAt: currentNow,
    })

    const waitMs =
      Number.isFinite(probeTimeoutMs) && probeTimeoutMs > 0 ? Math.floor(probeTimeoutMs) : 0

    if (waitMs > 0) {
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = (): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          this.pendingProbeCancels.delete(finish)
          resolve()
        }
        const timer = setTimeout(finish, waitMs)
        this.pendingProbeCancels.add(finish)
      })
    }

    return this.getLiveTabs()
  }

  getAggregatedForegroundState(targetSessionId: string): DeviceForegroundState {
    if (this._disposed) return 'unknown'
    return aggregateDeviceForegroundState(this.getLiveTabs(), targetSessionId, this.now(), this.staleMs)
  }

  sendActionSignal(input: TabActionSignalInput): boolean {
    if (this._disposed || !this.channel) return false
    const wire = buildWireActionSignal(input, this.tabId, this.now())
    if (!wire) return false
    return this.postSafe(wire)
  }

  onActionSignal(listener: (signal: TabActionSignal) => void): () => void {
    if (this._disposed) return () => {}
    this.actionListeners.add(listener)
    return () => {
      this.actionListeners.delete(listener)
    }
  }

  async runExclusiveEventDelivery(
    input: ExclusiveEventDeliveryInput,
  ): Promise<ExclusiveEventDeliveryResult> {
    if (this._disposed) {
      return { status: 'skipped', degradedMutex: !this.mutexSupported, reason: 'disposed' }
    }

    const eventId = normalizeSafeEventId(input.eventId)
    if (!eventId) {
      return { status: 'skipped', degradedMutex: !this.mutexSupported, reason: 'invalid-event-id' }
    }

    return this.serializeLocalEvent(eventId, async () => {
      if (this._disposed) {
        return { status: 'skipped', degradedMutex: !this.mutexSupported, reason: 'disposed' }
      }

      if (this.locks) {
        const lockName = `dsh-notification:event:${this.scopeHash}:${eventId}`
        let enteredLock = false
        try {
          return await this.locks.request(lockName, { mode: 'exclusive' }, async () => {
            enteredLock = true
            return this.executeLockedDelivery(eventId, input, false)
          })
        } catch (error) {
          if (enteredLock) {
            throw error
          }
          // Web Locks threw before acquiring lock (e.g. restricted environment): degrade honestly.
          return this.executeDegradedDelivery(eventId, input)
        }
      }

      return this.executeDegradedDelivery(eventId, input)
    })
  }

  dispose(): void {
    if (this._disposed) return
    this._disposed = true

    for (const cancel of Array.from(this.pendingProbeCancels)) {
      cancel()
    }
    this.pendingProbeCancels.clear()

    if (this.lifecycleTarget) {
      try {
        this.lifecycleTarget.removeEventListener('pagehide', this.handleLifecycleUnload)
        this.lifecycleTarget.removeEventListener('beforeunload', this.handleLifecycleUnload)
      } catch {
        // Ignore teardown errors on detached targets.
      }
    }

    if (this.channel) {
      this.postSafe({
        version: 1,
        type: 'presence-bye',
        tabId: this.tabId,
        sentAt: this.now(),
      })
      try {
        this.channel.removeEventListener('message', this.handleChannelMessage)
      } catch {
        // Ignore channel listener removal errors.
      }
      try {
        this.channel.close()
      } catch {
        // Ignore channel close errors.
      }
    }

    this.peers.clear()
    this.actionListeners.clear()
  }

  private buildFreshLocalPresence(timestamp = this.now()): TabPresenceRecord {
    this.localPresence = clonePresenceRecord(this.localPresence, timestamp)
    return clonePresenceRecord(this.localPresence)
  }

  private postSafe(message: unknown): boolean {
    if (!this.channel) return false
    try {
      this.channel.postMessage(message)
      return true
    } catch {
      return false
    }
  }

  private async serializeLocalEvent<T>(eventId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.inFlightEvents.get(eventId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    this.inFlightEvents.set(eventId, tail)

    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.inFlightEvents.get(eventId) === tail) {
        this.inFlightEvents.delete(eventId)
      }
    }
  }

  private async executeDegradedDelivery(
    eventId: string,
    input: ExclusiveEventDeliveryInput,
  ): Promise<ExclusiveEventDeliveryResult> {
    if (this._disposed) {
      return { status: 'skipped', degradedMutex: true, reason: 'disposed' }
    }

    const currentNow = this.now()
    const ledger = this.readDedupLedger(currentNow)
    if (ledger.has(eventId)) {
      return { status: 'duplicate', degradedMutex: true, reason: 'already-delivered' }
    }

    if (!input.isStillAllowed() || this._disposed) {
      return { status: 'skipped', degradedMutex: true, reason: this._disposed ? 'disposed' : 'not-allowed' }
    }

    // Deterministic leader-only fallback: only the single lowest tabId among live peers delivers.
    const liveTabs = this.getLiveTabs()
    const leaderTabId = this.selectDeterministicLeader(liveTabs)
    if (leaderTabId !== this.tabId) {
      return { status: 'duplicate', degradedMutex: true, reason: 'not-leader' }
    }

    if (!this.tryAcquireDegradedClaim(eventId, currentNow)) {
      return { status: 'duplicate', degradedMutex: true, reason: 'already-delivered' }
    }

    try {
      // Re-check ledger right after acquiring claim in case a peer just finished writing.
      if (this.readDedupLedger(this.now()).has(eventId)) {
        return { status: 'duplicate', degradedMutex: true, reason: 'already-delivered' }
      }

      const outcome = await input.deliver()
      if (outcome !== 'delivered') {
        return { status: 'skipped', degradedMutex: true, reason: 'delivery-skipped' }
      }

      this.recordDeliveredEvent(eventId, this.now())
      return { status: 'delivered', degradedMutex: true }
    } finally {
      this.releaseDegradedClaim(eventId)
    }
  }

  getLastSessionNotifiedAt(sessionId: string): number | undefined {
    const safeSessionId = normalizeSafeId(sessionId)
    if (!safeSessionId) return undefined
    const map = this.readSessionCooldownMap(this.now())
    return map.get(safeSessionId)
  }

  recordSessionNotifiedAt(sessionId: string, timestamp = this.now()): void {
    const safeSessionId = normalizeSafeId(sessionId)
    if (!safeSessionId || !isFiniteNonNegativeNumber(timestamp)) return
    const now = this.now()
    const existingLocal = this.localSessionCooldowns.get(safeSessionId)
    if (existingLocal === undefined || timestamp > existingLocal) {
      this.localSessionCooldowns.set(safeSessionId, timestamp)
    }
    this.pruneSessionCooldownMap(this.localSessionCooldowns, now)

    if (!this.storage) return
    const combined = this.readSessionCooldownMap(now)
    const existing = combined.get(safeSessionId)
    if (existing === undefined || timestamp > existing) {
      combined.set(safeSessionId, timestamp)
    }
    this.pruneSessionCooldownMap(combined, now)
    this.writeSessionCooldownMap(combined)
  }

  private selectDeterministicLeader(liveTabs: readonly TabPresenceRecord[]): string {
    if (liveTabs.length === 0) return this.tabId
    let lowest = liveTabs[0]!.tabId
    for (let i = 1; i < liveTabs.length; i += 1) {
      const candidate = liveTabs[i]!.tabId
      if (candidate < lowest) {
        lowest = candidate
      }
    }
    return lowest
  }

  private async executeLockedDelivery(
    eventId: string,
    input: ExclusiveEventDeliveryInput,
    degradedMutex: boolean,
  ): Promise<ExclusiveEventDeliveryResult> {
    if (this._disposed) {
      return { status: 'skipped', degradedMutex, reason: 'disposed' }
    }

    const checkNow = this.now()
    const ledger = this.readDedupLedger(checkNow)
    if (ledger.has(eventId)) {
      return { status: 'duplicate', degradedMutex, reason: 'already-delivered' }
    }

    const allowed = input.isStillAllowed()
    if (!allowed || this._disposed) {
      return { status: 'skipped', degradedMutex, reason: this._disposed ? 'disposed' : 'not-allowed' }
    }

    const outcome = await input.deliver()
    if (outcome !== 'delivered') {
      return { status: 'skipped', degradedMutex, reason: 'delivery-skipped' }
    }

    this.recordDeliveredEvent(eventId, this.now())
    return { status: 'delivered', degradedMutex }
  }

  private readDedupLedger(now: number): Map<string, number> {
    pruneDedupMap(this.localDelivered, now, this.dedupTtlMs, this.dedupMaxEntries)
    const combined = new Map<string, number>(this.localDelivered)

    if (!this.storage) {
      return combined
    }

    let raw: string | null = null
    try {
      raw = this.storage.getItem(this.dedupStorageKey)
    } catch {
      return combined
    }

    if (raw === null) {
      return combined
    }

    const storageEntries = new Map<string, number>()
    let needsCleanupWrite = false
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainRecord(parsed) && parsed.version === 1 && isPlainRecord(parsed.entries)) {
        for (const [key, value] of Object.entries(parsed.entries)) {
          if (SAFE_EVENT_ID_PATTERN.test(key) && isFiniteNonNegativeNumber(value)) {
            storageEntries.set(key, value)
          } else {
            needsCleanupWrite = true
          }
        }
      }
    } catch {
      // Corrupted ledger JSON: ignore gracefully without throwing.
      return combined
    }

    const pruned = pruneDedupMap(storageEntries, now, this.dedupTtlMs, this.dedupMaxEntries)
    if (pruned || needsCleanupWrite) {
      this.writeDedupLedgerMap(storageEntries)
    }

    for (const [eventId, ts] of storageEntries.entries()) {
      const existing = combined.get(eventId)
      if (existing === undefined || ts > existing) {
        combined.set(eventId, ts)
      }
    }
    pruneDedupMap(combined, now, this.dedupTtlMs, this.dedupMaxEntries)

    return combined
  }

  private recordDeliveredEvent(eventId: string, now: number): void {
    this.localDelivered.set(eventId, now)
    pruneDedupMap(this.localDelivered, now, this.dedupTtlMs, this.dedupMaxEntries)

    if (!this.storage) return

    const ledger = this.readDedupLedger(now)
    ledger.set(eventId, now)
    pruneDedupMap(ledger, now, this.dedupTtlMs, this.dedupMaxEntries)
    this.writeDedupLedgerMap(ledger)
  }

  private writeDedupLedgerMap(entriesMap: Map<string, number>): void {
    if (!this.storage) return
    const entries: Record<string, number> = {}
    for (const [eventId, ts] of entriesMap.entries()) {
      entries[eventId] = ts
    }
    const payload: DedupLedgerRecord = {
      version: 1,
      entries,
    }
    try {
      this.storage.setItem(this.dedupStorageKey, JSON.stringify(payload))
    } catch {
      // Storage may be unavailable or full (QuotaExceededError); keep in-memory ledger intact.
    }
  }

  private readDegradedClaims(now: number): Map<string, DegradedClaimEntry> {
    const claims = new Map<string, DegradedClaimEntry>()
    if (!this.storage) return claims

    let raw: string | null = null
    try {
      raw = this.storage.getItem(this.degradedClaimStorageKey)
    } catch {
      return claims
    }
    if (raw === null) return claims

    try {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainRecord(parsed) && parsed.version === 1 && isPlainRecord(parsed.claims)) {
        for (const [key, value] of Object.entries(parsed.claims)) {
          if (
            SAFE_EVENT_ID_PATTERN.test(key) &&
            isPlainRecord(value) &&
            typeof value.owner === 'string' &&
            SAFE_ID_PATTERN.test(value.owner) &&
            isFiniteNonNegativeNumber(value.expiresAt) &&
            value.expiresAt > now
          ) {
            claims.set(key, { owner: value.owner, expiresAt: value.expiresAt })
          }
        }
      }
    } catch {
      return claims
    }

    return claims
  }

  private writeDegradedClaims(claimsMap: Map<string, DegradedClaimEntry>): void {
    if (!this.storage) return
    const claims: Record<string, DegradedClaimEntry> = {}
    for (const [eventId, entry] of claimsMap.entries()) {
      claims[eventId] = entry
    }
    const payload: DegradedClaimRecord = { version: 1, claims }
    try {
      this.storage.setItem(this.degradedClaimStorageKey, JSON.stringify(payload))
    } catch {
      // Ignore storage write errors in restricted environments.
    }
  }

  private tryAcquireDegradedClaim(eventId: string, now: number): boolean {
    if (!this.storage) return true
    const claims = this.readDegradedClaims(now)
    const existing = claims.get(eventId)
    if (existing && existing.owner !== this.tabId && existing.expiresAt > now) {
      return false
    }
    claims.set(eventId, { owner: this.tabId, expiresAt: now + DEGRADED_CLAIM_TTL_MS })
    while (claims.size > this.dedupMaxEntries) {
      const oldestKey = claims.keys().next().value
      if (oldestKey === undefined) break
      claims.delete(oldestKey)
    }
    this.writeDegradedClaims(claims)
    const verified = this.readDegradedClaims(now).get(eventId)
    return verified?.owner === this.tabId
  }

  private releaseDegradedClaim(eventId: string): void {
    if (!this.storage) return
    const now = this.now()
    const claims = this.readDegradedClaims(now)
    const existing = claims.get(eventId)
    if (existing && existing.owner === this.tabId) {
      claims.delete(eventId)
      this.writeDegradedClaims(claims)
    }
  }

  private pruneSessionCooldownMap(entries: Map<string, number>, now: number): boolean {
    let changed = false
    for (const [sessionId, ts] of Array.from(entries.entries())) {
      if (!SAFE_ID_PATTERN.test(sessionId) || !isFiniteNonNegativeNumber(ts) || now - ts > DEFAULT_COOLDOWN_TTL_MS) {
        entries.delete(sessionId)
        changed = true
      }
    }
    if (entries.size > DEFAULT_COOLDOWN_MAX_ENTRIES) {
      const sorted = Array.from(entries.entries()).sort((a, b) => a[1] - b[1])
      const excess = entries.size - DEFAULT_COOLDOWN_MAX_ENTRIES
      for (let i = 0; i < excess; i += 1) {
        const oldest = sorted[i]
        if (oldest) {
          entries.delete(oldest[0])
          changed = true
        }
      }
    }
    return changed
  }

  private readSessionCooldownMap(now: number): Map<string, number> {
    this.pruneSessionCooldownMap(this.localSessionCooldowns, now)
    const combined = new Map<string, number>(this.localSessionCooldowns)
    if (!this.storage) return combined

    let raw: string | null = null
    try {
      raw = this.storage.getItem(this.cooldownStorageKey)
    } catch {
      return combined
    }
    if (raw === null) return combined

    const storageEntries = new Map<string, number>()
    let needsCleanupWrite = false
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainRecord(parsed) && parsed.version === 1 && isPlainRecord(parsed.entries)) {
        for (const [key, value] of Object.entries(parsed.entries)) {
          if (SAFE_ID_PATTERN.test(key) && isFiniteNonNegativeNumber(value)) {
            storageEntries.set(key, value)
          } else {
            needsCleanupWrite = true
          }
        }
      }
    } catch {
      return combined
    }

    const pruned = this.pruneSessionCooldownMap(storageEntries, now)
    if (pruned || needsCleanupWrite) {
      this.writeSessionCooldownMap(storageEntries)
    }

    for (const [sessionId, ts] of storageEntries.entries()) {
      const existing = combined.get(sessionId)
      if (existing === undefined || ts > existing) {
        combined.set(sessionId, ts)
      }
    }
    this.pruneSessionCooldownMap(combined, now)
    return combined
  }

  private writeSessionCooldownMap(entriesMap: Map<string, number>): void {
    if (!this.storage) return
    const entries: Record<string, number> = {}
    for (const [sessionId, ts] of entriesMap.entries()) {
      entries[sessionId] = ts
    }
    try {
      this.storage.setItem(this.cooldownStorageKey, JSON.stringify({ version: 1, entries }))
    } catch {
      // Keep in-memory cooldown map intact when storage write fails.
    }
  }
}
