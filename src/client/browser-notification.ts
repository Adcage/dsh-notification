/**
 * Shared browser system notification display engine and strict Service Worker
 * ownership guard used by both online business notifications and test notifications.
 *
 * P04 anti-hijack invariants:
 * - Never call `showNotification()` on a Service Worker registration not owned
 *   by `dsh-notification` (`/dsh-notification/sw.js` at scope `/dsh-notification/`).
 * - Never overwrite, unregister, or borrow a foreign registration.
 * - Never fake system notification success with an in-page fallback.
 */

export const NOTIFICATION_SW_PATH = '/dsh-notification/sw.js' as const
export const NOTIFICATION_SW_SCOPE = '/dsh-notification/' as const
export const NOTIFICATION_SW_CLICK_MESSAGE_TYPE = 'dsh-notification:sw-click' as const

export type NotificationClickBehaviorHint =
  | 'reuse-session-tab'
  | 'reuse-recent-dsh-tab'
  | 'always-new-tab'

export interface NotificationClickPayload {
  readonly plugin: 'dsh-notification'
  readonly kind: string
  readonly clickId: string
  readonly eventId?: string
  readonly sessionId?: string
  readonly scopeKey?: string
  readonly isTest?: boolean
  readonly clickBehavior?: NotificationClickBehaviorHint
}

export interface ServiceWorkerLike {
  readonly scriptURL?: string
  readonly state?: string
}

export interface ServiceWorkerRegistrationLike {
  readonly scope?: string
  readonly active?: ServiceWorkerLike | null
  readonly waiting?: ServiceWorkerLike | null
  readonly installing?: ServiceWorkerLike | null
  showNotification?: (
    title: string,
    options?: {
      readonly body?: string
      readonly tag?: string
      readonly data?: unknown
    },
  ) => Promise<void>
  unregister?: () => Promise<boolean>
  update?: () => Promise<unknown>
}

export interface ServiceWorkerContainerLike {
  getRegistration?: (clientURL?: string) => Promise<ServiceWorkerRegistrationLike | undefined>
  register?: (
    scriptURL: string,
    options?: { readonly scope?: string },
  ) => Promise<ServiceWorkerRegistrationLike>
}

export interface BrowserNotificationInstance {
  onclick: ((event?: unknown) => void) | null
  onclose?: ((event?: unknown) => void) | null
  onerror?: ((event?: unknown) => void) | null
  close(): void
}

export interface BrowserNotificationCtor {
  readonly permission: 'default' | 'granted' | 'denied'
  new (
    title: string,
    options?: {
      readonly body?: string
      readonly tag?: string
      readonly data?: unknown
    },
  ): BrowserNotificationInstance
}

export interface BrowserLocationLike {
  readonly origin?: string
  readonly protocol?: string
  readonly hostname?: string
  readonly href?: string
}

export interface BrowserNotificationEnv {
  readonly Notification?: BrowserNotificationCtor
  readonly location?: BrowserLocationLike
  readonly window?: {
    readonly focus?: () => void
    readonly location?: BrowserLocationLike
  }
  readonly navigator?: {
    readonly serviceWorker?: ServiceWorkerContainerLike
  }
}

export interface DisplaySystemNotificationInput {
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly data?: NotificationClickPayload
  readonly onClick?: (payload?: NotificationClickPayload) => void
  readonly preferServiceWorker?: boolean
  readonly preferServiceWorkerIfReady?: boolean
  readonly isStillAllowed?: () => boolean
}

export type DisplaySystemNotificationResult =
  | { readonly ok: true; readonly method: 'notification' | 'service-worker' }
  | { readonly ok: false; readonly reason: string }

export type EnsureNotificationWorkerResult =
  | {
      readonly ok: true
      readonly registration: ServiceWorkerRegistrationLike
      readonly status: 'existing' | 'registered'
    }
  | {
      readonly ok: false
      readonly reason:
        | 'unsupported'
        | 'insecure-origin'
        | 'foreign-worker-present'
        | 'registration-failed'
    }

