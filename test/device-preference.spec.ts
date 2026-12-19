import { describe, expect, it, vi } from 'vitest'
import {
  canSendDeviceNotification,
  getNotificationPermissionState,
  migrateDevicePreference,
  preferenceStorageKey,
  readDevicePreference,
  readDevicePreferenceRecord,
  requestDeviceNotificationEnable,
  subscribeDevicePreferenceStorage,
  writeDevicePreference,
  writeDevicePreferenceRecord,
  type StorageEventLike,
  type StorageEventTargetLike,
  type StorageLike,
} from '../src/client/device-preference.ts'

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

describe('device preference and browser permission', () => {
  it('default_enabled_new_device: new device defaults to enabled=true, explicit=false without triggering requestPermission or sending before granted', () => {
    const storage = createMemoryStorage()
    const requestPermission = vi.fn()
    const env = {
      Notification: {
        permission: 'default' as const,
        requestPermission,
      },
    }

    const pref = readDevicePreference(storage, 'https://dsh.example', 'scope-a')
    const record = readDevicePreferenceRecord(storage, 'https://dsh.example', 'scope-a')
    const perm = getNotificationPermissionState(env)

    expect(pref).toEqual({ enabled: true, explicit: false, valid: true })
    expect(record).toEqual({
      enabled: true,
      explicit: false,
      overrides: {},
      valid: true,
      corrupted: false,
    })
    expect(perm).toBe('default')
    expect(canSendDeviceNotification(pref.enabled, perm)).toBe(false)
    expect(canSendDeviceNotification(pref.enabled, 'granted')).toBe(true)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('permission_denied: turning on when blocked returns denied without looping permission requests or overwriting explicit false', async () => {
    const storage = createMemoryStorage()
    writeDevicePreference(storage, 'https://dsh.example', 'scope-a', false)
    const requestPermission = vi.fn().mockResolvedValue('denied')
    const env = {
      Notification: {
        permission: 'denied' as const,
        requestPermission,
      },
    }

    const result = await requestDeviceNotificationEnable({
      storage,
      origin: 'https://dsh.example',
      scopeKey: 'scope-a',
      env,
    })

    expect(result).toEqual({ ok: false, reason: 'permission-denied', permission: 'denied' })
    expect(requestPermission).not.toHaveBeenCalled()
    expect(readDevicePreference(storage, 'https://dsh.example', 'scope-a')).toEqual({
      enabled: false,
      explicit: true,
      valid: true,
    })
    expect(canSendDeviceNotification(true, 'denied')).toBe(false)
  })

  it('device_isolation: isolates explicit false and overrides by origin and authenticated scopeKey across sign-in switches', () => {
    const storage = createMemoryStorage()

    expect(
      writeDevicePreferenceRecord(storage, 'https://a.example', 'scope-user-1', {
        version: 2,
        enabled: false,
        overrides: { hideContent: true, previewLength: 60 },
      }),
    ).toEqual({ ok: true })

    expect(readDevicePreference(storage, 'https://a.example', 'scope-user-1')).toEqual({
      enabled: false,
      explicit: true,
      valid: true,
    })
    expect(readDevicePreferenceRecord(storage, 'https://a.example', 'scope-user-1')).toEqual({
      enabled: false,
      explicit: true,
      overrides: { hideContent: true, previewLength: 60 },
      valid: true,
      corrupted: false,
      migrated: false,
      sourceVersion: 2,
    })

    // Different authenticated identity on same origin must NOT inherit previous user's explicit false or overrides
    expect(readDevicePreference(storage, 'https://a.example', 'scope-user-2')).toEqual({
      enabled: true,
      explicit: false,
      valid: true,
    })
    expect(readDevicePreferenceRecord(storage, 'https://a.example', 'scope-user-2')).toEqual({
      enabled: true,
      explicit: false,
      overrides: {},
      valid: true,
      corrupted: false,
    })
    // Different origin must NOT inherit explicit false or overrides
    expect(readDevicePreference(storage, 'https://b.example', 'scope-user-1')).toEqual({
      enabled: true,
      explicit: false,
      valid: true,
    })
    expect(readDevicePreferenceRecord(storage, 'https://b.example', 'scope-user-1')).toEqual({
      enabled: true,
      explicit: false,
      overrides: {},
      valid: true,
      corrupted: false,
    })
    // Stored keys and values must not expose raw secrets or unexpected fields
    for (const [k, v] of storage.store.entries()) {
      expect(k).toMatch(/^dsh-notification\.pref\.v1\./)
      expect(JSON.parse(v)).toEqual({
        version: 2,
        enabled: false,
        overrides: { hideContent: true, previewLength: 60 },
      })
    }
  })

  it('save_failed: keeps previous value and returns failure when browser storage throws', () => {
    const store = new Map<string, string>()
    const key = preferenceStorageKey('https://dsh.example', 'scope-a')
    store.set(key, JSON.stringify({ version: 1, enabled: false }))
    const throwingStorage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    }

    const write = writeDevicePreference(throwingStorage, 'https://dsh.example', 'scope-a', true)
    expect(write.ok).toBe(false)
    expect(readDevicePreference(throwingStorage, 'https://dsh.example', 'scope-a')).toEqual({
      enabled: false,
      explicit: true,
      valid: true,
    })
  })
})

describe('T05 / V03: device preference v2 migration, corruption safety, and cross-tab sync', () => {
  it('migrates v1 enabled=false idempotently without ever re-enabling the device or mutating storage on read', () => {
    const storage = createMemoryStorage()
    const key = preferenceStorageKey('https://dsh.example', 'scope-v1')
    const rawV1 = JSON.stringify({ version: 1, enabled: false })
    storage.setItem(key, rawV1)

    const firstRead = readDevicePreferenceRecord(storage, 'https://dsh.example', 'scope-v1')
    const secondRead = readDevicePreferenceRecord(storage, 'https://dsh.example', 'scope-v1')

    expect(firstRead).toEqual({
      enabled: false,
      explicit: true,
      overrides: {},
      valid: true,
      corrupted: false,
      migrated: true,
      sourceVersion: 1,
    })
    expect(secondRead).toEqual(firstRead)
    // Pure read does not rewrite storage unexpectedly
    expect(storage.getItem(key)).toBe(rawV1)

    // Repeated migrateDevicePreference calls on v1 -> v2 -> v2 are idempotent
    const m1 = migrateDevicePreference(rawV1)
    expect(m1.ok).toBe(true)
    if (m1.ok) {
      expect(m1.migrated).toBe(true)
      expect(m1.record).toEqual({ version: 2, enabled: false })

      const m2 = migrateDevicePreference(m1.record)
      expect(m2.ok).toBe(true)
      if (m2.ok) {
        expect(m2.migrated).toBe(false)
        expect(m2.record).toEqual({ version: 2, enabled: false })
      }
    }
  })

  it('returns conservative privacy defaults on corrupted JSON or unknown future version without overwriting storage', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const badJsonKey = preferenceStorageKey(origin, 'scope-corrupt')
    const futureKey = preferenceStorageKey(origin, 'scope-future')
    const invalidOverridesKey = preferenceStorageKey(origin, 'scope-bad-overrides')

    const rawCorrupt = '{not-valid-json'
    const rawFuture = JSON.stringify({
      version: 99,
      enabled: true,
      overrides: { hideContent: false, showPreview: true },
    })
    const rawBadOverrides = JSON.stringify({
      version: 2,
      enabled: true,
      overrides: { when: 'non-existent-mode' },
    })

    storage.setItem(badJsonKey, rawCorrupt)
    storage.setItem(futureKey, rawFuture)
    storage.setItem(invalidOverridesKey, rawBadOverrides)

    const expectedConservative = {
      enabled: false,
      explicit: false,
      overrides: {
        hideContent: true,
        showPreview: false,
        showWorkspaceName: false,
      },
      valid: false,
      corrupted: true,
    }

    expect(readDevicePreferenceRecord(storage, origin, 'scope-corrupt')).toEqual(expectedConservative)
    expect(readDevicePreferenceRecord(storage, origin, 'scope-future')).toEqual(expectedConservative)
    expect(readDevicePreferenceRecord(storage, origin, 'scope-bad-overrides')).toEqual(expectedConservative)

    // Original raw records MUST remain intact in storage (never erased or overwritten)
    expect(storage.getItem(badJsonKey)).toBe(rawCorrupt)
    expect(storage.getItem(futureKey)).toBe(rawFuture)
    expect(storage.getItem(invalidOverridesKey)).toBe(rawBadOverrides)
  })

  it('writes v2 records with overrides and preserves overrides when writeDevicePreference toggles main switch', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-v2'

    const saved = writeDevicePreferenceRecord(storage, origin, scopeKey, {
      version: 2,
      enabled: true,
      overrides: {
        when: 'not-using-dsh',
        showPreview: false,
        previewLength: 200,
        hideContent: false,
        clickBehavior: 'always-new-tab',
        events: { completed: 'always', approval: 'follow' },
      },
    })
    expect(saved).toEqual({ ok: true })

    // Backwards-compatible Phase 01 reader recognizes v2 records
    expect(readDevicePreference(storage, origin, scopeKey)).toEqual({
      enabled: true,
      explicit: true,
      valid: true,
    })

    // Toggling the main switch off via writeDevicePreference must preserve v2 overrides
    expect(writeDevicePreference(storage, origin, scopeKey, false)).toEqual({ ok: true })
    const afterDisable = readDevicePreferenceRecord(storage, origin, scopeKey)
    expect(afterDisable).toEqual({
      enabled: false,
      explicit: true,
      overrides: {
        when: 'not-using-dsh',
        showPreview: false,
        previewLength: 200,
        hideContent: false,
        clickBehavior: 'always-new-tab',
        events: { completed: 'always', approval: 'follow' },
      },
      valid: true,
      corrupted: false,
      migrated: false,
      sourceVersion: 2,
    })

    // Toggling back on preserves overrides too
    expect(writeDevicePreference(storage, origin, scopeKey, true)).toEqual({ ok: true })
    expect(readDevicePreferenceRecord(storage, origin, scopeKey).overrides).toEqual(afterDisable.overrides)

    // Clearing overrides ("恢复跟随") strips empty overrides/events cleanly on write
    expect(
      writeDevicePreferenceRecord(storage, origin, scopeKey, {
        version: 2,
        enabled: true,
        overrides: { events: {} },
      }),
    ).toEqual({ ok: true })
    expect(JSON.parse(storage.getItem(preferenceStorageKey(origin, scopeKey))!)).toEqual({
      version: 2,
      enabled: true,
    })

    // Re-enabling via requestDeviceNotificationEnable preserves existing v2 overrides
    expect(
      writeDevicePreferenceRecord(storage, origin, scopeKey, {
        version: 2,
        enabled: false,
        overrides: { hideContent: true, previewLength: 60 },
      }),
    ).toEqual({ ok: true })
    const enableRes = requestDeviceNotificationEnable({
      storage,
      origin,
      scopeKey,
      env: { Notification: { permission: 'granted' } },
    })
    return enableRes.then((res) => {
      expect(res).toEqual({ ok: true, permission: 'granted' })
      expect(readDevicePreferenceRecord(storage, origin, scopeKey)).toEqual({
        enabled: true,
        explicit: true,
        overrides: { hideContent: true, previewLength: 60 },
        valid: true,
        corrupted: false,
        migrated: false,
        sourceVersion: 2,
      })
    })
  })

  it('preserves previous v2 value in storage when writeDevicePreferenceRecord fails to persist', () => {
    const store = new Map<string, string>()
    let failWrites = false
    const flakyStorage: StorageLike = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        if (failWrites) throw new Error('QuotaExceededError')
        store.set(key, value)
      },
      removeItem: (key) => {
        store.delete(key)
      },
    }

    const origin = 'https://dsh.example'
    const scopeKey = 'scope-flaky'
    expect(
      writeDevicePreferenceRecord(flakyStorage, origin, scopeKey, {
        version: 2,
        enabled: true,
        overrides: { hideContent: true, previewLength: 90 },
      }),
    ).toEqual({ ok: true })

    failWrites = true
    const failed = writeDevicePreferenceRecord(flakyStorage, origin, scopeKey, {
      version: 2,
      enabled: true,
      overrides: { hideContent: false, previewLength: 300 },
    })
    expect(failed.ok).toBe(false)

    // Previous privacy setting must remain intact
    const current = readDevicePreferenceRecord(flakyStorage, origin, scopeKey)
    expect(current.enabled).toBe(true)
    expect(current.overrides).toEqual({ hideContent: true, previewLength: 90 })
  })

  it('syncs cross-tab storage events only for the exact origin + scopeKey and stops after unsubscribe', () => {
    const listeners = new Set<(event: StorageEventLike) => void>()
    const target: StorageEventTargetLike = {
      addEventListener: (_type, listener) => {
        listeners.add(listener)
      },
      removeEventListener: (_type, listener) => {
        listeners.delete(listener)
      },
    }
    const dispatch = (event: StorageEventLike) => {
      for (const listener of [...listeners]) {
        listener(event)
      }
    }

    const origin = 'https://dsh.example'
    const scopeKey = 'scope-sync'
    const expectedKey = preferenceStorageKey(origin, scopeKey)
    const onChange = vi.fn()

    const unsubscribe = subscribeDevicePreferenceStorage(origin, scopeKey, onChange, { target })

    // Unrelated key is ignored
    dispatch({
      key: preferenceStorageKey(origin, 'other-scope'),
      newValue: JSON.stringify({ version: 2, enabled: true }),
    })
    dispatch({ key: null, newValue: null })
    expect(onChange).not.toHaveBeenCalled()

    // Exact key with v2 payload notifies listener
    dispatch({
      key: expectedKey,
      newValue: JSON.stringify({
        version: 2,
        enabled: true,
        overrides: { when: 'always', hideContent: true },
      }),
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      explicit: true,
      overrides: { when: 'always', hideContent: true },
      valid: true,
      corrupted: false,
      migrated: false,
      sourceVersion: 2,
    })

    // Corrupted payload yields conservative defaults
    dispatch({ key: expectedKey, newValue: '{corrupt' })
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: false,
      explicit: false,
      overrides: { hideContent: true, showPreview: false, showWorkspaceName: false },
      valid: false,
      corrupted: true,
    })

    // Removal resets to unset new-device default (enabled=true, explicit=false, empty overrides)
    dispatch({ key: expectedKey, newValue: null })
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(onChange).toHaveBeenLastCalledWith({
      enabled: true,
      explicit: false,
      overrides: {},
      valid: true,
      corrupted: false,
    })

    unsubscribe()
    expect(listeners.size).toBe(0)
    dispatch({
      key: expectedKey,
      newValue: JSON.stringify({ version: 2, enabled: false }),
    })
    expect(onChange).toHaveBeenCalledTimes(3)
  })

  it('preserve_explicit_disabled: explicitly saving enabled=false persists explicit=true and stays false across reload and missing storage stays conservative', () => {
    const storage = createMemoryStorage()
    const origin = 'https://dsh.example'
    const scopeKey = 'scope-explicit-off'

    // Brand new device starts enabled=true, explicit=false
    expect(readDevicePreferenceRecord(storage, origin, scopeKey)).toEqual({
      enabled: true,
      explicit: false,
      overrides: {},
      valid: true,
      corrupted: false,
    })

    // User turns off notifications explicitly
    expect(writeDevicePreference(storage, origin, scopeKey, false)).toEqual({ ok: true })
    expect(readDevicePreference(storage, origin, scopeKey)).toEqual({
      enabled: false,
      explicit: true,
      valid: true,
    })
    expect(readDevicePreferenceRecord(storage, origin, scopeKey)).toEqual({
      enabled: false,
      explicit: true,
      overrides: {},
      valid: true,
      corrupted: false,
      migrated: true,
      sourceVersion: 1,
    })

    // Missing storage still fails conservatively to enabled=false + hideContent=true
    expect(readDevicePreference(null, origin, scopeKey)).toEqual({
      enabled: false,
      explicit: false,
      valid: false,
    })
    expect(readDevicePreferenceRecord(null, origin, scopeKey)).toEqual({
      enabled: false,
      explicit: false,
      overrides: {
        hideContent: true,
        showPreview: false,
        showWorkspaceName: false,
      },
      valid: false,
      corrupted: false,
    })
  })
})
