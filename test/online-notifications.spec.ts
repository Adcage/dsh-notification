import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNotificationRpcHandler, type MinimalPeer } from '../src/index.ts'
import {
  HostNotificationEventTracker,
  type HostSessionMeta,
  type RemoteAccessLike,
} from '../src/host/session-events.ts'
import { RPC_CHANNEL, RPC_ENDPOINTS } from '../src/protocol.ts'
import {
  DeviceNotificationController,
  type SessionsServiceLike,
  type UiWorkspaceServiceLike,
} from '../src/client/index.tsx'
import type {
  BrowserNotificationCtor,
  BrowserNotificationEnv,
  BrowserNotificationInstance,
  NotificationClickPayload,
} from '../src/client/browser-notification.ts'
import type {
  StorageEventLike,
  StorageEventTargetLike,
  StorageLike,
} from '../src/client/device-preference.ts'
import {
  TabCoordinator,
  type BroadcastChannelLike,
  type LifecycleEventTargetLike,
  type LockManagerLike,
  type TabCoordinatorOptions,
  type TabPresencePatch,
} from '../src/client/tab-coordination.ts'
import type { RpcCaller, RpcCallResult } from '../src/client/test-notification.ts'

const DEFAULT_ORIGIN = 'https://dsh-test.example.invalid'
const OWNER_PEER: MinimalPeer = { principal: { kind: 'owner', id: 'owner-primary' } }

interface RecordedRpcCall {
  readonly channel: string
  readonly endpoint: string
  readonly payload: unknown
  readonly result?: RpcCallResult
}

interface DisplayedNotificationRecord {
  readonly tabId: string
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly data?: NotificationClickPayload
  closed: boolean
  readonly triggerClick: () => void
}

interface ControlledStorage extends StorageLike {
  readonly store: Map<string, string>
  createEventTargetForTab(tabId: string, storageArea?: StorageLike): StorageEventTargetLike
  setItemFromTab(tabId: string, key: string, value: string): void
  removeItemFromTab(tabId: string, key: string): void
}

function createDeviceStorage(): ControlledStorage {
  const store = new Map<string, string>()
  const targetsByTab = new Map<
    string,
    { storageArea: StorageLike; listeners: Set<(event: StorageEventLike) => void> }
  >()

  const emitToOtherTabs = (
    originTabId: string | undefined,
    key: string,
    newValue: string | null,
  ): void => {
    for (const [tabId, target] of targetsByTab.entries()) {
      if (originTabId !== undefined && tabId === originTabId) continue
      const event: StorageEventLike = {
        key,
        newValue,
        storageArea: target.storageArea,
      }
      for (const listener of Array.from(target.listeners)) {
        listener(event)
      }
    }
  }

  const storage: ControlledStorage = {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
      emitToOtherTabs(undefined, key, value)
    },
    removeItem: (key) => {
      store.delete(key)
      emitToOtherTabs(undefined, key, null)
    },
    setItemFromTab: (tabId, key, value) => {
      store.set(key, value)
      emitToOtherTabs(tabId, key, value)
    },
    removeItemFromTab: (tabId, key) => {
      store.delete(key)
      emitToOtherTabs(tabId, key, null)
    },
    createEventTargetForTab: (tabId, storageArea) => {
      let target = targetsByTab.get(tabId)
      if (!target) {
        target = {
          storageArea: storageArea ?? storage,
          listeners: new Set(),
        }
        targetsByTab.set(tabId, target)
      } else if (storageArea) {
        target.storageArea = storageArea
      }
      const tabListeners = target.listeners
      return {
        addEventListener(_type, listener) {
          tabListeners.add(listener)
        },
        removeEventListener(_type, listener) {
          tabListeners.delete(listener)
        },
      }
    },
  }

  return storage
}

class MockBroadcastHub {
  private readonly channels = new Map<string, Set<MockBroadcastChannel>>()

  createChannel(name: string): MockBroadcastChannel {
    const ch = new MockBroadcastChannel(this, name)
    let group = this.channels.get(name)
    if (!group) {
      group = new Set()
      this.channels.set(name, group)
    }
    group.add(ch)
    return ch
  }

  broadcast(sender: MockBroadcastChannel, name: string, message: unknown): void {
    const cloned = structuredClone(message)
    const group = this.channels.get(name)
    if (!group) return
    for (const peer of Array.from(group)) {
      if (peer === sender || peer.closed) continue
      peer.deliver(structuredClone(cloned))
    }
  }

  remove(channel: MockBroadcastChannel): void {
    this.channels.get(channel.name)?.delete(channel)
  }
}

class MockBroadcastChannel implements BroadcastChannelLike {
  readonly name: string
  closed = false
  private readonly hub: MockBroadcastHub
  private readonly listeners = new Set<(ev: { data: unknown }) => void>()

  constructor(hub: MockBroadcastHub, name: string) {
    this.hub = hub
    this.name = name
  }

  postMessage(message: unknown): void {
    if (this.closed) return
    this.hub.broadcast(this, this.name, message)
  }

  close(): void {
    this.closed = true
    this.listeners.clear()
    this.hub.remove(this)
  }

  addEventListener(_type: 'message', listener: (ev: { data: unknown }) => void): void {
    if (this.closed) return
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: (ev: { data: unknown }) => void): void {
    this.listeners.delete(listener)
  }

  deliver(data: unknown): void {
    if (this.closed) return
    for (const listener of Array.from(this.listeners)) {
      listener({ data })
    }
  }
}

class MockAsyncLockManager implements LockManagerLike {
  private readonly queues = new Map<string, Promise<unknown>>()

  async request<T>(
    name: string,
    optionsOrCb: { mode?: 'exclusive' } | (() => Promise<T> | T),
    cb?: () => Promise<T> | T,
  ): Promise<T> {
    const callback = typeof optionsOrCb === 'function' ? optionsOrCb : cb
    if (!callback) {
      throw new Error('Lock callback is required')
    }

    const previous = this.queues.get(name) ?? Promise.resolve()
    let releaseCurrent!: () => void
    const currentDone = new Promise<void>((resolve) => {
      releaseCurrent = resolve
    })
    const tail = previous.then(() => currentDone)
    this.queues.set(name, tail)

    await previous
    try {
      return await callback()
    } finally {
      releaseCurrent()
      if (this.queues.get(name) === tail) {
        this.queues.delete(name)
      }
    }
  }
}

class MockLifecycleTarget implements LifecycleEventTargetLike {
  private readonly listeners = new Map<'pagehide' | 'beforeunload', Set<() => void>>()

  addEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type: 'pagehide' | 'beforeunload'): void {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener()
    }
  }
}