export type UnregisterNotificationWorkerResult =
  | { readonly ok: true; readonly unregistered: boolean; readonly reason?: 'not-found' }
  | {
      readonly ok: false
      readonly unregistered: false
      readonly reason:
        | 'unsupported'
        | 'insecure-origin'
        | 'foreign-worker-present'
        | 'unregister-unavailable'
        | 'unregister-failed'
    }

const KIND_RE = /^[a-z0-9-]{1,32}$/
const EVENT_ID_RE = /^[A-Za-z0-9:._-]{1,128}$/
const SESSION_ID_RE = /^[^\s\x00-\x1f]{1,256}$/
const SCOPE_KEY_RE = /^[0-9a-f]{16,64}$/
const CONTROL_CHAR_RE = /[\x00-\x1f]/

function parseUrlSafe(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

function resolveEnv(env?: BrowserNotificationEnv): BrowserNotificationEnv {
  return env ?? (globalThis as unknown as BrowserNotificationEnv)
}

function resolveLocationOrigin(env: BrowserNotificationEnv): string | undefined {
  const loc = env.location ?? env.window?.location
  if (!loc) return undefined
  if (typeof loc.origin === 'string' && loc.origin.length > 0 && loc.origin !== 'null') {
    return loc.origin
  }
  if (typeof loc.href === 'string' && loc.href.length > 0) {
    const parsed = parseUrlSafe(loc.href)
    if (parsed && parsed.origin !== 'null') return parsed.origin
  }
  return undefined
}

/**
 * Service Workers may only be registered on `https:` or loopback HTTP origins
 * (`localhost`, `127.0.0.1`, `[::1]`) and never on `file:` origins.
 */
export function isEligibleServiceWorkerOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null') return false
  const parsed = parseUrlSafe(origin)
  if (!parsed || parsed.origin === 'null') return false
  if (parsed.protocol === 'file:') return false
  if (parsed.protocol === 'https:') return true
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  }
  return false
}

/**
 * Strip any unexpected or sensitive fields from a notification click payload
 * before passing it to the OS / Service Worker notification `data` slot.
 */
const MAX_RETAINED_NOTIFICATIONS = 64
const retainedNotifications = new Set<BrowserNotificationInstance>()

function retainNotificationInstance(notice: BrowserNotificationInstance): void {
  if (retainedNotifications.size >= MAX_RETAINED_NOTIFICATIONS) {
    const oldest = retainedNotifications.values().next().value
    if (oldest) {
      retainedNotifications.delete(oldest)
    }
  }
  retainedNotifications.add(notice)
}

function releaseNotificationInstance(notice: BrowserNotificationInstance): void {
  retainedNotifications.delete(notice)
}

/** @internal Test helper returning the count of currently retained desktop Notification instances. */
export function getRetainedNotificationCount(): number {
  return retainedNotifications.size
}

function isValidClickBehaviorHint(value: unknown): value is NotificationClickBehaviorHint {
  return (
    value === 'reuse-session-tab' ||
    value === 'reuse-recent-dsh-tab' ||
    value === 'always-new-tab'
  )
}

export function sanitizeNotificationClickPayload(
  payload: NotificationClickPayload | undefined,
): NotificationClickPayload | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  if (payload.plugin !== 'dsh-notification') return undefined
  if (typeof payload.kind !== 'string' || !KIND_RE.test(payload.kind)) return undefined
  if (
    typeof payload.clickId !== 'string' ||
    payload.clickId.trim().length === 0 ||
    payload.clickId.length > 128 ||
    CONTROL_CHAR_RE.test(payload.clickId)
  ) {
    return undefined
  }

  return {
    plugin: 'dsh-notification',
    kind: payload.kind,
    clickId: payload.clickId,
    ...(typeof payload.eventId === 'string' && EVENT_ID_RE.test(payload.eventId)
      ? { eventId: payload.eventId }
      : {}),
    ...(typeof payload.sessionId === 'string' && SESSION_ID_RE.test(payload.sessionId)
      ? { sessionId: payload.sessionId }
      : {}),
    ...(typeof payload.scopeKey === 'string' && SCOPE_KEY_RE.test(payload.scopeKey)
      ? { scopeKey: payload.scopeKey }
      : {}),
    ...(typeof payload.isTest === 'boolean' ? { isTest: payload.isTest } : {}),
    ...(isValidClickBehaviorHint(payload.clickBehavior)
      ? { clickBehavior: payload.clickBehavior }
      : {}),
  }
}

