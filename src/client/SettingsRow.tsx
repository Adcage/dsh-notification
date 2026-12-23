import { useState, type ReactElement } from 'react'
import {
  NOTIFICATION_EVENT_KINDS,
  type NotificationDiagnosticEntry,
  type NotificationEventKind,
} from '../notification-event.ts'
import {
  CLICK_BEHAVIOR_VALUES,
  DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  EVENT_NOTIFY_MODES,
  NOTIFY_WHEN_VALUES,
  clampPreviewLength,
  resolveEffectiveNotificationPolicy,
  type ClickBehavior,
  type DevicePreferenceOverrides,
  type EventNotifyMode,
  type NotifyWhen,
  type SharedNotificationDefaults,
} from '../notification-policy.ts'
import type {
  NotificationExternalChannelSummary,
  NotificationPushDeviceSummary,
} from '../protocol.ts'
import { canSendDeviceNotification, type NotificationPermissionState } from './device-preference.ts'
import type { NotificationLocaleKey, NotificationTranslate } from './locales.ts'
import type { NotificationHistoryEntry } from './notification-history.ts'

export type DeviceOverrideRestoreTarget =
  | keyof Omit<DevicePreferenceOverrides, 'events'>
  | { readonly eventKind: NotificationEventKind }

export type SettingsViewVariant = 'row' | 'settings-page' | 'main-page'

export type NotificationPageTab = 'general' | 'rules' | 'devices' | 'activity'

const PAGE_TAB_DEFS: readonly { readonly id: NotificationPageTab; readonly labelKey: NotificationLocaleKey }[] = [
  { id: 'general', labelKey: 'tabs.general' },
  { id: 'rules', labelKey: 'tabs.rules' },
  { id: 'devices', labelKey: 'tabs.devices' },
  { id: 'activity', labelKey: 'tabs.activity' },
]

export interface SettingsRowProps {
  readonly enabled: boolean
  readonly permission: NotificationPermissionState
  readonly scopeReady: boolean
  readonly busy: boolean
  readonly testing: boolean
  readonly errorMessage: string | null
  readonly statusMessage: string | null
  readonly onToggle: (nextEnabled: boolean) => void
  readonly onTest: () => void
  readonly t: NotificationTranslate
  /** Layout variant: compact row inside General, or standalone page in settings/main slots. */
  readonly variant?: SettingsViewVariant
  /** Optional explicit permission request handler for the one-click allow banner. */
  readonly onRequestPermission?: () => void
  /** Shared defaults synced from host config; falls back to DEFAULT_SHARED_NOTIFICATION_DEFAULTS. */
  readonly sharedDefaults?: SharedNotificationDefaults
  /** Per-device overrides stored locally for this origin + scopeKey. */
  readonly deviceOverrides?: DevicePreferenceOverrides
  /** False when host config failed validation; enforces conservative privacy hiding. */
  readonly configReliable?: boolean
  /** True only when the signed-in user has remoteAccess settings/mutate permission. */
  readonly canEditSharedDefaults?: boolean
  /** Update local per-device overrides while preserving unrelated fields (e.g. previewLength). */
  readonly onUpdateDeviceOverrides?: (next: DevicePreferenceOverrides) => void
  /** Optional dedicated callback to clear a single device override; falls back to onUpdateDeviceOverrides. */
  readonly onRestoreDeviceDefault?: (target: DeviceOverrideRestoreTarget) => void
  /** Update shared defaults across all devices (only invoked when canEditSharedDefaults === true). */
  readonly onUpdateSharedDefaults?: (next: SharedNotificationDefaults) => void
  /** Host connection readiness for Notification Check diagnostics. */
  readonly connectionReady?: boolean
  /** Whether reliable multi-tab locking is available on this browser. */
  readonly multiTabDedupSupported?: boolean
  /** Privacy-safe recent diagnostic entries (never contains raw errors, session IDs, or previews). */
  readonly diagnostics?: readonly NotificationDiagnosticEntry[]
  /** Optional target session ID when browser focus was denied on notification click. */
  readonly manualOpenSessionId?: string | null
  /** True when clicked session was deleted or access was revoked. */
  readonly manualOpenUnavailable?: boolean
  readonly onManualOpenSession?: (sessionId: string) => void
  readonly onDismissManualOpen?: () => void
  /** Phase 07 background Web Push props (all optional for backwards compatibility). */
  readonly pushSupported?: boolean
  readonly pushSubscribed?: boolean
  readonly pushBusy?: boolean
  readonly pushStatusMessage?: string | null
  readonly pushDevices?: readonly NotificationPushDeviceSummary[]
  readonly currentDeviceId?: string | null
  readonly onToggleBackgroundPush?: (nextEnabled: boolean) => void
  readonly onRevokePushDevice?: (deviceId: string) => void
  /** Phase 08 sound preview & bounded local notification history (optional). */
  readonly soundFeedbackMessage?: string | null
  readonly onPreviewSound?: () => void
  readonly notificationHistory?: readonly NotificationHistoryEntry[]
  readonly onClearNotificationHistory?: () => void
  readonly onOpenHistorySession?: (sessionId: string) => void
  /** Phase 09 external channels & dismissible related PWA hint (all optional). */
  readonly externalChannels?: readonly NotificationExternalChannelSummary[]
  readonly externalTestStatusMessage?: string | null
  readonly onTestExternalChannel?: (channelId: string) => void
  readonly showPwaRecommendation?: boolean
  readonly onDismissPwaRecommendation?: () => void
}

const PREVIEW_LENGTH_PRESETS = [50, 100, 120, 200] as const

const WHEN_LABEL_KEYS: Record<NotifyWhen, NotificationLocaleKey> = {
  always: 'when.always',
  'not-viewing-session': 'when.notViewingSession',
  'not-using-dsh': 'when.notUsingDsh',
  off: 'when.off',
}

const CLICK_BEHAVIOR_KEYS: Record<ClickBehavior, NotificationLocaleKey> = {
  'reuse-session-tab': 'clickBehavior.reuseSessionTab',
  'reuse-recent-dsh-tab': 'clickBehavior.reuseRecentDshTab',
  'always-new-tab': 'clickBehavior.alwaysNewTab',
}

const EVENT_KIND_KEYS: Record<NotificationEventKind, NotificationLocaleKey> = {
  completed: 'events.kind.completed',
  failed: 'events.kind.failed',
  question: 'events.kind.question',
  approval: 'events.kind.approval',
  'plan-review': 'events.kind.plan-review',
  stopped: 'events.kind.stopped',
}

