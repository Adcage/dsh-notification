/**
 * Host entry for the dsh-notification plugin bundle.
 *
 * Reuses DSH's authenticated `ctx.connection.rpc.handle` channel so every
 * request passes DSH's Host/Origin trust fence and credential verification,
 * carries a fixed server-minted `peer.principal`, and replies only to the
 * requesting page. Passively observes host session events and wait requests
 * without mutating DSH state or loading session history, and serves the
 * narrowly scoped notification Service Worker at `/dsh-notification/sw.js`.
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { ConnectionRpcHandler, ConnectionRpcHandlerResult } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import z from '@deepseek-ai/schemastery'
import { createNotificationWorkerRoute } from './host/notification-worker.ts'
import {
  HostNotificationEventTracker,
  canPeerReadSession,
  type HostSessionEventLike,
  type HostSessionLike,
  type HostSessionMeta,
  type RemoteAccessLike,
  type UserQuestionItemLike,
} from './host/session-events.ts'
import { formatPreviewText } from './notification-content.ts'
import { MAX_PREVIEW_LENGTH, MIN_PREVIEW_LENGTH } from './notification-event.ts'
import {
  CLICK_BEHAVIOR_VALUES,
  DEFAULT_EVENT_RULES,
  DEFAULT_PREVIEW_LENGTH,
  EVENT_NOTIFY_MODES,
  NOTIFY_WHEN_VALUES,
} from './notification-policy.ts'
import {
  NOTIFICATION_CONTEXT_KIND,
  NOTIFICATION_EVENTS_KIND,
  NOTIFICATION_EVENT_DETAIL_KIND,
  NOTIFICATION_SESSION_ACCESS_KIND,
  NOTIFICATION_TEST_KIND,
  PLUGIN_ID,
  RPC_CHANNEL,
  RPC_ENDPOINTS,
  parseContextRequest,
  parseEventDetailRequest,
  parsePollRequest,
  parseSessionAccessRequest,
  parseTestRequest,
} from './protocol.ts'

export const name = PLUGIN_ID

const eventMode = z.union(EVENT_NOTIFY_MODES)

export const Config = z.object({
  when: z.union(NOTIFY_WHEN_VALUES).default('not-viewing-session').volatile(),
  showWorkspaceName: z.boolean().default(true).volatile(),
  showPreview: z.boolean().default(true).volatile(),
  previewLength: z.natural().min(MIN_PREVIEW_LENGTH).max(MAX_PREVIEW_LENGTH).default(DEFAULT_PREVIEW_LENGTH).volatile(),
  hideContent: z.boolean().default(false).volatile(),
  clickBehavior: z.union(CLICK_BEHAVIOR_VALUES).default('reuse-session-tab').volatile(),
  events: z
    .object({
      completed: eventMode.default(DEFAULT_EVENT_RULES.completed),
      failed: eventMode.default(DEFAULT_EVENT_RULES.failed),
      stopped: eventMode.default(DEFAULT_EVENT_RULES.stopped),
      question: eventMode.default(DEFAULT_EVENT_RULES.question),
      approval: eventMode.default(DEFAULT_EVENT_RULES.approval),
      'plan-review': eventMode.default(DEFAULT_EVENT_RULES['plan-review']),
    })
    .default({ ...DEFAULT_EVENT_RULES })
    .volatile(),
})

export interface MinimalPeer {
  readonly principal: Record<string, unknown>
  readonly signal?: AbortSignal
}

export interface HostRpcOptions {
  /** Stable host instance discriminator (never sent raw to clients). */
  readonly instanceSalt?: string
  /** Optional host event tracker powering `poll` and `event-detail` endpoints. */
  readonly tracker?: HostNotificationEventTracker
  /** Optional host access-control service for non-owner session checks. */
  readonly remoteAccess?: RemoteAccessLike
  /** Optional synchronous session existence check for `session-access`. */
  readonly sessionExists?: (sessionId: string) => boolean
}

interface SettingsServiceLike {
  configure?(presentation: { auto?: boolean }, owner?: Fiber): () => void
}

interface SessionStoreLike {
  get?(sessionId: string): HostSessionLike | undefined
}

interface SessionTitleServiceLike {
  get?(session: HostSessionLike): { readonly title?: unknown } | undefined
}

