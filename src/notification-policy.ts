/**
 * Shared notification policy types, defaults, inheritance resolution,
 * config normalization, and pure fail-closed policy evaluation.
 *
 * Kept dependency-free (no DOM or Node globals) so both the host and
 * browser halves can share identical policy semantics.
 */

import {
  MAX_PREVIEW_LENGTH,
  MIN_PREVIEW_LENGTH,
  NOTIFICATION_EVENT_KINDS,
  isNotificationEventKind,
  type MinimalOnlineEvent,
  type NotificationEventKind,
  type NotificationOutcome,
  type OnlineEvent,
} from './notification-event.ts'

export const NOTIFY_WHEN_VALUES = ['always', 'not-viewing-session', 'not-using-dsh', 'off'] as const
export type NotifyWhen = (typeof NOTIFY_WHEN_VALUES)[number]

export const EVENT_NOTIFY_MODES = ['follow', ...NOTIFY_WHEN_VALUES] as const
export type EventNotifyMode = (typeof EVENT_NOTIFY_MODES)[number]

export const CLICK_BEHAVIOR_VALUES = [
  'reuse-session-tab',
  'reuse-recent-dsh-tab',
  'always-new-tab',
] as const
export type ClickBehavior = (typeof CLICK_BEHAVIOR_VALUES)[number]

export type EventRules = {
  readonly [K in NotificationEventKind]: EventNotifyMode
}

export type ResolvedEventRules = {
  readonly [K in NotificationEventKind]: NotifyWhen
}

export const DEFAULT_PREVIEW_LENGTH = 120

export const DEFAULT_EVENT_RULES: EventRules = Object.freeze({
  completed: 'follow',
  failed: 'always',
  question: 'always',
  approval: 'always',
  'plan-review': 'always',
  stopped: 'off',
})

/** Synced from host Config / ctx.configForms (shared defaults across devices). */
export interface SharedNotificationDefaults {
  readonly when: NotifyWhen
  readonly showWorkspaceName: boolean
  readonly showPreview: boolean
  readonly previewLength: number
  readonly hideContent: boolean
  readonly clickBehavior: ClickBehavior
  readonly events: EventRules
}

export const DEFAULT_SHARED_NOTIFICATION_DEFAULTS: SharedNotificationDefaults = Object.freeze({
  when: 'not-viewing-session',
  showWorkspaceName: true,
  showPreview: true,
  previewLength: DEFAULT_PREVIEW_LENGTH,
  hideContent: false,
  clickBehavior: 'reuse-session-tab',
  events: DEFAULT_EVENT_RULES,
})

/** Stored locally per origin + scopeKey; omitted fields inherit from SharedNotificationDefaults. */
export interface DevicePreferenceOverrides {
  readonly when?: NotifyWhen
  readonly showWorkspaceName?: boolean
  readonly showPreview?: boolean
  readonly previewLength?: number
  readonly hideContent?: boolean
  readonly clickBehavior?: ClickBehavior
  readonly events?: Partial<EventRules>
}

export const CONSERVATIVE_PRIVACY_OVERRIDES: DevicePreferenceOverrides = Object.freeze({
  hideContent: true,
  showPreview: false,
  showWorkspaceName: false,
})

/** Resolved combination of SharedNotificationDefaults + DevicePreferenceOverrides. */
export interface EffectiveNotificationPolicy {
  readonly when: NotifyWhen
  readonly showWorkspaceName: boolean
  readonly showPreview: boolean
  readonly previewLength: number
  readonly hideContent: boolean
  readonly clickBehavior: ClickBehavior
  readonly events: EventRules
  readonly resolvedEventRules: ResolvedEventRules
}

export type DeviceForegroundState =
  | 'viewing-target-session'
  | 'viewing-other-session'
  | 'in-settings-or-other-area'
  | 'away'
  | 'unknown'

export type PolicyPermissionState = 'unsupported' | 'default' | 'granted' | 'denied'

