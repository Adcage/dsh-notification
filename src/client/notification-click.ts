/**
 * Deterministic, single-responder notification click routing.
 *
 * Implements §3.3 of docs/design.md without DOM hacks:
 * - Never simulates sidebar clicks or reloads the page.
 * - Never answers questions or approves requests on click.
 * - Re-checks session access before revealing or navigating.
 * - Treats denied browser focus() honestly without looping new tabs.
 * - Deduplicates clicks across page Notification.onclick and Service Worker messages.
 */

import type { ClickBehavior } from '../notification-policy.ts'

export const NOTIFICATION_CLICK_PLUGIN = 'dsh-notification' as const
export const PENDING_SESSION_QUERY_PARAM = 'dsh_notif_session' as const
export const PENDING_CLICK_QUERY_PARAM = 'dsh_notif_click' as const
export const SESSION_UNAVAILABLE_MESSAGE = '这个会话已无法打开' as const

export interface NotificationClickPayload {
  readonly plugin: 'dsh-notification'
  readonly clickId: string
  readonly eventId?: string
  readonly sessionId?: string
  readonly scopeKey?: string
  readonly isTest?: boolean
}

export interface ClickCandidateTab {
  readonly tabId: string
  readonly mainArea: 'conversation' | 'settings' | 'other-panel'
  readonly activeSessionId?: string
  readonly lastActiveAt: number
  readonly visible: boolean
  readonly focused: boolean
}

export type ClickResolutionResult =
  | {
      readonly ok: true
      readonly action: 'focused-existing-session-tab'
      readonly tabId: string
      readonly focusGranted: boolean
    }
  | {
      readonly ok: true
      readonly action: 'reused-dsh-tab'
      readonly tabId: string
      readonly focusGranted: boolean
    }
  | { readonly ok: true; readonly action: 'opened-new-tab'; readonly url: string }
  | {
      readonly ok: true
      readonly action: 'focused-test-tab'
      readonly tabId: string
      readonly focusGranted: boolean
    }
  | {
      readonly ok: false
      readonly reason:
        | 'duplicate-click'
        | 'invalid-payload'
        | 'scope-mismatch'
        | 'session-unavailable'
        | 'navigation-unavailable'
        | 'open-tab-blocked'
    }

export type ClickTargetSelection =
  | { readonly strategy: 'focus-existing'; readonly tab: ClickCandidateTab }
  | { readonly strategy: 'reuse-tab'; readonly tab: ClickCandidateTab }
  | { readonly strategy: 'open-new-tab' }

export interface NotificationClickRouterOptions {
  readonly selfTabId: string
  readonly origin: string
  readonly getScopeKey?: () => string | undefined
  readonly getClickBehavior?: () => ClickBehavior
  readonly getCandidateTabs: () =>
    | readonly ClickCandidateTab[]
    | Promise<readonly ClickCandidateTab[]>
  readonly checkSessionAccess: (sessionId: string) => boolean | Promise<boolean>
  /** Native session navigation on the current tab (e.g. `ctx.uiWorkspace.openSession`). */
  readonly openSession?: (sessionId: string) => boolean | void | Promise<boolean | void>
  /** Delegate native session navigation to another live DSH tab without reloading. */
  readonly openSessionInTab?: (
    tabId: string,
    sessionId: string,
  ) => boolean | Promise<boolean>
  /** Attempt to focus a tab. Returning `false` must never trigger a new-tab loop. */
  readonly focusTab: (tabId: string) => boolean | Promise<boolean>
  /** Open a single same-origin tab when no reusable tab exists or `always-new-tab` is selected. */
  readonly openNewTab?: (url: string) => boolean | Promise<boolean>
  /** Invoked when a session is deleted or unauthorized with a fixed privacy-safe message. */
  readonly onSessionUnavailable?: (message: string) => void
  /** Invoked when browser focus/open is denied so a visible page can show a manual open affordance. */
  readonly onManualOpenAvailable?: (sessionId: string) => void
  readonly dedupeTtlMs?: number
  readonly maxTrackedClicks?: number
  readonly now?: () => number
}

export interface PostReadyPendingSessionOptions {
  readonly href: string
  readonly expectedOrigin?: string
  /** Confirms DSH is ready and authenticated identity is established (fail-closed). */
  readonly isIdentityConfirmed: () => boolean | Promise<boolean>
  /** Re-verifies session access for the confirmed identity before opening. */
  readonly checkSessionAccess: (sessionId: string) => boolean | Promise<boolean>
  /** Native session navigation (`ctx.uiWorkspace.openSession`). */
  readonly openSession?: (sessionId: string) => boolean | void | Promise<boolean | void>
  /** Replaces URL state to remove pending notification query params without reloading. */
  readonly replaceState?: (cleanUrl: string) => void
  /** Invoked when the target session is deleted or unauthorized. */
  readonly onSessionUnavailable?: (message: string) => void
}

