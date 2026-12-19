import type { ReactElement } from 'react'
import { canSendDeviceNotification, type NotificationPermissionState } from './device-preference.ts'
import type { NotificationTranslate } from './locales.ts'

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
}: SettingsRowProps): ReactElement {
  const effectiveChecked = canSendDeviceNotification(enabled, permission)
  const switchDisabled = busy || !scopeReady || permission === 'unsupported'
  const testDisabled = testing || busy || !scopeReady || !effectiveChecked

  let hint: string | null = null
  if (permission === 'unsupported') {
    hint = t('permission.unsupported')
  } else if (permission === 'denied') {
    hint = t('permission.denied')
  } else if (!scopeReady) {
    hint = t('scope.loading')
  } else if (permission === 'default' && !effectiveChecked) {
    hint = t('permission.default')
  }

  return (
    <div className="dsh-notif-row" data-plugin="dsh-notification">
      <div className="dsh-notif-main">
        <div className="dsh-notif-copy">
          <div className="dsh-notif-title">{t('device.title')}</div>
          <div className="dsh-notif-desc">{t('device.description')}</div>
        </div>
        <button
          type="button"
          role="switch"
          className="dsh-notif-switch"
          aria-checked={effectiveChecked}
          aria-label={t('device.title')}
          disabled={switchDisabled}
          onClick={() => {
            onToggle(!effectiveChecked)
          }}
        >
          <span className="dsh-notif-thumb" aria-hidden="true" />
        </button>
      </div>

      {hint !== null && (
        <div className={permission === 'denied' ? 'dsh-notif-error' : 'dsh-notif-note'} role={permission === 'denied' ? 'alert' : undefined}>
          {hint}
        </div>
      )}

      {errorMessage !== null && (
        <div className="dsh-notif-error" role="alert">
          {errorMessage}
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
    </div>
  )
}
