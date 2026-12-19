/**
 * Authenticated host round-trip and browser system notification display.
 */

import {
  RPC_CHANNEL,
  RPC_ENDPOINTS,
  parseContextReply,
  parseTestReply,
} from '../protocol.ts'

export interface RpcCallResult {
  readonly ok: boolean
  readonly value?: unknown
  readonly error?: { readonly code: string; readonly message: string }
}

export interface RpcCaller {
  call(
    channel: string,
    endpoint: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<RpcCallResult>
}

export interface DisplayNotificationInput {
  readonly title: string
  readonly body: string
  readonly tag: string
}

export type DisplayNotificationResult =
  | { readonly ok: true; readonly method: 'notification' | 'service-worker' }
  | { readonly ok: false; readonly reason: string }

export type TestNotificationOutcome =
  | { readonly ok: true; readonly stage: 'system-requested'; readonly method: 'notification' | 'service-worker' }
  | { readonly ok: false; readonly stage: 'cancelled' | 'host-failed' | 'invalid-reply' | 'not-allowed' | 'display-failed' }

export function createRequestId(): string {
  const randomUuid = globalThis.crypto?.randomUUID
  if (typeof randomUuid === 'function') {
    return randomUuid.call(globalThis.crypto)
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Fetch the non-secret scope key for the currently authenticated peer & host instance.
 */
export async function requestScopeKey(
  rpc: RpcCaller,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const res = await rpc.call(RPC_CHANNEL, RPC_ENDPOINTS.CONTEXT, {}, signal)
    if (signal?.aborted) return undefined
    if (!res.ok) return undefined
    return parseContextReply(res.value)?.scopeKey
  } catch {
    return undefined
  }
}

/**
 * Display a browser system notification on the current device.
 *
 * Uses `new Notification()` on desktop browsers; if direct construction throws
 * `TypeError` (common on Android Chrome), attempts `showNotification()` on an
 * existing same-origin active Service Worker registration without overwriting,
 * unregistering, or claiming any foreign registration.
 */
interface BrowserNotificationInstance {
  onclick: (() => void) | null
  close(): void
}

interface BrowserNotificationCtor {
  readonly permission: 'default' | 'granted' | 'denied'
  new (title: string, options?: { body?: string; tag?: string }): BrowserNotificationInstance
}

interface BrowserNotificationGlobals {
  readonly Notification?: BrowserNotificationCtor
  readonly window?: { focus?: () => void }
  readonly navigator?: {
    readonly serviceWorker?: {
      getRegistration?: () => Promise<{ showNotification?: (title: string, options?: { body?: string; tag?: string }) => Promise<void> } | undefined>
    }
  }
}

export async function displayBrowserNotification(
  input: DisplayNotificationInput,
): Promise<DisplayNotificationResult> {
  const globals = globalThis as unknown as BrowserNotificationGlobals
  const NotificationCtor = globals.Notification
  if (!NotificationCtor || NotificationCtor.permission !== 'granted') {
    return { ok: false, reason: 'permission-not-granted' }
  }

  try {
    const notice = new NotificationCtor(input.title, {
      body: input.body,
      tag: input.tag,
    })
    notice.onclick = () => {
      try {
        globals.window?.focus?.()
      } catch {
        // Browsers may disallow window.focus(); never open extra tabs as a fallback.
      }
      notice.close()
    }
    return { ok: true, method: 'notification' }
  } catch (error) {
    // Some mobile browsers require ServiceWorkerRegistration.showNotification().
    const swContainer = globals.navigator?.serviceWorker
    if (swContainer && typeof swContainer.getRegistration === 'function') {
      try {
        const reg = await swContainer.getRegistration()
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(input.title, {
            body: input.body,
            tag: input.tag,
          })
          return { ok: true, method: 'service-worker' }
        }
      } catch {
        // Fall through and report display failure honestly.
      }
    }
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'notification-display-failed',
    }
  }
}

/**
 * Perform one authenticated test-notification round-trip with the host and
 * display a single system notification only on the requesting page.
 */
export async function sendTestNotification(options: {
  readonly rpc: RpcCaller
  readonly requestId?: string
  readonly title: string
  readonly body: string
  readonly signal?: AbortSignal
  readonly isStillAllowed: () => boolean
  readonly displayNotification?: (input: DisplayNotificationInput) => Promise<DisplayNotificationResult>
}): Promise<TestNotificationOutcome> {
  if (options.signal?.aborted) return { ok: false, stage: 'cancelled' }
  if (!options.isStillAllowed()) return { ok: false, stage: 'not-allowed' }

  const requestId = options.requestId ?? createRequestId()
  let response: RpcCallResult
  try {
    response = await options.rpc.call(
      RPC_CHANNEL,
      RPC_ENDPOINTS.TEST,
      { requestId },
      options.signal,
    )
  } catch {
    if (options.signal?.aborted) return { ok: false, stage: 'cancelled' }
    return { ok: false, stage: 'host-failed' }
  }

  if (options.signal?.aborted) return { ok: false, stage: 'cancelled' }
  if (!response.ok) return { ok: false, stage: 'host-failed' }

  const reply = parseTestReply(response.value, requestId)
  if (!reply) return { ok: false, stage: 'invalid-reply' }

  // Re-verify permission, device toggle, and active identity before displaying.
  if (!options.isStillAllowed()) return { ok: false, stage: 'not-allowed' }

  const display = options.displayNotification ?? displayBrowserNotification
  const shown = await display({
    title: options.title,
    body: options.body,
    tag: `dsh-notification-test:${requestId}`,
  })

  if (!shown.ok) return { ok: false, stage: 'display-failed' }
  return { ok: true, stage: 'system-requested', method: shown.method }
}
