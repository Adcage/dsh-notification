import { describe, expect, it, vi } from 'vitest'
import {
  NotificationClickRouter,
  SESSION_UNAVAILABLE_MESSAGE,
  buildSafeSessionOpenUrl,
  handlePostReadyPendingSessionOpen,
  parsePendingSessionFromUrl,
  selectClickTarget,
  type ClickCandidateTab,
  type NotificationClickPayload,
} from '../src/client/notification-click.ts'

describe('selectClickTarget', () => {
  const tabAWithDraft: ClickCandidateTab = {
    tabId: 'tab-a',
    mainArea: 'conversation',
    activeSessionId: 'sess-a',
    lastActiveAt: 5_000,
    visible: true,
    focused: true,
  }

  const tabB1Older: ClickCandidateTab = {
    tabId: 'tab-b1',
    mainArea: 'conversation',
    activeSessionId: 'sess-b',
    lastActiveAt: 1_000,
    visible: false,
    focused: false,
  }

  const tabB2Recent: ClickCandidateTab = {
    tabId: 'tab-b2',
    mainArea: 'conversation',
    activeSessionId: 'sess-b',
    lastActiveAt: 3_000,
    visible: false,
    focused: false,
  }

  const tabSettingsStaleB: ClickCandidateTab = {
    tabId: 'tab-settings',
    mainArea: 'settings',
    activeSessionId: 'sess-b',
    lastActiveAt: 4_500,
    visible: true,
    focused: false,
  }

  it('A01/A05 reuse-session-tab: picks most recent conversation tab already showing target session B, ignoring Tab A and settings tabs', () => {
    const selection = selectClickTarget({
      behavior: 'reuse-session-tab',
      tabs: [tabAWithDraft, tabB1Older, tabB2Recent, tabSettingsStaleB],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({
      strategy: 'focus-existing',
      tab: tabB2Recent,
    })
  })

  it('A06 reuse-session-tab: falls back to most recent DSH tab with reuse-tab when no conversation tab shows target session', () => {
    const tabCOlder: ClickCandidateTab = {
      tabId: 'tab-c',
      mainArea: 'other-panel',
      lastActiveAt: 2_000,
      visible: false,
      focused: false,
    }

    const selection = selectClickTarget({
      behavior: 'reuse-session-tab',
      tabs: [tabCOlder, tabAWithDraft, tabSettingsStaleB],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({
      strategy: 'reuse-tab',
      tab: tabAWithDraft,
    })
  })

  it('reuse-session-tab: treats a settings tab holding stale target sessionId as reuse-tab, not focus-existing', () => {
    const selection = selectClickTarget({
      behavior: 'reuse-session-tab',
      tabs: [tabSettingsStaleB],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({
      strategy: 'reuse-tab',
      tab: tabSettingsStaleB,
    })
  })

  it('reuse-session-tab: selects open-new-tab only when zero live DSH tabs exist', () => {
    const selection = selectClickTarget({
      behavior: 'reuse-session-tab',
      tabs: [],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({ strategy: 'open-new-tab' })
  })

  it('reuse-recent-dsh-tab: reuses overall most recent DSH tab even when an older tab already displays target session', () => {
    const selection = selectClickTarget({
      behavior: 'reuse-recent-dsh-tab',
      tabs: [tabB2Recent, tabAWithDraft],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({
      strategy: 'reuse-tab',
      tab: tabAWithDraft,
    })
  })

  it('reuse-recent-dsh-tab: focuses without navigating when the most recent DSH tab already shows target session in conversation', () => {
    const tabBNewest: ClickCandidateTab = {
      ...tabB2Recent,
      lastActiveAt: 9_000,
    }
    const selection = selectClickTarget({
      behavior: 'reuse-recent-dsh-tab',
      tabs: [tabAWithDraft, tabBNewest],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({
      strategy: 'focus-existing',
      tab: tabBNewest,
    })
  })

  it('reuse-recent-dsh-tab: opens new tab when zero live DSH tabs exist', () => {
    const selection = selectClickTarget({
      behavior: 'reuse-recent-dsh-tab',
      tabs: [],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({ strategy: 'open-new-tab' })
  })

  it('always-new-tab: always selects open-new-tab even when target session tab is open', () => {
    const selection = selectClickTarget({
      behavior: 'always-new-tab',
      tabs: [tabAWithDraft, tabB2Recent],
      targetSessionId: 'sess-b',
    })

    expect(selection).toEqual({ strategy: 'open-new-tab' })
  })
})

describe('safe URL helpers', () => {
  it('buildSafeSessionOpenUrl builds a strict same-origin URL carrying only sessionId and clickId', () => {
    const url = buildSafeSessionOpenUrl('https://dsh.example.com', 'sess-b_123', 'click-456')

    expect(url).toBe('https://dsh.example.com/?dsh_notif_session=sess-b_123&dsh_notif_click=click-456')
    const parsed = new URL(url)
    expect(Array.from(parsed.searchParams.keys())).toEqual(['dsh_notif_session', 'dsh_notif_click'])
  })

  it('buildSafeSessionOpenUrl allows http localhost origins and strips trailing slash cleanly', () => {
    const url = buildSafeSessionOpenUrl('http://localhost:5173/', 'sess-local', 'click-1')
    expect(url).toBe('http://localhost:5173/?dsh_notif_session=sess-local&dsh_notif_click=click-1')
  })

  it('buildSafeSessionOpenUrl rejects javascript:, data:, file:, credentials, paths/queries, and invalid sessionIds/clickIds', () => {
    const badOrigins = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'https://user:secret@dsh.example.com',
      'https://dsh.example.com/evil/redirect',
      'https://dsh.example.com/?redirect=https://evil.com',
      'https://dsh.example.com/#frag',
      'not-a-url',
      '',
    ]
    for (const origin of badOrigins) {
      expect(() => buildSafeSessionOpenUrl(origin, 'sess-b', 'click-1')).toThrow()
    }

    const badSessionIds = [
      '',
      '   ',
      'sess with space',
      'javascript:alert(1)',
      'https://evil.com',
      '../secret',
      'sess?token=1',
      'sess#hash',
      '<script>alert(1)</script>',
      'sess\nline2',
      'a'.repeat(257),
    ]
    for (const sessionId of badSessionIds) {
      expect(() => buildSafeSessionOpenUrl('https://dsh.example.com', sessionId, 'click-1')).toThrow()
    }

    expect(() => buildSafeSessionOpenUrl('https://dsh.example.com', 'sess-b', '')).toThrow()
    expect(() => buildSafeSessionOpenUrl('https://dsh.example.com', 'sess-b', 'bad click')).toThrow()
  })

  it('parsePendingSessionFromUrl extracts valid sessionId and optional clickId safely', () => {
    expect(
      parsePendingSessionFromUrl(
        'https://dsh.example.com/?dsh_notif_session=sess-b&dsh_notif_click=click-1',
      ),
    ).toEqual({ sessionId: 'sess-b', clickId: 'click-1' })

    expect(
      parsePendingSessionFromUrl('https://dsh.example.com/?dsh_notif_session=sess-b'),
    ).toEqual({ sessionId: 'sess-b' })
  })

  it('parsePendingSessionFromUrl rejects javascript:, cross-origin URLs, invalid sessionIds, and malformed clickIds', () => {
    expect(parsePendingSessionFromUrl('javascript:alert(1)?dsh_notif_session=sess-b')).toBeUndefined()
    expect(parsePendingSessionFromUrl('not a url')).toBeUndefined()
    expect(
      parsePendingSessionFromUrl(
        'https://evil.example.com/?dsh_notif_session=sess-b&dsh_notif_click=click-1',
        'https://dsh.example.com',
      ),
    ).toBeUndefined()
    expect(
      parsePendingSessionFromUrl('https://dsh.example.com/?dsh_notif_session=javascript:alert(1)'),
    ).toBeUndefined()
    expect(
      parsePendingSessionFromUrl('https://dsh.example.com/?dsh_notif_session=../escape'),
    ).toBeUndefined()
    expect(
      parsePendingSessionFromUrl('https://dsh.example.com/?dsh_notif_session=sess%20space'),
    ).toBeUndefined()
    expect(
      parsePendingSessionFromUrl(
        'https://dsh.example.com/?dsh_notif_session=sess-b&dsh_notif_click=bad%20click',
      ),
    ).toBeUndefined()
    expect(parsePendingSessionFromUrl('https://dsh.example.com/?other=1')).toBeUndefined()
  })
})

describe('NotificationClickRouter', () => {
  const origin = 'https://dsh.example.com'
  const activeScope = '0123456789abcdef0123456789abcdef'

  const basePayload = (overrides: Partial<NotificationClickPayload> = {}): NotificationClickPayload => ({
    plugin: 'dsh-notification',
    clickId: 'click-001',
    eventId: 'v1:event-001',
    sessionId: 'sess-b',
    scopeKey: activeScope,
    ...overrides,
  })

  it('A01/A05: focuses the most recent tab showing B without touching Tab A draft, navigating, or opening new tabs', async () => {
    const focusTab = vi.fn().mockResolvedValue(true)
    const openSession = vi.fn()
    const openSessionInTab = vi.fn()
    const openNewTab = vi.fn()
    const onManualOpenAvailable = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getClickBehavior: () => 'reuse-session-tab',
      getCandidateTabs: () => [
        {
          tabId: 'tab-a',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 9_000,
          visible: true,
          focused: true,
        },
        {
          tabId: 'tab-b1',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 2_000,
          visible: false,
          focused: false,
        },
        {
          tabId: 'tab-b2',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 6_000,
          visible: false,
          focused: false,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      openSession,
      openSessionInTab,
      openNewTab,
      onManualOpenAvailable,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({
      ok: true,
      action: 'focused-existing-session-tab',
      tabId: 'tab-b2',
      focusGranted: true,
    })
    expect(focusTab).toHaveBeenCalledTimes(1)
    expect(focusTab).toHaveBeenCalledWith('tab-b2')
    expect(openSession).not.toHaveBeenCalled()
    expect(openSessionInTab).not.toHaveBeenCalled()
    expect(openNewTab).not.toHaveBeenCalled()
    expect(onManualOpenAvailable).not.toHaveBeenCalled()
  })

  it('A06: reuses recent DSH tab via native openSession when no tab shows B, with zero new tabs', async () => {
    const focusTab = vi.fn().mockResolvedValue(true)
    const openSession = vi.fn().mockResolvedValue(undefined)
    const openNewTab = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getClickBehavior: () => 'reuse-session-tab',
      getCandidateTabs: () => [
        {
          tabId: 'tab-a',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 8_000,
          visible: true,
          focused: true,
        },
        {
          tabId: 'tab-old',
          mainArea: 'settings',
          lastActiveAt: 1_000,
          visible: false,
          focused: false,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      openSession,
      openNewTab,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({
      ok: true,
      action: 'reused-dsh-tab',
      tabId: 'tab-a',
      focusGranted: true,
    })
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(openSession).toHaveBeenCalledWith('sess-b')
    expect(focusTab).toHaveBeenCalledTimes(1)
    expect(focusTab).toHaveBeenCalledWith('tab-a')
    expect(openNewTab).not.toHaveBeenCalled()
  })

  it('A06 peer reuse: delegates native openSession to chosen peer tab without touching selfTab', async () => {
    const focusTab = vi.fn().mockResolvedValue(true)
    const openSession = vi.fn()
    const openSessionInTab = vi.fn().mockResolvedValue(true)
    const openNewTab = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-self',
      origin,
      getScopeKey: () => activeScope,
      getClickBehavior: () => 'reuse-session-tab',
      getCandidateTabs: () => [
        {
          tabId: 'tab-self',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 1_000,
          visible: false,
          focused: false,
        },
        {
          tabId: 'tab-peer',
          mainArea: 'settings',
          lastActiveAt: 7_000,
          visible: true,
          focused: true,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      openSession,
      openSessionInTab,
      openNewTab,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({
      ok: true,
      action: 'reused-dsh-tab',
      tabId: 'tab-peer',
      focusGranted: true,
    })
    expect(openSession).not.toHaveBeenCalled()
    expect(openSessionInTab).toHaveBeenCalledTimes(1)
    expect(openSessionInTab).toHaveBeenCalledWith('tab-peer', 'sess-b')
    expect(focusTab).toHaveBeenCalledWith('tab-peer')
    expect(openNewTab).not.toHaveBeenCalled()
  })

  it('returns navigation-unavailable when native openSession capability is absent for reuse-tab', async () => {
    const focusTab = vi.fn().mockResolvedValue(true)
    const openNewTab = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [
        {
          tabId: 'tab-a',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 8_000,
          visible: true,
          focused: true,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      openNewTab,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({ ok: false, reason: 'navigation-unavailable' })
    expect(openNewTab).not.toHaveBeenCalled()
  })

  it('A06/P05: when browser denies focus() on existing session tab, returns focusGranted:false, invokes manual open callback, and NEVER opens a new tab', async () => {
    const focusTab = vi.fn().mockResolvedValue(false)
    const openNewTab = vi.fn()
    const onManualOpenAvailable = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [
        {
          tabId: 'tab-b',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 4_000,
          visible: false,
          focused: false,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      openNewTab,
      onManualOpenAvailable,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({
      ok: true,
      action: 'focused-existing-session-tab',
      tabId: 'tab-b',
      focusGranted: false,
    })
    expect(focusTab).toHaveBeenCalledTimes(1)
    expect(openNewTab).not.toHaveBeenCalled()
    expect(onManualOpenAvailable).toHaveBeenCalledTimes(1)
    expect(onManualOpenAvailable).toHaveBeenCalledWith('sess-b')
  })

  it('A06/P05: when browser denies focus() on reused DSH tab (or throws), returns focusGranted:false, triggers manual open, and NEVER opens new tabs', async () => {
    const focusTab = vi.fn().mockRejectedValue(new Error('focus denied by browser'))
    const openSession = vi.fn().mockResolvedValue(true)
    const openNewTab = vi.fn()
    const onManualOpenAvailable = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [
        {
          tabId: 'tab-a',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 4_000,
          visible: true,
          focused: false,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      openSession,
      focusTab,
      openNewTab,
      onManualOpenAvailable,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({
      ok: true,
      action: 'reused-dsh-tab',
      tabId: 'tab-a',
      focusGranted: false,
    })
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(openNewTab).not.toHaveBeenCalled()
    expect(onManualOpenAvailable).toHaveBeenCalledTimes(1)
    expect(onManualOpenAvailable).toHaveBeenCalledWith('sess-b')
  })

  it('always-new-tab: opens a single safe same-origin URL once without looping', async () => {
    const openNewTab = vi.fn().mockResolvedValue(true)
    const focusTab = vi.fn()
    const openSession = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getClickBehavior: () => 'always-new-tab',
      getCandidateTabs: () => [
        {
          tabId: 'tab-b',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 9_000,
          visible: true,
          focused: true,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      openSession,
      openNewTab,
    })

    const result = await router.handleClick(basePayload({ clickId: 'click-new-1' }))

    expect(result).toEqual({
      ok: true,
      action: 'opened-new-tab',
      url: 'https://dsh.example.com/?dsh_notif_session=sess-b&dsh_notif_click=click-new-1',
    })
    expect(openNewTab).toHaveBeenCalledTimes(1)
    expect(focusTab).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
  })

  it('returns open-tab-blocked once and offers manual open when popup/openWindow is blocked', async () => {
    const openNewTab = vi.fn().mockResolvedValue(false)
    const onManualOpenAvailable = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getClickBehavior: () => 'reuse-session-tab',
      getCandidateTabs: () => [],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab: vi.fn(),
      openNewTab,
      onManualOpenAvailable,
    })

    const result = await router.handleClick(basePayload({ clickId: 'click-blocked' }))

    expect(result).toEqual({ ok: false, reason: 'open-tab-blocked' })
    expect(openNewTab).toHaveBeenCalledTimes(1)
    expect(onManualOpenAvailable).toHaveBeenCalledWith('sess-b')
  })

  it('deleted or unauthorized session: returns session-unavailable, calls unavailable callback with fixed safe message, does NOT navigate or leak title', async () => {
    const getCandidateTabs = vi.fn()
    const focusTab = vi.fn()
    const openSession = vi.fn()
    const openNewTab = vi.fn()
    const onSessionUnavailable = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs,
      checkSessionAccess: vi.fn().mockResolvedValue(false),
      focusTab,
      openSession,
      openNewTab,
      onSessionUnavailable,
    })

    const result = await router.handleClick(basePayload({ sessionId: 'secret-deleted-session' }))

    expect(result).toEqual({ ok: false, reason: 'session-unavailable' })
    expect(onSessionUnavailable).toHaveBeenCalledTimes(1)
    expect(onSessionUnavailable).toHaveBeenCalledWith(SESSION_UNAVAILABLE_MESSAGE)
    expect(SESSION_UNAVAILABLE_MESSAGE).toBe('这个会话已无法打开')
    expect(onSessionUnavailable.mock.calls[0]?.[0]).not.toContain('secret-deleted-session')
    expect(getCandidateTabs).not.toHaveBeenCalled()
    expect(focusTab).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
    expect(openNewTab).not.toHaveBeenCalled()
  })

  it('treats throwing checkSessionAccess as fail-closed session-unavailable', async () => {
    const onSessionUnavailable = vi.fn()
    const openSession = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [],
      checkSessionAccess: vi.fn().mockRejectedValue(new Error('network error')),
      focusTab: vi.fn(),
      openSession,
      onSessionUnavailable,
    })

    const result = await router.handleClick(basePayload())

    expect(result).toEqual({ ok: false, reason: 'session-unavailable' })
    expect(onSessionUnavailable).toHaveBeenCalledWith('这个会话已无法打开')
    expect(openSession).not.toHaveBeenCalled()
  })

  it('duplicate click: same clickId from page Notification.onclick and SW notificationclick is handled ONCE (including concurrent calls)', async () => {
    let resolveAccess!: (allowed: boolean) => void
    const checkSessionAccess = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAccess = resolve
        }),
    )
    const focusTab = vi.fn().mockResolvedValue(true)

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [
        {
          tabId: 'tab-b',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 1_000,
          visible: false,
          focused: false,
        },
      ],
      checkSessionAccess,
      focusTab,
    })

    const payload = basePayload({ clickId: 'click-dup-1' })

    // Simulate concurrent page onclick + SW message for the exact same clickId
    const p1 = router.handleClick(payload)
    const p2 = router.handleClick(payload)

    expect(await p2).toEqual({ ok: false, reason: 'duplicate-click' })

    resolveAccess(true)
    expect(await p1).toEqual({
      ok: true,
      action: 'focused-existing-session-tab',
      tabId: 'tab-b',
      focusGranted: true,
    })

    // A later third arrival within TTL is still deduplicated
    const r3 = await router.handleClick(payload)
    expect(r3).toEqual({ ok: false, reason: 'duplicate-click' })
    expect(checkSessionAccess).toHaveBeenCalledTimes(1)
    expect(focusTab).toHaveBeenCalledTimes(1)
  })

  it('dedupe cache expires entries after TTL so bounded memory is maintained', async () => {
    let clock = 10_000
    const focusTab = vi.fn().mockResolvedValue(true)

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [
        {
          tabId: 'tab-b',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 1_000,
          visible: false,
          focused: false,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      focusTab,
      dedupeTtlMs: 60_000,
      now: () => clock,
    })

    const first = await router.handleClick(basePayload({ clickId: 'click-ttl' }))
    expect(first.ok).toBe(true)

    clock += 30_000
    const withinTtl = await router.handleClick(basePayload({ clickId: 'click-ttl' }))
    expect(withinTtl).toEqual({ ok: false, reason: 'duplicate-click' })

    clock += 30_001
    const afterTtl = await router.handleClick(basePayload({ clickId: 'click-ttl' }))
    expect(afterTtl.ok).toBe(true)
    expect(focusTab).toHaveBeenCalledTimes(2)
  })

  it('scope mismatch: rejects click when active scopeKey differs or becomes unavailable after identity switch', async () => {
    let currentScope: string | undefined = 'ffffffffffffffffffffffffffffffff'
    const checkSessionAccess = vi.fn().mockResolvedValue(true)
    const focusTab = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => currentScope,
      getCandidateTabs: () => [],
      checkSessionAccess,
      focusTab,
    })

    const mismatched = await router.handleClick(basePayload({ scopeKey: activeScope }))
    expect(mismatched).toEqual({ ok: false, reason: 'scope-mismatch' })
    expect(checkSessionAccess).not.toHaveBeenCalled()
    expect(focusTab).not.toHaveBeenCalled()

    currentScope = undefined
    const loggedOut = await router.handleClick(basePayload({ clickId: 'click-2', scopeKey: activeScope }))
    expect(loggedOut).toEqual({ ok: false, reason: 'scope-mismatch' })
  })

  it('scope mismatch mid-flight: aborts navigation if identity switches while checkSessionAccess is in flight', async () => {
    let currentScope: string | undefined = activeScope
    const openSession = vi.fn()
    const focusTab = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => currentScope,
      getCandidateTabs: () => [
        {
          tabId: 'tab-a',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 1_000,
          visible: true,
          focused: true,
        },
      ],
      checkSessionAccess: async () => {
        currentScope = '99999999999999999999999999999999'
        return true
      },
      openSession,
      focusTab,
    })

    const res = await router.handleClick(basePayload({ clickId: 'click-race' }))
    expect(res).toEqual({ ok: false, reason: 'scope-mismatch' })
    expect(openSession).not.toHaveBeenCalled()
    expect(focusTab).not.toHaveBeenCalled()
  })

  it('test notification: only attempts to focus originating tab and never checks session access or navigates', async () => {
    const checkSessionAccess = vi.fn()
    const openSession = vi.fn()
    const openNewTab = vi.fn()
    const focusTab = vi.fn().mockResolvedValue(true)

    const router = new NotificationClickRouter({
      selfTabId: 'tab-test-origin',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: vi.fn(),
      checkSessionAccess,
      openSession,
      openNewTab,
      focusTab,
    })

    const res = await router.handleClick({
      plugin: 'dsh-notification',
      clickId: 'click-test-1',
      scopeKey: activeScope,
      isTest: true,
    })

    expect(res).toEqual({
      ok: true,
      action: 'focused-test-tab',
      tabId: 'tab-test-origin',
      focusGranted: true,
    })
    expect(focusTab).toHaveBeenCalledWith('tab-test-origin')
    expect(checkSessionAccess).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
    expect(openNewTab).not.toHaveBeenCalled()

    // Duplicate test click with same clickId is deduplicated
    const dup = await router.handleClick({
      plugin: 'dsh-notification',
      clickId: 'click-test-1',
      scopeKey: activeScope,
      isTest: true,
    })
    expect(dup).toEqual({ ok: false, reason: 'duplicate-click' })
    expect(focusTab).toHaveBeenCalledTimes(1)
  })

  it('test notification with denied focus returns focusGranted:false without opening new tabs or calling manual session open', async () => {
    const focusTab = vi.fn().mockResolvedValue(false)
    const openNewTab = vi.fn()
    const onManualOpenAvailable = vi.fn()

    const router = new NotificationClickRouter({
      selfTabId: 'tab-test-origin',
      origin,
      getScopeKey: () => activeScope,
      getCandidateTabs: () => [],
      checkSessionAccess: vi.fn(),
      focusTab,
      openNewTab,
      onManualOpenAvailable,
    })

    const res = await router.handleClick({
      plugin: 'dsh-notification',
      clickId: 'click-test-denied',
      scopeKey: activeScope,
      isTest: true,
    })

    expect(res).toEqual({
      ok: true,
      action: 'focused-test-tab',
      tabId: 'tab-test-origin',
      focusGranted: false,
    })
    expect(openNewTab).not.toHaveBeenCalled()
    expect(onManualOpenAvailable).not.toHaveBeenCalled()
  })

  it('router supports reuse-recent-dsh-tab end-to-end and bounds dedupe cache via maxTrackedClicks & clear()', async () => {
    const openSession = vi.fn().mockResolvedValue(true)
    const focusTab = vi.fn().mockResolvedValue(true)

    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getScopeKey: () => activeScope,
      getClickBehavior: () => 'reuse-recent-dsh-tab',
      getCandidateTabs: () => [
        {
          tabId: 'tab-a',
          mainArea: 'conversation',
          activeSessionId: 'sess-a',
          lastActiveAt: 9_000,
          visible: true,
          focused: true,
        },
        {
          tabId: 'tab-b',
          mainArea: 'conversation',
          activeSessionId: 'sess-b',
          lastActiveAt: 2_000,
          visible: false,
          focused: false,
        },
      ],
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      openSession,
      focusTab,
      maxTrackedClicks: 2,
    })

    const r1 = await router.handleClick(basePayload({ clickId: 'c-1' }))
    expect(r1).toEqual({
      ok: true,
      action: 'reused-dsh-tab',
      tabId: 'tab-a',
      focusGranted: true,
    })
    expect(openSession).toHaveBeenCalledWith('sess-b')

    await router.handleClick(basePayload({ clickId: 'c-2' }))
    await router.handleClick(basePayload({ clickId: 'c-3' }))
    // c-1 was evicted when maxTrackedClicks=2 was exceeded
    expect((await router.handleClick(basePayload({ clickId: 'c-1' }))).ok).toBe(true)

    // clear() resets remaining tracked clicks
    router.clear()
    expect((await router.handleClick(basePayload({ clickId: 'c-3' }))).ok).toBe(true)
  })

  it('rejects malformed or foreign click payloads with invalid-payload', async () => {
    const router = new NotificationClickRouter({
      selfTabId: 'tab-a',
      origin,
      getCandidateTabs: () => [],
      checkSessionAccess: vi.fn(),
      focusTab: vi.fn(),
    })

    expect(await router.handleClick(null as unknown as NotificationClickPayload)).toEqual({
      ok: false,
      reason: 'invalid-payload',
    })
    expect(
      await router.handleClick({
        plugin: 'other-plugin' as 'dsh-notification',
        clickId: 'c1',
        sessionId: 'sess-b',
      }),
    ).toEqual({ ok: false, reason: 'invalid-payload' })
    expect(
      await router.handleClick({
        plugin: 'dsh-notification',
        clickId: 'c2',
      }),
    ).toEqual({ ok: false, reason: 'invalid-payload' })
    expect(
      await router.handleClick({
        plugin: 'dsh-notification',
        clickId: 'c3',
        sessionId: 'javascript:alert(1)',
      }),
    ).toEqual({ ok: false, reason: 'invalid-payload' })
  })
})

describe('handlePostReadyPendingSessionOpen', () => {
  it('re-verifies identity and session access before calling openSession, and cleans query params via replaceState', async () => {
    const callOrder: string[] = []
    const isIdentityConfirmed = vi.fn(() => {
      callOrder.push('identity')
      return true
    })
    const checkSessionAccess = vi.fn(async (sessionId: string) => {
      callOrder.push(`access:${sessionId}`)
      return true
    })
    const openSession = vi.fn(async (sessionId: string) => {
      callOrder.push(`open:${sessionId}`)
    })
    const replaceState = vi.fn((cleanUrl: string) => {
      callOrder.push(`replace:${cleanUrl}`)
    })
    const onSessionUnavailable = vi.fn()

    const result = await handlePostReadyPendingSessionOpen({
      href: 'https://dsh.example.com/?keep=1&dsh_notif_session=sess-b&dsh_notif_click=click-9#top',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed,
      checkSessionAccess,
      openSession,
      replaceState,
      onSessionUnavailable,
    })

    expect(result).toEqual({
      status: 'opened',
      sessionId: 'sess-b',
      clickId: 'click-9',
      cleanedUrl: 'https://dsh.example.com/?keep=1#top',
    })
    expect(callOrder).toEqual([
      'identity',
      'access:sess-b',
      'identity',
      'open:sess-b',
      'replace:https://dsh.example.com/?keep=1#top',
    ])
    expect(onSessionUnavailable).not.toHaveBeenCalled()
  })

  it('rejects revoked/deleted session without calling openSession, cleans query param, and shows safe unavailable message', async () => {
    const openSession = vi.fn()
    const replaceState = vi.fn()
    const onSessionUnavailable = vi.fn()

    const result = await handlePostReadyPendingSessionOpen({
      href: 'https://dsh.example.com/?dsh_notif_session=sess-revoked&dsh_notif_click=click-10',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed: () => true,
      checkSessionAccess: vi.fn().mockResolvedValue(false),
      openSession,
      replaceState,
      onSessionUnavailable,
    })

    expect(result).toEqual({
      status: 'session-unavailable',
      sessionId: 'sess-revoked',
      cleanedUrl: 'https://dsh.example.com/',
    })
    expect(openSession).not.toHaveBeenCalled()
    expect(replaceState).toHaveBeenCalledWith('https://dsh.example.com/')
    expect(onSessionUnavailable).toHaveBeenCalledWith('这个会话已无法打开')
  })

  it('fails closed when authenticated identity is not yet confirmed', async () => {
    const checkSessionAccess = vi.fn()
    const openSession = vi.fn()
    const replaceState = vi.fn()

    const result = await handlePostReadyPendingSessionOpen({
      href: 'https://dsh.example.com/?dsh_notif_session=sess-b&dsh_notif_click=click-11',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed: () => false,
      checkSessionAccess,
      openSession,
      replaceState,
    })

    expect(result).toEqual({
      status: 'identity-unconfirmed',
      sessionId: 'sess-b',
    })
    expect(checkSessionAccess).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
    expect(replaceState).not.toHaveBeenCalled()
  })

  it('ignores non-matching or cross-origin URLs safely', async () => {
    const checkSessionAccess = vi.fn()
    const openSession = vi.fn()

    const noParam = await handlePostReadyPendingSessionOpen({
      href: 'https://dsh.example.com/',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed: () => true,
      checkSessionAccess,
      openSession,
    })
    expect(noParam).toEqual({ status: 'none' })

    const crossOrigin = await handlePostReadyPendingSessionOpen({
      href: 'https://evil.example.com/?dsh_notif_session=sess-b',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed: () => true,
      checkSessionAccess,
      openSession,
    })
    expect(crossOrigin).toEqual({ status: 'none' })
    expect(checkSessionAccess).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
  })

  it('aborts without navigating if identity becomes unconfirmed while checkSessionAccess is in flight', async () => {
    let confirmed = true
    const openSession = vi.fn()
    const replaceState = vi.fn()

    const result = await handlePostReadyPendingSessionOpen({
      href: 'https://dsh.example.com/?dsh_notif_session=sess-b&dsh_notif_click=click-12',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed: () => confirmed,
      checkSessionAccess: async () => {
        confirmed = false
        return true
      },
      openSession,
      replaceState,
    })

    expect(result).toEqual({
      status: 'identity-unconfirmed',
      sessionId: 'sess-b',
    })
    expect(openSession).not.toHaveBeenCalled()
    expect(replaceState).not.toHaveBeenCalled()
  })

  it('returns navigation-unavailable and cleans URL when openSession is absent or fails', async () => {
    const replaceState = vi.fn()

    const result = await handlePostReadyPendingSessionOpen({
      href: 'https://dsh.example.com/?dsh_notif_session=sess-b&dsh_notif_click=click-13',
      expectedOrigin: 'https://dsh.example.com',
      isIdentityConfirmed: () => true,
      checkSessionAccess: vi.fn().mockResolvedValue(true),
      replaceState,
    })

    expect(result).toEqual({
      status: 'navigation-unavailable',
      sessionId: 'sess-b',
      cleanedUrl: 'https://dsh.example.com/',
    })
    expect(replaceState).toHaveBeenCalledWith('https://dsh.example.com/')
  })
})