function isOwnedScriptUrl(scriptURL: unknown, expectedOrigin: string): boolean {
  const parsed = parseUrlSafe(scriptURL)
  if (!parsed) return false
  return parsed.origin === expectedOrigin && parsed.pathname === NOTIFICATION_SW_PATH
}

function isExactNotificationScope(scope: unknown, expectedOrigin: string): boolean {
  const parsed = parseUrlSafe(scope)
  if (!parsed) return false
  return parsed.href === `${expectedOrigin}${NOTIFICATION_SW_SCOPE}`
}

/**
 * Strictly verify that a Service Worker registration belongs to `dsh-notification`:
 * - Exact same `origin`
 * - Exact narrow scope `${origin}/dsh-notification/`
 * - At least one worker (`active`, `waiting`, or `installing`) is present and
 *   EVERY present worker points to `${origin}/dsh-notification/sw.js`.
 */
export function isOwnedServiceWorkerRegistration(
  reg: ServiceWorkerRegistrationLike | null | undefined,
  origin: string,
): boolean {
  if (!reg || typeof reg !== 'object') return false
  const parsedOrigin = parseUrlSafe(origin)
  if (!parsedOrigin || parsedOrigin.origin === 'null') return false
  const expectedOrigin = parsedOrigin.origin

  if (!isExactNotificationScope(reg.scope, expectedOrigin)) return false

  const workers = [reg.active, reg.waiting, reg.installing].filter(
    (worker): worker is ServiceWorkerLike => worker !== null && worker !== undefined,
  )
  if (workers.length === 0) return false

  return workers.every((worker) => isOwnedScriptUrl(worker.scriptURL, expectedOrigin))
}

/**
 * Check that a registration is BOTH owned by `dsh-notification` AND has an
 * active worker capable of calling `showNotification()`.
 */
export function isOwnedActiveServiceWorkerRegistration(
  reg: ServiceWorkerRegistrationLike | null | undefined,
  origin: string,
): boolean {
  if (!isOwnedServiceWorkerRegistration(reg, origin)) return false
  if (!reg?.active) return false
  if (reg.active.state === 'redundant' || reg.active.state === 'installing' || reg.active.state === 'installed') {
    return false
  }
  return typeof reg.showNotification === 'function'
}

/**
 * Ensure the narrowly scoped `dsh-notification` Service Worker is registered.
 *
 * Never overwrites, unregisters, or borrows a foreign Service Worker occupying
 * `/dsh-notification/` or with ambiguous scope. When a foreign worker occupies
 * a strictly broader parent scope (e.g. root `/` for an independent PWA plugin),
 * registers our non-overlapping narrow scope `/dsh-notification/` without touching `/`.
 */
export async function ensureOwnedNotificationWorker(
  env?: BrowserNotificationEnv,
): Promise<EnsureNotificationWorkerResult> {
  const resolvedEnv = resolveEnv(env)
  const nav = resolvedEnv.navigator
  if (!nav || !('serviceWorker' in nav) || !nav.serviceWorker) {
    return { ok: false, reason: 'unsupported' }
  }
  const swContainer = nav.serviceWorker
  if (typeof swContainer.getRegistration !== 'function' || typeof swContainer.register !== 'function') {
    return { ok: false, reason: 'unsupported' }
  }

  const origin = resolveLocationOrigin(resolvedEnv)
  if (!isEligibleServiceWorkerOrigin(origin) || !origin) {
    return { ok: false, reason: 'insecure-origin' }
  }
  const normalizedOrigin = new URL(origin).origin

  let existing: ServiceWorkerRegistrationLike | undefined
  try {
    existing = await swContainer.getRegistration(NOTIFICATION_SW_SCOPE)
  } catch {
    return { ok: false, reason: 'registration-failed' }
  }

  if (existing) {
    if (isOwnedServiceWorkerRegistration(existing, normalizedOrigin)) {
      if (typeof existing.update === 'function') {
        void Promise.resolve(existing.update()).catch(() => {
          // Best-effort SW script update check on upgrade; never block registration reuse.
        })
      }
      return { ok: true, registration: existing, status: 'existing' }
    }
    const existingScope = parseUrlSafe(existing.scope)
    // Fail closed if scope is missing/unparseable or occupies our exact scope.
    if (
      !existingScope ||
      existingScope.origin !== normalizedOrigin ||
      existingScope.pathname === NOTIFICATION_SW_SCOPE ||
      existingScope.pathname === NOTIFICATION_SW_SCOPE.slice(0, -1)
    ) {
      return { ok: false, reason: 'foreign-worker-present' }
    }
    // Existing registration belongs to a strictly different parent scope (e.g. `/` PWA).
    // Proceeding to register our narrow `/dsh-notification/` scope does not overwrite it.
  }

  try {
    const registered = await swContainer.register(NOTIFICATION_SW_PATH, {
      scope: NOTIFICATION_SW_SCOPE,
    })
    if (!isOwnedServiceWorkerRegistration(registered, normalizedOrigin)) {
      return { ok: false, reason: 'foreign-worker-present' }
    }
    return { ok: true, registration: registered, status: 'registered' }
  } catch {
    return { ok: false, reason: 'registration-failed' }
  }
}

