import { describe, expect, it, vi } from 'vitest'
import { computeEventId, type MinimalOnlineEvent } from '../src/notification-event.ts'
import {
  DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  evaluateNotificationPolicy,
} from '../src/notification-policy.ts'
import type { StorageLike } from '../src/client/device-preference.ts'
import {
  TabCoordinator,
  aggregateDeviceForegroundState,
  detectLocalMainArea,
  isSettingsModalOpenInDom,
  type BroadcastChannelLike,
  type LifecycleEventTargetLike,
  type LockManagerLike,
  type TabActionSignal,
  type TabPresenceRecord,
} from '../src/client/tab-coordination.ts'

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>()
  return {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
    removeItem: (key) => {
      store.delete(key)
    },
  }
}

interface RecordedChannelMessage {
  readonly channelName: string
  readonly data: unknown
}

class MockBroadcastHub {
  private readonly channels = new Map<string, Set<MockBroadcastChannel>>()
  readonly sentMessages: RecordedChannelMessage[] = []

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
    this.sentMessages.push({ channelName: name, data: cloned })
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
  readonly requestedLockNames: string[] = []

  async request<T>(
    name: string,
    optionsOrCb: { mode?: 'exclusive' } | (() => Promise<T> | T),
    cb?: () => Promise<T> | T,
  ): Promise<T> {
    this.requestedLockNames.push(name)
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

  listenerCount(type: 'pagehide' | 'beforeunload'): number {
    return this.listeners.get(type)?.size ?? 0
  }
}

function makeTurnEvent(sessionId: string, turn: number): MinimalOnlineEvent {
  return {
    version: 1,
    eventId: computeEventId({
      instanceKey: 'inst-1',
      sessionId,
      kind: 'completed',
      turn,
    }),
    sessionId,
    kind: 'completed',
    turn,
    occurredAt: 1_700_000_000_000 + turn * 1000,
  }
}

describe('detectLocalMainArea & isSettingsModalOpenInDom', () => {
  it('classifies settings modal as settings even when activePanelId stays null', () => {
    expect(detectLocalMainArea({ activePanelId: null, settingsModalOpen: true })).toBe('settings')
    expect(detectLocalMainArea({ activePanelId: undefined, settingsModalOpen: true })).toBe('settings')
    expect(detectLocalMainArea({ activePanelId: 'files', settingsModalOpen: true })).toBe('settings')
  })

  it('classifies null/undefined activePanelId without settings modal as conversation', () => {
    expect(detectLocalMainArea({ activePanelId: null, settingsModalOpen: false })).toBe('conversation')
    expect(detectLocalMainArea({ activePanelId: undefined, settingsModalOpen: false })).toBe('conversation')
  })

  it('classifies non-null activePanelId without settings modal as other-panel', () => {
    expect(detectLocalMainArea({ activePanelId: 'terminal', settingsModalOpen: false })).toBe('other-panel')
    expect(detectLocalMainArea({ activePanelId: 'git', settingsModalOpen: false })).toBe('other-panel')
  })

  it('safely detects [data-shortcut-modal="settings"] in DOM and handles missing/throwing docs', () => {
    const docWithModal = {
      querySelector: (selector: string) =>
        selector === '[data-shortcut-modal="settings"]' ? { tagName: 'DIV' } : null,
    }
    const docWithoutModal = {
      querySelector: () => null,
    }
    const throwingDoc = {
      querySelector: () => {
        throw new Error('detached document')
      },
    }

    expect(isSettingsModalOpenInDom(docWithModal)).toBe(true)
    expect(isSettingsModalOpenInDom(docWithoutModal)).toBe(false)
    expect(isSettingsModalOpenInDom(throwingDoc)).toBe(false)
    expect(isSettingsModalOpenInDom(null)).toBe(false)
    expect(isSettingsModalOpenInDom(undefined)).toBe(false)
  })
})

describe('aggregateDeviceForegroundState', () => {
  const now = 100_000

  it('returns unknown when no non-stale tabs exist', () => {
    expect(aggregateDeviceForegroundState([], 'session-b', now)).toBe('unknown')

    const staleTab: TabPresenceRecord = {
      tabId: 'tab-1',
      visible: true,
      focused: true,
      mainArea: 'conversation',
      activeSessionId: 'session-b',
      lastActiveAt: now - 20_000,
      updatedAt: now - 15_001,
    }
    expect(aggregateDeviceForegroundState([staleTab], 'session-b', now, 15_000)).toBe('unknown')

    // Exact boundary (now - updatedAt === staleMs) is still considered live.
    const boundaryTab: TabPresenceRecord = {
      ...staleTab,
      updatedAt: now - 15_000,
    }
    expect(aggregateDeviceForegroundState([boundaryTab], 'session-b', now, 15_000)).toBe(
      'viewing-target-session',
    )
  })

  it('returns viewing-target-session when any foreground tab is viewing target session and suppresses all 3 tabs under not-viewing-session', () => {
    const tabs: TabPresenceRecord[] = [
      {
        tabId: 'tab-1',
        visible: true,
        focused: false,
        mainArea: 'conversation',
        activeSessionId: 'session-a',
        lastActiveAt: now - 2000,
        updatedAt: now - 1000,
      },
      {
        tabId: 'tab-2',
        visible: true,
        focused: true,
        mainArea: 'conversation',
        activeSessionId: 'session-b',
        lastActiveAt: now,
        updatedAt: now,
      },
      {
        tabId: 'tab-3',
        visible: false,
        focused: false,
        mainArea: 'conversation',
        activeSessionId: 'session-c',
        lastActiveAt: now - 5000,
        updatedAt: now - 500,
      },
    ]

    const fgState = aggregateDeviceForegroundState(tabs, 'session-b', now)
    expect(fgState).toBe('viewing-target-session')

    const eventB = makeTurnEvent('session-b', 1)
    for (const _tab of tabs) {
      const decision = evaluateNotificationPolicy({
        event: eventB,
        deviceEnabled: true,
        permission: 'granted',
        scopeReady: true,
        hasSessionAccess: true,
        eventActive: true,
        foregroundState: fgState,
        sharedDefaults: {
          ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
          when: 'not-viewing-session',
        },
      })
      expect(decision).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'viewing-target-session',
      })
    }
  })