export type PostReadyPendingSessionResult =
  | { readonly status: 'none' }
  | {
      readonly status: 'opened'
      readonly sessionId: string
      readonly clickId?: string
      readonly cleanedUrl: string
    }
  | { readonly status: 'identity-unconfirmed'; readonly sessionId: string }
  | {
      readonly status: 'session-unavailable'
      readonly sessionId: string
      readonly cleanedUrl: string
    }
  | {
      readonly status: 'navigation-unavailable'
      readonly sessionId: string
      readonly cleanedUrl: string
    }

const DEFAULT_DEDUPE_TTL_MS = 60_000
const DEFAULT_MAX_TRACKED_CLICKS = 256

const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/
const SAFE_CLICK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const DANGEROUS_SCHEME_PATTERN = /^(?:javascript|vbscript|data|file|http|https|blob):/i

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isValidSafeSessionId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (!SAFE_SESSION_ID_PATTERN.test(value)) return false
  if (value.includes('..')) return false
  if (DANGEROUS_SCHEME_PATTERN.test(value)) return false
  return true
}

function isValidClickId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (!SAFE_CLICK_ID_PATTERN.test(value)) return false
  if (DANGEROUS_SCHEME_PATTERN.test(value)) return false
  return true
}

function parseSafeOrigin(origin: string): string | undefined {
  if (typeof origin !== 'string' || origin.length === 0) return undefined
  if (origin.trim() !== origin) return undefined
  if (/[\x00-\x1f\s]/.test(origin)) return undefined
  if (origin.includes('?') || origin.includes('#')) return undefined

  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return undefined
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (parsed.origin === 'null') return undefined
  if (parsed.username !== '' || parsed.password !== '') return undefined
  if (parsed.pathname !== '/' && parsed.pathname !== '') return undefined
  if (parsed.search !== '' || parsed.hash !== '') return undefined

  return parsed.origin
}

function compareTabsByRecency(a: ClickCandidateTab, b: ClickCandidateTab): number {
  const aTime = Number.isFinite(a.lastActiveAt) ? a.lastActiveAt : -Infinity
  const bTime = Number.isFinite(b.lastActiveAt) ? b.lastActiveAt : -Infinity
  if (aTime !== bTime) return aTime - bTime
  if (a.focused !== b.focused) return a.focused ? 1 : -1
  if (a.visible !== b.visible) return a.visible ? 1 : -1
  return 0
}

function pickMostRecentTab(tabs: readonly ClickCandidateTab[]): ClickCandidateTab | undefined {
  let best: ClickCandidateTab | undefined
  for (const tab of tabs) {
    if (!best || compareTabsByRecency(tab, best) > 0) {
      best = tab
    }
  }
  return best
}

function isShowingTargetSession(tab: ClickCandidateTab, targetSessionId: string): boolean {
  return tab.mainArea === 'conversation' && tab.activeSessionId === targetSessionId
}

/**
 * Pure deterministic selection of which live DSH tab (if any) handles a click.
 */
export function selectClickTarget(params: {
  readonly behavior: ClickBehavior
  readonly tabs: readonly ClickCandidateTab[]
  readonly targetSessionId: string
}): ClickTargetSelection {
  const { behavior, tabs, targetSessionId } = params

  if (behavior === 'always-new-tab') {
    return { strategy: 'open-new-tab' }
  }

  if (behavior === 'reuse-recent-dsh-tab') {
    const recent = pickMostRecentTab(tabs)
    if (!recent) return { strategy: 'open-new-tab' }
    if (isShowingTargetSession(recent, targetSessionId)) {
      return { strategy: 'focus-existing', tab: recent }
    }
    return { strategy: 'reuse-tab', tab: recent }
  }

  // Default: 'reuse-session-tab'
  const matchingSessionTabs = tabs.filter((tab) => isShowingTargetSession(tab, targetSessionId))
  const bestMatching = pickMostRecentTab(matchingSessionTabs)
  if (bestMatching) {
    return { strategy: 'focus-existing', tab: bestMatching }
  }

  const bestReusable = pickMostRecentTab(tabs)
  if (bestReusable) {
    return { strategy: 'reuse-tab', tab: bestReusable }
  }

  return { strategy: 'open-new-tab' }
}

