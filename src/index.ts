/**
 * Host entry for the dsh-notification plugin bundle.
 *
 * Reuses DSH's authenticated `ctx.connection.rpc.handle` channel so every
 * request passes DSH's Host/Origin trust fence and credential verification,
 * carries a fixed server-minted `peer.principal`, and replies only to the
 * requesting page.
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcHandler, ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  NOTIFICATION_CONTEXT_KIND,
  NOTIFICATION_TEST_KIND,
  PLUGIN_ID,
  RPC_CHANNEL,
  RPC_ENDPOINTS,
  parseContextRequest,
  parseTestRequest,
} from './protocol.ts'

export const name = PLUGIN_ID

export interface MinimalPeer {
  readonly principal: Record<string, unknown>
  readonly signal?: AbortSignal
}

export interface HostRpcOptions {
  /** Stable host instance discriminator (never sent raw to clients). */
  readonly instanceSalt?: string
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`
}

/**
 * Derive a non-secret, deterministic scope key for isolating per-device
 * browser preferences across different authenticated principals and host instances.
 */
export function computeScopeKey(principal: Record<string, unknown>, instanceSalt: string): string {
  return createHash('sha256')
    .update('dsh-notification:scope:v1\0')
    .update(instanceSalt)
    .update('\0')
    .update(canonicalize(principal))
    .digest('hex')
    .slice(0, 24)
}

function rpcError(code: string, message: string): ConnectionRpcHandlerResult {
  return {
    ok: false,
    error: { code, message, details: {} },
  }
}

export type MinimalNotificationRpcHandler = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
  peer: MinimalPeer | undefined,
) => Promise<ConnectionRpcHandlerResult>

/**
 * Create the host RPC handler for `/dsh-notification`.
 * Separated for direct unit testing without starting an HTTP listener.
 */
export function createNotificationRpcHandler(options: HostRpcOptions = {}): MinimalNotificationRpcHandler {
  const instanceSalt = options.instanceSalt ?? (process.env.DSH_HOME || homedir())

  return async (endpoint, payload, signal, peer) => {
    if (signal.aborted) {
      return rpcError('dsh-notification/aborted', 'request was aborted')
    }
    if (!peer || typeof peer.principal !== 'object' || peer.principal === null || peer.signal?.aborted) {
      return rpcError('dsh-notification/unauthorized', 'authenticated peer is required')
    }

    if (endpoint === RPC_ENDPOINTS.CONTEXT) {
      const parsed = parseContextRequest(payload)
      if (!parsed.ok) return rpcError('dsh-notification/invalid-request', parsed.reason)
      const scopeKey = computeScopeKey(peer.principal, instanceSalt)
      return {
        ok: true,
        value: {
          kind: NOTIFICATION_CONTEXT_KIND,
          scopeKey,
        },
      }
    }

    if (endpoint === RPC_ENDPOINTS.TEST) {
      const parsed = parseTestRequest(payload)
      if (!parsed.ok) return rpcError('dsh-notification/invalid-request', parsed.reason)
      return {
        ok: true,
        value: {
          kind: NOTIFICATION_TEST_KIND,
          ...(parsed.value.requestId === undefined ? {} : { requestId: parsed.value.requestId }),
        },
      }
    }

    return rpcError('dsh-notification/not-found', `unknown endpoint: ${endpoint}`)
  }
}

/**
 * Mount the authenticated host RPC channel when `connection` and `webServer`
 * are available in the running profile. Profiles without a web server (e.g. TUI)
 * stay unaffected.
 */
export function apply(ctx: Context): void {
  const handler = createNotificationRpcHandler()

  ctx.inject(['connection', 'webServer'], (webCtx) => {
    const rpc = webCtx.connection?.rpc
    if (typeof rpc?.handle !== 'function') return
    webCtx.effect(() => {
      const adapted: ConnectionRpcHandler = (endpoint, payload, signal, peer) =>
        handler(endpoint, payload, signal, peer as unknown as MinimalPeer)
      return rpc.handle(RPC_CHANNEL, adapted)
    }, `${PLUGIN_ID}: host rpc`)
  })
}