  it('treats Settings modal open with activePanelId=null and activeSessionId=B as in-settings-or-other-area (NOT viewing B)', () => {
    const mainArea = detectLocalMainArea({ activePanelId: null, settingsModalOpen: true })
    expect(mainArea).toBe('settings')

    const tabs: TabPresenceRecord[] = [
      {
        tabId: 'tab-1',
        visible: true,
        focused: true,
        mainArea,
        activeSessionId: 'session-b',
        lastActiveAt: now,
        updatedAt: now,
      },
    ]

    const fgState = aggregateDeviceForegroundState(tabs, 'session-b', now)
    expect(fgState).toBe('in-settings-or-other-area')

    const decisionNotViewing = evaluateNotificationPolicy({
      event: makeTurnEvent('session-b', 1),
      deviceEnabled: true,
      permission: 'granted',
      scopeReady: true,
      hasSessionAccess: true,
      eventActive: true,
      foregroundState: fgState,
      sharedDefaults: {
        ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        when: 'not-viewing-session',
      },
    })
    expect(decisionNotViewing.deliver).toBe(true)

    const decisionNotUsing = evaluateNotificationPolicy({
      event: makeTurnEvent('session-b', 1),
      deviceEnabled: true,
      permission: 'granted',
      scopeReady: true,
      hasSessionAccess: true,
      eventActive: true,
      foregroundState: fgState,
      sharedDefaults: {
        ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        when: 'not-using-dsh',
      },
    })
    expect(decisionNotUsing).toEqual({
      deliver: false,
      outcome: 'suppressed',
      reasonCode: 'using-dsh',
    })
  })