function createSessionsService(initialActiveSessionId?: string): {
  service: SessionsServiceLike
  setActiveSession: (sessionId: string | undefined) => void
} {
  let activeSessionId = initialActiveSessionId
  const listeners = new Set<() => void>()

  const service: SessionsServiceLike = {
    list: {
      getSnapshot() {
        if (!activeSessionId) {
          return { ids: [], byId: {} }
        }
        return {
          ids: [activeSessionId],
          byId: {
            [activeSessionId]: {
              id: activeSessionId,
              retainedBy: { mainView: 1 },
            },
          },
        }
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
  }

  return {
    service,
    setActiveSession(sessionId: string | undefined) {
      activeSessionId = sessionId
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
  }
}

async function waitUntil(
  predicate: () => boolean,
  options: { readonly timeoutMs?: number; readonly label?: string } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2_000
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for condition${options.label ? `: ${options.label}` : ''}`)
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

async function flushAsyncWork(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 4))
  }
}

interface HostHarnessOptions {
  readonly instanceSalt?: string
  readonly instanceKey?: string
  readonly sessionMeta?: Record<string, HostSessionMeta>
  readonly existingSessions?: Iterable<string>
  readonly remoteAccess?: RemoteAccessLike
  readonly now?: () => number
}

interface PeerRpcClient {
  readonly rpc: RpcCaller
  readonly calls: RecordedRpcCall[]
  readonly activeLongPolls: () => number
  readonly longPollCount: () => number
  setBeforeCallHook: (
    hook:
      | ((endpoint: string, payload: unknown) => void | Promise<void>)
      | undefined,
  ) => void
}

function createHostHarness(options: HostHarnessOptions = {}) {
  const sessionMeta = new Map<string, HostSessionMeta>(
    Object.entries(options.sessionMeta ?? {}),
  )
  const existingSessions = new Set<string>(
    options.existingSessions ?? sessionMeta.keys(),
  )
  let currentTime = 1_700_000_000_000
  const now = options.now ?? (() => ++currentTime)

  const tracker = new HostNotificationEventTracker({
    instanceKey: options.instanceKey ?? 'inst-e2e-01',
    remoteAccess: options.remoteAccess,
    resolveSessionMeta: (sessionId) => sessionMeta.get(sessionId),
    now,
  })

  const rpcHandler = createNotificationRpcHandler({
    instanceSalt: options.instanceSalt ?? 'salt-e2e-01',
    tracker,
    remoteAccess: options.remoteAccess,
    sessionExists: (sessionId) => existingSessions.has(sessionId),
  })

  function createPeerClient(peer: MinimalPeer): PeerRpcClient {
    const calls: RecordedRpcCall[] = []
    let activeLongPollCount = 0
    let totalLongPolls = 0
    let beforeCallHook:
      | ((endpoint: string, payload: unknown) => void | Promise<void>)
      | undefined

    const rpc: RpcCaller = {
      async call(channel, endpoint, payload, signal) {
        if (beforeCallHook) {
          await beforeCallHook(endpoint, payload)
        }
        const effectiveSignal = signal ?? new AbortController().signal
        const isLongPoll =
          endpoint === RPC_ENDPOINTS.POLL &&
          typeof payload === 'object' &&
          payload !== null &&
          'afterCursor' in payload

        if (isLongPoll) {
          activeLongPollCount += 1
          totalLongPolls += 1
        }

        const record: {
          channel: string
          endpoint: string
          payload: unknown
          result?: RpcCallResult
        } = {
          channel,
          endpoint,
          payload: payload === undefined ? undefined : structuredClone(payload),
        }
        calls.push(record)

        try {
          const raw = await rpcHandler(endpoint, payload, effectiveSignal, peer)
          const res: RpcCallResult = raw.ok
            ? { ok: true, value: raw.value }
            : { ok: false, error: raw.error }
          record.result = res
          return res
        } finally {
          if (isLongPoll) {
            activeLongPollCount -= 1
          }
        }
      },
    }

    return {
      rpc,
      calls,
      activeLongPolls: () => activeLongPollCount,
      longPollCount: () => totalLongPolls,
      setBeforeCallHook: (hook) => {
        beforeCallHook = hook
      },
    }
  }

  return {
    tracker,
    rpcHandler,
    sessionMeta,
    existingSessions,
    now,
    createPeerClient,
  }
}

interface SimulatedTabOptions {
  readonly tabId: string
  readonly peer: MinimalPeer
  readonly visible: boolean
  readonly focused: boolean
  readonly activeSessionId?: string
  readonly activePanelId?: string | null
  readonly settingsModalOpen?: boolean
  readonly lastActiveAt?: number
  readonly draftText?: string
  readonly focusResult?: boolean
  readonly openNewTabResult?: boolean
  readonly permission?: 'granted' | 'default' | 'denied'
  readonly now?: () => number
}

interface SimulatedTab {
  readonly tabId: string
  readonly controller: DeviceNotificationController
  readonly rpcClient: PeerRpcClient
  readonly displayed: DisplayedNotificationRecord[]
  readonly openedSessions: string[]
  readonly focusCalls: number[]
  readonly openedNewTabs: string[]
  draftText: string
  getCoordinator: () => TabCoordinator | undefined
  setVisibility: (visible: boolean, focused: boolean, lastActiveAt?: number) => void
  setActiveSession: (sessionId: string | undefined) => void
  connect: () => Promise<void>
  waitForLongPoll: (minCount?: number) => Promise<void>
  dispose: () => void
}

function createSimulatedDevice(
  host: ReturnType<typeof createHostHarness>,
  options: { readonly origin?: string; readonly now?: () => number } = {},
) {
  const origin = options.origin ?? DEFAULT_ORIGIN
  const storage = createDeviceStorage()
  const broadcastHub = new MockBroadcastHub()
  const locks = new MockAsyncLockManager()
  const displayedNotifications: DisplayedNotificationRecord[] = []
  const tabs: SimulatedTab[] = []
  let deviceClock = 1_700_100_000_000
  const deviceNow = options.now ?? (() => ++deviceClock)

  function createTab(tabOptions: SimulatedTabOptions): SimulatedTab {
    const rpcClient = host.createPeerClient(tabOptions.peer)
    const lifecycleTarget = new MockLifecycleTarget()
    const displayed: DisplayedNotificationRecord[] = []
    const openedSessions: string[] = []
    const focusCalls: number[] = []
    const openedNewTabs: string[] = []

    const state = {
      visible: tabOptions.visible,
      focused: tabOptions.focused,
      lastActiveAt: tabOptions.lastActiveAt,
    }
    let currentCoordinator: TabCoordinator | undefined
    let permission: 'granted' | 'default' | 'denied' = tabOptions.permission ?? 'granted'

    class MockTabNotification implements BrowserNotificationInstance {
      static get permission(): 'granted' | 'default' | 'denied' {
        return permission
      }

      static async requestPermission(): Promise<'granted' | 'default' | 'denied'> {
        return permission
      }

      onclick: ((event?: unknown) => void) | null = null
      private readonly record: DisplayedNotificationRecord

      constructor(
        title: string,
        opts?: {
          readonly body?: string
          readonly tag?: string
          readonly data?: unknown
        },
      ) {
        const self = this
        this.record = {
          tabId: tabOptions.tabId,
          title,
          body: opts?.body ?? '',
          tag: opts?.tag ?? '',
          data: opts?.data as NotificationClickPayload | undefined,
          closed: false,
          triggerClick() {
            self.onclick?.({})
          },
        }
        displayed.push(this.record)
        displayedNotifications.push(this.record)
      }

      close(): void {
        this.record.closed = true
      }
    }

    const env: BrowserNotificationEnv = {
      Notification: MockTabNotification as unknown as BrowserNotificationCtor,
      location: { origin, href: `${origin}/` },
    }

    const tabStorage: StorageLike = {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItemFromTab(tabOptions.tabId, key, value),
      removeItem: (key) => storage.removeItemFromTab(tabOptions.tabId, key),
    }

    const sessions = createSessionsService(tabOptions.activeSessionId)
    const uiWorkspace: UiWorkspaceServiceLike = {
      openSession(target: string) {
        openedSessions.push(target)
        sessions.setActiveSession(target)
        return true
      },
    }

    const nowFn = tabOptions.now ?? deviceNow

    const controller = new DeviceNotificationController({
      origin,
      storage: tabStorage,
      storageEventTarget: storage.createEventTargetForTab(tabOptions.tabId, tabStorage),
      env,
      now: nowFn,
      getLocale: () => 'zh',
      pollWaitMs: 10_000,
      pollBackoffInitialMs: 30,
      pollBackoffMaxMs: 120,
      presenceProbeMs: 0,
      tabActionAckMs: 250,
      createTabCoordinator: (coordOpts: TabCoordinatorOptions) => {
        const coordinator = new TabCoordinator({
          ...coordOpts,
          tabId: tabOptions.tabId,
          locks,
          createChannel: (name) => broadcastHub.createChannel(name),
          lifecycleTarget,
          initialPresence: {
            ...coordOpts.initialPresence,
            visible: state.visible,
            focused: state.focused,
            ...(state.lastActiveAt !== undefined ? { lastActiveAt: state.lastActiveAt } : {}),
          },
        })

        // Keep each simulated tab's independent visibility/focus isolated from Node's absent global document,
        // while preserving mainArea and activeSessionId computed by DeviceNotificationController.
        const originalUpdate = coordinator.updateLocalPresence.bind(coordinator)
        coordinator.updateLocalPresence = (patch: TabPresencePatch) =>
          originalUpdate({
            ...patch,
            visible: state.visible,
            focused: state.focused,
            ...(state.lastActiveAt !== undefined && !state.focused
              ? { lastActiveAt: state.lastActiveAt }
              : {}),
          })

        currentCoordinator = coordinator
        return coordinator
      },
      focusWindow: () => {
        focusCalls.push(nowFn())
        return tabOptions.focusResult ?? true
      },
      openNewTab: (url: string) => {
        openedNewTabs.push(url)
        return tabOptions.openNewTabResult ?? true
      },
    })

    controller.setSessionsService(sessions.service)
    controller.setUiWorkspace(uiWorkspace)
    if (tabOptions.activePanelId !== undefined) {
      controller.setActivePanelId(tabOptions.activePanelId)
    }
    if (tabOptions.settingsModalOpen !== undefined) {
      controller.setSettingsModalOpen(tabOptions.settingsModalOpen)
    }

    const tab: SimulatedTab = {
      tabId: tabOptions.tabId,
      controller,
      rpcClient,
      displayed,
      openedSessions,
      focusCalls,
      openedNewTabs,
      draftText: tabOptions.draftText ?? '',
      getCoordinator: () => currentCoordinator,
      setVisibility(visible, focused, lastActiveAt) {
        state.visible = visible
        state.focused = focused
        if (lastActiveAt !== undefined) {
          state.lastActiveAt = lastActiveAt
        }
        controller.syncBrowserVisibility({ focused })
      },
      setActiveSession(sessionId) {
        sessions.setActiveSession(sessionId)
        controller.syncSessionsSnapshot()
      },
      async connect() {
        controller.setRpc(rpcClient.rpc)
        await waitUntil(
          () => controller.getSnapshot().scopeKey !== undefined && rpcClient.activeLongPolls() >= 1,
          { label: `${tabOptions.tabId} initial long-poll` },
        )
      },
      async waitForLongPoll(minCount = 1) {
        await waitUntil(
          () => rpcClient.longPollCount() >= minCount && rpcClient.activeLongPolls() >= 1,
          { label: `${tabOptions.tabId} long-poll #${minCount}` },
        )
      },
      dispose() {
        controller.dispose()
      },
    }

    tabs.push(tab)
    return tab
  }

  return {
    origin,
    storage,
    broadcastHub,
    locks,
    displayedNotifications,
    tabs,
    createTab,
    disposeAll() {
      for (const tab of tabs) {
        tab.dispose()
      }
    },
  }
}