/**
 * Unregister the `dsh-notification` Service Worker during explicit cleanup or
 * teardown. Never unregisters a registration not owned by `dsh-notification`.
 */
export async function unregisterOwnedNotificationWorker(
  env?: BrowserNotificationEnv,
): Promise<UnregisterNotificationWorkerResult> {
  const resolvedEnv = resolveEnv(env)
  const nav = resolvedEnv.navigator
  if (!nav || !('serviceWorker' in nav) || !nav.serviceWorker) {
    return { ok: false, unregistered: false, reason: 'unsupported' }
  }
  const swContainer = nav.serviceWorker
  if (typeof swContainer.getRegistration !== 'function') {
    return { ok: false, unregistered: false, reason: 'unsupported' }
  }

  const origin = resolveLocationOrigin(resolvedEnv)
  if (!isEligibleServiceWorkerOrigin(origin) || !origin) {
    return { ok: false, unregistered: false, reason: 'insecure-origin' }
  }
  const normalizedOrigin = new URL(origin).origin

  let reg: ServiceWorkerRegistrationLike | undefined
  try {
    reg = await swContainer.getRegistration(NOTIFICATION_SW_SCOPE)
  } catch {
    return { ok: false, unregistered: false, reason: 'unregister-failed' }
  }

  if (!reg) {
    return { ok: true, unregistered: false, reason: 'not-found' }
  }

  if (!isOwnedServiceWorkerRegistration(reg, normalizedOrigin)) {
    return { ok: false, unregistered: false, reason: 'foreign-worker-present' }
  }

  if (typeof reg.unregister !== 'function') {
    return { ok: false, unregistered: false, reason: 'unregister-unavailable' }
  }

  try {
    const removed = await reg.unregister()
    return { ok: true, unregistered: Boolean(removed) }
  } catch {
    return { ok: false, unregistered: false, reason: 'unregister-failed' }
  }
}

