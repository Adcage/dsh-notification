import { describe, expect, it, vi } from 'vitest'
import {
  canSendDeviceNotification,
  getNotificationPermissionState,
  readDevicePreference,
  requestDeviceNotificationEnable,
  writeDevicePreference,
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
  it('no_prompt_on_load: reading preference and permission never triggers requestPermission', () => {
    const storage = createMemoryStorage()
    const requestPermission = vi.fn()
    const env = {
      Notification: {
        permission: 'default' as const,
        requestPermission,
      },
    }

    const pref = readDevicePreference(storage, 'https://dsh.example', 'scope-a')
    const perm = getNotificationPermissionState(env)

    expect(pref.enabled).toBe(false)
    expect(perm).toBe('default')
    expect(canSendDeviceNotification(pref.enabled, perm)).toBe(false)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('permission_denied: turning on when blocked returns denied without looping permission requests', async () => {
    const storage = createMemoryStorage()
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
    expect(readDevicePreference(storage, 'https://dsh.example', 'scope-a').enabled).toBe(false)
  })

  it('device_isolation: isolates preferences by origin and authenticated scopeKey across sign-in switches', () => {
    const storage = createMemoryStorage()

    expect(writeDevicePreference(storage, 'https://a.example', 'scope-user-1', true)).toEqual({ ok: true })
    expect(readDevicePreference(storage, 'https://a.example', 'scope-user-1').enabled).toBe(true)

    // Different authenticated identity on same origin must NOT inherit previous user's preference
    expect(readDevicePreference(storage, 'https://a.example', 'scope-user-2').enabled).toBe(false)
    // Different origin must NOT inherit preference
    expect(readDevicePreference(storage, 'https://b.example', 'scope-user-1').enabled).toBe(false)
    // Stored keys and values must not expose raw secrets or unexpected fields
    for (const [k, v] of storage.store.entries()) {
      expect(k).toMatch(/^dsh-notification\.pref\.v1\./)
      expect(JSON.parse(v)).toEqual({ version: 1, enabled: true })
    }
  })

  it('save_failed: keeps previous value and returns failure when browser storage throws', () => {
    const throwingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
    }

    const write = writeDevicePreference(throwingStorage, 'https://dsh.example', 'scope-a', true)
    expect(write.ok).toBe(false)
    expect(readDevicePreference(throwingStorage, 'https://dsh.example', 'scope-a').enabled).toBe(false)
  })
})