function emitCompletedTurn(
  tracker: HostNotificationEventTracker,
  sessionId: string,
  turn: number,
  options: {
    readonly preToolCommentary?: string
    readonly finalText?: string
    readonly withToolCall?: boolean
    readonly startTime?: number
    readonly endTime?: number
  } = {},
): void {
  const session = { id: sessionId }
  const startTime = options.startTime ?? 1_700_000_000_000 + turn * 10_000
  const endTime = options.endTime ?? startTime + 2_500

  tracker.handleSessionEvent(session, {
    type: 'turn/start',
    time: startTime,
    data: { turn },
  })

  if (options.withToolCall || options.preToolCommentary !== undefined) {
    tracker.handleSessionEvent(session, {
      type: 'step/start',
      time: startTime + 100,
      data: { turn, step: 0 },
    })
    if (options.preToolCommentary !== undefined) {
      tracker.handleSessionEvent(session, {
        type: 'assistant/message',
        time: startTime + 200,
        data: {
          turn,
          step: 0,
          message: {
            content: options.preToolCommentary,
            toolCalls: [{ id: `tc-${turn}-0`, name: 'read_file' }],
          },
        },
      })
    }
    tracker.handleSessionEvent(session, {
      type: 'tool/call',
      time: startTime + 300,
      data: { turn, step: 0, callId: `tc-${turn}-0` },
    })
  }

  const finalStep = options.withToolCall || options.preToolCommentary !== undefined ? 1 : 0
  tracker.handleSessionEvent(session, {
    type: 'step/start',
    time: startTime + 1_000,
    data: { turn, step: finalStep },
  })

  if (options.finalText !== undefined) {
    tracker.handleSessionEvent(session, {
      type: 'assistant/message',
      time: startTime + 2_000,
      data: {
        turn,
        step: finalStep,
        message: {
          content: [{ type: 'text', text: options.finalText }],
        },
      },
    })
  }

  tracker.handleSessionEvent(session, {
    type: 'turn/end',
    time: endTime,
    data: { turn, reason: { kind: 'completed' } },
  })
}

const activeCleanups: Array<() => void> = []

afterEach(() => {
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()
    fn?.()
  }
  vi.restoreAllMocks()
})