/**
 * Construct a strict same-origin URL for opening a single new DSH tab.
 * Never carries answer previews, credentials, or arbitrary redirect targets.
 */
export function buildSafeSessionOpenUrl(
  origin: string,
  sessionId: string,
  clickId: string,
): string {
  const safeOrigin = parseSafeOrigin(origin)
  if (!safeOrigin) {
    throw new Error('Invalid origin for safe session open URL')
  }
  if (!isValidSafeSessionId(sessionId)) {
    throw new Error('Invalid sessionId for safe session open URL')
  }
  if (!isValidClickId(clickId)) {
    throw new Error('Invalid clickId for safe session open URL')
  }

  return (
    `${safeOrigin}/?${PENDING_SESSION_QUERY_PARAM}=${encodeURIComponent(sessionId)}` +
    `&${PENDING_CLICK_QUERY_PARAM}=${encodeURIComponent(clickId)}`
  )
}

/**
 * Extract and validate pending notification open query parameters from a URL.
 * Rejects non-http(s) URLs, cross-origin URLs (when expectedOrigin is given),
 * invalid sessionIds, and malformed clickIds.
 */
export function parsePendingSessionFromUrl(
  href: string,
  expectedOrigin?: string,
): { readonly sessionId: string; readonly clickId?: string } | undefined {
  if (typeof href !== 'string' || href.length === 0) return undefined

  let url: URL
  try {
    url = new URL(href)
  } catch {
    return undefined
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username !== '' || url.password !== '') return undefined

  if (expectedOrigin !== undefined) {
    const safeExpectedOrigin = parseSafeOrigin(expectedOrigin)
    if (!safeExpectedOrigin || url.origin !== safeExpectedOrigin) {
      return undefined
    }
  }

  const sessionId = url.searchParams.get(PENDING_SESSION_QUERY_PARAM)
  if (!isValidSafeSessionId(sessionId)) {
    return undefined
  }

  const rawClickId = url.searchParams.get(PENDING_CLICK_QUERY_PARAM)
  if (rawClickId !== null && rawClickId !== '') {
    if (!isValidClickId(rawClickId)) {
      return undefined
    }
    return { sessionId, clickId: rawClickId }
  }

  return { sessionId }
}

function validateClickPayload(payload: unknown): NotificationClickPayload | undefined {
  if (!isPlainRecord(payload)) return undefined
  if (payload.plugin !== NOTIFICATION_CLICK_PLUGIN) return undefined
  if (!isValidClickId(payload.clickId)) return undefined

  if (payload.eventId !== undefined) {
    if (typeof payload.eventId !== 'string' || payload.eventId.trim().length === 0) {
      return undefined
    }
  }

  if (payload.scopeKey !== undefined) {
    if (typeof payload.scopeKey !== 'string' || payload.scopeKey.trim().length === 0) {
      return undefined
    }
  }

  if (payload.isTest !== undefined && typeof payload.isTest !== 'boolean') {
    return undefined
  }

  if (payload.isTest === true) {
    return {
      plugin: NOTIFICATION_CLICK_PLUGIN,
      clickId: payload.clickId,
      ...(payload.eventId === undefined ? {} : { eventId: payload.eventId }),
      ...(payload.scopeKey === undefined ? {} : { scopeKey: payload.scopeKey }),
      isTest: true,
    }
  }

  if (!isValidSafeSessionId(payload.sessionId)) {
    return undefined
  }

  return {
    plugin: NOTIFICATION_CLICK_PLUGIN,
    clickId: payload.clickId,
    sessionId: payload.sessionId,
    ...(payload.eventId === undefined ? {} : { eventId: payload.eventId }),
    ...(payload.scopeKey === undefined ? {} : { scopeKey: payload.scopeKey }),
    ...(payload.isTest === undefined ? {} : { isTest: payload.isTest }),
  }
}

export class NotificationClickRouter {
  private readonly options: NotificationClickRouterOptions
  private readonly dedupeTtlMs: number
  private readonly maxTrackedClicks: number
  private readonly now: () => number
  private readonly seenClicks = new Map<string, number>()

  constructor(options: NotificationClickRouterOptions) {
    this.options = options
    this.dedupeTtlMs =
      typeof options.dedupeTtlMs === 'number' && options.dedupeTtlMs > 0
        ? options.dedupeTtlMs
        : DEFAULT_DEDUPE_TTL_MS
    this.maxTrackedClicks =
      typeof options.maxTrackedClicks === 'number' && options.maxTrackedClicks > 0
        ? Math.floor(options.maxTrackedClicks)
        : DEFAULT_MAX_TRACKED_CLICKS
    this.now = options.now ?? (() => Date.now())
  }