export interface PolicyEvaluationInput {
  readonly event: MinimalOnlineEvent | OnlineEvent
  readonly deviceEnabled: boolean
  readonly permission: PolicyPermissionState
  readonly scopeReady: boolean
  readonly hasSessionAccess: boolean | 'unknown'
  readonly eventActive: boolean
  readonly foregroundState: DeviceForegroundState
  readonly sharedDefaults: SharedNotificationDefaults
  readonly deviceOverrides?: DevicePreferenceOverrides
  readonly configReliable?: boolean
}

export interface PolicyAllowedFields {
  readonly includeTitle: boolean
  readonly includeWorkspace: boolean
  readonly includePreview: boolean
  readonly maxPreviewLength: number
  readonly hideContent: boolean
}

export type PolicyReasonCode =
  | 'access-unconfirmed'
  | 'event-expired'
  | 'permission-unsupported'
  | 'permission-not-granted'
  | 'device-disabled'
  | 'rule-off'
  | 'viewing-target-session'
  | 'using-dsh'
  | 'allowed'

export type PolicyDecision =
  | {
      readonly deliver: false
      readonly outcome: Extract<NotificationOutcome, 'unavailable' | 'expired' | 'suppressed'>
      readonly reasonCode: Exclude<PolicyReasonCode, 'allowed'>
    }
  | {
      readonly deliver: true
      readonly outcome: 'system-requested'
      readonly reasonCode: 'allowed'
      readonly allowedFields: PolicyAllowedFields
      readonly clickBehavior: ClickBehavior
    }

const NOTIFY_WHEN_SET: ReadonlySet<string> = new Set(NOTIFY_WHEN_VALUES)
const EVENT_NOTIFY_MODE_SET: ReadonlySet<string> = new Set(EVENT_NOTIFY_MODES)
const CLICK_BEHAVIOR_SET: ReadonlySet<string> = new Set(CLICK_BEHAVIOR_VALUES)

export function isNotifyWhen(value: unknown): value is NotifyWhen {
  return typeof value === 'string' && NOTIFY_WHEN_SET.has(value)
}

export function isEventNotifyMode(value: unknown): value is EventNotifyMode {
  return typeof value === 'string' && EVENT_NOTIFY_MODE_SET.has(value)
}

export function isClickBehavior(value: unknown): value is ClickBehavior {
  return typeof value === 'string' && CLICK_BEHAVIOR_SET.has(value)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Clamp preview length into the supported [20, 500] range, falling back to 120 for non-finite values. */
export function clampPreviewLength(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_PREVIEW_LENGTH
  }
  const rounded = Math.round(value)
  if (rounded < MIN_PREVIEW_LENGTH) return MIN_PREVIEW_LENGTH
  if (rounded > MAX_PREVIEW_LENGTH) return MAX_PREVIEW_LENGTH
  return rounded
}

/**
 * Safely parse host Config / ctx.configForms snapshots into SharedNotificationDefaults.
 * Never throws on malformed or partial input; flags `reliable: false` when input cannot
 * be trusted so callers can apply conservative privacy rules.
 */