const DIAGNOSTIC_REASON_KEYS: Record<string, NotificationLocaleKey> = {
  'viewing-target-session': 'diagnostics.reason.viewing-target-session',
  'using-dsh': 'diagnostics.reason.using-dsh',
  'device-disabled': 'diagnostics.reason.device-disabled',
  'rule-off': 'diagnostics.reason.rule-off',
  'event-expired': 'diagnostics.reason.event-expired',
  duplicate: 'diagnostics.reason.duplicate',
  'permission-not-granted': 'diagnostics.reason.permission-not-granted',
  'permission-unsupported': 'diagnostics.reason.permission-unsupported',
  'access-unconfirmed': 'diagnostics.reason.access-unconfirmed',
  'display-failed': 'diagnostics.reason.display-failed',
  'system-requested': 'diagnostics.reason.system-requested',
  allowed: 'diagnostics.reason.system-requested',
  clicked: 'diagnostics.reason.clicked',
  'session-unavailable': 'diagnostics.reason.session-unavailable',
  'manual-open': 'diagnostics.reason.manual-open',
  'mutex-degraded': 'diagnostics.reason.mutex-degraded',
  'quiet-hours': 'diagnostics.reason.quiet-hours',
  'min-duration': 'diagnostics.reason.min-duration',
  'min-interval': 'diagnostics.reason.min-interval',
  'session-muted': 'diagnostics.reason.session-muted',
}

const PERMISSION_READINESS_KEYS: Record<NotificationPermissionState, NotificationLocaleKey> = {
  granted: 'diagnostics.readiness.permission.granted',
  default: 'diagnostics.readiness.permission.default',
  denied: 'diagnostics.readiness.permission.denied',
  unsupported: 'diagnostics.readiness.permission.unsupported',
}

function getPreviewLengthOptions(current: number): readonly number[] {
  const clamped = clampPreviewLength(current)
  const set = new Set<number>(PREVIEW_LENGTH_PRESETS)
  set.add(clamped)
  return [...set].sort((a, b) => a - b)
}

function omitDeviceOverrideField(
  overrides: DevicePreferenceOverrides,
  field: keyof Omit<DevicePreferenceOverrides, 'events'>,
): DevicePreferenceOverrides {
  const next: Record<string, unknown> = { ...overrides }
  delete next[field]
  return next as DevicePreferenceOverrides
}

function omitEventOverride(
  overrides: DevicePreferenceOverrides,
  kind: NotificationEventKind,
): DevicePreferenceOverrides {
  if (!overrides.events) return overrides
  const nextEvents: Record<string, EventNotifyMode> = { ...overrides.events }
  delete nextEvents[kind]
  const next: Record<string, unknown> = { ...overrides }
  if (Object.keys(nextEvents).length === 0) {
    delete next.events
  } else {
    next.events = nextEvents
  }
  return next as DevicePreferenceOverrides
}