  /** Clear tracked click dedup state (e.g. on logout or plugin disposal). */
  clear(): void {
    this.seenClicks.clear()
  }

  async handleClick(rawPayload: NotificationClickPayload): Promise<ClickResolutionResult> {
    const payload = validateClickPayload(rawPayload)
    if (!payload) {
      return { ok: false, reason: 'invalid-payload' }
    }

    if (!this.matchesActiveScope(payload.scopeKey)) {
      return { ok: false, reason: 'scope-mismatch' }
    }

    // Record clickId synchronously before any await so concurrent page + SW events
    // for the same click never execute twice.
    if (!this.claimClickId(payload.clickId)) {
      return { ok: false, reason: 'duplicate-click' }
    }

    if (payload.isTest === true) {
      const focusGranted = await this.safeFocusTab(this.options.selfTabId)
      return {
        ok: true,
        action: 'focused-test-tab',
        tabId: this.options.selfTabId,
        focusGranted,
      }
    }

    const targetSessionId = payload.sessionId
    if (!targetSessionId) {
      return { ok: false, reason: 'invalid-payload' }
    }

    // Always re-verify session access BEFORE inspecting tabs, focusing, or navigating.
    const hasAccess = await this.safeCheckSessionAccess(targetSessionId)

    // Re-check scope after async access check in case identity switched mid-flight.
    if (!this.matchesActiveScope(payload.scopeKey)) {
      return { ok: false, reason: 'scope-mismatch' }
    }

    if (!hasAccess) {
      this.safeNotifyUnavailable()
      return { ok: false, reason: 'session-unavailable' }
    }

    const tabs = await this.options.getCandidateTabs()

    if (!this.matchesActiveScope(payload.scopeKey)) {
      return { ok: false, reason: 'scope-mismatch' }
    }

    const behavior: ClickBehavior = this.options.getClickBehavior?.() ?? 'reuse-session-tab'
    const selection = selectClickTarget({ behavior, tabs, targetSessionId })

    if (selection.strategy === 'focus-existing') {
      const focusGranted = await this.safeFocusTab(selection.tab.tabId)
      if (!focusGranted) {
        this.safeNotifyManualOpen(targetSessionId)
      }
      return {
        ok: true,
        action: 'focused-existing-session-tab',
        tabId: selection.tab.tabId,
        focusGranted,
      }
    }

    if (selection.strategy === 'reuse-tab') {
      const navigated = await this.navigateTab(selection.tab.tabId, targetSessionId)
      if (!navigated) {
        return { ok: false, reason: 'navigation-unavailable' }
      }
      const focusGranted = await this.safeFocusTab(selection.tab.tabId)
      if (!focusGranted) {
        this.safeNotifyManualOpen(targetSessionId)
      }
      return {
        ok: true,
        action: 'reused-dsh-tab',
        tabId: selection.tab.tabId,
        focusGranted,
      }
    }

    // strategy === 'open-new-tab': attempt ONCE, never loop.
    let url: string
    try {
      url = buildSafeSessionOpenUrl(this.options.origin, targetSessionId, payload.clickId)
    } catch {
      return { ok: false, reason: 'open-tab-blocked' }
    }

    const opened = await this.safeOpenNewTab(url)
    if (!opened) {
      this.safeNotifyManualOpen(targetSessionId)
      return { ok: false, reason: 'open-tab-blocked' }
    }

    return { ok: true, action: 'opened-new-tab', url }
  }

  private matchesActiveScope(payloadScopeKey: string | undefined): boolean {
    if (payloadScopeKey === undefined) return true
    const currentScopeKey = this.options.getScopeKey?.()
    return typeof currentScopeKey === 'string' && currentScopeKey === payloadScopeKey
  }

  private claimClickId(clickId: string): boolean {
    const nowMs = this.now()
    this.pruneSeenClicks(nowMs)

    const existing = this.seenClicks.get(clickId)
    if (existing !== undefined && nowMs - existing <= this.dedupeTtlMs) {
      return false
    }

    while (this.seenClicks.size >= this.maxTrackedClicks) {
      const oldestKey = this.seenClicks.keys().next().value
      if (oldestKey === undefined) break
      this.seenClicks.delete(oldestKey)
    }

    this.seenClicks.set(clickId, nowMs)
    return true
  }