interface SessionProjectionsLike {
  snapshot?(
    session: HostSessionLike,
    keys?: ReadonlySet<string>,
  ): { readonly values?: { readonly title?: unknown } } | undefined
}

interface WorkspaceLike {
  readonly path?: unknown
  readonly title?: unknown
  readonly sessionIds?: readonly unknown[]
}

interface WorkspaceRegistryLike {
  list?(): readonly WorkspaceLike[]
}

interface ExtractedAgentSession {
  readonly sessionId: string
  readonly origin?: string
  readonly cwd?: string
}

const TITLE_PROJECTION_KEYS: ReadonlySet<string> = new Set(['title'])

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

/**
 * Derive a non-secret, deterministic host instance key for event identity.
 * Never exposes the raw `DSH_HOME` or home directory path.
 */
function computeInstanceKey(instanceSalt: string): string {
  return createHash('sha256')
    .update('dsh-notification:instance:v1\0')
    .update(instanceSalt)
    .digest('hex')
    .slice(0, 24)
}

function rpcError(code: string, message: string): ConnectionRpcHandlerResult {
  return {
    ok: false,
    error: { code, message, details: {} },
  }
}

/**
 * Combine two AbortSignals without retaining listeners on long-lived peer signals.
 */
function combineAbortSignals(
  requestSignal: AbortSignal,
  peerSignal?: AbortSignal,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  if (!peerSignal || peerSignal === requestSignal) {
    return { signal: requestSignal, cleanup: () => {} }
  }
  if (requestSignal.aborted) {
    return { signal: requestSignal, cleanup: () => {} }
  }
  if (peerSignal.aborted) {
    return { signal: peerSignal, cleanup: () => {} }
  }

  const controller = new AbortController()
  const onAbort = () => {
    controller.abort()
  }
  requestSignal.addEventListener('abort', onAbort, { once: true })
  peerSignal.addEventListener('abort', onAbort, { once: true })

  return {
    signal: controller.signal,
    cleanup: () => {
      requestSignal.removeEventListener('abort', onAbort)
      peerSignal.removeEventListener('abort', onAbort)
    },
  }
}

function readOptionalService<T>(ctx: Context, key: string): T | undefined {
  try {
    const withGet = ctx as unknown as { get?: (name: string, strict?: boolean) => unknown }
    if (typeof withGet.get === 'function') {
      return withGet.get(key, true) as T | undefined
    }
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined
  } catch {
    return undefined
  }
}

function normalizeNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeComparablePath(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length <= 1) return trimmed
  return trimmed.replace(/[\\/]+$/, '')
}

function asAbortSignal(value: unknown): AbortSignal | undefined {
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { aborted?: unknown }).aborted === 'boolean' &&
    typeof (value as { addEventListener?: unknown }).addEventListener === 'function'
  ) {
    return value as AbortSignal
  }
  return undefined
}

