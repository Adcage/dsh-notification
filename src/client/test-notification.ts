/**
 * Authenticated host round-trip and browser system notification display.
 */

import {
  RPC_CHANNEL,
  RPC_ENDPOINTS,
  parseContextReply,
  parseTestReply,
} from '../protocol.ts'
import {
  displaySystemNotification,
  type BrowserNotificationEnv,
} from './browser-notification.ts'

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
 * Delegates to the shared `displaySystemNotification` engine so both test
 * notifications and business notifications enforce the exact same strict
 * Service Worker ownership guard. Clicking a test notification attempts to
 * focus only the originating test page and never opens extra tabs.
 */
export async function displayBrowserNotification(
  input: DisplayNotificationInput,
  env?: BrowserNotificationEnv,
  isStillAllowed?: () => boolean,
): Promise<DisplayNotificationResult> {
  const resolvedEnv = env ?? (globalThis as unknown as BrowserNotificationEnv)
  const clickId = input.tag.startsWith('dsh-notification-test:')
    ? input.tag.slice('dsh-notification-test:'.length) || createRequestId()
    : createRequestId()

  return displaySystemNotification(
    {
      title: input.title,
      body: input.body,
      tag: input.tag,
      data: {
        plugin: 'dsh-notification',
        kind: 'test',
        clickId,
        isTest: true,
      },
      preferServiceWorkerIfReady: true,
      isStillAllowed,
      onClick: () => {
        try {
          resolvedEnv.window?.focus?.()
        } catch {
          // Browsers may disallow window.focus(); never open extra tabs as a fallback.
        }
      },
    },
    resolvedEnv,
  )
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

  const payload: DisplayNotificationInput = {
    title: options.title,
    body: options.body,
    tag: `dsh-notification-test:${requestId}`,
  }
  const shown = options.displayNotification
    ? await options.displayNotification(payload)
    : await displayBrowserNotification(payload, undefined, options.isStillAllowed)

  if (!shown.ok) return { ok: false, stage: 'display-failed' }
  return { ok: true, stage: 'system-requested', method: shown.method }
}
