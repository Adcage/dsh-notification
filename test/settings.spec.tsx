// @vitest-environment jsdom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { zh, en } from '../src/client/locales.ts'
import { SettingsRow } from '../src/client/SettingsRow.tsx'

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
})