export function normalizeSharedDefaults(
  raw: unknown,
): { readonly value: SharedNotificationDefaults; readonly reliable: boolean } {
  try {
    if (!isPlainRecord(raw)) {
      return { value: DEFAULT_SHARED_NOTIFICATION_DEFAULTS, reliable: false }
    }

    let reliable = true

    let when: NotifyWhen = DEFAULT_SHARED_NOTIFICATION_DEFAULTS.when
    if (raw.when !== undefined) {
      if (isNotifyWhen(raw.when)) {
        when = raw.when
      } else {
        reliable = false
      }
    }

    let showWorkspaceName: boolean = DEFAULT_SHARED_NOTIFICATION_DEFAULTS.showWorkspaceName
    if (raw.showWorkspaceName !== undefined) {
      if (typeof raw.showWorkspaceName === 'boolean') {
        showWorkspaceName = raw.showWorkspaceName
      } else {
        reliable = false
      }
    }

    let showPreview: boolean = DEFAULT_SHARED_NOTIFICATION_DEFAULTS.showPreview
    if (raw.showPreview !== undefined) {
      if (typeof raw.showPreview === 'boolean') {
        showPreview = raw.showPreview
      } else {
        reliable = false
      }
    }

    let previewLength: number = DEFAULT_SHARED_NOTIFICATION_DEFAULTS.previewLength
    if (raw.previewLength !== undefined) {
      if (typeof raw.previewLength === 'number' && Number.isFinite(raw.previewLength)) {
        previewLength = clampPreviewLength(raw.previewLength)
      } else {
        reliable = false
      }
    }

    let hideContent: boolean = DEFAULT_SHARED_NOTIFICATION_DEFAULTS.hideContent
    if (raw.hideContent !== undefined) {
      if (typeof raw.hideContent === 'boolean') {
        hideContent = raw.hideContent
      } else {
        reliable = false
      }
    }

    let clickBehavior: ClickBehavior = DEFAULT_SHARED_NOTIFICATION_DEFAULTS.clickBehavior
    if (raw.clickBehavior !== undefined) {
      if (isClickBehavior(raw.clickBehavior)) {
        clickBehavior = raw.clickBehavior
      } else {
        reliable = false
      }
    }

    const eventsMutable: Record<NotificationEventKind, EventNotifyMode> = {
      ...DEFAULT_EVENT_RULES,
    }
    if (raw.events !== undefined) {
      if (!isPlainRecord(raw.events)) {
        reliable = false
      } else {
        for (const kind of NOTIFICATION_EVENT_KINDS) {
          const candidate = raw.events[kind]
          if (candidate !== undefined) {
            if (isEventNotifyMode(candidate)) {
              eventsMutable[kind] = candidate
            } else {
              reliable = false
            }
          }
        }
      }
    }

    return {
      value: {
        when,
        showWorkspaceName,
        showPreview,
        previewLength,
        hideContent,
        clickBehavior,
        events: eventsMutable,
      },
      reliable,
    }
  } catch {
    return { value: DEFAULT_SHARED_NOTIFICATION_DEFAULTS, reliable: false }
  }
}

/**
 * Resolve effective notification policy from shared defaults + per-device overrides.
 *
 * Rules:
 * 1. Effective base `when` = `deviceOverrides?.when ?? sharedDefaults.when`.
 * 2. Effective `eventMode` = `deviceOverrides?.events?.[kind] ?? sharedDefaults.events[kind]`.
 * 3. Effective trigger rule for `kind` = `eventMode === 'follow' ? effectiveWhen : eventMode`.
 * 4. `hideContent` forces `showWorkspaceName: false` and `showPreview: false`, while preserving
 *    the numeric `previewLength` so re-enabling preview restores the saved length.
 * 5. When `configReliable === false`, conservative privacy forces `hideContent: true`.
 */
export function resolveEffectiveNotificationPolicy(
  sharedDefaults: SharedNotificationDefaults,
  deviceOverrides?: DevicePreferenceOverrides,
  options?: { readonly configReliable?: boolean },
): EffectiveNotificationPolicy {
  const effectiveWhen: NotifyWhen = deviceOverrides?.when ?? sharedDefaults.when
  const hideContent: boolean =
    options?.configReliable === false
      ? true
      : (deviceOverrides?.hideContent ?? sharedDefaults.hideContent)
  const showWorkspaceName: boolean = hideContent
    ? false
    : (deviceOverrides?.showWorkspaceName ?? sharedDefaults.showWorkspaceName)
  const showPreview: boolean = hideContent
    ? false
    : (deviceOverrides?.showPreview ?? sharedDefaults.showPreview)
  const previewLength: number = clampPreviewLength(
    deviceOverrides?.previewLength ?? sharedDefaults.previewLength,
  )
  const clickBehavior: ClickBehavior =
    deviceOverrides?.clickBehavior ?? sharedDefaults.clickBehavior

  const eventsMutable: Record<NotificationEventKind, EventNotifyMode> = {
    completed: 'follow',
    failed: 'always',
    question: 'always',
    approval: 'always',
    'plan-review': 'always',
    stopped: 'off',
  }
  const resolvedMutable: Record<NotificationEventKind, NotifyWhen> = {
    completed: effectiveWhen,
    failed: effectiveWhen,
    question: effectiveWhen,
    approval: effectiveWhen,
    'plan-review': effectiveWhen,
    stopped: effectiveWhen,
  }

  for (const kind of NOTIFICATION_EVENT_KINDS) {
    const mode: EventNotifyMode = deviceOverrides?.events?.[kind] ?? sharedDefaults.events[kind]
    eventsMutable[kind] = mode
    resolvedMutable[kind] = mode === 'follow' ? effectiveWhen : mode
  }

  return {
    when: effectiveWhen,
    showWorkspaceName,
    showPreview,
    previewLength,
    hideContent,
    clickBehavior,
    events: eventsMutable,
    resolvedEventRules: resolvedMutable,
  }
}