function subscribeHostEvent(
  ctx: Context,
  eventName: string,
  listener: (...args: any[]) => unknown,
): (() => void) | undefined {
  const onFn = (ctx as unknown as { on?: (event: string, fn: (...args: any[]) => unknown) => unknown }).on
  if (typeof onFn !== 'function') return undefined
  const disposer = onFn.call(ctx, eventName, listener)
  return typeof disposer === 'function' ? () => { (disposer as () => void)() } : undefined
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

    if (endpoint === RPC_ENDPOINTS.POLL) {
      const parsed = parsePollRequest(payload)
      if (!parsed.ok) return rpcError('dsh-notification/invalid-request', parsed.reason)
      if (!options.tracker) {
        return {
          ok: true,
          value: {
            kind: NOTIFICATION_EVENTS_KIND,
            cursor: 0,
            events: [],
          },
        }
      }

      const combined = combineAbortSignals(signal, peer.signal)
      try {
        const { cursor, events } = await options.tracker.pollForPeer(
          peer.principal,
          parsed.value,
          combined.signal,
        )
        return {
          ok: true,
          value: {
            kind: NOTIFICATION_EVENTS_KIND,
            cursor,
            events,
          },
        }
      } finally {
        combined.cleanup()
      }
    }

    if (endpoint === RPC_ENDPOINTS.EVENT_DETAIL) {
      const parsed = parseEventDetailRequest(payload)
      if (!parsed.ok) return rpcError('dsh-notification/invalid-request', parsed.reason)
      if (!options.tracker) {
        return {
          ok: true,
          value: {
            kind: NOTIFICATION_EVENT_DETAIL_KIND,
            eventId: parsed.value.eventId,
            active: false,
          },
        }
      }

      const res = options.tracker.getEventDetailForPeer(
        peer.principal,
        parsed.value,
        (raw, maxLen) => formatPreviewText(raw, maxLen),
      )
      if (!res.ok) {
        return rpcError(res.code, 'access denied')
      }
      return {
        ok: true,
        value: res.value,
      }
    }

    if (endpoint === RPC_ENDPOINTS.SESSION_ACCESS) {
      const parsed = parseSessionAccessRequest(payload)
      if (!parsed.ok) return rpcError('dsh-notification/invalid-request', parsed.reason)

      let allowed = canPeerReadSession(
        peer.principal,
        parsed.value.sessionId,
        'completed',
        options.remoteAccess,
      )
      if (allowed && options.sessionExists) {
        try {
          allowed = Boolean(options.sessionExists(parsed.value.sessionId))
        } catch {
          allowed = false
        }
      }

      return {
        ok: true,
        value: {
          kind: NOTIFICATION_SESSION_ACCESS_KIND,
          sessionId: parsed.value.sessionId,
          allowed,
        },
      }
    }

    return rpcError('dsh-notification/not-found', `unknown endpoint: ${endpoint}`)
  }
}

/**
 * Mount passive host session tracking, authenticated `/dsh-notification` RPC,
 * `/dsh-notification/sw.js` route, and custom settings presentation when their
 * respective optional host services are available. Profiles without a web
 * server (e.g. TUI/headless/Electron) stay unaffected.
 */
