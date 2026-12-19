import { describe, expect, it } from 'vitest'
import type { StorageLike } from '../src/client/device-preference.ts'
import {
  MAX_NOTIFICATION_HISTORY,
  appendNotificationHistory,
  buildNotificationHistoryStorageKey,
  clearNotificationHistory,
  readNotificationHistory,
  type NotificationHistoryEntry,
  type NotificationHistoryOutcome,
} from '../src/client/notification-history.ts'

function createMemoryStorage(): StorageLike & { readonly store: Map<string, string> } {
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

describe('bounded local notification history', () => {
  it('builds deterministic, origin+scopeKey isolated storage keys without exposing raw inputs', () => {
    const keyA1 = buildNotificationHistoryStorageKey('https://a.example', 'scope-user-1')
    const keyA1Repeat = buildNotificationHistoryStorageKey('https://a.example', 'scope-user-1')
    const keyA2 = buildNotificationHistoryStorageKey('https://a.example', 'scope-user-2')
    const keyB1 = buildNotificationHistoryStorageKey('https://b.example', 'scope-user-1')
    const keyBoundary1 = buildNotificationHistoryStorageKey('https://a.example', 'bc')
    const keyBoundary2 = buildNotificationHistoryStorageKey('https://a.exampleb', 'c')

    expect(keyA1).toBe(keyA1Repeat)
    expect(keyA1).toMatch(/^dsh-notification\.history\.v1\.[0-9a-f]{32}$/)
    expect(keyA1).not.toBe(keyA2)
    expect(keyA1).not.toBe(keyB1)
    expect(keyBoundary1).not.toBe(keyBoundary2)
    expect(keyA1).not.toContain('a.example')
    expect(keyA1).not.toContain('scope-user-1')
  })

  it('isolates history entries strictly by (origin, scopeKey)', () => {
    const storage = createMemoryStorage()

    appendNotificationHistory(
      'https://a.example',
      'scope-user-1',
      {
        id: 'evt-a1',
        time: 1000,
        kind: 'completed',
        sessionId: 'sess-1',
        sessionTitle: 'Alpha session',
        workspaceName: 'repo-alpha',
        outcome: 'system-requested',
      },
      storage,
    )

    appendNotificationHistory(
      'https://a.example',
      'scope-user-2',
      {
        id: 'evt-a2',
        time: 2000,
        kind: 'approval',
        sessionId: 'sess-2',
        outcome: 'clicked',
      },
      storage,
    )

    appendNotificationHistory(
      'https://b.example',
      'scope-user-1',
      {
        id: 'evt-b1',
        time: 3000,
        kind: 'test',
        outcome: 'suppressed',
      },
      storage,
    )

    expect(readNotificationHistory('https://a.example', 'scope-user-1', storage)).toEqual([
      {
        id: 'evt-a1',
        time: 1000,
        kind: 'completed',
        sessionId: 'sess-1',
        sessionTitle: 'Alpha session',
        workspaceName: 'repo-alpha',
        outcome: 'system-requested',
      },
    ])
    expect(readNotificationHistory('https://a.example', 'scope-user-2', storage)).toEqual([
      {
        id: 'evt-a2',
        time: 2000,
        kind: 'approval',
        sessionId: 'sess-2',
        outcome: 'clicked',
      },
    ])
    expect(readNotificationHistory('https://b.example', 'scope-user-1', storage)).toEqual([
      {
        id: 'evt-b1',
        time: 3000,
        kind: 'test',
        outcome: 'suppressed',
      },
    ])
    expect(readNotificationHistory('https://c.example', 'scope-user-3', storage)).toEqual([])
  })

  it('caps history at MAX_NOTIFICATION_HISTORY (50) entries in newest-first order', () => {
    expect(MAX_NOTIFICATION_HISTORY).toBe(50)
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-cap'

    let latest: NotificationHistoryEntry[] = []
    for (let i = 1; i <= 65; i += 1) {
      latest = appendNotificationHistory(
        origin,
        scopeKey,
        {
          id: `evt-${i}`,
          time: 10_000 + i,
          kind: 'completed',
          sessionId: `sess-${i}`,
          outcome: 'system-requested',
        },
        storage,
      )
    }

    expect(latest).toHaveLength(MAX_NOTIFICATION_HISTORY)
    expect(latest[0]!.id).toBe('evt-65')
    expect(latest[latest.length - 1]!.id).toBe('evt-16')

    const persisted = readNotificationHistory(origin, scopeKey, storage)
    expect(persisted).toHaveLength(MAX_NOTIFICATION_HISTORY)
    expect(persisted.map((item) => item.id)).toEqual(latest.map((item) => item.id))
  })

  it('deduplicates by id when appending and generates unique ids when omitted', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-dedup'

    appendNotificationHistory(
      origin,
      scopeKey,
      { id: 'evt-1', time: 1000, kind: 'completed', sessionId: 's1', outcome: 'system-requested' },
      storage,
    )
    appendNotificationHistory(
      origin,
      scopeKey,
      { id: 'evt-2', time: 2000, kind: 'question', sessionId: 's2', outcome: 'system-requested' },
      storage,
    )

    // Updating evt-1 should deduplicate and move it to the front
    const updated = appendNotificationHistory(
      origin,
      scopeKey,
      { id: 'evt-1', time: 3000, kind: 'completed', sessionId: 's1', outcome: 'clicked' },
      storage,
    )
    expect(updated.map((e) => `${e.id}:${e.outcome}`)).toEqual(['evt-1:clicked', 'evt-2:system-requested'])

    // Omitting id generates distinct ids automatically
    const withAuto1 = appendNotificationHistory(
      origin,
      scopeKey,
      { time: 4000, kind: 'test', outcome: 'system-requested' },
      storage,
    )
    const withAuto2 = appendNotificationHistory(
      origin,
      scopeKey,
      { time: 4001, kind: 'test', outcome: 'failed' },
      storage,
    )
    expect(withAuto1).toHaveLength(3)
    expect(withAuto2).toHaveLength(4)
    expect(withAuto2[0]!.id).toBeTruthy()
    expect(withAuto2[0]!.id).not.toBe(withAuto2[1]!.id)
  })

  it('strictly excludes preview, body, raw error, and credentials even when passed via cast or injected in storage', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-privacy'

    const leakyInput = {
      id: 'evt-leaky',
      time: 5000,
      kind: 'completed' as const,
      sessionId: 'sess-safe',
      sessionTitle: 'Safe title',
      workspaceName: 'safe-ws',
      outcome: 'system-requested' as const,
      preview: 'SUPER_SECRET_ANSWER_PREVIEW',
      body: 'SUPER_SECRET_BODY_TEXT',
      error: 'Error: secret stack trace',
      token: 'sk-secret-credential',
    }

    const afterAppend = appendNotificationHistory(
      origin,
      scopeKey,
      leakyInput as unknown as Parameters<typeof appendNotificationHistory>[2],
      storage,
    )

    expect(afterAppend).toHaveLength(1)
    expect(afterAppend[0]).toEqual({
      id: 'evt-leaky',
      time: 5000,
      kind: 'completed',
      sessionId: 'sess-safe',
      sessionTitle: 'Safe title',
      workspaceName: 'safe-ws',
      outcome: 'system-requested',
    })
    expect('preview' in afterAppend[0]!).toBe(false)
    expect('body' in afterAppend[0]!).toBe(false)
    expect('error' in afterAppend[0]!).toBe(false)
    expect('token' in afterAppend[0]!).toBe(false)

    const rawStored = storage.store.get(buildNotificationHistoryStorageKey(origin, scopeKey)) ?? ''
    expect(rawStored).not.toContain('SUPER_SECRET_ANSWER_PREVIEW')
    expect(rawStored).not.toContain('SUPER_SECRET_BODY_TEXT')
    expect(rawStored).not.toContain('secret stack trace')
    expect(rawStored).not.toContain('sk-secret-credential')

    // Inject raw storage payload containing extra forbidden fields AND invalid entries
    const key = buildNotificationHistoryStorageKey(origin, scopeKey)
    storage.setItem(
      key,
      JSON.stringify([
        {
          id: 'evt-injected-valid',
          time: 9000,
          kind: 'plan-review',
          sessionId: 'sess-9',
          sessionTitle: 'Plan session',
          workspaceName: 'repo-x',
          outcome: 'expired',
          preview: 'INJECTED_PREVIEW',
          body: 'INJECTED_BODY',
          credentials: 'INJECTED_CRED',
        },
        {
          id: 'evt-invalid-kind',
          time: 8000,
          kind: 'unknown-kind',
          outcome: 'system-requested',
        },
        {
          id: 'evt-invalid-outcome',
          time: 7000,
          kind: 'completed',
          outcome: 'duplicate',
        },
        {
          id: '',
          time: 6000,
          kind: 'completed',
          outcome: 'system-requested',
        },
        'not-an-object',
        null,
      ]),
    )

    const cleaned = readNotificationHistory(origin, scopeKey, storage)
    expect(cleaned).toEqual([
      {
        id: 'evt-injected-valid',
        time: 9000,
        kind: 'plan-review',
        sessionId: 'sess-9',
        sessionTitle: 'Plan session',
        workspaceName: 'repo-x',
        outcome: 'expired',
      },
    ])
    expect('preview' in cleaned[0]!).toBe(false)
    expect('body' in cleaned[0]!).toBe(false)
    expect('credentials' in cleaned[0]!).toBe(false)
  })

  it('strips sessionTitle and workspaceName before persisting when hideContent is true', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-hide'

    const list = appendNotificationHistory(
      origin,
      scopeKey,
      {
        id: 'evt-private',
        time: 12345,
        kind: 'failed',
        sessionId: 'sess-private',
        sessionTitle: 'Confidential Roadmap',
        workspaceName: 'secret-monorepo',
        outcome: 'system-requested',
        hideContent: true,
      },
      storage,
    )

    expect(list).toEqual([
      {
        id: 'evt-private',
        time: 12345,
        kind: 'failed',
        sessionId: 'sess-private',
        outcome: 'system-requested',
      },
    ])
    expect('sessionTitle' in list[0]!).toBe(false)
    expect('workspaceName' in list[0]!).toBe(false)
    expect('hideContent' in list[0]!).toBe(false)

    const rawStored = storage.store.get(buildNotificationHistoryStorageKey(origin, scopeKey)) ?? ''
    expect(rawStored).not.toContain('Confidential Roadmap')
    expect(rawStored).not.toContain('secret-monorepo')
    expect(rawStored).not.toContain('hideContent')

    expect(readNotificationHistory(origin, scopeKey, storage)).toEqual(list)
  })

  it('accepts all valid outcomes and returns [] safely on corrupted, missing, or throwing storage', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-corrupt'
    const key = buildNotificationHistoryStorageKey(origin, scopeKey)

    const outcomes: readonly NotificationHistoryOutcome[] = [
      'system-requested',
      'clicked',
      'suppressed',
      'expired',
      'failed',
    ]
    outcomes.forEach((outcome, index) => {
      appendNotificationHistory(
        origin,
        scopeKey,
        { id: `o-${index}`, time: 100 + index, kind: 'stopped', outcome },
        storage,
      )
    })
    expect(readNotificationHistory(origin, scopeKey, storage).map((e) => e.outcome)).toEqual([
      'failed',
      'expired',
      'suppressed',
      'clicked',
      'system-requested',
    ])

    // Corrupted JSON
    storage.setItem(key, '{bad-json')
    expect(readNotificationHistory(origin, scopeKey, storage)).toEqual([])

    // Unsupported object shape
    storage.setItem(key, JSON.stringify({ version: 99, entries: [] }))
    expect(readNotificationHistory(origin, scopeKey, storage)).toEqual([])

    // Null storage
    expect(readNotificationHistory(origin, scopeKey, null)).toEqual([])

    // Throwing storage (quota / security error) never throws
    const hostileStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    }
    expect(readNotificationHistory(origin, scopeKey, hostileStorage)).toEqual([])
    const fallbackResult = appendNotificationHistory(
      origin,
      scopeKey,
      { id: 'evt-quota', time: 999, kind: 'completed', outcome: 'system-requested' },
      hostileStorage,
    )
    expect(fallbackResult).toEqual([
      { id: 'evt-quota', time: 999, kind: 'completed', outcome: 'system-requested' },
    ])
    expect(() => clearNotificationHistory(origin, scopeKey, hostileStorage)).not.toThrow()
  })

  it('clears only the targeted scope key cleanly', () => {
    const storage = createMemoryStorage()

    appendNotificationHistory(
      'https://a.example',
      'scope-1',
      { id: 'evt-1', time: 1000, kind: 'completed', outcome: 'system-requested' },
      storage,
    )
    appendNotificationHistory(
      'https://a.example',
      'scope-2',
      { id: 'evt-2', time: 2000, kind: 'completed', outcome: 'system-requested' },
      storage,
    )

    clearNotificationHistory('https://a.example', 'scope-1', storage)

    expect(storage.store.has(buildNotificationHistoryStorageKey('https://a.example', 'scope-1'))).toBe(false)
    expect(readNotificationHistory('https://a.example', 'scope-1', storage)).toEqual([])
    expect(readNotificationHistory('https://a.example', 'scope-2', storage)).toHaveLength(1)

    // Clearing null storage is a safe no-op
    expect(() => clearNotificationHistory('https://a.example', 'scope-1', null)).not.toThrow()
  })
})