  it('handles viewing-other-session, other-panel, conversation without activeSessionId, and away states', () => {
    expect(
      aggregateDeviceForegroundState(
        [
          {
            tabId: 'tab-1',
            visible: true,
            focused: true,
            mainArea: 'conversation',
            activeSessionId: 'session-a',
            lastActiveAt: now,
            updatedAt: now,
          },
        ],
        'session-b',
        now,
      ),
    ).toBe('viewing-other-session')

    expect(
      aggregateDeviceForegroundState(
        [
          {
            tabId: 'tab-1',
            visible: true,
            focused: true,
            mainArea: 'other-panel',
            activeSessionId: 'session-b',
            lastActiveAt: now,
            updatedAt: now,
          },
        ],
        'session-b',
        now,
      ),
    ).toBe('in-settings-or-other-area')

    expect(
      aggregateDeviceForegroundState(
        [
          {
            tabId: 'tab-1',
            visible: true,
            focused: true,
            mainArea: 'conversation',
            activeSessionId: undefined,
            lastActiveAt: now,
            updatedAt: now,
          },
        ],
        'session-b',
        now,
      ),
    ).toBe('in-settings-or-other-area')

    expect(
      aggregateDeviceForegroundState(
        [
          {
            tabId: 'tab-1',
            visible: true,
            focused: false,
            mainArea: 'conversation',
            activeSessionId: 'session-b',
            lastActiveAt: now,
            updatedAt: now,
          },
          {
            tabId: 'tab-2',
            visible: false,
            focused: true,
            mainArea: 'conversation',
            activeSessionId: 'session-b',
            lastActiveAt: now,
            updatedAt: now,
          },
        ],
        'session-b',
        now,
      ),
    ).toBe('away')
  })
})