async function displayViaOwnedServiceWorker(
  input: DisplaySystemNotificationInput,
  safeData: NotificationClickPayload | undefined,
  env: BrowserNotificationEnv,
  NotificationCtor: BrowserNotificationCtor,
): Promise<DisplaySystemNotificationResult> {
  if (input.isStillAllowed?.() === false) {
    return { ok: false, reason: 'not-allowed' }
  }
  if (NotificationCtor.permission !== 'granted') {
    return { ok: false, reason: 'permission-not-granted' }
  }

  const swContainer = env.navigator?.serviceWorker
  if (!swContainer || typeof swContainer.getRegistration !== 'function') {
    return { ok: false, reason: 'service-worker-unavailable' }
  }

  const origin = resolveLocationOrigin(env)
  if (!isEligibleServiceWorkerOrigin(origin) || !origin) {
    return { ok: false, reason: 'service-worker-unavailable' }
  }
  const normalizedOrigin = new URL(origin).origin

  let reg: ServiceWorkerRegistrationLike | undefined
  try {
    reg = await swContainer.getRegistration(NOTIFICATION_SW_SCOPE)
  } catch {
    return { ok: false, reason: 'service-worker-unavailable' }
  }

  // Re-verify immediately after async registration lookup before OS display.
  if (input.isStillAllowed?.() === false) {
    return { ok: false, reason: 'not-allowed' }
  }
  if (NotificationCtor.permission !== 'granted') {
    return { ok: false, reason: 'permission-not-granted' }
  }

  if (!reg) {
    return { ok: false, reason: 'service-worker-unavailable' }
  }
  if (!isOwnedServiceWorkerRegistration(reg, normalizedOrigin)) {
    return { ok: false, reason: 'foreign-worker-present' }
  }
  if (!isOwnedActiveServiceWorkerRegistration(reg, normalizedOrigin) || typeof reg.showNotification !== 'function') {
    return { ok: false, reason: 'service-worker-not-active' }
  }

  try {
    await reg.showNotification(input.title, {
      body: input.body,
      tag: input.tag,
      ...(safeData ? { data: safeData } : {}),
    })
    return { ok: true, method: 'service-worker' }
  } catch {
    return { ok: false, reason: 'service-worker-show-failed' }
  }
}

/**
 * Display a browser/OS system notification on the current device.
 *
 * - Re-checks `Notification.permission === 'granted'` and `isStillAllowed()`
 *   immediately before display.
 * - Desktop path: `new Notification(title, { body, tag, data })` with a
 *   fire-once click handler.
 * - Android / fallback path (`preferServiceWorker: true` or when `new Notification()`
 *   throws): displays ONLY through an owned, active `/dsh-notification/sw.js`
 *   registration; never borrows foreign registrations or fakes success.
 */
export async function displaySystemNotification(
  input: DisplaySystemNotificationInput,
  env?: BrowserNotificationEnv,
): Promise<DisplaySystemNotificationResult> {
  const resolvedEnv = resolveEnv(env)

  if (input.isStillAllowed?.() === false) {
    return { ok: false, reason: 'not-allowed' }
  }

  const NotificationCtor = resolvedEnv.Notification
  if (!NotificationCtor) {
    return { ok: false, reason: 'unsupported' }
  }
  if (NotificationCtor.permission !== 'granted') {
    return { ok: false, reason: 'permission-not-granted' }
  }

  const safeData = sanitizeNotificationClickPayload(input.data)

  if (input.preferServiceWorker) {
    return displayViaOwnedServiceWorker(input, safeData, resolvedEnv, NotificationCtor)
  }

  if (input.preferServiceWorkerIfReady) {
    const swResult = await displayViaOwnedServiceWorker(input, safeData, resolvedEnv, NotificationCtor)
    if (
      swResult.ok ||
      swResult.reason === 'not-allowed' ||
      swResult.reason === 'permission-not-granted'
    ) {
      return swResult
    }
  }

  try {
    if (input.isStillAllowed?.() === false) {
      return { ok: false, reason: 'not-allowed' }
    }
    if (NotificationCtor.permission !== 'granted') {
      return { ok: false, reason: 'permission-not-granted' }
    }

    const notice = new NotificationCtor(input.title, {
      body: input.body,
      tag: input.tag,
      ...(safeData ? { data: safeData } : {}),
    })

    // Keep desktop Notification instances strongly referenced until dismissed/clicked
    // so V8 GC cannot drop the `onclick` handler while the toast is visible in OS Action Center.
    retainNotificationInstance(notice)

    let handledClick = false
    const release = () => {
      releaseNotificationInstance(notice)
    }
    notice.onclose = release
    notice.onerror = release
    notice.onclick = () => {
      release()
      if (handledClick) return
      handledClick = true
      try {
        input.onClick?.(safeData)
      } catch {
        // Keep notification close resilient even if caller click handler throws.
      }
      try {
        notice.close()
      } catch {
        // Ignore close errors on already-dismissed notifications.
      }
    }

    return { ok: true, method: 'notification' }
  } catch {
    return displayViaOwnedServiceWorker(input, safeData, resolvedEnv, NotificationCtor)
  }
}