export function apply(ctx: Context): void {
  const instanceSalt = process.env.DSH_HOME || homedir()

  // Suppress DSH's auto-generated settings form; the custom settings UI owns presentation.
  ctx.inject(['settings'], (child) => {
    const settings = (child as unknown as { settings?: SettingsServiceLike }).settings
    const configure = settings?.configure
    if (typeof configure === 'function') {
      child.effect(
        () => configure.call(settings, { auto: false }, ctx.fiber),
        `${PLUGIN_ID}: settings-auto-off`,
      )
    }
  })

  // Track optional remoteAccess dynamically; clearing on dispose preserves fail-closed behavior.
  let currentRemoteAccess: RemoteAccessLike | undefined
  const dynamicRemoteAccess: RemoteAccessLike = {
    decide(request) {
      return typeof currentRemoteAccess?.decide === 'function'
        ? currentRemoteAccess.decide(request)
        : undefined
    },
  }

  ctx.inject(['remoteAccess'], (raCtx) => {
    const candidate = (raCtx as unknown as { remoteAccess?: RemoteAccessLike }).remoteAccess
    if (!candidate || typeof candidate.decide !== 'function') return
    raCtx.effect(() => {
      currentRemoteAccess = candidate
      return () => {
        if (currentRemoteAccess === candidate) {
          currentRemoteAccess = undefined
        }
      }
    }, `${PLUGIN_ID}: remote-access`)
  })

  const resolveSessionMeta = (sessionId: string, cwd?: string): HostSessionMeta | undefined => {
    let liveSession: HostSessionLike | undefined
    const sessions = readOptionalService<SessionStoreLike>(ctx, 'sessions')
    if (typeof sessions?.get === 'function') {
      try {
        liveSession = sessions.get(sessionId)
      } catch {
        liveSession = undefined
      }
    }

    const effectiveCwd =
      normalizeNonEmptyString(cwd) ?? normalizeNonEmptyString(liveSession?.header?.cwd)

    let title: string | undefined
    if (liveSession) {
      const sessionTitle = readOptionalService<SessionTitleServiceLike>(ctx, 'sessionTitle')
      if (typeof sessionTitle?.get === 'function') {
        try {
          title = normalizeNonEmptyString(sessionTitle.get(liveSession)?.title)
        } catch {
          title = undefined
        }
      }

      if (title === undefined) {
        const sessionProjections = readOptionalService<SessionProjectionsLike>(ctx, 'sessionProjections')
        if (typeof sessionProjections?.snapshot === 'function') {
          try {
            title = normalizeNonEmptyString(
              sessionProjections.snapshot(liveSession, TITLE_PROJECTION_KEYS)?.values?.title,
            )
          } catch {
            title = undefined
          }
        }
      }
    }

    let workspaceName: string | undefined
    const workspaceRegistry = readOptionalService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
    if (typeof workspaceRegistry?.list === 'function') {
      try {
        const workspaces = workspaceRegistry.list()
        if (Array.isArray(workspaces)) {
          for (const ws of workspaces) {
            if (Array.isArray(ws?.sessionIds) && ws.sessionIds.includes(sessionId)) {
              workspaceName = normalizeNonEmptyString(ws.title)
              if (workspaceName !== undefined) break
            }
          }
          if (workspaceName === undefined && effectiveCwd !== undefined) {
            const targetPath = normalizeComparablePath(effectiveCwd)
            for (const ws of workspaces) {
              const wsPath = normalizeNonEmptyString(ws?.path)
              if (wsPath !== undefined && normalizeComparablePath(wsPath) === targetPath) {
                workspaceName = normalizeNonEmptyString(ws.title)
                if (workspaceName !== undefined) break
              }
            }
          }
        }
      } catch {
        workspaceName = undefined
      }
    }

    if (title === undefined && workspaceName === undefined) return undefined
    return {
      ...(title === undefined ? {} : { title }),
      ...(workspaceName === undefined ? {} : { workspaceName }),
    }
  }

  const sessionExists = (sessionId: string): boolean => {
    const sessions = readOptionalService<SessionStoreLike>(ctx, 'sessions')
    if (typeof sessions?.get === 'function') {
      try {
        if (sessions.get(sessionId) !== undefined) return true
      } catch {
        // Fall through to workspace registry check.
      }
    }

    const workspaceRegistry = readOptionalService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
    if (typeof workspaceRegistry?.list === 'function') {
      try {
        const workspaces = workspaceRegistry.list()
        if (Array.isArray(workspaces)) {
          for (const ws of workspaces) {
            if (Array.isArray(ws?.sessionIds) && ws.sessionIds.includes(sessionId)) {
              return true
            }
          }
        }
      } catch {
        return false
      }
    }

    return false
  }

  const extractAgentSession = (req: unknown): ExtractedAgentSession | undefined => {
    if (!req || typeof req !== 'object') return undefined
    const agent = (req as { agent?: unknown }).agent
    if (!agent || typeof agent !== 'object') return undefined

    const agentRec = agent as { id?: unknown; session?: unknown }
    const sessionObj =
      agentRec.session && typeof agentRec.session === 'object'
        ? (agentRec.session as HostSessionLike)
        : undefined

    const sessionId =
      normalizeNonEmptyString(sessionObj?.id) ?? normalizeNonEmptyString(agentRec.id)
    if (!sessionId) return undefined

    let header = sessionObj?.header
    if (!header) {
      const sessions = readOptionalService<SessionStoreLike>(ctx, 'sessions')
      if (typeof sessions?.get === 'function') {
        try {
          header = sessions.get(sessionId)?.header
        } catch {
          header = undefined
        }
      }
    }

    const origin = typeof header?.origin === 'string' ? header.origin : undefined
    const cwd = normalizeNonEmptyString(header?.cwd)
    return {
      sessionId,
      ...(origin === undefined ? {} : { origin }),
      ...(cwd === undefined ? {} : { cwd }),
    }
  }

  const tracker = new HostNotificationEventTracker({
    instanceKey: computeInstanceKey(instanceSalt),
    remoteAccess: dynamicRemoteAccess,
    resolveSessionMeta,
  })
  ctx.effect(() => () => tracker.dispose(), `${PLUGIN_ID}: tracker`)

  // Passively subscribe to host session and wait events without blocking or mutating DSH.
  ctx.effect(() => {
    const dispose = subscribeHostEvent(ctx, 'session/event', (session: unknown, event: unknown) => {
      try {
        if (!session || typeof session !== 'object' || !event || typeof event !== 'object') return
        tracker.handleSessionEvent(session as HostSessionLike, event as HostSessionEventLike)
      } catch {
        // Passive observer: never disrupt session event dispatch.
      }
    })
    return () => {
      dispose?.()
    }
  }, `${PLUGIN_ID}: session-event`)

  ctx.effect(() => {
    const dispose = subscribeHostEvent(
      ctx,
      'approval/request',
      async (req: unknown, next: () => Promise<unknown>) => {
        let handle: { readonly finish: () => void } | undefined
        try {
          const info = extractAgentSession(req)
          if (info) {
            const reqRec = req as { callId?: unknown; signal?: unknown }
            const callId = normalizeNonEmptyString(reqRec.callId)
            const signal = asAbortSignal(reqRec.signal)
            const meta = resolveSessionMeta(info.sessionId, info.cwd)
            handle = tracker.trackApprovalRequest({
              sessionId: info.sessionId,
              ...(info.origin === undefined ? {} : { origin: info.origin }),
              ...(callId === undefined ? {} : { callId }),
              ...(signal === undefined ? {} : { signal }),
              ...(meta?.title === undefined ? {} : { title: meta.title }),
              ...(meta?.workspaceName === undefined ? {} : { workspaceName: meta.workspaceName }),
            })
          }
        } catch {
          // Never throw or swallow next() in DSH's approval waterfall.
        }

        try {
          return await next()
        } finally {
          try {
            handle?.finish()
          } catch {
            // Ignore cleanup errors.
          }
        }
      },
    )
    return () => {
      dispose?.()
    }
  }, `${PLUGIN_ID}: approval-request`)

  ctx.effect(() => {
    const dispose = subscribeHostEvent(
      ctx,
      'user-questions/request',
      async (req: unknown, next: () => Promise<unknown>) => {
        let handle: { readonly finish: () => void } | undefined
        try {
          const info = extractAgentSession(req)
          if (info) {
            const reqRec = req as {
              questions?: unknown
              callId?: unknown
              wait?: unknown
              signal?: unknown
            }
            const waitRec =
              reqRec.wait && typeof reqRec.wait === 'object'
                ? (reqRec.wait as { callId?: unknown })
                : undefined
            const callId =
              normalizeNonEmptyString(waitRec?.callId) ?? normalizeNonEmptyString(reqRec.callId)
            const signal = asAbortSignal(reqRec.signal)
            const questions = Array.isArray(reqRec.questions)
              ? (reqRec.questions as readonly UserQuestionItemLike[])
              : []
            const meta = resolveSessionMeta(info.sessionId, info.cwd)
            handle = tracker.trackUserQuestionRequest({
              sessionId: info.sessionId,
              ...(info.origin === undefined ? {} : { origin: info.origin }),
              questions,
              ...(callId === undefined ? {} : { callId }),
              ...(signal === undefined ? {} : { signal }),
              ...(meta?.title === undefined ? {} : { title: meta.title }),
              ...(meta?.workspaceName === undefined ? {} : { workspaceName: meta.workspaceName }),
            })
          }
        } catch {
          // Never throw or swallow next() in DSH's user-questions waterfall.
        }

        try {
          return await next()
        } finally {
          try {
            handle?.finish()
          } catch {
            // Ignore cleanup errors.
          }
        }
      },
    )
    return () => {
      dispose?.()
    }
  }, `${PLUGIN_ID}: user-questions-request`)

  const handler = createNotificationRpcHandler({
    instanceSalt,
    tracker,
    remoteAccess: dynamicRemoteAccess,
    sessionExists,
  })

  ctx.inject(['connection', 'webServer'], (webCtx) => {
    const rpc = webCtx.connection?.rpc
    if (typeof rpc?.handle !== 'function') return
    webCtx.effect(() => {
      const adapted: ConnectionRpcHandler = (endpoint, payload, signal, peer) =>
        handler(endpoint, payload, signal, peer as unknown as MinimalPeer)
      return rpc.handle(RPC_CHANNEL, adapted)
    }, `${PLUGIN_ID}: host rpc`)
  })

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    if (typeof webServer?.register !== 'function') return
    webCtx.effect(
      () => webServer.register(createNotificationWorkerRoute()),
      `${PLUGIN_ID}: sw-route`,
    )
  })
}
