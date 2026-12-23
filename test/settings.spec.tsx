// @vitest-environment jsdom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act, useState } from 'react'
import { zh, en } from '../src/client/locales.ts'
import {
  NotificationBellIcon,
  NotificationMainPage,
  NotificationSettingsPage,
  SettingsRow,
} from '../src/client/SettingsRow.tsx'
import { injectStyles } from '../src/client/styles.ts'
import {
  DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  type DevicePreferenceOverrides,
  type SharedNotificationDefaults,
} from '../src/notification-policy.ts'
import type { NotificationDiagnosticEntry } from '../src/notification-event.ts'

function renderRow(props: Parameters<typeof SettingsRow>[0]) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(<SettingsRow {...props} />)
  })
  return {
    container,
    unmount() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

describe('SettingsRow UI and accessibility', () => {
  it('renders plain Chinese copy, accessible switch, and disabled test button when off', () => {
    const onToggle = vi.fn()
    const onTest = vi.fn()
    const view = renderRow({
      enabled: false,
      permission: 'default',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle,
      onTest,
      t: (key) => zh[key],
    })

    const toggle = view.container.querySelector('[role="switch"]') as HTMLButtonElement | null
    const testBtn = view.container.querySelector('button[data-action="send-test"]') as HTMLButtonElement | null
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    expect(view.container.textContent).toContain('此设备接收通知')
    expect(view.container.textContent).toContain('发送测试通知')
    expect(testBtn?.disabled).toBe(true)

    act(() => {
      toggle?.click()
    })
    expect(onToggle).toHaveBeenCalledWith(true)

    view.unmount()
  })

  it('enables test button only when both preference and browser permission are granted', () => {
    const onTest = vi.fn()
    const view = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: zh['test.requested'],
      onToggle: vi.fn(),
      onTest,
      t: (key) => zh[key],
    })

    const toggle = view.container.querySelector('[role="switch"]') as HTMLButtonElement | null
    const testBtn = view.container.querySelector('button[data-action="send-test"]') as HTMLButtonElement | null
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    expect(testBtn?.disabled).toBe(false)
    expect(view.container.textContent).toContain('宿主已响应，已向系统请求显示测试通知。')

    act(() => {
      testBtn?.click()
    })
    expect(onTest).toHaveBeenCalledTimes(1)

    view.unmount()
  })

  it('treats revoked permission as off and shows actionable blocked guidance', () => {
    const view = renderRow({
      enabled: true,
      permission: 'denied',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
    })

    const toggle = view.container.querySelector('[role="switch"]') as HTMLButtonElement | null
    const testBtn = view.container.querySelector('button[data-action="send-test"]') as HTMLButtonElement | null
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    expect(testBtn?.disabled).toBe(true)
    expect(view.container.textContent).toContain('浏览器已阻止通知。请在网站权限中允许通知。')

    view.unmount()
  })

  it('provides both zh and en locale dictionaries with matching keys', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(zh['permission.denied']).toBe('浏览器已阻止通知。请在网站权限中允许通知。')
    expect(zh['test.title']).toBe('DSH 测试通知')
    expect(zh['test.body']).toBe('此设备可以接收通知。')
  })

  it('hides preview length when showPreview is off, preserves saved length when re-enabled, and hides content controls when hideContent is on (A11)', () => {
    function StatefulHarness() {
      const [overrides, setOverrides] = useState<DevicePreferenceOverrides>({
        showPreview: true,
        previewLength: 120,
      })
      return (
        <SettingsRow
          enabled={true}
          permission="granted"
          scopeReady={true}
          busy={false}
          testing={false}
          errorMessage={null}
          statusMessage={null}
          onToggle={vi.fn()}
          onTest={vi.fn()}
          t={(key) => zh[key]}
          sharedDefaults={DEFAULT_SHARED_NOTIFICATION_DEFAULTS}
          deviceOverrides={overrides}
          onUpdateDeviceOverrides={setOverrides}
        />
      )
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => {
      root.render(<StatefulHarness />)
    })

    const getPreviewSwitch = () =>
      container.querySelector('[role="switch"][data-setting="show-preview"]') as HTMLButtonElement | null
    const getWorkspaceSwitch = () =>
      container.querySelector('[role="switch"][data-setting="show-workspace"]') as HTMLButtonElement | null
    const getPreviewLengthSelect = () =>
      container.querySelector('select[data-setting="preview-length"]') as HTMLSelectElement | null

    expect(getPreviewSwitch()?.getAttribute('aria-checked')).toBe('true')
    expect(getPreviewLengthSelect()).not.toBeNull()
    expect(getPreviewLengthSelect()?.value).toBe('120')
    expect(container.textContent).toContain('开启后，系统可能会在锁屏界面显示回答预览。')

    // Turn showPreview off -> length control and lock-screen note must disappear.
    act(() => {
      getPreviewSwitch()?.click()
    })
    expect(getPreviewSwitch()?.getAttribute('aria-checked')).toBe('false')
    expect(getPreviewLengthSelect()).toBeNull()
    expect(container.textContent).not.toContain('开启后，系统可能会在锁屏界面显示回答预览。')

    // Turn showPreview back on -> length 120 must be preserved.
    act(() => {
      getPreviewSwitch()?.click()
    })
    expect(getPreviewSwitch()?.getAttribute('aria-checked')).toBe('true')
    expect(getPreviewLengthSelect()?.value).toBe('120')
    expect(container.textContent).toContain('120 字')

    // Expand "更多设置" and enable "隐藏会话和内容" -> workspace, preview, and length all hide.
    const moreBtn = container.querySelector('button[data-section="more"]') as HTMLButtonElement | null
    expect(moreBtn).not.toBeNull()
    act(() => {
      moreBtn?.click()
    })
    const hideContentSwitch = container.querySelector(
      '[role="switch"][data-setting="hide-content"]',
    ) as HTMLButtonElement | null
    expect(hideContentSwitch).not.toBeNull()
    act(() => {
      hideContentSwitch?.click()
    })
    expect(getWorkspaceSwitch()).toBeNull()
    expect(getPreviewSwitch()).toBeNull()
    expect(getPreviewLengthSelect()).toBeNull()

    // Turn hideContent back off -> controls and saved 120 字 return.
    act(() => {
      hideContentSwitch?.click()
    })
    expect(getWorkspaceSwitch()).not.toBeNull()
    expect(getPreviewSwitch()).not.toBeNull()
    expect(getPreviewLengthSelect()?.value).toBe('120')

    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('distinguishes this device vs shared defaults and blocks non-owner edits to shared defaults', () => {
    const onUpdateSharedDefaults = vi.fn()
    const nonOwnerView = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
      deviceOverrides: {},
      canEditSharedDefaults: false,
      onUpdateSharedDefaults,
    })

    expect(nonOwnerView.container.textContent).toContain('此设备')
    const moreBtn = nonOwnerView.container.querySelector('button[data-section="more"]') as HTMLButtonElement | null
    act(() => {
      moreBtn?.click()
    })

    const sharedSection = nonOwnerView.container.querySelector('[data-scope="shared-defaults"]')
    expect(sharedSection).not.toBeNull()
    expect(sharedSection?.textContent).toContain('所有设备的默认设置')
    expect(sharedSection?.textContent).toContain('只有所有者可以更改所有设备的默认设置')

    const sharedWhenSelect = sharedSection?.querySelector(
      'select[data-shared-setting="when"]',
    ) as HTMLSelectElement | null
    expect(sharedWhenSelect?.disabled).toBe(true)
    nonOwnerView.unmount()

    const ownerView = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
      deviceOverrides: {},
      canEditSharedDefaults: true,
      onUpdateSharedDefaults,
    })

    const ownerMoreBtn = ownerView.container.querySelector('button[data-section="more"]') as HTMLButtonElement | null
    act(() => {
      ownerMoreBtn?.click()
    })
    const ownerSharedWhen = ownerView.container.querySelector(
      '[data-scope="shared-defaults"] select[data-shared-setting="when"]',
    ) as HTMLSelectElement | null
    expect(ownerSharedWhen?.disabled).toBe(false)
    act(() => {
      if (ownerSharedWhen) {
        ownerSharedWhen.value = 'always'
        ownerSharedWhen.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    expect(onUpdateSharedDefaults).toHaveBeenCalledWith(
      expect.objectContaining<Partial<SharedNotificationDefaults>>({ when: 'always' }),
    )
    ownerView.unmount()
  })

  it('triggers clearing device override when restore-follow button is clicked', () => {
    const onUpdateDeviceOverrides = vi.fn()
    const view = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
      deviceOverrides: {
        when: 'always',
        previewLength: 200,
      },
      onUpdateDeviceOverrides,
    })

    expect(view.container.textContent).toContain('此设备覆盖')
    const restoreWhenBtn = view.container.querySelector(
      'button[data-restore="when"]',
    ) as HTMLButtonElement | null
    expect(restoreWhenBtn).not.toBeNull()
    expect(restoreWhenBtn?.textContent).toContain('恢复跟随默认')

    act(() => {
      restoreWhenBtn?.click()
    })

    expect(onUpdateDeviceOverrides).toHaveBeenCalledWith({ previewLength: 200 })
    view.unmount()
  })

  it('expands event exceptions section and updates individual event rules', () => {
    const onUpdateDeviceOverrides = vi.fn()
    const view = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
      deviceOverrides: {},
      onUpdateDeviceOverrides,
    })

    const eventsBtn = view.container.querySelector('button[data-section="events"]') as HTMLButtonElement | null
    expect(eventsBtn).not.toBeNull()
    expect(eventsBtn?.getAttribute('aria-expanded')).toBe('false')
    expect(eventsBtn?.textContent).toContain('哪些情况需要通知')
    expect(eventsBtn?.textContent).toContain('默认例外：执行失败、等待处理等')
    expect(view.container.querySelector('select[data-event-kind="completed"]')).toBeNull()

    act(() => {
      eventsBtn?.click()
    })
    expect(eventsBtn?.getAttribute('aria-expanded')).toBe('true')

    const kinds = ['completed', 'failed', 'question', 'approval', 'plan-review', 'stopped'] as const
    for (const kind of kinds) {
      expect(view.container.querySelector(`select[data-event-kind="${kind}"]`)).not.toBeNull()
    }

    const completedSelect = view.container.querySelector(
      'select[data-event-kind="completed"]',
    ) as HTMLSelectElement
    act(() => {
      completedSelect.value = 'always'
      completedSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateDeviceOverrides).toHaveBeenCalledWith({
      events: { completed: 'always' },
    })

    view.unmount()
  })

  it('translates diagnostic reasonCodes into plain Chinese copy without leaking raw errors or previews', () => {
    const diagnostics: readonly NotificationDiagnosticEntry[] = [
      { time: Date.UTC(2026, 11, 19, 10, 0, 0), kind: 'completed', outcome: 'suppressed', reasonCode: 'viewing-target-session' },
      { time: Date.UTC(2026, 11, 19, 10, 1, 0), kind: 'completed', outcome: 'suppressed', reasonCode: 'using-dsh' },
      { time: Date.UTC(2026, 11, 19, 10, 2, 0), kind: 'completed', outcome: 'suppressed', reasonCode: 'device-disabled' },
      { time: Date.UTC(2026, 11, 19, 10, 3, 0), kind: 'stopped', outcome: 'suppressed', reasonCode: 'rule-off' },
      { time: Date.UTC(2026, 11, 19, 10, 4, 0), kind: 'question', outcome: 'expired', reasonCode: 'event-expired' },
      { time: Date.UTC(2026, 11, 19, 10, 5, 0), kind: 'completed', outcome: 'duplicate', reasonCode: 'duplicate' },
      { time: Date.UTC(2026, 11, 19, 10, 6, 0), kind: 'completed', outcome: 'unavailable', reasonCode: 'permission-not-granted' },
      { time: Date.UTC(2026, 11, 19, 10, 7, 0), kind: 'completed', outcome: 'unavailable', reasonCode: 'permission-unsupported' },
      { time: Date.UTC(2026, 11, 19, 10, 8, 0), kind: 'completed', outcome: 'unavailable', reasonCode: 'access-unconfirmed' },
      { time: Date.UTC(2026, 11, 19, 10, 9, 0), kind: 'failed', outcome: 'failed', reasonCode: 'display-failed' },
      { time: Date.UTC(2026, 11, 19, 10, 10, 0), kind: 'approval', outcome: 'system-requested', reasonCode: 'system-requested' },
      { time: Date.UTC(2026, 11, 19, 10, 11, 0), kind: 'plan-review', outcome: 'clicked', reasonCode: 'clicked' },
      { time: Date.UTC(2026, 11, 19, 10, 12, 0), kind: 'completed', outcome: 'unavailable', reasonCode: 'session-unavailable' },
      { time: Date.UTC(2026, 11, 19, 10, 13, 0), kind: 'completed', outcome: 'clicked', reasonCode: 'manual-open' },
      { time: Date.UTC(2026, 11, 19, 10, 14, 0), kind: 'completed', outcome: 'suppressed', reasonCode: 'mutex-degraded' },
      {
        time: Date.UTC(2026, 11, 19, 10, 15, 0),
        kind: 'failed',
        outcome: 'failed',
        reasonCode: 'RAW_STACK_SECRET_TOKEN_123 /private/session-id',
      },
    ]

    const view = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      connectionReady: true,
      multiTabDedupSupported: false,
      diagnostics,
    })

    const moreBtn = view.container.querySelector('button[data-section="more"]') as HTMLButtonElement | null
    act(() => {
      moreBtn?.click()
    })

    const diagSection = view.container.querySelector('[data-scope="diagnostics"]')
    expect(diagSection).not.toBeNull()
    const text = diagSection?.textContent ?? ''
    expect(text).toContain('通知检查')
    expect(text).toContain('没有提醒，因为你当时正在查看这个会话。')
    expect(text).toContain('没有提醒，因为你当时正在使用 DSH。')
    expect(text).toContain('没有提醒，因为此设备已关闭接收通知。')
    expect(text).toContain('没有提醒，因为这类事件已设置为关闭。')
    expect(text).toContain('未再提醒，因为这条等待事项已经处理或取消。')
    expect(text).toContain('这条事件已在当前设备的其他标签页提醒过。')
    expect(text).toContain('无法提醒，浏览器尚未允许显示通知。请在网站权限中允许通知。')
    expect(text).toContain('当前浏览器不支持系统通知。')
    expect(text).toContain('暂时无法确认会话权限，未发送通知。')
    expect(text).toContain('系统未能显示通知，请检查系统通知设置或勿扰模式。')
    expect(text).toContain('已向系统请求显示通知。')
    expect(text).toContain('已响应通知点击。')
    expect(text).toContain('这个会话已无法打开。')
    expect(text).toContain('浏览器未自动切换窗口，你可以直接在此打开会话。')
    expect(text).toContain('当前浏览器缺少跨标签页互斥能力，多标签页去重已降级。')

    // Never leak raw errors, stack traces, or session IDs.
    expect(text).not.toContain('RAW_STACK_SECRET_TOKEN_123')
    expect(text).not.toContain('/private/session-id')

    view.unmount()
  })

  it('shows manual-open banner or session-unavailable notice without leaking session IDs', () => {
    const onManualOpenSession = vi.fn()
    const view = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      manualOpenSessionId: 'secret-session-xyz',
      onManualOpenSession,
    })

    expect(view.container.textContent).toContain('浏览器未自动切换窗口，你可以直接在此打开会话。')
    expect(view.container.textContent).not.toContain('secret-session-xyz')
    const openBtn = view.container.querySelector('button[data-action="manual-open"]') as HTMLButtonElement | null
    expect(openBtn).not.toBeNull()
    expect(openBtn?.textContent).toContain('打开会话')
    act(() => {
      openBtn?.click()
    })
    expect(onManualOpenSession).toHaveBeenCalledWith('secret-session-xyz')
    view.unmount()

    const unavailableView = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      manualOpenUnavailable: true,
    })
    expect(unavailableView.container.textContent).toContain('这个会话已无法打开。')
    expect(unavailableView.container.querySelector('button[data-action="manual-open"]')).toBeNull()
    unavailableView.unmount()
  })

  it('has identical zh/en keys and zero forbidden developer jargon in user-facing labels', () => {
    const zhKeys = Object.keys(zh).sort()
    const enKeys = Object.keys(en).sort()
    expect(zhKeys).toEqual(enKeys)
    expect(zh['nav.label']).toBe('通知')
    expect(en['nav.label']).toBe('Notifications')
    expect(zh['page.title']).toBe('通知')
    expect(en['page.title']).toBe('Notifications')
    expect(zh['events.kind.plan-review']).toBe('等待我审阅计划')
    expect(en['events.kind.plan-review']).toBe('Waiting for plan review')
    expect(zh['test.title']).toBe('DSH 测试通知')
    expect(zh['test.body']).toBe('此设备可以接收通知。')

    const forbidden = [
      '多档',
      '策略矩阵',
      '抑制',
      '去重机制',
      '载荷',
      'VAPID',
      'Service Worker',
      'WebSocket',
      'IPC',
    ]

    for (const key of zhKeys) {
      expect(zh[key as keyof typeof zh].trim().length).toBeGreaterThan(0)
      expect(en[key as keyof typeof en].trim().length).toBeGreaterThan(0)
      for (const term of forbidden) {
        expect(zh[key as keyof typeof zh]).not.toContain(term)
        expect(en[key as keyof typeof en].toLowerCase()).not.toContain(term.toLowerCase())
      }
    }
  })

  it('injects responsive DSH-native styles supporting narrow 390px viewports', () => {
    injectStyles()
    const styleEl = document.getElementById('dsh-notification-styles')
    expect(styleEl).not.toBeNull()
    const css = styleEl?.textContent ?? ''
    expect(css).toContain('--dsw-alias-')
    expect(css).toContain('max-width: 100%')
    expect(css).toContain('min-width: 0')
    expect(css).toContain('@media (max-width: 480px)')
    expect(css).toContain(':focus-visible')
    expect(css).toContain('.dsh-notif-page')
    expect(css).toContain('.dsh-notif-page--main')
    expect(css).toContain('.dsh-notif-page-header')
    expect(css).toContain('.dsh-notif-banner')
    expect(css).toContain('--dsw-alias-brand-primary')
    expect(css).toContain('max-width: 760px')
    expect(css).toContain('overflow-y: auto')
  })

  it('shows muted state hint when off and enforces conservative hiding when configReliable is false', () => {
    const view = renderRow({
      enabled: false,
      permission: 'default',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      configReliable: false,
    })

    const prefs = view.container.querySelector('.dsh-notif-prefs')
    expect(prefs?.getAttribute('data-muted')).toBe('true')
    expect(view.container.textContent).toContain('此设备当前未开启接收通知，以下偏好将在开启并允许通知后生效。')
    expect(view.container.textContent).toContain('暂时无法确认共享设置，已在此设备隐藏会话名称和回答内容。')
    expect(view.container.querySelector('[data-setting="show-workspace"]')).toBeNull()
    expect(view.container.querySelector('[data-setting="show-preview"]')).toBeNull()
    expect(view.container.querySelector('[data-setting="preview-length"]')).toBeNull()
    view.unmount()
  })

  it('supports dedicated onRestoreDeviceDefault callback and partial event override restore', () => {
    const onRestoreDeviceDefault = vi.fn()
    const view = renderRow({
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => en[key],
      deviceOverrides: {
        when: 'always',
        events: { completed: 'always', stopped: 'always' },
      },
      onRestoreDeviceDefault,
    })

    expect(view.container.textContent).toContain('Receive notifications on this device')
    const restoreWhen = view.container.querySelector('button[data-restore="when"]') as HTMLButtonElement | null
    act(() => {
      restoreWhen?.click()
    })
    expect(onRestoreDeviceDefault).toHaveBeenCalledWith('when')

    const eventsBtn = view.container.querySelector('button[data-section="events"]') as HTMLButtonElement | null
    act(() => {
      eventsBtn?.click()
    })
    const restoreCompleted = view.container.querySelector(
      'button[data-restore="event:completed"]',
    ) as HTMLButtonElement | null
    act(() => {
      restoreCompleted?.click()
    })
    expect(onRestoreDeviceDefault).toHaveBeenCalledWith({ eventKind: 'completed' })
    view.unmount()
  })

  it('renders standalone page header, grouped cards, and data-plugin for settings-page and main-page variants', () => {
    const baseProps = {
      enabled: true,
      permission: 'granted' as const,
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key: keyof typeof zh) => zh[key],
    }

    const settingsView = renderRow({ ...baseProps, variant: 'settings-page' })
    const settingsRoot = settingsView.container.firstElementChild as HTMLElement | null
    expect(settingsRoot?.getAttribute('data-plugin')).toBe('dsh-notification')
    expect(settingsRoot?.classList.contains('dsh-notif-page')).toBe(true)
    expect(settingsRoot?.classList.contains('dsh-notif-page--main')).toBe(false)
    expect(settingsView.container.querySelector('.dsh-notif-page-header')?.textContent).toContain('通知')
    expect(settingsView.container.querySelector('.dsh-notif-page-header')?.textContent).toContain(
      zh['page.subtitle'],
    )
    expect(settingsView.container.querySelectorAll('.dsh-notif-card').length).toBeGreaterThanOrEqual(2)
    settingsView.unmount()

    const mainView = renderRow({ ...baseProps, variant: 'main-page' })
    const mainRoot = mainView.container.firstElementChild as HTMLElement | null
    expect(mainRoot?.getAttribute('data-plugin')).toBe('dsh-notification')
    expect(mainRoot?.classList.contains('dsh-notif-page')).toBe(true)
    expect(mainRoot?.classList.contains('dsh-notif-page--main')).toBe(true)
    expect(mainView.container.querySelector('.dsh-notif-page-header')?.textContent).toContain('通知')
    mainView.unmount()

    // Convenience alias components render the corresponding standalone variants.
    const aliasContainer = document.createElement('div')
    document.body.appendChild(aliasContainer)
    const aliasRoot = createRoot(aliasContainer)
    act(() => {
      aliasRoot.render(
        <>
          <NotificationSettingsPage {...baseProps} />
          <NotificationMainPage {...baseProps} />
        </>,
      )
    })
    expect(aliasContainer.querySelectorAll('.dsh-notif-page').length).toBe(2)
    expect(aliasContainer.querySelectorAll('.dsh-notif-page--main').length).toBe(1)
    act(() => {
      aliasRoot.unmount()
    })
    aliasContainer.remove()
  })

  it('shows prominent permission prompt banner when enabled and permission is default, invoking onRequestPermission', () => {
    const onRequestPermission = vi.fn()
    const onToggle = vi.fn()
    const view = renderRow({
      variant: 'main-page',
      enabled: true,
      permission: 'default',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle,
      onTest: vi.fn(),
      onRequestPermission,
      t: (key) => zh[key],
    })

    const banner = view.container.querySelector('[data-section="permission-prompt"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain(zh['permission.allowTitle'])
    expect(banner?.textContent).toContain(zh['permission.allowDesc'])
    const allowBtn = banner?.querySelector('button[data-action="allow-permission"]') as HTMLButtonElement | null
    expect(allowBtn).not.toBeNull()
    expect(allowBtn?.textContent).toContain(zh['permission.allowButton'])

    act(() => {
      allowBtn?.click()
    })
    expect(onRequestPermission).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
    view.unmount()

    // Falls back to onToggle(true) when onRequestPermission is omitted.
    const fallbackOnToggle = vi.fn()
    const fallbackView = renderRow({
      enabled: true,
      permission: 'default',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: fallbackOnToggle,
      onTest: vi.fn(),
      t: (key) => zh[key],
    })
    const fallbackBtn = fallbackView.container.querySelector(
      '[data-section="permission-prompt"] button[data-action="allow-permission"]',
    ) as HTMLButtonElement | null
    act(() => {
      fallbackBtn?.click()
    })
    expect(fallbackOnToggle).toHaveBeenCalledWith(true)
    fallbackView.unmount()

    // Hidden when disabled, denied, or scope is not ready.
    for (const hiddenCase of [
      { enabled: false, permission: 'default' as const, scopeReady: true },
      { enabled: true, permission: 'denied' as const, scopeReady: true },
      { enabled: true, permission: 'default' as const, scopeReady: false },
    ]) {
      const hiddenView = renderRow({
        ...hiddenCase,
        busy: false,
        testing: false,
        errorMessage: null,
        statusMessage: null,
        onToggle: vi.fn(),
        onTest: vi.fn(),
        t: (key) => zh[key],
      })
      expect(hiddenView.container.querySelector('[data-section="permission-prompt"]')).toBeNull()
      hiddenView.unmount()
    }
  })

  it('renders accessible NotificationBellIcon SVG with stroke="currentColor" and aria-hidden="true"', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => {
      root.render(
        <>
          <NotificationBellIcon />
          <NotificationBellIcon size={20} active />
        </>,
      )
    })

    const svgs = container.querySelectorAll('svg')
    expect(svgs.length).toBe(2)
    expect(svgs[0]?.getAttribute('aria-hidden')).toBe('true')
    expect(svgs[0]?.getAttribute('width')).toBe('16')
    expect(svgs[0]?.getAttribute('height')).toBe('16')
    expect(svgs[0]?.innerHTML).toContain('stroke="currentColor"')

    expect(svgs[1]?.getAttribute('aria-hidden')).toBe('true')
    expect(svgs[1]?.getAttribute('width')).toBe('20')
    expect(svgs[1]?.getAttribute('height')).toBe('20')
    expect(svgs[1]?.getAttribute('data-active')).toBe('true')

    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('organizes standalone settings-page and main-page into 4 accessible sub-tabs', () => {
    const view = renderRow({
      variant: 'main-page',
      enabled: true,
      permission: 'granted',
      scopeReady: true,
      busy: false,
      testing: false,
      errorMessage: null,
      statusMessage: null,
      onToggle: vi.fn(),
      onTest: vi.fn(),
      t: (key) => zh[key],
      pushSupported: true,
      pushSubscribed: false,
      pushDevices: [],
      onToggleBackgroundPush: vi.fn(),
      notificationHistory: [],
      externalChannels: [],
      showPwaRecommendation: true,
      onDismissPwaRecommendation: vi.fn(),
    })

    const tabs = view.container.querySelectorAll('[role="tab"]')
    expect(tabs.length).toBe(4)

    // Default tab: general
    expect(view.container.querySelector('[data-tab="general"]')?.getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('[data-tabpanel="general"]')).not.toBeNull()
    expect(view.container.querySelector('[data-setting="device-enabled"]')).not.toBeNull()
    expect(view.container.querySelector('[data-setting="sidebar-highlight"]')?.getAttribute('aria-checked')).toBe('true')
    expect(view.container.querySelector('[data-setting="hide-content"]')).not.toBeNull()
    expect(view.container.querySelector('[data-event-kind="completed"]')).toBeNull()

    // Switch to rules tab: event rules + quiet hours + sound visible directly without extra accordions
    const rulesTab = view.container.querySelector('[data-tab="rules"]') as HTMLButtonElement | null
    act(() => {
      rulesTab?.click()
    })
    expect(rulesTab?.getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('[data-tabpanel="rules"]')).not.toBeNull()
    expect(view.container.querySelector('[data-event-kind="completed"]')).not.toBeNull()
    expect(view.container.querySelector('[data-setting="quiet-hours-enabled"]')).not.toBeNull()
    expect(view.container.querySelector('[data-setting="sound-enabled"]')).not.toBeNull()

    // Switch to devices tab: background push + cross-device + shared defaults + external channels
    const devicesTab = view.container.querySelector('[data-tab="devices"]') as HTMLButtonElement | null
    act(() => {
      devicesTab?.click()
    })
    expect(devicesTab?.getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('[data-section="background-push"]')).not.toBeNull()
    expect(view.container.querySelector('[data-scope="shared-defaults"]')).not.toBeNull()
    expect(view.container.querySelector('[data-section="external-channels"]')).not.toBeNull()

    // Switch to activity tab: history + diagnostics + related plugins
    const activityTab = view.container.querySelector('[data-tab="activity"]') as HTMLButtonElement | null
    act(() => {
      activityTab?.click()
    })
    expect(activityTab?.getAttribute('aria-selected')).toBe('true')
    expect(view.container.querySelector('[data-section="history"]')).not.toBeNull()
    expect(view.container.querySelector('[data-scope="diagnostics"]')).not.toBeNull()
    expect(view.container.querySelector('[data-section="related-plugins"]')).not.toBeNull()

    view.unmount()
  })
})