  private pruneSeenClicks(nowMs: number): void {
    for (const [id, recordedAt] of this.seenClicks) {
      if (nowMs - recordedAt > this.dedupeTtlMs) {
        this.seenClicks.delete(id)
      }
    }
  }

  private async safeCheckSessionAccess(sessionId: string): Promise<boolean> {
    try {
      return (await this.options.checkSessionAccess(sessionId)) === true
    } catch {
      return false
    }
  }

  private async navigateTab(tabId: string, sessionId: string): Promise<boolean> {
    try {
      if (tabId === this.options.selfTabId) {
        if (!this.options.openSession) return false
        const res = await this.options.openSession(sessionId)
        return res !== false
      }
      if (!this.options.openSessionInTab) return false
      return (await this.options.openSessionInTab(tabId, sessionId)) === true
    } catch {
      return false
    }
  }

  private async safeFocusTab(tabId: string): Promise<boolean> {
    try {
      return (await this.options.focusTab(tabId)) === true
    } catch {
      return false
    }
  }

  private async safeOpenNewTab(url: string): Promise<boolean> {
    if (!this.options.openNewTab) return false
    try {
      return (await this.options.openNewTab(url)) === true
    } catch {
      return false
    }
  }

  private safeNotifyUnavailable(): void {
    try {
      this.options.onSessionUnavailable?.(SESSION_UNAVAILABLE_MESSAGE)
    } catch {
      // Never let UI callback failure break click resolution.
    }
  }

  private safeNotifyManualOpen(sessionId: string): void {
    try {
      this.options.onManualOpenAvailable?.(sessionId)
    } catch {
      // Never let UI callback failure break click resolution.
    }
  }
}

function buildCleanedUrl(href: string): string {
  const url = new URL(href)
  url.searchParams.delete(PENDING_SESSION_QUERY_PARAM)
  url.searchParams.delete(PENDING_CLICK_QUERY_PARAM)
  return url.toString()
}

/**
 * Post-ready handler for a newly opened DSH tab carrying `dsh_notif_session`.
 * Waits until authenticated identity is confirmed, re-verifies session access,
 * navigates via native `openSession`, and cleans query parameters with `replaceState`.
 */
export async function handlePostReadyPendingSessionOpen(
  options: PostReadyPendingSessionOptions,
): Promise<PostReadyPendingSessionResult> {
  const pending = parsePendingSessionFromUrl(options.href, options.expectedOrigin)
  if (!pending) {
    return { status: 'none' }
  }

  let identityConfirmed = false
  try {
    identityConfirmed = (await options.isIdentityConfirmed()) === true
  } catch {
    identityConfirmed = false
  }

  if (!identityConfirmed) {
    return { status: 'identity-unconfirmed', sessionId: pending.sessionId }
  }

  const cleanedUrl = buildCleanedUrl(options.href)

  let allowed = false
  try {
    allowed = (await options.checkSessionAccess(pending.sessionId)) === true
  } catch {
    allowed = false
  }

  let stillConfirmed = false
  try {
    stillConfirmed = (await options.isIdentityConfirmed()) === true
  } catch {
    stillConfirmed = false
  }
  if (!stillConfirmed) {
    return { status: 'identity-unconfirmed', sessionId: pending.sessionId }
  }

  if (!allowed) {
    try {
      options.replaceState?.(cleanedUrl)
    } catch {
      // Ignore replaceState failure.
    }
    try {
      options.onSessionUnavailable?.(SESSION_UNAVAILABLE_MESSAGE)
    } catch {
      // Ignore UI callback failure.
    }
    return {
      status: 'session-unavailable',
      sessionId: pending.sessionId,
      cleanedUrl,
    }
  }

  if (!options.openSession) {
    try {
      options.replaceState?.(cleanedUrl)
    } catch {
      // Ignore replaceState failure.
    }
    return {
      status: 'navigation-unavailable',
      sessionId: pending.sessionId,
      cleanedUrl,
    }
  }

  let opened = false
  try {
    const res = await options.openSession(pending.sessionId)
    opened = res !== false
  } catch {
    opened = false
  }

  try {
    options.replaceState?.(cleanedUrl)
  } catch {
    // Ignore replaceState failure.
  }

  if (!opened) {
    return {
      status: 'navigation-unavailable',
      sessionId: pending.sessionId,
      cleanedUrl,
    }
  }

  return {
    status: 'opened',
    sessionId: pending.sessionId,
    ...(pending.clickId === undefined ? {} : { clickId: pending.clickId }),
    cleanedUrl,
  }
}