function formatDiagnosticTime(timestamp: number): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < 0) {
    return '--:--:--'
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '--:--:--'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function translateDiagnosticReason(
  entry: NotificationDiagnosticEntry,
  t: NotificationTranslate,
): string {
  const mappedKey = DIAGNOSTIC_REASON_KEYS[entry.reasonCode]
  if (mappedKey) return t(mappedKey)
  if (entry.outcome === 'clicked') return t('diagnostics.reason.clicked')
  if (entry.outcome === 'system-requested') return t('diagnostics.reason.system-requested')
  return t('diagnostics.reason.unknown')
}

export function NotificationBellIcon(props?: {
  readonly size?: number
  readonly active?: boolean
}): ReactElement {
  const size = props?.size ?? 16
  const active = props?.active === true
  const strokeWidth = active ? '1.75' : '1.5'
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-active={active ? 'true' : 'false'}
    >
      <path
        d="M4.5 6.5a3.5 3.5 0 0 1 7 0c0 2.5 1 3.75 1.5 4.5H3c.5-.75 1.5-2 1.5-4.5Z"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.16 : 0}
      />
      <path
        d="M6.5 12.5a1.5 1.5 0 0 0 3 0"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChevronIcon(): ReactElement {
  return (
    <span className="dsh-notif-chevron" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path
          d="M6 3.5L10.5 8L6 12.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}

function ScopeTag({
  overridden,
  restoreDataAttr,
  disabled,
  onRestore,
  t,
}: {
  readonly overridden: boolean
  readonly restoreDataAttr: string
  readonly disabled: boolean
  readonly onRestore: () => void
  readonly t: NotificationTranslate
}): ReactElement {
  return (
    <>
      <span className="dsh-notif-scope-tag" data-override={overridden ? 'true' : 'false'}>
        {overridden ? t('scope.deviceOverride') : t('scope.followingDefaults')}
      </span>
      {overridden && (
        <button
          type="button"
          className="dsh-notif-link-btn"
          data-restore={restoreDataAttr}
          disabled={disabled}
          onClick={onRestore}
        >
          {t('action.restoreDefault')}
        </button>
      )}
    </>
  )
}

function ToggleSwitch({
  checked,
  disabled,
  label,
  dataSetting,
  dataSharedSetting,
  onChange,
}: {
  readonly checked: boolean
  readonly disabled: boolean
  readonly label: string
  readonly dataSetting?: string
  readonly dataSharedSetting?: string
  readonly onChange: (next: boolean) => void
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      className="dsh-notif-switch"
      aria-checked={checked}
      aria-label={label}
      data-setting={dataSetting}
      data-shared-setting={dataSharedSetting}
      disabled={disabled}
      onClick={() => {
        onChange(!checked)
      }}
    >
      <span className="dsh-notif-thumb" aria-hidden="true" />
    </button>
  )
}

export function SettingsRow({
  enabled,
  permission,
  scopeReady,
  busy,
  testing,
  errorMessage,
  statusMessage,
  onToggle,
  onTest,
  t,
  variant = 'row',
  onRequestPermission,
  sharedDefaults = DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  deviceOverrides = {},
  configReliable = true,
  canEditSharedDefaults = false,
  onUpdateDeviceOverrides,
  onRestoreDeviceDefault,
  onUpdateSharedDefaults,
  connectionReady = true,
  multiTabDedupSupported = true,
  diagnostics = [],
  manualOpenSessionId = null,
  manualOpenUnavailable = false,
  onManualOpenSession,
  onDismissManualOpen,
  pushSupported,
  pushSubscribed = false,
  pushBusy = false,
  pushStatusMessage = null,
  pushDevices = [],
  currentDeviceId = null,
  onToggleBackgroundPush,
  onRevokePushDevice,
  soundFeedbackMessage = null,
  onPreviewSound,
  notificationHistory,
  onClearNotificationHistory,
  onOpenHistorySession,
  externalChannels,
  externalTestStatusMessage = null,
  onTestExternalChannel,
  showPwaRecommendation = false,
  onDismissPwaRecommendation,
}: SettingsRowProps): ReactElement {
  const [activeTab, setActiveTab] = useState<NotificationPageTab>('general')
  const [eventsExpanded, setEventsExpanded] = useState(false)
  const [advancedExpanded, setAdvancedExpanded] = useState(false)
  const [moreExpanded, setMoreExpanded] = useState(false)

  const effectiveChecked = canSendDeviceNotification(enabled, permission)
  const switchDisabled = busy || !scopeReady || permission === 'unsupported'
  const testDisabled = testing || busy || !scopeReady || !effectiveChecked
  const devicePrefsDisabled = !scopeReady || busy

  const effective = resolveEffectiveNotificationPolicy(sharedDefaults, deviceOverrides, {
    configReliable,
  })

  const hasCustomEventOverrides = Boolean(
    deviceOverrides.events && Object.keys(deviceOverrides.events).length > 0,
  )

  const updateDeviceOverride = (patch: DevicePreferenceOverrides): void => {
    onUpdateDeviceOverrides?.({ ...deviceOverrides, ...patch })
  }

  const restoreDeviceField = (field: keyof Omit<DevicePreferenceOverrides, 'events'>): void => {
    if (onRestoreDeviceDefault) {
      onRestoreDeviceDefault(field)
      return
    }
    onUpdateDeviceOverrides?.(omitDeviceOverrideField(deviceOverrides, field))
  }

  const restoreEventRule = (kind: NotificationEventKind): void => {
    if (onRestoreDeviceDefault) {
      onRestoreDeviceDefault({ eventKind: kind })
      return
    }
    onUpdateDeviceOverrides?.(omitEventOverride(deviceOverrides, kind))
  }

  const updateShared = (patch: Partial<SharedNotificationDefaults>): void => {
    if (canEditSharedDefaults !== true) return
    onUpdateSharedDefaults?.({ ...sharedDefaults, ...patch })
  }

  let hint: string | null = null
  if (permission === 'unsupported') {
    hint = t('permission.unsupported')
  } else if (permission === 'denied') {
    hint = t('permission.denied')
  } else if (!scopeReady) {
    hint = t('scope.loading')
  } else if (permission === 'default' && !enabled) {
    hint = t('permission.default')
  }

  const showPermissionPrompt = enabled && permission === 'default' && scopeReady

  const hasManualOpenId =
    typeof manualOpenSessionId === 'string' && manualOpenSessionId.trim().length > 0

  const deviceStatusSection = (
    <>
      <div className="dsh-notif-main">
        <div className="dsh-notif-copy">
          <div className="dsh-notif-title-line">
            <span className="dsh-notif-title">{t('device.title')}</span>
            <span className="dsh-notif-scope-tag">{t('scope.thisDevice')}</span>
          </div>
          <div className="dsh-notif-desc">{t('device.description')}</div>
        </div>
        <ToggleSwitch
          checked={effectiveChecked}
          disabled={switchDisabled}
          label={t('device.title')}
          dataSetting="device-enabled"
          onChange={onToggle}
        />
      </div>

      {showPermissionPrompt && (
        <div
          className="dsh-notif-banner dsh-notif-banner--permission"
          data-section="permission-prompt"
          role="region"
          aria-label={t('permission.allowTitle')}
        >
          <div className="dsh-notif-banner-body">
            <div className="dsh-notif-banner-title">{t('permission.allowTitle')}</div>
            <div className="dsh-notif-note">{t('permission.allowDesc')}</div>
            <div className="dsh-notif-note">{t('permission.autoPromptHint')}</div>
          </div>
          <div className="dsh-notif-banner-actions">
            <button
              type="button"
              className="dsh-notif-btn dsh-notif-btn--primary"
              data-action="allow-permission"
              disabled={busy}
              onClick={() => {
                if (onRequestPermission) {
                  onRequestPermission()
                } else {
                  onToggle(true)
                }
              }}
            >
              {t('permission.allowButton')}
            </button>
          </div>
        </div>
      )}

      {hint !== null && (
        <div
          className={permission === 'denied' ? 'dsh-notif-error' : 'dsh-notif-note'}
          role={permission === 'denied' ? 'alert' : undefined}
        >
          {hint}
        </div>
      )}

      {errorMessage !== null && (
        <div className="dsh-notif-error" role="alert">
          {errorMessage}
        </div>
      )}

      {manualOpenUnavailable && (
        <div className="dsh-notif-banner" role="status">
          <span className="dsh-notif-note">{t('diagnostics.reason.session-unavailable')}</span>
          {onDismissManualOpen && (
            <button
              type="button"
              className="dsh-notif-link-btn"
              onClick={onDismissManualOpen}
            >
              {t('manualOpen.dismiss')}
            </button>
          )}
        </div>
      )}

      {!manualOpenUnavailable && hasManualOpenId && (
        <div className="dsh-notif-banner" role="status">
          <span className="dsh-notif-note">{t('diagnostics.reason.manual-open')}</span>
          <div className="dsh-notif-actions">
            <button
              type="button"
              className="dsh-notif-btn"
              data-action="manual-open"
              onClick={() => {
                onManualOpenSession?.(manualOpenSessionId)
              }}
            >
              {t('manualOpen.button')}
            </button>
            {onDismissManualOpen && (
              <button
                type="button"
                className="dsh-notif-link-btn"
                onClick={onDismissManualOpen}
              >
                {t('manualOpen.dismiss')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="dsh-notif-actions">
        <button
          type="button"
          className="dsh-notif-btn"
          data-action="send-test"
          disabled={testDisabled}
          onClick={() => {
            onTest()
          }}
        >
          {testing ? t('test.sending') : t('test.button')}
        </button>
        {statusMessage !== null && (
          <span className="dsh-notif-note" role="status" aria-live="polite">
            {statusMessage}
          </span>
        )}
      </div>
    </>
  )

  const preferencesSection = (
    <div className="dsh-notif-prefs" data-muted={effectiveChecked ? 'false' : 'true'}>
        {!effectiveChecked && (
          <div className="dsh-notif-note">{t('device.mutedHint')}</div>
        )}
        {configReliable === false && (
          <div className="dsh-notif-note" role="status">
            {t('scope.configUnreliable')}
          </div>
        )}

        <div className="dsh-notif-field">
          <div className="dsh-notif-copy">
            <div className="dsh-notif-title-line">
              <span className="dsh-notif-label">{t('when.label')}</span>
              <ScopeTag
                overridden={deviceOverrides.when !== undefined}
                restoreDataAttr="when"
                disabled={devicePrefsDisabled}
                onRestore={() => restoreDeviceField('when')}
                t={t}
              />
            </div>
          </div>
          <div className="dsh-notif-control">
            <select
              className="dsh-notif-select"
              data-setting="when"
              aria-label={t('when.label')}
              value={effective.when}
              disabled={devicePrefsDisabled}
              onChange={(event) => {
                updateDeviceOverride({ when: event.target.value as NotifyWhen })
              }}
            >
              {NOTIFY_WHEN_VALUES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(WHEN_LABEL_KEYS[mode])}
                </option>
              ))}
            </select>
          </div>
        </div>

        {!effective.hideContent && (
          <div className="dsh-notif-field">
            <div className="dsh-notif-copy">
              <div className="dsh-notif-title-line">
                <span className="dsh-notif-label">{t('showWorkspaceName.label')}</span>
                <ScopeTag
                  overridden={deviceOverrides.showWorkspaceName !== undefined}
                  restoreDataAttr="showWorkspaceName"
                  disabled={devicePrefsDisabled}
                  onRestore={() => restoreDeviceField('showWorkspaceName')}
                  t={t}
                />
              </div>
            </div>
            <div className="dsh-notif-control">
              <ToggleSwitch
                checked={effective.showWorkspaceName}
                disabled={devicePrefsDisabled}
                label={t('showWorkspaceName.label')}
                dataSetting="show-workspace"
                onChange={(next) => {
                  updateDeviceOverride({ showWorkspaceName: next })
                }}
              />
            </div>
          </div>
        )}

        {!effective.hideContent && (
          <div className="dsh-notif-field">
            <div className="dsh-notif-copy">
              <div className="dsh-notif-title-line">
                <span className="dsh-notif-label">{t('showPreview.label')}</span>
                <ScopeTag
                  overridden={deviceOverrides.showPreview !== undefined}
                  restoreDataAttr="showPreview"
                  disabled={devicePrefsDisabled}
                  onRestore={() => restoreDeviceField('showPreview')}
                  t={t}
                />
              </div>
              {effective.showPreview && (
                <div className="dsh-notif-desc">{t('showPreview.lockscreenHint')}</div>
              )}
            </div>
            <div className="dsh-notif-control">
              <ToggleSwitch
                checked={effective.showPreview}
                disabled={devicePrefsDisabled}
                label={t('showPreview.label')}
                dataSetting="show-preview"
                onChange={(next) => {
                  updateDeviceOverride({ showPreview: next })
                }}
              />
            </div>
          </div>
        )}

        {!effective.hideContent && effective.showPreview && (
          <div className="dsh-notif-field">
            <div className="dsh-notif-copy">
              <div className="dsh-notif-title-line">
                <span className="dsh-notif-label">{t('previewLength.label')}</span>
                <ScopeTag
                  overridden={deviceOverrides.previewLength !== undefined}
                  restoreDataAttr="previewLength"
                  disabled={devicePrefsDisabled}
                  onRestore={() => restoreDeviceField('previewLength')}
                  t={t}
                />
              </div>
            </div>
            <div className="dsh-notif-control">
              <select
                className="dsh-notif-select"
                data-setting="preview-length"
                aria-label={t('previewLength.label')}
                value={String(effective.previewLength)}
                disabled={devicePrefsDisabled}
                onChange={(event) => {
                  const parsed = Number(event.target.value)
                  if (Number.isFinite(parsed)) {
                    updateDeviceOverride({ previewLength: clampPreviewLength(parsed) })
                  }
                }}
              >
                {getPreviewLengthOptions(effective.previewLength).map((len) => (
                  <option key={len} value={String(len)}>
                    {`${len} ${t('previewLength.unit')}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="dsh-notif-field">
          <div className="dsh-notif-copy">
            <div className="dsh-notif-title-line">
              <span className="dsh-notif-label">{t('clickBehavior.label')}</span>
              <ScopeTag
                overridden={deviceOverrides.clickBehavior !== undefined}
                restoreDataAttr="clickBehavior"
                disabled={devicePrefsDisabled}
                onRestore={() => restoreDeviceField('clickBehavior')}
                t={t}
              />
            </div>
          </div>
          <div className="dsh-notif-control">
            <select
              className="dsh-notif-select"
              data-setting="click-behavior"
              aria-label={t('clickBehavior.label')}
              value={effective.clickBehavior}
              disabled={devicePrefsDisabled}
              onChange={(event) => {
                updateDeviceOverride({ clickBehavior: event.target.value as ClickBehavior })
              }}
            >
              {CLICK_BEHAVIOR_VALUES.map((choice) => (
                <option key={choice} value={choice}>
                  {t(CLICK_BEHAVIOR_KEYS[choice])}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="dsh-notif-field">
          <div className="dsh-notif-copy">
            <div className="dsh-notif-title-line">
              <span className="dsh-notif-label">{t('sidebarHighlight.label')}</span>
            </div>
            <div className="dsh-notif-desc">{t('sidebarHighlight.description')}</div>
          </div>
          <div className="dsh-notif-control">
            <ToggleSwitch
              checked={effective.highlightUnreadSessions}
              disabled={devicePrefsDisabled}
              label={t('sidebarHighlight.label')}
              dataSetting="sidebar-highlight"
              onChange={(next) => {
                updateDeviceOverride({ highlightUnreadSessions: next })
              }}
            />
          </div>
        </div>
      </div>
  )

  const eventsListContent = (
    <div id="dsh-notif-events-panel" className="dsh-notif-panel">
      {NOTIFICATION_EVENT_KINDS.map((kind) => {
        const eventLabel = t(EVENT_KIND_KEYS[kind])
        const overridden = deviceOverrides.events?.[kind] !== undefined
        return (
          <div className="dsh-notif-field" key={kind}>
            <div className="dsh-notif-copy">
              <div className="dsh-notif-title-line">
                <span className="dsh-notif-label">{eventLabel}</span>
                <ScopeTag
                  overridden={overridden}
                  restoreDataAttr={`event:${kind}`}
                  disabled={devicePrefsDisabled}
                  onRestore={() => restoreEventRule(kind)}
                  t={t}
                />
              </div>
            </div>
            <div className="dsh-notif-control">
              <select
                className="dsh-notif-select"
                data-event-kind={kind}
                aria-label={eventLabel}
                value={effective.events[kind]}
                disabled={devicePrefsDisabled}
                onChange={(event) => {
                  const mode = event.target.value as EventNotifyMode
                  updateDeviceOverride({
                    events: {
                      ...(deviceOverrides.events ?? {}),
                      [kind]: mode,
                    },
                  })
                }}
              >
                {EVENT_NOTIFY_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode === 'follow' ? t('events.follow') : t(WHEN_LABEL_KEYS[mode])}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )
      })}
    </div>
  )

  const eventsSection = (
    <div className="dsh-notif-section">
      <button
        type="button"
        className="dsh-notif-expand-btn"
        data-section="events"
        aria-expanded={eventsExpanded}
        aria-controls="dsh-notif-events-panel"
        onClick={() => {
          setEventsExpanded((prev) => !prev)
        }}
      >
        <span className="dsh-notif-expand-copy">
          <span className="dsh-notif-title">{t('events.sectionTitle')}</span>
          <span className="dsh-notif-desc">
            {hasCustomEventOverrides ? t('events.summaryOverridden') : t('events.summaryDefault')}
          </span>
        </span>
        <ChevronIcon />
      </button>

      {eventsExpanded && eventsListContent}
    </div>
  )

  const hideContentField = (
    <div className="dsh-notif-field">
      <div className="dsh-notif-copy">
        <div className="dsh-notif-title-line">
          <span className="dsh-notif-label">{t('hideContent.label')}</span>
          <span className="dsh-notif-scope-tag">{t('scope.thisDevice')}</span>
          <ScopeTag
            overridden={deviceOverrides.hideContent !== undefined}
            restoreDataAttr="hideContent"
            disabled={devicePrefsDisabled}
            onRestore={() => restoreDeviceField('hideContent')}
            t={t}
          />
        </div>
        <div className="dsh-notif-desc">{t('hideContent.description')}</div>
      </div>
      <div className="dsh-notif-control">
        <ToggleSwitch
          checked={effective.hideContent}
          disabled={devicePrefsDisabled || configReliable === false}
          label={t('hideContent.label')}
          dataSetting="hide-content"
          onChange={(next) => {
            updateDeviceOverride({ hideContent: next })
          }}
        />
      </div>
    </div>
  )

  const sharedDefaultsFieldset = (
    <fieldset className="dsh-notif-subsection" data-scope="shared-defaults">
      <legend className="dsh-notif-subsection-title">{t('scope.sharedDefaults')}</legend>
      <div className="dsh-notif-note">{t('scope.sharedDefaultsHint')}</div>
      {canEditSharedDefaults !== true && (
        <div className="dsh-notif-note" role="note">
          {t('scope.sharedDefaultsReadOnly')}
        </div>
      )}

      <div className="dsh-notif-field">
        <span className="dsh-notif-label">{t('when.label')}</span>
        <div className="dsh-notif-control">
          <select
            className="dsh-notif-select"
            data-shared-setting="when"
            aria-label={`${t('scope.sharedDefaults')} - ${t('when.label')}`}
            value={sharedDefaults.when}
            disabled={canEditSharedDefaults !== true}
            onChange={(event) => {
              updateShared({ when: event.target.value as NotifyWhen })
            }}
          >
            {NOTIFY_WHEN_VALUES.map((mode) => (
              <option key={mode} value={mode}>
                {t(WHEN_LABEL_KEYS[mode])}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!sharedDefaults.hideContent && (
        <div className="dsh-notif-field">
          <span className="dsh-notif-label">{t('showWorkspaceName.label')}</span>
          <div className="dsh-notif-control">
            <ToggleSwitch
              checked={sharedDefaults.showWorkspaceName}
              disabled={canEditSharedDefaults !== true}
              label={`${t('scope.sharedDefaults')} - ${t('showWorkspaceName.label')}`}
              dataSharedSetting="show-workspace"
              onChange={(next) => {
                updateShared({ showWorkspaceName: next })
              }}
            />
          </div>
        </div>
      )}

      {!sharedDefaults.hideContent && (
        <div className="dsh-notif-field">
          <span className="dsh-notif-label">{t('showPreview.label')}</span>
          <div className="dsh-notif-control">
            <ToggleSwitch
              checked={sharedDefaults.showPreview}
              disabled={canEditSharedDefaults !== true}
              label={`${t('scope.sharedDefaults')} - ${t('showPreview.label')}`}
              dataSharedSetting="show-preview"
              onChange={(next) => {
                updateShared({ showPreview: next })
              }}
            />
          </div>
        </div>
      )}

      {!sharedDefaults.hideContent && sharedDefaults.showPreview && (
        <div className="dsh-notif-field">
          <span className="dsh-notif-label">{t('previewLength.label')}</span>
          <div className="dsh-notif-control">
            <select
              className="dsh-notif-select"
              data-shared-setting="preview-length"
              aria-label={`${t('scope.sharedDefaults')} - ${t('previewLength.label')}`}
              value={String(clampPreviewLength(sharedDefaults.previewLength))}
              disabled={canEditSharedDefaults !== true}
              onChange={(event) => {
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed)) {
                  updateShared({ previewLength: clampPreviewLength(parsed) })
                }
              }}
            >
              {getPreviewLengthOptions(sharedDefaults.previewLength).map((len) => (
                <option key={len} value={String(len)}>
                  {`${len} ${t('previewLength.unit')}`}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="dsh-notif-field">
        <span className="dsh-notif-label">{t('clickBehavior.label')}</span>
        <div className="dsh-notif-control">
          <select
            className="dsh-notif-select"
            data-shared-setting="click-behavior"
            aria-label={`${t('scope.sharedDefaults')} - ${t('clickBehavior.label')}`}
            value={sharedDefaults.clickBehavior}
            disabled={canEditSharedDefaults !== true}
            onChange={(event) => {
              updateShared({ clickBehavior: event.target.value as ClickBehavior })
            }}
          >
            {CLICK_BEHAVIOR_VALUES.map((choice) => (
              <option key={choice} value={choice}>
                {t(CLICK_BEHAVIOR_KEYS[choice])}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="dsh-notif-field">
        <span className="dsh-notif-label">{t('hideContent.label')}</span>
        <div className="dsh-notif-control">
          <ToggleSwitch
            checked={sharedDefaults.hideContent}
            disabled={canEditSharedDefaults !== true}
            label={`${t('scope.sharedDefaults')} - ${t('hideContent.label')}`}
            dataSharedSetting="hide-content"
            onChange={(next) => {
              updateShared({ hideContent: next })
            }}
          />
        </div>
      </div>
    </fieldset>
  )

  const diagnosticsContent = (
    <div className="dsh-notif-subsection" data-scope="diagnostics">
      <div className="dsh-notif-subsection-title">{t('diagnostics.title')}</div>
      <div className="dsh-notif-diag-summary">
        <div className="dsh-notif-diag-row">
          <span>{t('diagnostics.readiness.permission')}</span>
          <span className="dsh-notif-diag-value">
            {t(PERMISSION_READINESS_KEYS[permission])}
          </span>
        </div>
        <div className="dsh-notif-diag-row">
          <span>{t('diagnostics.readiness.connection')}</span>
          <span className="dsh-notif-diag-value">
            {scopeReady && connectionReady
              ? t('diagnostics.readiness.connection.ready')
              : t('diagnostics.readiness.connection.offline')}
          </span>
        </div>
        <div className="dsh-notif-diag-row">
          <span>{t('diagnostics.readiness.multiTab')}</span>
          <span className="dsh-notif-diag-value">
            {multiTabDedupSupported
              ? t('diagnostics.readiness.multiTab.supported')
              : t('diagnostics.readiness.multiTab.degraded')}
          </span>
        </div>
      </div>

      {diagnostics.length === 0 ? (
        <div className="dsh-notif-note">{t('diagnostics.empty')}</div>
      ) : (
        <ul className="dsh-notif-diag-list">
          {diagnostics.map((entry, index) => {
            const kindLabel =
              entry.kind === 'test'
                ? t('diagnostics.kind.test')
                : t(EVENT_KIND_KEYS[entry.kind] ?? 'events.kind.completed')
            return (
              <li
                key={`${entry.time}-${entry.kind}-${index}`}
                className="dsh-notif-diag-item"
              >
                <div className="dsh-notif-diag-meta">
                  <span>{formatDiagnosticTime(entry.time)}</span>
                  <span>{kindLabel}</span>
                </div>
                <div>{translateDiagnosticReason(entry, t)}</div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )

  const moreSection = (
    <div className="dsh-notif-section">
      <button
        type="button"
        className="dsh-notif-expand-btn"
        data-section="more"
        aria-expanded={moreExpanded}
        aria-controls="dsh-notif-more-panel"
        onClick={() => {
          setMoreExpanded((prev) => !prev)
        }}
      >
        <span className="dsh-notif-expand-copy">
          <span className="dsh-notif-title">{t('more.sectionTitle')}</span>
          <span className="dsh-notif-desc">{t('more.summary')}</span>
        </span>
        <ChevronIcon />
      </button>

      {moreExpanded && (
        <div id="dsh-notif-more-panel" className="dsh-notif-panel">
          {hideContentField}
          {sharedDefaultsFieldset}
          {diagnosticsContent}
        </div>
      )}
    </div>
  )

  const showPushSection =
    pushSupported !== undefined ||
    onToggleBackgroundPush !== undefined ||
    pushDevices.length > 0

  const pushSection = showPushSection ? (
    <div className="dsh-notif-section" data-section="background-push">
      <div className="dsh-notif-field">
        <div className="dsh-notif-copy">
          <div className="dsh-notif-title-line">
            <span className="dsh-notif-title">{t('push.toggleLabel')}</span>
            <span className="dsh-notif-scope-tag">{t('scope.thisDevice')}</span>
          </div>
          <div className="dsh-notif-desc">{t('push.toggleDesc')}</div>
          <div className="dsh-notif-note">{t('push.limitHint')}</div>
          <div className="dsh-notif-note">{t('push.offlinePrivacyNote')}</div>
        </div>
        <div className="dsh-notif-control">
          <ToggleSwitch
            checked={pushSubscribed}
            disabled={
              pushBusy ||
              busy ||
              !scopeReady ||
              !effectiveChecked ||
              pushSupported === false ||
              !onToggleBackgroundPush
            }
            label={t('push.toggleLabel')}
            dataSetting="background-push"
            onChange={(next) => {
              onToggleBackgroundPush?.(next)
            }}
          />
        </div>
      </div>

      {pushSupported === false && (
        <div className="dsh-notif-note" role="note">
          {t('push.unsupported')}
        </div>
      )}

      {pushStatusMessage && (
        <div className="dsh-notif-status" role="status">
          {pushStatusMessage}
        </div>
      )}

      <div className="dsh-notif-subsection" data-section="push-devices">
        <div className="dsh-notif-subsection-title">{t('push.devicesTitle')}</div>
        {pushDevices.length === 0 ? (
          <div className="dsh-notif-note">{t('push.devicesEmpty')}</div>
        ) : (
          <ul className="dsh-notif-diag-list">
            {pushDevices.map((device) => (
              <li key={device.deviceId} className="dsh-notif-diag-item">
                <div className="dsh-notif-field">
                  <div className="dsh-notif-title-line">
                    <span className="dsh-notif-label">{device.deviceLabel}</span>
                    {currentDeviceId === device.deviceId && (
                      <span className="dsh-notif-scope-tag">{t('push.thisDeviceBadge')}</span>
                    )}
                  </div>
                  {onRevokePushDevice && (
                    <button
                      type="button"
                      className="dsh-notif-link-btn"
                      data-revoke-device={device.deviceId}
                      disabled={pushBusy}
                      onClick={() => {
                        onRevokePushDevice(device.deviceId)
                      }}
                    >
                      {t('push.revokeButton')}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  ) : null

  const quietThrottleContent = (
    <>
      <div className="dsh-notif-field">
        <div className="dsh-notif-copy">
          <div className="dsh-notif-title-line">
            <span className="dsh-notif-label">{t('quietHours.label')}</span>
            <span className="dsh-notif-scope-tag">{t('scope.thisDevice')}</span>
          </div>
          <div className="dsh-notif-desc">{t('quietHours.description')}</div>
        </div>
        <div className="dsh-notif-control">
          <ToggleSwitch
            checked={effective.quietHours.enabled}
            disabled={devicePrefsDisabled}
            label={t('quietHours.label')}
            dataSetting="quiet-hours-enabled"
            onChange={(next) => {
              updateDeviceOverride({
                quietHours: { ...effective.quietHours, enabled: next },
              })
            }}
          />
        </div>
      </div>

      {effective.quietHours.enabled && (
        <>
          <div className="dsh-notif-field">
            <span className="dsh-notif-label">{t('quietHours.start')}</span>
            <div className="dsh-notif-control">
              <input
                type="time"
                className="dsh-notif-select"
                data-setting="quiet-hours-start"
                aria-label={t('quietHours.start')}
                value={effective.quietHours.start}
                disabled={devicePrefsDisabled}
                onChange={(event) => {
                  updateDeviceOverride({
                    quietHours: { ...effective.quietHours, start: event.target.value },
                  })
                }}
              />
            </div>
          </div>
          <div className="dsh-notif-field">
            <span className="dsh-notif-label">{t('quietHours.end')}</span>
            <div className="dsh-notif-control">
              <input
                type="time"
                className="dsh-notif-select"
                data-setting="quiet-hours-end"
                aria-label={t('quietHours.end')}
                value={effective.quietHours.end}
                disabled={devicePrefsDisabled}
                onChange={(event) => {
                  updateDeviceOverride({
                    quietHours: { ...effective.quietHours, end: event.target.value },
                  })
                }}
              />
            </div>
          </div>
          <div className="dsh-notif-field">
            <span className="dsh-notif-label">{t('quietHours.allowWait')}</span>
            <div className="dsh-notif-control">
              <ToggleSwitch
                checked={effective.quietHours.allowWaitEvents}
                disabled={devicePrefsDisabled}
                label={t('quietHours.allowWait')}
                dataSetting="quiet-hours-allow-wait"
                onChange={(next) => {
                  updateDeviceOverride({
                    quietHours: { ...effective.quietHours, allowWaitEvents: next },
                  })
                }}
              />
            </div>
          </div>
        </>
      )}

      <div className="dsh-notif-field">
        <div className="dsh-notif-copy">
          <span className="dsh-notif-label">{t('minDuration.label')}</span>
          <div className="dsh-notif-desc">{t('minDuration.description')}</div>
        </div>
        <div className="dsh-notif-control">
          <select
            className="dsh-notif-select"
            data-setting="min-duration"
            aria-label={t('minDuration.label')}
            value={String(effective.minDurationSeconds)}
            disabled={devicePrefsDisabled}
            onChange={(event) => {
              updateDeviceOverride({ minDurationSeconds: Number(event.target.value) })
            }}
          >
            {[0, 10, 30, 60, 300].map((sec) => (
              <option key={sec} value={String(sec)}>
                {`${sec} ${t('unit.seconds')}`}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="dsh-notif-field">
        <div className="dsh-notif-copy">
          <span className="dsh-notif-label">{t('minInterval.label')}</span>
          <div className="dsh-notif-desc">{t('minInterval.description')}</div>
        </div>
        <div className="dsh-notif-control">
          <select
            className="dsh-notif-select"
            data-setting="min-interval"
            aria-label={t('minInterval.label')}
            value={String(effective.minIntervalSeconds)}
            disabled={devicePrefsDisabled}
            onChange={(event) => {
              updateDeviceOverride({ minIntervalSeconds: Number(event.target.value) })
            }}
          >
            <option value="0">{`0 ${t('unit.seconds')}`}</option>
            <option value="30">{`30 ${t('unit.seconds')}`}</option>
            <option value="60">{`1 ${t('unit.minutes')}`}</option>
            <option value="300">{`5 ${t('unit.minutes')}`}</option>
          </select>
        </div>
      </div>
    </>
  )

  const soundTemplateContent = (
    <>
      <div className="dsh-notif-field">
        <div className="dsh-notif-copy">
          <span className="dsh-notif-label">{t('sound.label')}</span>
          <div className="dsh-notif-desc">{t('sound.description')}</div>
        </div>
        <div className="dsh-notif-control">
          <ToggleSwitch
            checked={effective.soundEnabled}
            disabled={devicePrefsDisabled}
            label={t('sound.label')}
            dataSetting="sound-enabled"
            onChange={(next) => {
              updateDeviceOverride({ soundEnabled: next })
            }}
          />
          {onPreviewSound && (
            <button
              type="button"
              className="dsh-notif-btn"
              data-action="preview-sound"
              disabled={busy}
              onClick={onPreviewSound}
            >
              {t('sound.previewButton')}
            </button>
          )}
        </div>
      </div>

      {soundFeedbackMessage && (
        <div className="dsh-notif-note" role="status">
          {soundFeedbackMessage}
        </div>
      )}

      {!effective.hideContent && (
        <div className="dsh-notif-subsection" data-section="templates">
          <div className="dsh-notif-note">{t('template.hint')}</div>
          <div className="dsh-notif-field">
            <span className="dsh-notif-label">{t('template.titleLabel')}</span>
            <div className="dsh-notif-control">
              <input
                type="text"
                className="dsh-notif-select"
                data-setting="title-template"
                aria-label={t('template.titleLabel')}
                maxLength={160}
                value={deviceOverrides.titleTemplate ?? ''}
                disabled={devicePrefsDisabled}
                onChange={(event) => {
                  const val = event.target.value
                  if (val.trim().length === 0) {
                    restoreDeviceField('titleTemplate')
                  } else {
                    updateDeviceOverride({ titleTemplate: val })
                  }
                }}
              />
            </div>
          </div>
          <div className="dsh-notif-field">
            <span className="dsh-notif-label">{t('template.bodyLabel')}</span>
            <div className="dsh-notif-control">
              <input
                type="text"
                className="dsh-notif-select"
                data-setting="body-template"
                aria-label={t('template.bodyLabel')}
                maxLength={300}
                value={deviceOverrides.bodyTemplate ?? ''}
                disabled={devicePrefsDisabled}
                onChange={(event) => {
                  const val = event.target.value
                  if (val.trim().length === 0) {
                    restoreDeviceField('bodyTemplate')
                  } else {
                    updateDeviceOverride({ bodyTemplate: val })
                  }
                }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )

  const crossDeviceContent = (
    <>
      <div className="dsh-notif-field">
        <div className="dsh-notif-copy">
          <span className="dsh-notif-label">{t('crossDevice.label')}</span>
          <div className="dsh-notif-desc">{t('crossDevice.description')}</div>
        </div>
        <div className="dsh-notif-control">
          <ToggleSwitch
            checked={effective.crossDeviceCompensation.enabled}
            disabled={devicePrefsDisabled}
            label={t('crossDevice.label')}
            dataSetting="cross-device-enabled"
            onChange={(next) => {
              updateDeviceOverride({
                crossDeviceCompensation: {
                  ...effective.crossDeviceCompensation,
                  enabled: next,
                },
              })
            }}
          />
        </div>
      </div>

      {effective.crossDeviceCompensation.enabled && (
        <div className="dsh-notif-field">
          <span className="dsh-notif-label">{t('crossDevice.delayLabel')}</span>
          <div className="dsh-notif-control">
            <select
              className="dsh-notif-select"
              data-setting="cross-device-delay"
              aria-label={t('crossDevice.delayLabel')}
              value={String(effective.crossDeviceCompensation.delaySeconds)}
              disabled={devicePrefsDisabled}
              onChange={(event) => {
                updateDeviceOverride({
                  crossDeviceCompensation: {
                    ...effective.crossDeviceCompensation,
                    delaySeconds: Number(event.target.value),
                  },
                })
              }}
            >
              {[15, 30, 60, 120].map((sec) => (
                <option key={sec} value={String(sec)}>
                  {`${sec} ${t('unit.seconds')}`}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </>
  )

  const advancedSection = (
    <div className="dsh-notif-section">
      <button
        type="button"
        className="dsh-notif-expand-btn"
        data-section="advanced"
        aria-expanded={advancedExpanded}
        aria-controls="dsh-notif-advanced-panel"
        onClick={() => {
          setAdvancedExpanded((prev) => !prev)
        }}
      >
        <span className="dsh-notif-expand-copy">
          <span className="dsh-notif-title">{t('advanced.sectionTitle')}</span>
          <span className="dsh-notif-desc">{t('advanced.summary')}</span>
        </span>
        <ChevronIcon />
      </button>

      {advancedExpanded && (
        <div id="dsh-notif-advanced-panel" className="dsh-notif-panel">
          {quietThrottleContent}
          {soundTemplateContent}
          {crossDeviceContent}
        </div>
      )}
    </div>
  )

  const historySection =
    variant === 'main-page' && notificationHistory !== undefined ? (
      <div className="dsh-notif-section" data-section="history">
        <div className="dsh-notif-field">
          <div className="dsh-notif-copy">
            <div className="dsh-notif-title">{t('history.sectionTitle')}</div>
            <div className="dsh-notif-desc">{t('history.description')}</div>
          </div>
          {onClearNotificationHistory && notificationHistory.length > 0 && (
            <button
              type="button"
              className="dsh-notif-link-btn"
              data-action="clear-history"
              onClick={onClearNotificationHistory}
            >
              {t('history.clearButton')}
            </button>
          )}
        </div>
        {notificationHistory.length === 0 ? (
          <div className="dsh-notif-note">{t('history.empty')}</div>
        ) : (
          <ul className="dsh-notif-diag-list">
            {notificationHistory.map((item) => {
              const kindLabel =
                item.kind === 'test'
                  ? t('diagnostics.kind.test')
                  : t(EVENT_KIND_KEYS[item.kind] ?? 'events.kind.completed')
              return (
                <li key={item.id} className="dsh-notif-diag-item">
                  <div className="dsh-notif-field">
                    <div className="dsh-notif-copy">
                      <div className="dsh-notif-diag-meta">
                        <span>{formatDiagnosticTime(item.time)}</span>
                        <span>{kindLabel}</span>
                        {item.workspaceName && <span>{item.workspaceName}</span>}
                      </div>
                      {item.sessionTitle && (
                        <div className="dsh-notif-label">{item.sessionTitle}</div>
                      )}
                    </div>
                    {item.sessionId && onOpenHistorySession && (
                      <button
                        type="button"
                        className="dsh-notif-link-btn"
                        data-open-history-session={item.sessionId}
                        onClick={() => {
                          onOpenHistorySession(item.sessionId!)
                        }}
                      >
                        {t('history.openSession')}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    ) : null

  const externalChannelsSection =
    externalChannels !== undefined ? (
      <div className="dsh-notif-subsection" data-section="external-channels">
        <div className="dsh-notif-subsection-title">{t('external.sectionTitle')}</div>
        <div className="dsh-notif-note">{t('external.description')}</div>
        {externalTestStatusMessage && (
          <div className="dsh-notif-status" role="status">
            {externalTestStatusMessage}
          </div>
        )}
        {externalChannels.length === 0 ? (
          <div className="dsh-notif-note">{t('external.empty')}</div>
        ) : (
          <ul className="dsh-notif-diag-list">
            {externalChannels.map((ch) => (
              <li key={ch.id} className="dsh-notif-diag-item">
                <div className="dsh-notif-field">
                  <div className="dsh-notif-title-line">
                    <span className="dsh-notif-label">{`${ch.id} (${ch.preset})`}</span>
                  </div>
                  {onTestExternalChannel && ch.configured && (
                    <button
                      type="button"
                      className="dsh-notif-link-btn"
                      data-test-external={ch.id}
                      onClick={() => {
                        onTestExternalChannel(ch.id)
                      }}
                    >
                      {t('external.testButton')}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    ) : null

  const relatedSection =
    showPwaRecommendation && (variant === 'settings-page' || variant === 'main-page') ? (
      <div className="dsh-notif-section" data-section="related-plugins">
        <div className="dsh-notif-field">
          <div className="dsh-notif-copy">
            <div className="dsh-notif-title">{t('related.sectionTitle')}</div>
            <div className="dsh-notif-label">{t('related.pwaTitle')}</div>
            <div className="dsh-notif-desc">{t('related.pwaDesc')}</div>
          </div>
          {onDismissPwaRecommendation && (
            <button
              type="button"
              className="dsh-notif-link-btn"
              data-action="dismiss-pwa-hint"
              onClick={onDismissPwaRecommendation}
            >
              {t('related.dismissButton')}
            </button>
          )}
        </div>
      </div>
    ) : null

  if (variant === 'settings-page' || variant === 'main-page') {
    const pageClassName =
      variant === 'main-page' ? 'dsh-notif-page dsh-notif-page--main' : 'dsh-notif-page'
    return (
      <div className={pageClassName} data-plugin="dsh-notification" data-variant={variant}>
        <div className="dsh-notif-page-inner">
          <header className="dsh-notif-page-header">
            <div className="dsh-notif-page-title-row">
              <NotificationBellIcon size={18} active={effectiveChecked} />
              <h1 className="dsh-notif-page-title">{t('page.title')}</h1>
            </div>
            <p className="dsh-notif-page-subtitle">{t('page.subtitle')}</p>
          </header>

          <nav className="dsh-notif-tabs" role="tablist" aria-label={t('tabs.ariaLabel')}>
            {PAGE_TAB_DEFS.map((tab) => {
              const selected = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`dsh-notif-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`dsh-notif-tabpanel-${tab.id}`}
                  data-tab={tab.id}
                  className="dsh-notif-tab"
                  onClick={() => {
                    setActiveTab(tab.id)
                  }}
                >
                  {t(tab.labelKey)}
                </button>
              )
            })}
          </nav>

          {activeTab === 'general' && (
            <div
              id="dsh-notif-tabpanel-general"
              role="tabpanel"
              aria-labelledby="dsh-notif-tab-general"
              className="dsh-notif-tabpanel"
              data-tabpanel="general"
            >
              <section className="dsh-notif-card">{deviceStatusSection}</section>
              <section className="dsh-notif-card">
                {preferencesSection}
                {hideContentField}
              </section>
            </div>
          )}

          {activeTab === 'rules' && (
            <div
              id="dsh-notif-tabpanel-rules"
              role="tabpanel"
              aria-labelledby="dsh-notif-tab-rules"
              className="dsh-notif-tabpanel"
              data-tabpanel="rules"
            >
              <section className="dsh-notif-card">
                <div className="dsh-notif-copy">
                  <div className="dsh-notif-title">{t('events.sectionTitle')}</div>
                  <div className="dsh-notif-desc">
                    {hasCustomEventOverrides ? t('events.summaryOverridden') : t('events.summaryDefault')}
                  </div>
                </div>
                {eventsListContent}
              </section>
              <section className="dsh-notif-card">{quietThrottleContent}</section>
              <section className="dsh-notif-card">{soundTemplateContent}</section>
            </div>
          )}

          {activeTab === 'devices' && (
            <div
              id="dsh-notif-tabpanel-devices"
              role="tabpanel"
              aria-labelledby="dsh-notif-tab-devices"
              className="dsh-notif-tabpanel"
              data-tabpanel="devices"
            >
              {pushSection && <section className="dsh-notif-card">{pushSection}</section>}
              <section className="dsh-notif-card">
                {crossDeviceContent}
                {sharedDefaultsFieldset}
              </section>
              {externalChannelsSection && (
                <section className="dsh-notif-card">{externalChannelsSection}</section>
              )}
            </div>
          )}

          {activeTab === 'activity' && (
            <div
              id="dsh-notif-tabpanel-activity"
              role="tabpanel"
              aria-labelledby="dsh-notif-tab-activity"
              className="dsh-notif-tabpanel"
              data-tabpanel="activity"
            >
              {historySection && <section className="dsh-notif-card">{historySection}</section>}
              <section className="dsh-notif-card">{diagnosticsContent}</section>
              {relatedSection && <section className="dsh-notif-card">{relatedSection}</section>}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="dsh-notif-row" data-plugin="dsh-notification">
      {deviceStatusSection}
      {preferencesSection}
      {eventsSection}
      {pushSection}
      {advancedSection}
      {moreSection}
    </div>
  )
}

export function NotificationSettingsPage(props: SettingsRowProps): ReactElement {
  return <SettingsRow {...props} variant={props.variant ?? 'settings-page'} />
}

export function NotificationMainPage(props: SettingsRowProps): ReactElement {
  return <SettingsRow {...props} variant={props.variant ?? 'main-page'} />
}