describe('T10 end-to-end online notifications pipeline', () => {
  it('A01 + A05: 3 tabs on same device dedupe to 1 notification, exclude pre-tool commentary, and click focuses B tab without touching A draft', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '登录修复', workspaceName: '服务端' },
        'sess-b': { title: '登录修复', workspaceName: '客户端' },
        'sess-c': { title: '发布检查', workspaceName: '运维脚本' },
      },
    })
    const device = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    const tab1 = device.createTab({
      tabId: 'tab-1',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activeSessionId: 'sess-a',
      draftText: '正在编写服务端登录刷新草稿，请勿覆盖',
      lastActiveAt: 3_000,
    })
    const tab2 = device.createTab({
      tabId: 'tab-2',
      peer: OWNER_PEER,
      visible: false,
      focused: false,
      activeSessionId: 'sess-b',
      lastActiveAt: 2_000,
    })
    const tab3 = device.createTab({
      tabId: 'tab-3',
      peer: OWNER_PEER,
      visible: false,
      focused: false,
      activeSessionId: 'sess-c',
      lastActiveAt: 1_000,
    })

    await Promise.all([tab1.connect(), tab2.connect(), tab3.connect()])

    // Enable device notifications on Tab 1 and verify storage sync propagates to Tabs 2 & 3.
    tab1.controller.toggle(true)
    await waitUntil(
      () =>
        tab1.controller.getSnapshot().enabled &&
        tab2.controller.getSnapshot().enabled &&
        tab3.controller.getSnapshot().enabled,
      { label: 'all 3 tabs enabled' },
    )

    emitCompletedTurn(host.tracker, 'sess-b', 1, {
      withToolCall: true,
      preToolCommentary: '我先检查一下',
      finalText: '已修复登录刷新问题，12 项测试通过。',
    })

    // Wait until all 3 tabs finish handling turn 1 (1 presenter + 2 duplicates).
    await waitUntil(
      () =>
        tab1.controller.getSnapshot().diagnostics.length +
          tab2.controller.getSnapshot().diagnostics.length +
          tab3.controller.getSnapshot().diagnostics.length >=
        3,
      { label: 'all 3 tabs processed turn 1' },
    )
    await flushAsyncWork()

    expect(device.displayedNotifications).toHaveLength(1)
    const shown = device.displayedNotifications[0]!
    expect(shown.title).toContain('登录修复 · 回答完成')
    expect(shown.body).toContain('已修复登录刷新问题，12 项测试通过。')
    expect(shown.body).toContain('客户端')
    expect(shown.body).not.toContain('我先检查一下')
    expect(shown.body).not.toContain('服务端')

    const allDiagnostics = [
      ...tab1.controller.getSnapshot().diagnostics,
      ...tab2.controller.getSnapshot().diagnostics,
      ...tab3.controller.getSnapshot().diagnostics,
    ]
    expect(allDiagnostics.filter((d) => d.outcome === 'system-requested')).toHaveLength(1)
    expect(allDiagnostics.filter((d) => d.outcome === 'duplicate')).toHaveLength(2)

    // Click the displayed notification -> must focus Tab 2 (existing B tab), preserve Tab 1's draft, and open no new tabs.
    shown.triggerClick()
    await waitUntil(() => tab2.focusCalls.length === 1, { label: 'tab 2 focused on click' })
    await flushAsyncWork()

    expect(tab2.focusCalls).toHaveLength(1)
    expect(tab1.openedSessions).toHaveLength(0)
    expect(tab2.openedSessions).toHaveLength(0)
    expect(tab3.openedSessions).toHaveLength(0)
    expect(tab1.draftText).toBe('正在编写服务端登录刷新草稿，请勿覆盖')
    expect(tab1.openedNewTabs).toHaveLength(0)
    expect(tab2.openedNewTabs).toHaveLength(0)
    expect(tab3.openedNewTabs).toHaveLength(0)
  })

  it('A02: suppresses while viewing B by default, notifies when Settings modal opens, and notifies when overridden to always', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-b': { title: '订单对账', workspaceName: '交易核心' },
      },
    })
    const device = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    const tab = device.createTab({
      tabId: 'tab-a02',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activePanelId: null,
      activeSessionId: 'sess-b',
      settingsModalOpen: false,
    })

    await tab.connect()
    tab.controller.toggle(true)
    await waitUntil(() => tab.controller.getSnapshot().enabled, { label: 'tab enabled' })

    // 1. Actively viewing B -> suppressed with 'viewing-target-session'.
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '第一轮对账完成。' })
    await waitUntil(() => tab.controller.getSnapshot().diagnostics.length === 1, {
      label: 'turn 1 diagnostic',
    })
    await flushAsyncWork()

    expect(device.displayedNotifications).toHaveLength(0)
    expect(tab.controller.getSnapshot().diagnostics[0]).toMatchObject({
      kind: 'completed',
      outcome: 'suppressed',
      reasonCode: 'viewing-target-session',
    })

    // 2. Settings modal opens while activePanelId remains null and activeSessionId stays sess-b -> notifies!
    await tab.waitForLongPoll(2)
    tab.controller.setSettingsModalOpen(true)
    emitCompletedTurn(host.tracker, 'sess-b', 2, { finalText: '第二轮对账完成。' })
    await waitUntil(() => device.displayedNotifications.length === 1, {
      label: 'turn 2 notification while in settings modal',
    })

    expect(device.displayedNotifications[0]?.title).toContain('订单对账 · 回答完成')
    expect(device.displayedNotifications[0]?.body).toContain('第二轮对账完成。')

    // 3. Close Settings modal (back to viewing B), override when: 'always' -> notifies even while viewing B!
    await tab.waitForLongPoll(3)
    tab.controller.setSettingsModalOpen(false)
    expect(tab.controller.updateDeviceOverride({ when: 'always' })).toBe(true)

    emitCompletedTurn(host.tracker, 'sess-b', 3, { finalText: '第三轮对账完成。' })
    await waitUntil(() => device.displayedNotifications.length === 2, {
      label: 'turn 3 notification with when=always',
    })

    expect(device.displayedNotifications[1]?.body).toContain('第三轮对账完成。')
  })

  it('A03: empty final reply shows status only without leaking previous/pre-tool text; user abort suppressed; max-tokens & blocked emit zero', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '日常记录', workspaceName: '笔记' },
        'sess-b': { title: '脚本迁移', workspaceName: '工具库' },
      },
    })
    const device = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    const tab = device.createTab({
      tabId: 'tab-a03',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activeSessionId: 'sess-a',
    })

    await tab.connect()
    tab.controller.toggle(true)
    await waitUntil(() => tab.controller.getSnapshot().enabled, { label: 'tab enabled' })

    // Turn 1: normal reply so we can verify Turn 2 does not reuse it.
    emitCompletedTurn(host.tracker, 'sess-b', 1, {
      finalText: '上一轮的旧回答内容_OLD_TURN_SENTINEL',
    })
    await waitUntil(() => device.displayedNotifications.length === 1, {
      label: 'turn 1 notification',
    })
    expect(device.displayedNotifications[0]?.body).toContain('上一轮的旧回答内容_OLD_TURN_SENTINEL')

    // Turn 2: multi-step tools followed by tool-only / empty final step -> status only, never reuses old or pre-tool text.
    await tab.waitForLongPoll(2)
    const sessionB = { id: 'sess-b' }
    host.tracker.handleSessionEvent(sessionB, { type: 'turn/start', time: 1_700_000_020_000, data: { turn: 2 } })
    host.tracker.handleSessionEvent(sessionB, { type: 'step/start', time: 1_700_000_020_100, data: { turn: 2, step: 0 } })
    host.tracker.handleSessionEvent(sessionB, {
      type: 'assistant/message',
      time: 1_700_000_020_200,
      data: {
        turn: 2,
        step: 0,
        message: {
          content: '工具前说明_PRE_TOOL_SENTINEL',
          toolCalls: [{ id: 'tc-empty-1', name: 'run_script' }],
        },
      },
    })
    host.tracker.handleSessionEvent(sessionB, { type: 'tool/call', time: 1_700_000_020_300, data: { turn: 2, step: 0 } })
    host.tracker.handleSessionEvent(sessionB, { type: 'step/start', time: 1_700_000_021_000, data: { turn: 2, step: 1 } })
    host.tracker.handleSessionEvent(sessionB, {
      type: 'assistant/message',
      time: 1_700_000_021_200,
      data: {
        turn: 2,
        step: 1,
        message: { content: '   ' },
      },
    })
    host.tracker.handleSessionEvent(sessionB, {
      type: 'turn/end',
      time: 1_700_000_022_000,
      data: { turn: 2, reason: { kind: 'completed' } },
    })

    await waitUntil(() => device.displayedNotifications.length === 2, {
      label: 'turn 2 empty-reply notification',
    })
    const emptyTurnNotice = device.displayedNotifications[1]!
    expect(emptyTurnNotice.title).toContain('脚本迁移 · 回答完成')
    expect(emptyTurnNotice.body).toContain('本轮回答已完成。')
    expect(emptyTurnNotice.body).not.toContain('上一轮的旧回答内容_OLD_TURN_SENTINEL')
    expect(emptyTurnNotice.body).not.toContain('工具前说明_PRE_TOOL_SENTINEL')

    // Turn 3: user-initiated abort -> suppressed by default (stopped: 'off'), never reported as completed/failed.
    await tab.waitForLongPoll(3)
    host.tracker.handleSessionEvent(sessionB, { type: 'turn/start', time: 1_700_000_030_000, data: { turn: 3 } })
    host.tracker.handleSessionEvent(sessionB, {
      type: 'assistant/message',
      time: 1_700_000_030_500,
      data: {
        turn: 3,
        step: 0,
        message: { content: '用户中途取消的部分文本' },
      },
    })
    host.tracker.handleSessionEvent(sessionB, {
      type: 'turn/end',
      time: 1_700_000_031_000,
      data: { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } },
    })

    await waitUntil(
      () => tab.controller.getSnapshot().diagnostics.some((d) => d.kind === 'stopped'),
      { label: 'user abort diagnostic' },
    )
    await flushAsyncWork()

    expect(device.displayedNotifications).toHaveLength(2)
    expect(tab.controller.getSnapshot().diagnostics[0]).toMatchObject({
      kind: 'stopped',
      outcome: 'suppressed',
      reasonCode: 'rule-off',
    })

    // Turn 4 & 5: max-tokens & blocked -> emit ZERO host events and ZERO notifications.
    await tab.waitForLongPoll(4)
    const diagnosticsBefore = tab.controller.getSnapshot().diagnostics.length
    const maxTokensEvent = host.tracker.handleSessionEvent(sessionB, {
      type: 'turn/end',
      time: 1_700_000_040_000,
      data: { turn: 4, reason: { kind: 'max-tokens' } },
    })
    const blockedEvent = host.tracker.handleSessionEvent(sessionB, {
      type: 'turn/end',
      time: 1_700_000_050_000,
      data: { turn: 5, reason: { kind: 'blocked' } },
    })
    expect(maxTokensEvent).toBeUndefined()
    expect(blockedEvent).toBeUndefined()

    await flushAsyncWork()
    expect(device.displayedNotifications).toHaveLength(2)
    expect(tab.controller.getSnapshot().diagnostics).toHaveLength(diagnosticsBefore)
  })

  it('A04 + P02: wait requests notify safely without leaking command/plan text, expired requests suppress before display, and failures never leak error sentinels', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '常规任务', workspaceName: '工作区甲' },
        'sess-b': { title: '部署审批', workspaceName: '发布环境' },
      },
    })
    const device = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    const tab = device.createTab({
      tabId: 'tab-a04',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activeSessionId: 'sess-a',
    })

    await tab.connect()
    tab.controller.toggle(true)
    await waitUntil(() => tab.controller.getSnapshot().enabled, { label: 'tab enabled' })

    const COMMAND_SENTINEL = 'rm -rf /srv/fake-prod --token=SENTINEL_CMD_SECRET'
    const PLAN_SENTINEL = 'SECRET_MIGRATION_PLAN_BODY_SENTINEL_777'
    const ERROR_TOKEN_SENTINEL = 'sk-FAKE-SECRET-TOKEN-9988776655'
    const ERROR_STACK_SENTINEL = '/srv/internal/auth-handler.ts:142:17'

    // 1. User question request -> notifies with question text.
    const qHandle = host.tracker.trackUserQuestionRequest({
      sessionId: 'sess-b',
      callId: 'q-1',
      questions: [{ id: 'q-item-1', question: '是否保留上一版的构建产物？' }],
    })
    expect(qHandle?.kind).toBe('question')
    await waitUntil(() => device.displayedNotifications.length === 1, {
      label: 'question notification',
    })
    expect(device.displayedNotifications[0]?.title).toContain('部署审批 · 等待你回答')
    expect(device.displayedNotifications[0]?.body).toContain('是否保留上一版的构建产物？')
    qHandle?.finish()

    // 2. Approval request (both direct approval and question-intent approval carrying command sentinel) -> NEVER leaks command!
    await tab.waitForLongPoll(2)
    const approval1 = host.tracker.trackApprovalRequest({
      sessionId: 'sess-b',
      callId: 'appr-1',
    })
    expect(approval1).toBeDefined()
    await waitUntil(() => device.displayedNotifications.length === 2, {
      label: 'approval-1 notification',
    })
    expect(device.displayedNotifications[1]?.title).toContain('部署审批 · 等待你批准操作')
    expect(device.displayedNotifications[1]?.body).toContain('有一个操作需要你回到会话确认。')
    approval1?.finish()

    await tab.waitForLongPoll(3)
    const approval2 = host.tracker.trackUserQuestionRequest({
      sessionId: 'sess-b',
      callId: 'appr-2',
      questions: [
        {
          id: 'a-item-2',
          question: COMMAND_SENTINEL,
          intent: { kind: 'approval', callId: 'appr-2' },
        },
      ],
    })
    expect(approval2?.kind).toBe('approval')
    await waitUntil(() => device.displayedNotifications.length === 3, {
      label: 'approval-2 notification',
    })
    expect(device.displayedNotifications[2]?.title).toContain('部署审批 · 等待你批准操作')
    expect(device.displayedNotifications[2]?.body).not.toContain(COMMAND_SENTINEL)
    approval2?.finish()

    // 3. Plan review request -> NEVER leaks plan text!
    await tab.waitForLongPoll(4)
    const planHandle = host.tracker.trackUserQuestionRequest({
      sessionId: 'sess-b',
      callId: 'plan-1',
      questions: [
        {
          id: 'p-item-1',
          question: PLAN_SENTINEL,
          intent: { kind: 'plan-review', callId: 'plan-1' },
        },
      ],
    })
    expect(planHandle?.kind).toBe('plan-review')
    await waitUntil(() => device.displayedNotifications.length === 4, {
      label: 'plan-review notification',
    })
    expect(device.displayedNotifications[3]?.title).toContain('部署审批 · 等待你审阅计划')
    expect(device.displayedNotifications[3]?.body).toContain('有一份计划等待你在会话中审阅。')
    expect(device.displayedNotifications[3]?.body).not.toContain(PLAN_SENTINEL)
    planHandle?.finish()

    // 4. Wait request resolves/cancels BEFORE event-detail returns -> detail.active === false -> 0 notifications, diagnostic 'expired'.
    await tab.waitForLongPoll(5)
    let raceHandle: ReturnType<typeof host.tracker.trackApprovalRequest>
    tab.rpcClient.setBeforeCallHook((endpoint, payload) => {
      if (
        endpoint === RPC_ENDPOINTS.EVENT_DETAIL &&
        raceHandle &&
        typeof payload === 'object' &&
        payload !== null &&
        (payload as { eventId?: string }).eventId === raceHandle.eventId
      ) {
        raceHandle.finish()
      }
    })
    raceHandle = host.tracker.trackApprovalRequest({
      sessionId: 'sess-b',
      callId: 'appr-race-expired',
    })

    await waitUntil(
      () => tab.controller.getSnapshot().diagnostics.some((d) => d.outcome === 'expired'),
      { label: 'expired wait diagnostic' },
    )
    tab.rpcClient.setBeforeCallHook(undefined)
    await flushAsyncWork()

    expect(device.displayedNotifications).toHaveLength(4)
    expect(tab.controller.getSnapshot().diagnostics[0]).toMatchObject({
      kind: 'approval',
      outcome: 'expired',
      reasonCode: 'event-expired',
    })

    // 5. Turn failure with raw stack trace / token sentinel -> safe generic failure notice, zero sentinel leak.
    await tab.waitForLongPoll(6)
    const sessionB = { id: 'sess-b' }
    host.tracker.handleSessionEvent(sessionB, { type: 'turn/start', time: 1_700_000_100_000, data: { turn: 10 } })
    host.tracker.handleSessionEvent(sessionB, {
      type: 'turn/end',
      time: 1_700_000_102_000,
      data: {
        turn: 10,
        reason: {
          kind: 'error',
          message: `TypeError: auth failed with ${ERROR_TOKEN_SENTINEL} at verify (${ERROR_STACK_SENTINEL})`,
        },
      },
    })

    await waitUntil(() => device.displayedNotifications.length === 5, {
      label: 'safe failure notification',
    })
    const failureNotice = device.displayedNotifications[4]!
    expect(failureNotice.title).toContain('部署审批 · 执行失败')
    expect(failureNotice.body).toContain('本次执行未完成，请回到会话查看。')

    const serializedOutput = JSON.stringify({
      notice: failureNotice,
      diagnostics: tab.controller.getSnapshot().diagnostics,
    })
    expect(serializedOutput).not.toContain(ERROR_TOKEN_SENTINEL)
    expect(serializedOutput).not.toContain(ERROR_STACK_SENTINEL)
    expect(serializedOutput).not.toContain('TypeError')
  })

  it('A07: devices evaluate independently; viewing B on Device 1 does not suppress Device 2, and disabling Device 2 never affects Device 1', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '桌面任务', workspaceName: '桌面端' },
        'sess-b': { title: '跨端同步', workspaceName: '同步服务' },
      },
    })
    const device1 = createSimulatedDevice(host)
    const device2 = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device1.disposeAll()
      device2.disposeAll()
      host.tracker.dispose()
    })

    const d1Tab = device1.createTab({
      tabId: 'dev1-tab-1',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activeSessionId: 'sess-b',
    })
    const d2Tab = device2.createTab({
      tabId: 'dev2-tab-1',
      peer: OWNER_PEER,
      visible: false,
      focused: false,
      activeSessionId: 'sess-a',
    })

    await Promise.all([d1Tab.connect(), d2Tab.connect()])
    d1Tab.controller.toggle(true)
    d2Tab.controller.toggle(true)
    await waitUntil(
      () => d1Tab.controller.getSnapshot().enabled && d2Tab.controller.getSnapshot().enabled,
      { label: 'both devices enabled' },
    )

    // Turn 1: Device 1 is viewing B (0 displayed), Device 2 is away (1 displayed).
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '第一轮跨端验证完成。' })
    await waitUntil(
      () =>
        d1Tab.controller.getSnapshot().diagnostics.length === 1 &&
        device2.displayedNotifications.length === 1,
      { label: 'turn 1 processed on both devices' },
    )
    await flushAsyncWork()

    expect(device1.displayedNotifications).toHaveLength(0)
    expect(d1Tab.controller.getSnapshot().diagnostics[0]?.reasonCode).toBe('viewing-target-session')
    expect(device2.displayedNotifications).toHaveLength(1)
    expect(device2.displayedNotifications[0]?.body).toContain('第一轮跨端验证完成。')

    // Disable Device 2 -> Device 1 remains enabled and unaffected!
    d2Tab.controller.toggle(false)
    expect(d2Tab.controller.getSnapshot().enabled).toBe(false)
    expect(d1Tab.controller.getSnapshot().enabled).toBe(true)

    // Switch Device 1 to Session A, then emit Turn 2 -> Device 1 notifies, Device 2 stays quiet.
    await Promise.all([d1Tab.waitForLongPoll(2), d2Tab.waitForLongPoll(2)])
    d1Tab.setActiveSession('sess-a')
    emitCompletedTurn(host.tracker, 'sess-b', 2, { finalText: '第二轮跨端验证完成。' })
    await waitUntil(
      () =>
        device1.displayedNotifications.length === 1 &&
        d2Tab.controller.getSnapshot().diagnostics.some((d) => d.reasonCode === 'device-disabled'),
      { label: 'turn 2 processed after disabling device 2' },
    )
    await flushAsyncWork()

    expect(device1.displayedNotifications).toHaveLength(1)
    expect(device2.displayedNotifications).toHaveLength(1)

    // Re-enable Device 2 while neither device views B -> BOTH devices receive 1 notification independently.
    await Promise.all([d1Tab.waitForLongPoll(3), d2Tab.waitForLongPoll(3)])
    d2Tab.controller.toggle(true)
    await waitUntil(() => d2Tab.controller.getSnapshot().enabled, { label: 'device 2 re-enabled' })

    emitCompletedTurn(host.tracker, 'sess-b', 3, { finalText: '第三轮双端同时提醒。' })
    await waitUntil(
      () =>
        device1.displayedNotifications.length === 2 &&
        device2.displayedNotifications.length === 2,
      { label: 'turn 3 displayed independently on both devices' },
    )
  })

  it('A10 + P01: enforces non-owner session ACL & mid-flight revocation, plus hideContent and showPreview privacy redaction', async () => {
    const allowedGuestSessions = new Map<string, Set<string>>([
      ['guest-scoped', new Set(['sess-b'])],
      ['guest-unauth', new Set()],
    ])

    const remoteAccess: RemoteAccessLike = {
      decide({ principal, action, resources }) {
        if (principal.kind === 'owner') return { kind: 'allow' }
        if (action !== 'session/state') return { kind: 'deny' }
        const peerId = typeof principal.id === 'string' ? principal.id : ''
        const allowedSet = allowedGuestSessions.get(peerId)
        if (!allowedSet) return { kind: 'deny' }
        const allAllowed = resources.every(
          (res) => res.kind === 'session' && allowedSet.has(res.id),
        )
        return { kind: allAllowed ? 'allow' : 'deny' }
      },
    }

    const TITLE_SENTINEL = '机密项目标题_SENTINEL'
    const WORKSPACE_SENTINEL = '私密工作区_SENTINEL'
    const PREVIEW_SENTINEL = '机密回答正文_SENTINEL'
    const QUESTION_SENTINEL = '机密问题正文_SENTINEL'

    const host = createHostHarness({
      remoteAccess,
      sessionMeta: {
        'sess-a': { title: '公开会话', workspaceName: '公共区' },
        'sess-b': { title: TITLE_SENTINEL, workspaceName: WORKSPACE_SENTINEL },
      },
    })

    const unauthPeer: MinimalPeer = { principal: { kind: 'guest', id: 'guest-unauth' } }
    const scopedPeer: MinimalPeer = { principal: { kind: 'guest', id: 'guest-scoped' } }

    const ownerDevice = createSimulatedDevice(host)
    const unauthDevice = createSimulatedDevice(host)
    const scopedDevice = createSimulatedDevice(host)
    activeCleanups.push(() => {
      ownerDevice.disposeAll()
      unauthDevice.disposeAll()
      scopedDevice.disposeAll()
      host.tracker.dispose()
    })

    const ownerTab = ownerDevice.createTab({
      tabId: 'owner-tab',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activeSessionId: 'sess-a',
    })
    const unauthTab = unauthDevice.createTab({
      tabId: 'unauth-tab',
      peer: unauthPeer,
      visible: false,
      focused: false,
      activeSessionId: 'sess-a',
    })
    const scopedTab = scopedDevice.createTab({
      tabId: 'scoped-tab',
      peer: scopedPeer,
      visible: false,
      focused: false,
      activeSessionId: 'sess-a',
    })

    await Promise.all([ownerTab.connect(), unauthTab.connect(), scopedTab.connect()])
    ownerTab.controller.toggle(true)
    unauthTab.controller.toggle(true)
    scopedTab.controller.toggle(true)
    await waitUntil(
      () =>
        ownerTab.controller.getSnapshot().enabled &&
        unauthTab.controller.getSnapshot().enabled &&
        scopedTab.controller.getSnapshot().enabled,
      { label: 'all peer devices enabled' },
    )

    // 1. Turn 1 completes -> owner & scopedPeer receive it; unauthPeer receives 0 poll events & 0 notifications.
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '协作会话第一轮完成。' })
    await waitUntil(
      () =>
        ownerDevice.displayedNotifications.length === 1 &&
        scopedDevice.displayedNotifications.length === 1,
      { label: 'turn 1 delivered to owner and scoped peer' },
    )
    await flushAsyncWork()

    expect(unauthDevice.displayedNotifications).toHaveLength(0)
    const turn1EventId = ownerDevice.displayedNotifications[0]?.data?.eventId
    expect(turn1EventId).toBeDefined()

    // Verify direct RPC endpoints enforce fail-closed authorization for unauthPeer.
    const unauthDetail = await unauthTab.rpcClient.rpc.call(
      RPC_CHANNEL,
      RPC_ENDPOINTS.EVENT_DETAIL,
      { eventId: turn1EventId, includeTitle: true, includeWorkspace: true, includePreview: true },
    )
    expect(unauthDetail.ok).toBe(false)
    if (!unauthDetail.ok) {
      expect(unauthDetail.error?.code).toBe('dsh-notification/forbidden')
    }

    const unauthAccess = await unauthTab.rpcClient.rpc.call(
      RPC_CHANNEL,
      RPC_ENDPOINTS.SESSION_ACCESS,
      { sessionId: 'sess-b' },
    )
    expect(unauthAccess).toEqual({
      ok: true,
      value: {
        kind: 'notification-session-access',
        sessionId: 'sess-b',
        allowed: false,
      },
    })

    // 2. Owner-only wait requests (approval & question) -> owner receives them, scopedPeer NEVER receives them.
    await Promise.all([ownerTab.waitForLongPoll(2), scopedTab.waitForLongPoll(2)])
    const appr = host.tracker.trackApprovalRequest({ sessionId: 'sess-b', callId: 'owner-only-a1' })
    await waitUntil(() => ownerDevice.displayedNotifications.length === 2, {
      label: 'owner approval received',
    })
    appr?.finish()

    await ownerTab.waitForLongPoll(3)
    const quest = host.tracker.trackUserQuestionRequest({
      sessionId: 'sess-b',
      callId: 'owner-only-q1',
      questions: [{ id: 'q1', question: '仅拥有者可见的问题？' }],
    })
    await waitUntil(() => ownerDevice.displayedNotifications.length === 3, {
      label: 'owner question received',
    })
    quest?.finish()
    await flushAsyncWork()

    expect(scopedDevice.displayedNotifications).toHaveLength(1)
    expect(unauthDevice.displayedNotifications).toHaveLength(0)

    // 3. Mid-flight revocation of scopedPeer's access to sess-b -> receives 0 further events.
    allowedGuestSessions.get('guest-scoped')?.delete('sess-b')
    await ownerTab.waitForLongPoll(4)
    emitCompletedTurn(host.tracker, 'sess-b', 2, { finalText: '撤权后的新轮次内容。' })
    await waitUntil(() => ownerDevice.displayedNotifications.length === 4, {
      label: 'turn 2 delivered to owner after guest revocation',
    })
    await flushAsyncWork()

    expect(scopedDevice.displayedNotifications).toHaveLength(1)
    const turn2EventId = ownerDevice.displayedNotifications[3]?.data?.eventId
    expect(turn2EventId).toBeDefined()

    const revokedDetail = await scopedTab.rpcClient.rpc.call(
      RPC_CHANNEL,
      RPC_ENDPOINTS.EVENT_DETAIL,
      { eventId: turn2EventId, includeTitle: true, includePreview: true },
    )
    expect(revokedDetail.ok).toBe(false)
    if (!revokedDetail.ok) {
      expect(revokedDetail.error?.code).toBe('dsh-notification/forbidden')
    }

    const revokedAccess = await scopedTab.rpcClient.rpc.call(
      RPC_CHANNEL,
      RPC_ENDPOINTS.SESSION_ACCESS,
      { sessionId: 'sess-b' },
    )
    expect(revokedAccess).toEqual({
      ok: true,
      value: {
        kind: 'notification-session-access',
        sessionId: 'sess-b',
        allowed: false,
      },
    })

    // 4. Owner enables hideContent: true -> event-detail requests all false & notification leaks zero sentinels.
    await ownerTab.waitForLongPoll(5)
    expect(ownerTab.controller.updateDeviceOverride({ hideContent: true })).toBe(true)
    const detailCountBeforeHide = ownerTab.rpcClient.calls.filter(
      (c) => c.endpoint === RPC_ENDPOINTS.EVENT_DETAIL,
    ).length

    emitCompletedTurn(host.tracker, 'sess-b', 3, { finalText: PREVIEW_SENTINEL })
    await waitUntil(() => ownerDevice.displayedNotifications.length === 5, {
      label: 'turn 3 displayed with hideContent=true',
    })

    const detailCallsAfterHide = ownerTab.rpcClient.calls.filter(
      (c) => c.endpoint === RPC_ENDPOINTS.EVENT_DETAIL,
    )
    expect(detailCallsAfterHide.length).toBe(detailCountBeforeHide + 1)
    const hideDetailCall = detailCallsAfterHide[detailCallsAfterHide.length - 1]!
    expect(hideDetailCall.payload).toMatchObject({
      includeTitle: false,
      includeWorkspace: false,
      includePreview: false,
    })
    expect((hideDetailCall.payload as Record<string, unknown>).maxPreviewLength).toBeUndefined()
    expect(hideDetailCall.result?.ok).toBe(true)
    if (hideDetailCall.result?.ok) {
      const value = hideDetailCall.result.value as Record<string, unknown>
      expect(value.title).toBeUndefined()
      expect(value.workspaceName).toBeUndefined()
      expect(value.preview).toBeUndefined()
    }

    const hiddenNotice = ownerDevice.displayedNotifications[4]!
    expect(hiddenNotice.title).toBe('DSH · 有新的回答')
    expect(hiddenNotice.body).toBe('打开 DSH 查看详情。')
    const hiddenSerialized = JSON.stringify(hiddenNotice)
    expect(hiddenSerialized).not.toContain(TITLE_SENTINEL)
    expect(hiddenSerialized).not.toContain(WORKSPACE_SENTINEL)
    expect(hiddenSerialized).not.toContain(PREVIEW_SENTINEL)

    // 5. Owner sets hideContent: false, showPreview: false -> completed & question never leak preview/question sentinel.
    await ownerTab.waitForLongPoll(6)
    expect(
      ownerTab.controller.updateDeviceOverride({ hideContent: false, showPreview: false }),
    ).toBe(true)

    emitCompletedTurn(host.tracker, 'sess-b', 4, { finalText: PREVIEW_SENTINEL })
    await waitUntil(() => ownerDevice.displayedNotifications.length === 6, {
      label: 'turn 4 displayed with showPreview=false',
    })
    const noPreviewCompleted = ownerDevice.displayedNotifications[5]!
    expect(noPreviewCompleted.title).toContain(`${TITLE_SENTINEL} · 回答完成`)
    expect(noPreviewCompleted.body).toContain('本轮回答已完成。')
    expect(noPreviewCompleted.body).not.toContain(PREVIEW_SENTINEL)

    await ownerTab.waitForLongPoll(7)
    const noPreviewQuestionHandle = host.tracker.trackUserQuestionRequest({
      sessionId: 'sess-b',
      callId: 'q-no-preview',
      questions: [{ id: 'qnp-1', question: QUESTION_SENTINEL }],
    })
    await waitUntil(() => ownerDevice.displayedNotifications.length === 7, {
      label: 'question displayed with showPreview=false',
    })
    noPreviewQuestionHandle?.finish()

    const noPreviewQuestion = ownerDevice.displayedNotifications[6]!
    expect(noPreviewQuestion.title).toContain(`${TITLE_SENTINEL} · 等待你回答`)
    expect(noPreviewQuestion.body).toContain('有一个问题等你回答。')
    expect(noPreviewQuestion.body).not.toContain(QUESTION_SENTINEL)

    const lastTwoDetailCalls = ownerTab.rpcClient.calls
      .filter((c) => c.endpoint === RPC_ENDPOINTS.EVENT_DETAIL)
      .slice(-2)
    for (const call of lastTwoDetailCalls) {
      expect(call.payload).toMatchObject({ includePreview: false })
    }
  })

  it('A06 + P05: click reuses recent DSH tab via native openSession when no tab shows B, deduplicates duplicate clickId, and safely reports deleted/revoked sessions', async () => {
    const DELETED_TITLE_SENTINEL = '已删除会话标题_SENTINEL'
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '会话甲', workspaceName: '区甲' },
        'sess-b': { title: '目标会话乙', workspaceName: '区乙' },
        'sess-c': { title: '会话丙', workspaceName: '区丙' },
        'sess-deleted': { title: DELETED_TITLE_SENTINEL, workspaceName: '临时区' },
      },
    })
    const device = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    // Neither Tab 1 (sess-a) nor Tab 2 (sess-c) is showing sess-b; Tab 2 is more recent.
    const tab1 = device.createTab({
      tabId: 'tab-older',
      peer: OWNER_PEER,
      visible: false,
      focused: false,
      activeSessionId: 'sess-a',
      lastActiveAt: 1_000,
    })
    const tab2 = device.createTab({
      tabId: 'tab-recent',
      peer: OWNER_PEER,
      visible: false,
      focused: false,
      activeSessionId: 'sess-c',
      lastActiveAt: 5_000,
    })

    await Promise.all([tab1.connect(), tab2.connect()])
    tab1.controller.toggle(true)
    await waitUntil(
      () => tab1.controller.getSnapshot().enabled && tab2.controller.getSnapshot().enabled,
      { label: 'both tabs enabled' },
    )

    // 1. Emit completed turn for sess-b -> 1 notification -> click reuses Tab 2 via native openSession('sess-b').
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '可以切回目标会话乙查看。' })
    await waitUntil(() => device.displayedNotifications.length === 1, {
      label: 'sess-b notification displayed',
    })
    await flushAsyncWork()

    const noticeB = device.displayedNotifications[0]!
    const presenterTab = noticeB.tabId === tab1.tabId ? tab1 : tab2
    expect(noticeB.data).toBeDefined()

    // Fire duplicate clicks (e.g., page onclick + duplicate SW click message with the exact same clickId).
    noticeB.triggerClick()
    await presenterTab.controller.handleNotificationClick(noticeB.data!)
    await waitUntil(() => tab2.openedSessions.length === 1 && tab2.focusCalls.length === 1, {
      label: 'recent tab reused once for sess-b',
    })
    await flushAsyncWork()

    expect(tab2.openedSessions).toEqual(['sess-b'])
    expect(tab2.focusCalls).toHaveLength(1)
    expect(tab1.openedSessions).toHaveLength(0)
    expect(tab1.openedNewTabs).toHaveLength(0)
    expect(tab2.openedNewTabs).toHaveLength(0)

    // 2. Emit completed turn for sess-deleted, then delete the session BEFORE user clicks!
    await Promise.all([tab1.waitForLongPoll(2), tab2.waitForLongPoll(2)])
    emitCompletedTurn(host.tracker, 'sess-deleted', 1, { finalText: '即将删除的会话回答。' })
    await waitUntil(() => device.displayedNotifications.length === 2, {
      label: 'sess-deleted notification displayed',
    })
    await flushAsyncWork()

    host.existingSessions.delete('sess-deleted')
    const noticeDeleted = device.displayedNotifications[1]!
    const deletedPresenter = noticeDeleted.tabId === tab1.tabId ? tab1 : tab2

    noticeDeleted.triggerClick()
    await waitUntil(() => deletedPresenter.controller.getSnapshot().manualOpenUnavailable === true, {
      label: 'unavailable notice set for deleted session',
    })
    await flushAsyncWork()

    const snap = deletedPresenter.controller.getSnapshot()
    expect(snap.manualOpenUnavailable).toBe(true)
    expect(snap.manualOpenSessionId).toBeNull()
    expect(snap.diagnostics[0]).toMatchObject({
      outcome: 'unavailable',
      reasonCode: 'session-unavailable',
    })
    expect(tab1.openedSessions).toHaveLength(0)
    expect(tab2.openedSessions).toEqual(['sess-b'])
    expect(tab1.openedNewTabs).toHaveLength(0)
    expect(tab2.openedNewTabs).toHaveLength(0)

    const serializedSnap = JSON.stringify({
      manualOpenSessionId: snap.manualOpenSessionId,
      manualOpenUnavailable: snap.manualOpenUnavailable,
      diagnostics: snap.diagnostics,
    })
    expect(serializedSnap).not.toContain(DELETED_TITLE_SENTINEL)
  })

  it('A09: establishes clean baseline without replaying pre-connect or pre-reset history, and dispose stops polling cleanly', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '当前页', workspaceName: '区甲' },
        'sess-b': { title: '重连验证', workspaceName: '区乙' },
      },
    })
    const device = createSimulatedDevice(host)
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    // Emit historical event BEFORE client ever connects.
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '连接前的历史事件_MUST_NOT_REPLAY' })

    const tab = device.createTab({
      tabId: 'tab-a09',
      peer: OWNER_PEER,
      visible: true,
      focused: true,
      activeSessionId: 'sess-a',
    })

    await tab.connect()
    tab.controller.toggle(true)
    await waitUntil(() => tab.controller.getSnapshot().enabled, { label: 'tab enabled' })
    await flushAsyncWork()

    // Historical Turn 1 must NEVER be replayed on initial connect.
    expect(device.displayedNotifications).toHaveLength(0)

    // Live Turn 2 while connected -> delivered normally.
    emitCompletedTurn(host.tracker, 'sess-b', 2, { finalText: '在线实时完成的第二轮。' })
    await waitUntil(() => device.displayedNotifications.length === 1, {
      label: 'live turn 2 delivered',
    })
    expect(device.displayedNotifications[0]?.body).toContain('在线实时完成的第二轮。')

    // Simulate disconnect; emit Turn 3 while offline; then trigger connection/reset.
    tab.controller.setConnectionReady(false)
    await waitUntil(() => tab.rpcClient.activeLongPolls() === 0, {
      label: 'poll aborted on disconnect',
    })

    emitCompletedTurn(host.tracker, 'sess-b', 3, { finalText: '断线期间的历史事件_MUST_NOT_REPLAY' })

    const longPollsBeforeReset = tab.rpcClient.longPollCount()
    tab.controller.setConnectionReady(true)
    tab.controller.handleConnectionReset()
    await tab.waitForLongPoll(longPollsBeforeReset + 1)
    await flushAsyncWork()

    // Neither Turn 2 nor Turn 3 should be replayed after connection/reset.
    expect(device.displayedNotifications).toHaveLength(1)

    // Turn 4 emitted AFTER clean reset baseline -> delivered normally.
    emitCompletedTurn(host.tracker, 'sess-b', 4, { finalText: '重连后的全新第四轮。' })
    await waitUntil(() => device.displayedNotifications.length === 2, {
      label: 'post-reset turn 4 delivered',
    })
    expect(device.displayedNotifications[1]?.body).toContain('重连后的全新第四轮。')

    // Dispose stops polling, disposes TabCoordinator, and ignores subsequent host events & method calls without throwing.
    const coordinator = tab.getCoordinator()
    tab.dispose()
    await waitUntil(() => tab.rpcClient.activeLongPolls() === 0, {
      label: 'poll stopped on dispose',
    })
    expect(coordinator?.disposed).toBe(true)

    const rpcCallCountAfterDispose = tab.rpcClient.calls.length
    emitCompletedTurn(host.tracker, 'sess-b', 5, { finalText: '销毁后的事件。' })
    await flushAsyncWork()

    expect(tab.rpcClient.calls.length).toBe(rpcCallCountAfterDispose)
    expect(device.displayedNotifications).toHaveLength(2)

    expect(() => {
      tab.dispose()
      tab.controller.handleConnectionReset()
      tab.controller.setActivePanelId('terminal')
      tab.controller.setSettingsModalOpen(true)
      tab.controller.toggle(false)
    }).not.toThrow()
  })

  it('calls window.focus() synchronously inside Notification.onclick BEFORE async session-access RPC resolves (desktop fallback)', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '会话 A', workspaceName: '客户端' },
        'sess-b': { title: '会话 B', workspaceName: '客户端' },
      },
    })
    const storage = createDeviceStorage()
    const broadcastHub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const rpcClient = host.createPeerClient(OWNER_PEER)

    const order: string[] = []
    let releaseAccessCheck: (() => void) | undefined
    const wrappedRpc: RpcCaller = {
      call: async (channel, endpoint, payload, signal) => {
        if (endpoint === RPC_ENDPOINTS.SESSION_ACCESS) {
          order.push('session-access-start')
          await new Promise<void>((resolve) => {
            releaseAccessCheck = resolve
          })
        }
        return rpcClient.rpc.call(channel, endpoint, payload, signal)
      },
    }

    const syncWindowFocus = vi.fn(() => {
      order.push('sync-window-focus')
    })

    let createdNotice: { onclick: ((ev?: unknown) => void) | null } | undefined
    class SyncFocusNotification implements BrowserNotificationInstance {
      static permission: 'granted' = 'granted'
      onclick: ((ev?: unknown) => void) | null = null
      onclose: ((ev?: unknown) => void) | null = null
      onerror: ((ev?: unknown) => void) | null = null
      constructor() {
        createdNotice = this
      }
      close(): void {}
    }

    const openedSessions: string[] = []
    const sessions = createSessionsService('sess-a')
    const controller = new DeviceNotificationController({
      storage,
      storageEventTarget: storage.createEventTargetForTab('sync-tab', storage),
      origin: DEFAULT_ORIGIN,
      env: {
        Notification: SyncFocusNotification as unknown as BrowserNotificationCtor,
        location: { origin: DEFAULT_ORIGIN, href: `${DEFAULT_ORIGIN}/` },
        window: { focus: syncWindowFocus, location: { origin: DEFAULT_ORIGIN, href: `${DEFAULT_ORIGIN}/` } },
      },
      createTabCoordinator: (opts) =>
        new TabCoordinator({
          ...opts,
          tabId: 'sync-tab',
          storage,
          createChannel: (name) => broadcastHub.createChannel(name),
          locks,
          lifecycleTarget: new MockLifecycleTarget(),
        }),
      presenceProbeMs: 10,
      tabActionAckMs: 40,
      pollWaitMs: 500,
    })
    controller.setSessionsService(sessions.service)
    controller.setUiWorkspace({
      openSession(target: string) {
        openedSessions.push(target)
        sessions.setActiveSession(target)
        return true
      },
    })
    controller.setRpc(wrappedRpc)
    await waitUntil(() => controller.getSnapshot().scopeKey !== undefined && rpcClient.activeLongPolls() >= 1, {
      label: 'sync focus tab ready',
    })

    // Emit completion for Session B while user is on Session A
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '同步聚焦测试完成。' })
    await waitUntil(() => createdNotice !== undefined, { label: 'desktop notification created' })

    // Trigger Notification.onclick synchronously — window.focus() MUST have fired BEFORE async RPC resolves!
    createdNotice?.onclick?.({})
    expect(syncWindowFocus).toHaveBeenCalledTimes(1)
    expect(order[0]).toBe('sync-window-focus')

    // Release the pending session-access RPC and verify navigation completes afterwards.
    await waitUntil(() => releaseAccessCheck !== undefined, { label: 'session-access in flight' })
    releaseAccessCheck?.()
    await waitUntil(() => openedSessions.includes('sess-b'), { label: 'session-b opened after click' })

    controller.dispose()
  })

  it('sends suppressed ONLINE_ACK when event becomes disallowed inside exclusive lock and enforces minIntervalSeconds across tabs', async () => {
    const host = createHostHarness({
      sessionMeta: {
        'sess-a': { title: '会话 A', workspaceName: '客户端' },
        'sess-b': { title: '会话 B', workspaceName: '客户端' },
      },
    })
    let clock = 2_000_000
    const device = createSimulatedDevice(host, {
      now: () => clock,
    })
    activeCleanups.push(() => {
      device.disposeAll()
      host.tracker.dispose()
    })

    const tab1 = device.createTab({
      tabId: 'tab-1',
      peer: OWNER_PEER,
      activeSessionId: 'sess-a',
      visible: true,
      focused: true,
    })
    const tab2 = device.createTab({
      tabId: 'tab-2',
      peer: OWNER_PEER,
      activeSessionId: 'sess-a',
      visible: false,
      focused: false,
    })

    await tab1.connect()
    await tab2.connect()
    tab1.controller.toggle(true)
    await waitUntil(() => tab1.controller.getSnapshot().enabled && tab2.controller.getSnapshot().enabled, {
      label: 'both tabs enabled',
    })

    // Configure minIntervalSeconds = 30 via updateDeviceOverride (verifies mergeDeviceOverrides preserves Phase 08 fields)
    expect(tab1.controller.updateDeviceOverride({ minIntervalSeconds: 30 })).toBe(true)
    await waitUntil(
      () =>
        tab1.controller.getSnapshot().deviceOverrides.minIntervalSeconds === 30 &&
        tab2.controller.getSnapshot().deviceOverrides.minIntervalSeconds === 30,
      { label: 'minIntervalSeconds synced to both tabs' },
    )

    // Turn 1 on sess-b notifies once (delivered by one tab)
    emitCompletedTurn(host.tracker, 'sess-b', 1, { finalText: '第一轮完成。' })
    await waitUntil(() => device.displayedNotifications.length === 1, { label: 'first turn notified' })

    // Advance 5 seconds (< 30s minIntervalSeconds): Turn 2 on sess-b MUST be suppressed across ALL tabs
    clock += 5_000
    emitCompletedTurn(host.tracker, 'sess-b', 2, { finalText: '五秒内第二轮完成。' })
    await flushAsyncWork()
    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(device.displayedNotifications).toHaveLength(1)
    const ackCalls = [
      ...tab1.rpcClient.calls,
      ...tab2.rpcClient.calls,
    ].filter((c) => c.endpoint === RPC_ENDPOINTS.ONLINE_ACK)
    expect(ackCalls.some((c) => (c.payload as { outcome?: string })?.outcome === 'suppressed')).toBe(true)
  })
})