describe('TabCoordinator multi-tab presence, deduplication, isolation, and signaling', () => {
  it('deduplicates 3 concurrent tabs receiving the same eventId with shared Web Locks so exactly 1 delivers and 2 get duplicate', async () => {
    let clock = 10_000
    const hub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const storage = createMemoryStorage()

    const tabs = ['tab-a', 'tab-b', 'tab-c'].map(
      (tabId) =>
        new TabCoordinator({
          origin: 'https://dsh.example',
          scopeKey: 'scope-user-1',
          tabId,
          storage,
          locks,
          createChannel: (name) => hub.createChannel(name),
          lifecycleTarget: null,
          now: () => clock,
        }),
    )

    const deliverSpy = vi.fn(async () => {
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 10))
      return 'delivered' as const
    })

    const eventId = makeTurnEvent('session-b', 1).eventId
    const results = await Promise.all(
      tabs.map((tab) =>
        tab.runExclusiveEventDelivery({
          eventId,
          isStillAllowed: () => true,
          deliver: deliverSpy,
        }),
      ),
    )

    expect(deliverSpy).toHaveBeenCalledTimes(1)
    expect(results.filter((r) => r.status === 'delivered')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'duplicate')).toHaveLength(2)
    expect(results.every((r) => r.degradedMutex === false)).toBe(true)

    for (const tab of tabs) tab.dispose()
  })

  it('propagates live presence across 3 tabs so all 3 suppress when Tab 2 is viewing Session B', async () => {
    let clock = 20_000
    const hub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const storage = createMemoryStorage()

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-1',
      tabId: 'tab-1',
      initialPresence: {
        visible: true,
        focused: false,
        mainArea: 'conversation',
        activeSessionId: 'session-a',
        lastActiveAt: 18_000,
      },
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => clock,
    })

    const tab2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-1',
      tabId: 'tab-2',
      initialPresence: {
        visible: true,
        focused: true,
        mainArea: 'conversation',
        activeSessionId: 'session-b',
        lastActiveAt: 20_000,
      },
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => clock,
    })

    const tab3 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-1',
      tabId: 'tab-3',
      initialPresence: {
        visible: false,
        focused: false,
        mainArea: 'conversation',
        activeSessionId: 'session-c',
        lastActiveAt: 19_000,
      },
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => clock,
    })

    const liveFromTab1 = tab1.getLiveTabs()
    expect(liveFromTab1.map((t) => t.tabId)).toEqual(['tab-2', 'tab-3', 'tab-1'])

    for (const tab of [tab1, tab2, tab3]) {
      expect(tab.getAggregatedForegroundState('session-b')).toBe('viewing-target-session')
    }

    // Re-checking isStillAllowed inside the exclusive lock suppresses all 3 tabs.
    const deliverSpy = vi.fn(async () => 'delivered' as const)
    const eventB = makeTurnEvent('session-b', 1)
    const results = await Promise.all(
      [tab1, tab2, tab3].map((tab) =>
        tab.runExclusiveEventDelivery({
          eventId: eventB.eventId,
          isStillAllowed: () =>
            evaluateNotificationPolicy({
              event: eventB,
              deviceEnabled: true,
              permission: 'granted',
              scopeReady: true,
              hasSessionAccess: true,
              eventActive: true,
              foregroundState: tab.getAggregatedForegroundState('session-b'),
              sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
            }).deliver,
          deliver: deliverSpy,
        }),
      ),
    )

    expect(deliverSpy).not.toHaveBeenCalled()
    expect(results.every((r) => r.status === 'skipped')).toBe(true)

    tab1.dispose()
    tab2.dispose()
    tab3.dispose()
  })

  it('refreshes peer presence via ping/pong after a quiet interval and handles winning tab close for next round', async () => {
    let clock = 50_000
    const hub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const storage = createMemoryStorage()
    const lifecycle1 = new MockLifecycleTarget()

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-1',
      tabId: 'tab-1',
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: lifecycle1,
      now: () => clock,
      staleMs: 15_000,
    })

    const tab2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-1',
      tabId: 'tab-2',
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => clock,
      staleMs: 15_000,
    })

    // Advance time beyond staleMs without explicit presence updates; refreshPeerPresence wakes peer via ping/pong.
    clock += 20_000
    expect(tab1.getLiveTabs().map((t) => t.tabId)).toEqual(['tab-1'])
    const refreshed = await tab1.refreshPeerPresence(10)
    expect(refreshed.map((t) => t.tabId).sort()).toEqual(['tab-1', 'tab-2'])

    // Round 1 delivered by tab1.
    const round1 = makeTurnEvent('session-b', 1)
    const deliver1 = vi.fn(async () => 'delivered' as const)
    const r1 = await tab1.runExclusiveEventDelivery({
      eventId: round1.eventId,
      isStillAllowed: () => true,
      deliver: deliver1,
    })
    expect(r1).toMatchObject({ status: 'delivered', degradedMutex: false })
    expect(deliver1).toHaveBeenCalledTimes(1)

    // Winning tab1 closes via pagehide lifecycle event.
    lifecycle1.dispatch('pagehide')
    expect(tab1.disposed).toBe(true)
    expect(lifecycle1.listenerCount('pagehide')).toBe(0)
    expect(lifecycle1.listenerCount('beforeunload')).toBe(0)
    expect(tab2.getLiveTabs().map((t) => t.tabId)).toEqual(['tab-2'])

    // Round 1 is still deduplicated on tab2, while Round 2 (turn + 1) delivers cleanly on tab2.
    const deliver2 = vi.fn(async () => 'delivered' as const)
    const r1Again = await tab2.runExclusiveEventDelivery({
      eventId: round1.eventId,
      isStillAllowed: () => true,
      deliver: deliver2,
    })
    expect(r1Again).toMatchObject({ status: 'duplicate', degradedMutex: false })
    expect(deliver2).not.toHaveBeenCalled()

    const round2 = makeTurnEvent('session-b', 2)
    expect(round2.eventId).not.toBe(round1.eventId)
    const r2 = await tab2.runExclusiveEventDelivery({
      eventId: round2.eventId,
      isStillAllowed: () => true,
      deliver: deliver2,
    })
    expect(r2).toMatchObject({ status: 'delivered', degradedMutex: false })
    expect(deliver2).toHaveBeenCalledTimes(1)

    tab2.dispose()
  })

  it('does not poison dedup ledger when deliver returns skipped or isStillAllowed turns false inside lock', async () => {
    const hub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const storage = createMemoryStorage()

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-1',
      tabId: 'tab-1',
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 10_000,
    })

    const eventId = makeTurnEvent('session-b', 1).eventId

    const skippedByPolicy = await tab1.runExclusiveEventDelivery({
      eventId,
      isStillAllowed: () => false,
      deliver: async () => 'delivered',
    })
    expect(skippedByPolicy.status).toBe('skipped')

    const skippedByDeliver = await tab1.runExclusiveEventDelivery({
      eventId,
      isStillAllowed: () => true,
      deliver: async () => 'skipped',
    })
    expect(skippedByDeliver.status).toBe('skipped')

    // Since neither attempt delivered, a subsequent valid attempt must succeed.
    const delivered = await tab1.runExclusiveEventDelivery({
      eventId,
      isStillAllowed: () => true,
      deliver: async () => 'delivered',
    })
    expect(delivered.status).toBe('delivered')

    tab1.dispose()
  })

  it('completely isolates channels, presence, locks, and dedup ledgers across different scopeKeys and origins', async () => {
    const hub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const storage = createMemoryStorage()

    const tabUser1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-user-1',
      tabId: 'tab-1',
      initialPresence: {
        visible: true,
        focused: true,
        mainArea: 'conversation',
        activeSessionId: 'session-b',
      },
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 10_000,
    })

    const tabUser2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-user-2',
      tabId: 'tab-2',
      initialPresence: {
        visible: false,
        focused: false,
        mainArea: 'conversation',
        activeSessionId: 'session-a',
      },
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 10_000,
    })

    const tabOtherOrigin = new TabCoordinator({
      origin: 'https://other.example',
      scopeKey: 'scope-user-1',
      tabId: 'tab-3',
      initialPresence: {
        visible: false,
        focused: false,
        mainArea: 'conversation',
        activeSessionId: 'session-a',
      },
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 10_000,
    })

    expect(new Set([tabUser1.channelName, tabUser2.channelName, tabOtherOrigin.channelName]).size).toBe(3)
    expect(
      new Set([tabUser1.dedupStorageKey, tabUser2.dedupStorageKey, tabOtherOrigin.dedupStorageKey]).size,
    ).toBe(3)

    // Presence does not bleed across identities or origins.
    expect(tabUser2.getLiveTabs().map((t) => t.tabId)).toEqual(['tab-2'])
    expect(tabUser2.getAggregatedForegroundState('session-b')).toBe('away')
    expect(tabOtherOrigin.getLiveTabs().map((t) => t.tabId)).toEqual(['tab-3'])
    expect(tabOtherOrigin.getAggregatedForegroundState('session-b')).toBe('away')

    // Same eventId delivers independently in each isolated scope.
    const eventId = makeTurnEvent('session-b', 1).eventId
    const results = await Promise.all([
      tabUser1.runExclusiveEventDelivery({
        eventId,
        isStillAllowed: () => true,
        deliver: async () => 'delivered',
      }),
      tabUser2.runExclusiveEventDelivery({
        eventId,
        isStillAllowed: () => true,
        deliver: async () => 'delivered',
      }),
      tabOtherOrigin.runExclusiveEventDelivery({
        eventId,
        isStillAllowed: () => true,
        deliver: async () => 'delivered',
      }),
    ])

    expect(results.map((r) => r.status)).toEqual(['delivered', 'delivered', 'delivered'])
    expect(new Set(locks.requestedLockNames).size).toBe(3)

    tabUser1.dispose()
    tabUser2.dispose()
    tabOtherOrigin.dispose()
  })

  it('enforces dedup ledger bounded size, TTL expiration, and zero sensitive data in storage or channel messages', async () => {
    let clock = 1_000_000
    const hub = new MockBroadcastHub()
    const locks = new MockAsyncLockManager()
    const storage = createMemoryStorage()

    const SECRET_TITLE = 'CANARY_TITLE_DO_NOT_LEAK_9182'
    const SECRET_PREVIEW = 'CANARY_PREVIEW_BODY_DO_NOT_LEAK_4411'
    const SECRET_PATH = 'C:\\Users\\secret\\private-repo'
    const SECRET_TOKEN = 'Bearer_CANARY_TOKEN_7788'

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-privacy',
      tabId: 'tab-1',
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => clock,
      dedupTtlMs: 60_000,
      dedupMaxEntries: 3,
    })

    // Deliver 4 events at consecutive timestamps; maxEntries=3 should evict oldest (ev-1).
    for (let i = 1; i <= 4; i += 1) {
      clock += 100
      const res = await tab1.runExclusiveEventDelivery({
        eventId: `v1:ev-${i}`,
        isStillAllowed: () => true,
        deliver: async () => 'delivered',
      })
      expect(res.status).toBe('delivered')
    }

    const storedRaw = storage.getItem(tab1.dedupStorageKey)
    expect(storedRaw).not.toBeNull()
    const parsedLedger = JSON.parse(storedRaw!) as { version: number; entries: Record<string, number> }
    expect(parsedLedger.version).toBe(1)
    expect(Object.keys(parsedLedger.entries).sort()).toEqual(['v1:ev-2', 'v1:ev-3', 'v1:ev-4'])
    // Only timestamps are stored as values; no sessionId, title, preview, or extra fields.
    for (const [key, value] of Object.entries(parsedLedger.entries)) {
      expect(key).toMatch(/^v1:ev-\d+$/)
      expect(typeof value).toBe('number')
    }

    // Advance past TTL so all previous entries expire and are pruned on read/write.
    clock += 65_000
    const redeliverAfterTtl = await tab1.runExclusiveEventDelivery({
      eventId: 'v1:ev-4',
      isStillAllowed: () => true,
      deliver: async () => 'delivered',
    })
    expect(redeliverAfterTtl.status).toBe('delivered')
    const afterTtlParsed = JSON.parse(storage.getItem(tab1.dedupStorageKey)!) as {
      entries: Record<string, number>
    }
    expect(Object.keys(afterTtlParsed.entries)).toEqual(['v1:ev-4'])

    // Attempt to pass extra sensitive properties via type-casted objects into updateLocalPresence and sendActionSignal.
    tab1.updateLocalPresence({
      visible: true,
      focused: true,
      mainArea: 'conversation',
      activeSessionId: 'session-safe-id',
      ...({ title: SECRET_TITLE, preview: SECRET_PREVIEW, path: SECRET_PATH, token: SECRET_TOKEN } as Record<
        string,
        unknown
      >),
    })
    tab1.sendActionSignal({
      type: 'click-claim',
      actionId: 'act-1',
      sessionId: 'session-safe-id',
      eventId: 'v1:ev-4',
      ...({ title: SECRET_TITLE, preview: SECRET_PREVIEW, path: SECRET_PATH, token: SECRET_TOKEN } as Record<
        string,
        unknown
      >),
    })

    const allStorageSerialized = JSON.stringify(Array.from(storage.store.entries()))
    const allChannelSerialized = JSON.stringify(hub.sentMessages)
    for (const secret of [SECRET_TITLE, SECRET_PREVIEW, SECRET_PATH, SECRET_TOKEN]) {
      expect(allStorageSerialized).not.toContain(secret)
      expect(allChannelSerialized).not.toContain(secret)
    }
    expect(allStorageSerialized).not.toContain('session-safe-id')

    tab1.dispose()
  })

  it('supports lightweight scoped action signaling (click-claim, focus-tab, open-session-in-tab, action-ack)', () => {
    const hub = new MockBroadcastHub()
    const storage = createMemoryStorage()

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-act',
      tabId: 'tab-1',
      storage,
      locks: null,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 10_000,
    })

    const tab2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-act',
      tabId: 'tab-2',
      storage,
      locks: null,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 10_000,
    })

    const receivedOnTab1: TabActionSignal[] = []
    const receivedOnTab2: TabActionSignal[] = []
    tab1.onActionSignal((s) => receivedOnTab1.push(s))
    const unsub2 = tab2.onActionSignal((s) => receivedOnTab2.push(s))

    expect(
      tab1.sendActionSignal({
        type: 'click-claim',
        actionId: 'click-1',
        sessionId: 'session-b',
        eventId: 'v1:ev-1',
        targetTabId: 'tab-2',
      }),
    ).toBe(true)
    expect(
      tab1.sendActionSignal({
        type: 'focus-tab',
        actionId: 'click-1',
        targetTabId: 'tab-2',
        sessionId: 'session-b',
      }),
    ).toBe(true)
    expect(
      tab1.sendActionSignal({
        type: 'open-session-in-tab',
        actionId: 'click-2',
        targetTabId: 'tab-2',
        sessionId: 'session-b',
      }),
    ).toBe(true)
    expect(
      tab2.sendActionSignal({
        type: 'action-ack',
        actionId: 'click-1',
        targetTabId: 'tab-1',
        accepted: true,
        reason: 'focused',
      }),
    ).toBe(true)

    expect(receivedOnTab2.map((s) => s.type)).toEqual(['click-claim', 'focus-tab', 'open-session-in-tab'])
    expect(receivedOnTab2[0]).toMatchObject({
      type: 'click-claim',
      actionId: 'click-1',
      sessionId: 'session-b',
      eventId: 'v1:ev-1',
      fromTabId: 'tab-1',
      targetTabId: 'tab-2',
    })
    expect(receivedOnTab1).toHaveLength(1)
    expect(receivedOnTab1[0]).toMatchObject({
      type: 'action-ack',
      actionId: 'click-1',
      fromTabId: 'tab-2',
      targetTabId: 'tab-1',
      accepted: true,
      reason: 'focused',
    })

    unsub2()
    tab1.sendActionSignal({
      type: 'focus-tab',
      actionId: 'click-3',
      targetTabId: 'tab-2',
    })
    expect(receivedOnTab2).toHaveLength(3)

    tab1.dispose()
    tab2.dispose()
  })

  it('reports mutexSupported=false when Web Locks is unavailable and still prevents 3 simultaneous popups via deterministic leader fallback', async () => {
    const hub = new MockBroadcastHub()
    const storage = createMemoryStorage()

    const tab3 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-degraded',
      tabId: 'tab-3',
      storage,
      locks: null,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 30_000,
    })

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-degraded',
      tabId: 'tab-1',
      storage,
      locks: null,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 30_000,
    })

    const tab2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-degraded',
      tabId: 'tab-2',
      storage,
      locks: null,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 30_000,
    })

    for (const tab of [tab1, tab2, tab3]) {
      expect(tab.mutexSupported).toBe(false)
      expect(tab.capability.mutex).toBe('unavailable')
    }

    const deliverOrder: string[] = []
    const event1 = makeTurnEvent('session-b', 1)

    const results = await Promise.all(
      [tab3, tab1, tab2].map((tab) =>
        tab.runExclusiveEventDelivery({
          eventId: event1.eventId,
          isStillAllowed: () => true,
          deliver: async () => {
            await new Promise((resolve) => setTimeout(resolve, 10))
            deliverOrder.push(tab.tabId)
            return 'delivered'
          },
        }),
      ),
    )

    // Only lowest-tabId leader ('tab-1') delivers; no triple popup!
    expect(deliverOrder).toEqual(['tab-1'])
    expect(results.filter((r) => r.status === 'delivered')).toHaveLength(1)
    expect(results.filter((r) => r.status === 'duplicate')).toHaveLength(2)
    expect(results.every((r) => r.degradedMutex === true)).toBe(true)

    // When leader tab-1 closes, tab-2 becomes the new lowest-tabId leader for round 2.
    tab1.dispose()
    const deliverRound2: string[] = []
    const event2 = makeTurnEvent('session-b', 2)

    const results2 = await Promise.all(
      [tab3, tab2].map((tab) =>
        tab.runExclusiveEventDelivery({
          eventId: event2.eventId,
          isStillAllowed: () => true,
          deliver: async () => {
            deliverRound2.push(tab.tabId)
            return 'delivered'
          },
        }),
      ),
    )

    expect(deliverRound2).toEqual(['tab-2'])
    expect(results2.filter((r) => r.status === 'delivered')).toHaveLength(1)
    expect(results2.every((r) => r.degradedMutex === true)).toBe(true)

    tab2.dispose()
    tab3.dispose()
  })

  it('recovers cleanly from corrupted dedup storage, throwing deliver, and rejected Web Locks', async () => {
    const hub = new MockBroadcastHub()
    const storage = createMemoryStorage()
    const locks = new MockAsyncLockManager()

    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-resilience',
      tabId: 'tab-1',
      storage,
      locks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: null,
      now: () => 40_000,
    })

    // Corrupted JSON in dedup storage must not crash delivery.
    storage.setItem(tab1.dedupStorageKey, '{corrupted-json')
    const event1 = makeTurnEvent('session-b', 1).eventId

    // Throwing deliver must propagate and NOT poison the dedup ledger.
    await expect(
      tab1.runExclusiveEventDelivery({
        eventId: event1,
        isStillAllowed: () => true,
        deliver: async () => {
          throw new Error('transient notification error')
        },
      }),
    ).rejects.toThrow('transient notification error')

    // Retry after failed deliver succeeds cleanly.
    const retryResult = await tab1.runExclusiveEventDelivery({
      eventId: event1,
      isStillAllowed: () => true,
      deliver: async () => 'delivered',
    })
    expect(retryResult).toMatchObject({ status: 'delivered', degradedMutex: false })
    tab1.dispose()

    // If Web Locks rejects before acquiring lock (e.g. SecurityError), degrades cleanly to leader-only fallback.
    const rejectingLocks: LockManagerLike = {
      request: async () => {
        throw new Error('SecurityError: locks unavailable')
      },
    }
    const lifecycle = new MockLifecycleTarget()
    const tab2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-lock-reject',
      tabId: 'tab-2',
      storage,
      locks: rejectingLocks,
      createChannel: (name) => hub.createChannel(name),
      lifecycleTarget: lifecycle,
      now: () => 40_000,
    })

    const event2 = makeTurnEvent('session-b', 2).eventId
    const degradedRes = await tab2.runExclusiveEventDelivery({
      eventId: event2,
      isStillAllowed: () => true,
      deliver: async () => 'delivered',
    })
    expect(degradedRes).toMatchObject({ status: 'delivered', degradedMutex: true })

    lifecycle.dispatch('beforeunload')
    expect(tab2.disposed).toBe(true)
    expect(lifecycle.listenerCount('beforeunload')).toBe(0)
  })

  it('prevents concurrent duplicate delivery in degraded mode even when BroadcastChannel peers are missed', async () => {
    const storage = createMemoryStorage()
    const now = 50_000
    const tab1 = new TabCoordinator({
      origin: 'http://192.168.1.20:3080',
      scopeKey: 'scope-lan-http',
      tabId: 'tab-a',
      storage,
      locks: null,
      channel: null,
      lifecycleTarget: null,
      now: () => now,
    })
    const tab2 = new TabCoordinator({
      origin: 'http://192.168.1.20:3080',
      scopeKey: 'scope-lan-http',
      tabId: 'tab-b',
      storage,
      locks: null,
      channel: null,
      lifecycleTarget: null,
      now: () => now,
    })

    const eventId = makeTurnEvent('session-lan', 1).eventId
    const deliverCount = vi.fn(async () => {
      await Promise.resolve()
      return 'delivered' as const
    })

    const [res1, res2] = await Promise.all([
      tab1.runExclusiveEventDelivery({
        eventId,
        isStillAllowed: () => true,
        deliver: deliverCount,
      }),
      tab2.runExclusiveEventDelivery({
        eventId,
        isStillAllowed: () => true,
        deliver: deliverCount,
      }),
    ])

    expect(deliverCount).toHaveBeenCalledTimes(1)
    expect([res1.status, res2.status].sort()).toEqual(['delivered', 'duplicate'])

    tab1.dispose()
    tab2.dispose()
  })

  it('shares per-session last-notified timestamps across tabs via scoped localStorage', () => {
    const storage = createMemoryStorage()
    let clock = 100_000
    const tab1 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-cooldown',
      tabId: 'tab-1',
      storage,
      locks: null,
      channel: null,
      lifecycleTarget: null,
      now: () => clock,
    })
    const tab2 = new TabCoordinator({
      origin: 'https://dsh.example',
      scopeKey: 'scope-cooldown',
      tabId: 'tab-2',
      storage,
      locks: null,
      channel: null,
      lifecycleTarget: null,
      now: () => clock,
    })

    expect(tab2.getLastSessionNotifiedAt('sess-cool')).toBeUndefined()
    tab1.recordSessionNotifiedAt('sess-cool', clock)
    expect(tab2.getLastSessionNotifiedAt('sess-cool')).toBe(100_000)

    clock += 10_000
    tab2.recordSessionNotifiedAt('sess-cool', clock)
    expect(tab1.getLastSessionNotifiedAt('sess-cool')).toBe(110_000)

    tab1.dispose()
    tab2.dispose()
  })
})