/**
 * Pure, fail-closed notification policy evaluator.
 * Never reads browser or Node globals directly.
 */
export function evaluateNotificationPolicy(input: PolicyEvaluationInput): PolicyDecision {
  // 1. Identity scope and session read permission must be explicitly confirmed.
  if (!input.scopeReady || input.hasSessionAccess !== true) {
    return {
      deliver: false,
      outcome: 'unavailable',
      reasonCode: 'access-unconfirmed',
    }
  }

  // 2. Event must still be active (e.g. pending request not yet resolved/revoked).
  if (!input.eventActive) {
    return {
      deliver: false,
      outcome: 'expired',
      reasonCode: 'event-expired',
    }
  }

  // 3 & 4. Browser notification capability and permission must be granted.
  if (input.permission === 'unsupported') {
    return {
      deliver: false,
      outcome: 'unavailable',
      reasonCode: 'permission-unsupported',
    }
  }
  if (input.permission !== 'granted') {
    return {
      deliver: false,
      outcome: 'unavailable',
      reasonCode: 'permission-not-granted',
    }
  }

  // 5. Device-level master switch cannot be bypassed by any 'always' rule.
  if (!input.deviceEnabled) {
    return {
      deliver: false,
      outcome: 'suppressed',
      reasonCode: 'device-disabled',
    }
  }

  // 6. Resolve effective policy and event trigger rule (applying conservative privacy if unreliable).
  const effective = resolveEffectiveNotificationPolicy(input.sharedDefaults, input.deviceOverrides, {
    configReliable: input.configReliable,
  })
  const triggerRule: NotifyWhen = isNotificationEventKind(input.event.kind)
    ? effective.resolvedEventRules[input.event.kind]
    : 'off'

  // 7. Evaluate the foregroundState x triggerRule decision matrix.
  if (triggerRule === 'off') {
    return {
      deliver: false,
      outcome: 'suppressed',
      reasonCode: 'rule-off',
    }
  }

  if (triggerRule === 'not-viewing-session') {
    if (input.foregroundState === 'viewing-target-session') {
      return {
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'viewing-target-session',
      }
    }
  } else if (triggerRule === 'not-using-dsh') {
    if (
      input.foregroundState === 'viewing-target-session' ||
      input.foregroundState === 'viewing-other-session' ||
      input.foregroundState === 'in-settings-or-other-area'
    ) {
      return {
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'using-dsh',
      }
    }
  }

  // 8 & 9. Deliver with resolved privacy-enforced allowedFields and clickBehavior.
  return {
    deliver: true,
    outcome: 'system-requested',
    reasonCode: 'allowed',
    allowedFields: {
      includeTitle: !effective.hideContent,
      includeWorkspace: effective.showWorkspaceName,
      includePreview: effective.showPreview,
      maxPreviewLength: effective.previewLength,
      hideContent: effective.hideContent,
    },
    clickBehavior: effective.clickBehavior,
  }
}
