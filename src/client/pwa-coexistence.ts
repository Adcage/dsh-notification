/**
 * Non-destructive optional PWA plugin coexistence detection and dismissible
 * recommendation helpers for Phase 09.
 *
 * Invariants:
 * - Strictly read-only detection: NEVER modifies the DOM and NEVER registers,
 *   updates, or unregisters any Service Worker.
 * - `dsh-notification` works completely independently without any PWA plugin.
 * - Plugin recommendations NEVER appear in system notifications or popups,
 *   auto-hide when a PWA plugin/manifest/foreign SW is detected, and stay
 *   dismissible per `(origin, scopeKey)` in local browser storage.
 */

import {
  isOwnedServiceWorkerRegistration,
  type ServiceWorkerRegistrationLike,
} from './browser-notification.ts'
import type { StorageLike } from './device-preference.ts'
import { computeCoordinationScopeHash } from './tab-coordination.ts'

export interface PwaDetectionEnv {
  readonly document?: {
    readonly querySelector?: (sel: string) => unknown
  }
  readonly navigator?: {
    readonly serviceWorker?: {
      readonly getRegistrations?: () => Promise<readonly ServiceWorkerRegistrationLike[]>
    }
  }
  readonly origin?: string
  readonly installedPluginIds?: readonly string[]
}

export type PwaDetectionSource = 'plugin-registry' | 'foreign-sw' | 'manifest' | 'none'

export interface PwaDetectionResult {
  readonly pwaDetected: boolean
  readonly source: PwaDetectionSource
  readonly foreignWorkerScopes: readonly string[]
}

export type PwaRecommendationSurface =
  | 'main-page'
  | 'settings-page'
  | 'row'
  | 'system-notification'
  | 'popup'

export interface ShouldShowPwaRecommendationParams {
  readonly pwaDetected: boolean
  readonly dismissed: boolean
  readonly surface: PwaRecommendationSurface
}

const PWA_PLUGIN_ID_RE = /pwa/i
const MANIFEST_LINK_SELECTOR = 'link[rel="manifest"]'
const PWA_HINT_STORAGE_PREFIX = 'dsh-notification.pwa-hint.v1.'
const DISMISSED_VALUE = '1'

const ALLOWED_RECOMMENDATION_SURFACES: ReadonlySet<string> = new Set([
  'main-page',
  'settings-page',
  'row',
])

const EMPTY_DETECTION_RESULT: PwaDetectionResult = {
  pwaDetected: false,
  source: 'none',
  foreignWorkerScopes: [],
}

function parseOriginSafe(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0 || value === 'null') {
    return undefined
  }
  try {
    const parsed = new URL(value)
    return parsed.origin !== 'null' ? parsed.origin : undefined
  } catch {
    return undefined
  }
}

function resolveDetectionOrigin(env: PwaDetectionEnv): string | undefined {
  const direct = parseOriginSafe(env.origin)
  if (direct) return direct

  const withLocation = env as {
    readonly location?: { readonly origin?: unknown; readonly href?: unknown }
    readonly window?: { readonly location?: { readonly origin?: unknown; readonly href?: unknown } }
  }
  const loc = withLocation.location ?? withLocation.window?.location
  if (!loc) return undefined
  return parseOriginSafe(loc.origin) ?? parseOriginSafe(loc.href)
}

function resolveDefaultStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage
  try {
    const host = globalThis as unknown as {
      readonly window?: { readonly localStorage?: StorageLike }
      readonly localStorage?: StorageLike
    }
    return host.window?.localStorage ?? host.localStorage ?? null
  } catch {
    return null
  }
}

function hasPwaPluginId(installedPluginIds: readonly string[] | undefined): boolean {
  if (!Array.isArray(installedPluginIds)) return false
  for (const rawId of installedPluginIds) {
    if (typeof rawId !== 'string') continue
    const normalized = rawId.trim()
    if (normalized.length === 0) continue
    if (normalized.toLowerCase() === 'dsh-notification') continue
    if (PWA_PLUGIN_ID_RE.test(normalized)) return true
  }
  return false
}

/**
 * Read-only, non-destructive detection of an independent PWA plugin or foreign
 * Service Worker / web app manifest in the current environment.
 *
 * Swallows all errors and returns `{ pwaDetected: false, source: 'none', foreignWorkerScopes: [] }`.
 */
export async function detectPwaCoexistence(env?: PwaDetectionEnv): Promise<PwaDetectionResult> {
  try {
    const resolvedEnv = env ?? (globalThis as unknown as PwaDetectionEnv)
    if (!resolvedEnv || typeof resolvedEnv !== 'object') {
      return EMPTY_DETECTION_RESULT
    }

    let pluginRegistryMatched = false
    try {
      pluginRegistryMatched = hasPwaPluginId(resolvedEnv.installedPluginIds)
    } catch {
      pluginRegistryMatched = false
    }

    const foreignWorkerScopes: string[] = []
    const seenScopes = new Set<string>()
    let hasForeignSw = false

    try {
      const getRegistrations = resolvedEnv.navigator?.serviceWorker?.getRegistrations
      if (typeof getRegistrations === 'function') {
        const registrations = await getRegistrations.call(resolvedEnv.navigator?.serviceWorker)
        const resolvedOrigin = resolveDetectionOrigin(resolvedEnv)
        if (registrations && typeof registrations[Symbol.iterator] === 'function') {
          for (const reg of registrations) {
            const candidateOrigin = resolvedOrigin ?? parseOriginSafe(reg?.scope) ?? ''
            if (!isOwnedServiceWorkerRegistration(reg, candidateOrigin)) {
              hasForeignSw = true
              if (typeof reg?.scope === 'string') {
                const trimmedScope = reg.scope.trim()
                if (trimmedScope.length > 0 && !seenScopes.has(trimmedScope)) {
                  seenScopes.add(trimmedScope)
                  foreignWorkerScopes.push(trimmedScope)
                }
              }
            }
          }
        }
      }
    } catch {
      // Swallow Service Worker lookup errors and continue read-only checks.
    }

    let manifestPresent = false
    try {
      const querySelector = resolvedEnv.document?.querySelector
      if (typeof querySelector === 'function') {
        manifestPresent = Boolean(querySelector.call(resolvedEnv.document, MANIFEST_LINK_SELECTOR))
      }
    } catch {
      manifestPresent = false
    }

    if (pluginRegistryMatched) {
      return {
        pwaDetected: true,
        source: 'plugin-registry',
        foreignWorkerScopes,
      }
    }

    if (hasForeignSw) {
      return {
        pwaDetected: true,
        source: 'foreign-sw',
        foreignWorkerScopes,
      }
    }

    if (manifestPresent) {
      return {
        pwaDetected: true,
        source: 'manifest',
        foreignWorkerScopes,
      }
    }

    return EMPTY_DETECTION_RESULT
  } catch {
    return EMPTY_DETECTION_RESULT
  }
}

/**
 * Build the per-`(origin, scopeKey)` local storage key for PWA recommendation
 * dismissal state using the shared coordination scope hash.
 */
export function buildPwaHintStorageKey(origin: string, scopeKey: string): string {
  return `${PWA_HINT_STORAGE_PREFIX}${computeCoordinationScopeHash(origin, scopeKey)}`
}

/**
 * Read whether the optional PWA recommendation has been dismissed for
 * `(origin, scopeKey)`. Returns `false` on missing, inaccessible, or corrupted storage.
 */
export function readPwaRecommendationDismissed(
  origin: string,
  scopeKey: string,
  storage?: StorageLike | null,
): boolean {
  try {
    const resolvedStorage = resolveDefaultStorage(storage)
    if (!resolvedStorage || typeof resolvedStorage.getItem !== 'function') {
      return false
    }
    return resolvedStorage.getItem(buildPwaHintStorageKey(origin, scopeKey)) === DISMISSED_VALUE
  } catch {
    return false
  }
}

/**
 * Persist dismissal of the optional PWA recommendation for `(origin, scopeKey)`.
 * Writes `'1'` safely and swallows any storage errors.
 */
export function dismissPwaRecommendation(
  origin: string,
  scopeKey: string,
  storage?: StorageLike | null,
): void {
  try {
    const resolvedStorage = resolveDefaultStorage(storage)
    if (!resolvedStorage || typeof resolvedStorage.setItem !== 'function') {
      return
    }
    resolvedStorage.setItem(buildPwaHintStorageKey(origin, scopeKey), DISMISSED_VALUE)
  } catch {
    // Best-effort persistence; never throw when storage is restricted or full.
  }
}

/**
 * Determine whether the dismissible PWA recommendation may be shown on a given surface.
 *
 * Strictly returns `false` on `'system-notification'` and `'popup'`, and whenever
 * a PWA is already detected or the hint has been dismissed.
 */
export function shouldShowPwaRecommendation(params: ShouldShowPwaRecommendationParams): boolean {
  if (params.pwaDetected || params.dismissed) {
    return false
  }
  return ALLOWED_RECOMMENDATION_SURFACES.has(params.surface)
}
