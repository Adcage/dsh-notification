import { describe, expect, it, vi } from 'vitest'
import {
  buildPushDeviceLabel,
  getBrowserPushSubscription,
  getOrCreateDeviceId,
  getWebPushSupportStatus,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
  urlBase64ToUint8Array,
  type BrowserPushSubscriptionData,
  type PushSupportStatus,
} from '../src/client/push-manager.ts'

function createMemoryStorage() {
  const store = new Map<string, string>()
  return {
    store,
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key)
    }),
  }
}

// 65-byte uncompressed P-256 public key (0x04 + 64 deterministic bytes) in base64url
const SAMPLE_VAPID_BYTES = Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : (i * 7) & 0xff))
const SAMPLE_VAPID_PUBLIC_KEY = Buffer.from(SAMPLE_VAPID_BYTES).toString('base64url')

describe('P07: browser push-manager client module', () => {
  describe('urlBase64ToUint8Array', () => {
    it('decodes base64url strings containing - and _ (unpadded and padded)', () => {
      // bytes [0xfb, 0xff, 0xfe] -> base64url "-__-"
      expect(Array.from(urlBase64ToUint8Array('-__-'))).toEqual([0xfb, 0xff, 0xfe])
      // "Hello" -> "SGVsbG8" (unpadded) and "SGVsbG8=" (padded)
      expect(Array.from(urlBase64ToUint8Array('SGVsbG8'))).toEqual([72, 101, 108, 108, 111])
      expect(Array.from(urlBase64ToUint8Array('SGVsbG8='))).toEqual([72, 101, 108, 108, 111])
      // 65-byte VAPID key
      const decoded = urlBase64ToUint8Array(SAMPLE_VAPID_PUBLIC_KEY)
      expect(decoded).toBeInstanceOf(Uint8Array)
      expect(Array.from(decoded)).toEqual(Array.from(SAMPLE_VAPID_BYTES))
    })

    it('rejects empty, malformed, or non-base64url inputs', () => {
      expect(() => urlBase64ToUint8Array('')).toThrow()
      expect(() => urlBase64ToUint8Array('   ')).toThrow()
      expect(() => urlBase64ToUint8Array('abc+def/')).toThrow()
      expect(() => urlBase64ToUint8Array('not!valid')).toThrow()
      expect(() => urlBase64ToUint8Array('a')).toThrow()
      expect(() => urlBase64ToUint8Array('SGVs=bG8')).toThrow()
    })
  })

  describe('getWebPushSupportStatus', () => {
    it('returns supported on https and loopback http origins when ServiceWorker and PushManager exist', () => {
      const check = (origin: string): PushSupportStatus =>
        getWebPushSupportStatus({
          location: { origin },
          navigator: { serviceWorker: {} },
          PushManager: function MockPushManager() {},
        })

      expect(check('https://dsh.example')).toBe('supported')
      expect(check('http://localhost:3000')).toBe('supported')
      expect(check('http://127.0.0.1:8080')).toBe('supported')
      expect(check('http://[::1]:3000')).toBe('supported')
    })

    it('returns insecure-origin on non-loopback http or file origins even when SW/PushManager are hidden', () => {
      expect(
        getWebPushSupportStatus({
          location: { origin: 'http://192.168.1.50:3000' },
          navigator: {},
        }),
      ).toBe('insecure-origin')

      expect(
        getWebPushSupportStatus({
          location: { origin: 'http://dsh.lan' },
          navigator: { serviceWorker: {} },
          PushManager: function MockPushManager() {},
        }),
      ).toBe('insecure-origin')

      expect(
        getWebPushSupportStatus({
          location: { origin: 'null', href: 'file:///C:/dsh/index.html' },
          navigator: { serviceWorker: {} },
          PushManager: function MockPushManager() {},
        }),
      ).toBe('insecure-origin')
    })

    it('returns unsupported-sw when navigator.serviceWorker is missing on a secure origin', () => {
      expect(
        getWebPushSupportStatus({
          location: { origin: 'https://dsh.example' },
          navigator: {},
          PushManager: function MockPushManager() {},
        }),
      ).toBe('unsupported-sw')
    })

    it('returns unsupported-push when PushManager is missing on a secure origin with serviceWorker', () => {
      expect(
        getWebPushSupportStatus({
          location: { origin: 'https://dsh.example' },
          navigator: { serviceWorker: {} },
        }),
      ).toBe('unsupported-push')
    })
  })

  describe('getBrowserPushSubscription', () => {
    it('extracts endpoint and base64url keys from toJSON()', async () => {
      const registration = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue({
            endpoint: 'https://push.example/sub/abc',
            toJSON: () => ({
              endpoint: 'https://push.example/sub/abc',
              keys: {
                p256dh: 'BOr7_sample_p256dh_key',
                auth: 'sample_auth_key',
              },
            }),
          }),
        },
      }

      const result = await getBrowserPushSubscription(registration)
      const expected: BrowserPushSubscriptionData = {
        endpoint: 'https://push.example/sub/abc',
        keys: {
          p256dh: 'BOr7_sample_p256dh_key',
          auth: 'sample_auth_key',
        },
      }
      expect(result).toEqual(expected)
    })

    it('falls back to getKey(p256dh/auth) ArrayBuffers when toJSON() keys are absent', async () => {
      const p256dhBytes = new Uint8Array([4, 1, 2, 3, 251, 255])
      const authBytes = new Uint8Array([10, 20, 30, 40])
      const registration = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue({
            endpoint: 'https://push.example/sub/fallback',
            toJSON: () => ({ endpoint: 'https://push.example/sub/fallback' }),
            getKey: (name: 'p256dh' | 'auth') =>
              name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
          }),
        },
      }

      const result = await getBrowserPushSubscription(registration)
      expect(result).toEqual({
        endpoint: 'https://push.example/sub/fallback',
        keys: {
          p256dh: Buffer.from(p256dhBytes).toString('base64url'),
          auth: Buffer.from(authBytes).toString('base64url'),
        },
      })
    })

    it('returns null when no subscription exists or keys/endpoint are incomplete', async () => {
      expect(
        await getBrowserPushSubscription({
          pushManager: { getSubscription: vi.fn().mockResolvedValue(null) },
        }),
      ).toBeNull()

      expect(
        await getBrowserPushSubscription({
          pushManager: {
            getSubscription: vi.fn().mockResolvedValue({
              endpoint: 'https://push.example/sub/incomplete',
              toJSON: () => ({
                endpoint: 'https://push.example/sub/incomplete',
                keys: { p256dh: 'only-one-key' },
              }),
            }),
          },
        }),
      ).toBeNull()

      expect(await getBrowserPushSubscription(null)).toBeNull()
    })
  })

  describe('subscribeBrowserPush and unsubscribeBrowserPush', () => {
    it('reuses an existing valid subscription without calling pushManager.subscribe', async () => {
      const existingSub = {
        endpoint: 'https://push.example/sub/existing',
        toJSON: () => ({
          endpoint: 'https://push.example/sub/existing',
          keys: { p256dh: 'existing_p256dh', auth: 'existing_auth' },
        }),
      }
      const subscribe = vi.fn()
      const registration = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(existingSub),
          subscribe,
        },
      }

      const result = await subscribeBrowserPush(registration, SAMPLE_VAPID_PUBLIC_KEY)
      expect(result).toEqual({
        ok: true,
        subscription: {
          endpoint: 'https://push.example/sub/existing',
          keys: { p256dh: 'existing_p256dh', auth: 'existing_auth' },
        },
      })
      expect(subscribe).not.toHaveBeenCalled()
    })

    it('creates a new push subscription with userVisibleOnly: true and decoded applicationServerKey', async () => {
      const createdSub = {
        endpoint: 'https://push.example/sub/new-1',
        toJSON: () => ({
          endpoint: 'https://push.example/sub/new-1',
          keys: { p256dh: 'new_p256dh', auth: 'new_auth' },
        }),
      }
      const subscribe = vi.fn().mockResolvedValue(createdSub)
      const registration = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(null),
          subscribe,
        },
      }

      const result = await subscribeBrowserPush(registration, SAMPLE_VAPID_PUBLIC_KEY)
      expect(result).toEqual({
        ok: true,
        subscription: {
          endpoint: 'https://push.example/sub/new-1',
          keys: { p256dh: 'new_p256dh', auth: 'new_auth' },
        },
      })
      expect(subscribe).toHaveBeenCalledTimes(1)
      const subscribeArgs = subscribe.mock.calls[0]?.[0] as {
        userVisibleOnly: boolean
        applicationServerKey: Uint8Array
      }
      expect(subscribeArgs.userVisibleOnly).toBe(true)
      expect(subscribeArgs.applicationServerKey).toBeInstanceOf(Uint8Array)
      expect(Array.from(subscribeArgs.applicationServerKey)).toEqual(Array.from(SAMPLE_VAPID_BYTES))
    })

    it('rejects invalid VAPID key and never leaks endpoint/keys in error reason', async () => {
      const subscribe = vi.fn().mockRejectedValue(
        new Error(
          'Failed for endpoint https://push.example/secret-endpoint with p256dh=SECRET_KEY auth=SECRET_AUTH',
        ),
      )
      const registration = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(null),
          subscribe,
        },
      }

      const invalidKeyResult = await subscribeBrowserPush(registration, 'not!base64url')
      expect(invalidKeyResult.ok).toBe(false)
      expect(subscribe).not.toHaveBeenCalled()

      const failedResult = await subscribeBrowserPush(registration, SAMPLE_VAPID_PUBLIC_KEY)
      expect(failedResult.ok).toBe(false)
      if (!failedResult.ok) {
        expect(failedResult.reason).not.toContain('secret-endpoint')
        expect(failedResult.reason).not.toContain('SECRET_KEY')
        expect(failedResult.reason).not.toContain('SECRET_AUTH')
        expect(failedResult.reason).not.toContain('https://')
      }
    })

    it('unsubscribes an existing subscription and reports false when none exists', async () => {
      const unsubscribe = vi.fn().mockResolvedValue(true)
      const regWithSub = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue({
            endpoint: 'https://push.example/sub/1',
            unsubscribe,
          }),
        },
      }
      expect(await unsubscribeBrowserPush(regWithSub)).toEqual({ ok: true, unsubscribed: true })
      expect(unsubscribe).toHaveBeenCalledTimes(1)

      const regWithoutSub = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(null),
        },
      }
      expect(await unsubscribeBrowserPush(regWithoutSub)).toEqual({ ok: true, unsubscribed: false })

      const regFailing = {
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue({
            endpoint: 'https://push.example/sub/secret-id',
            unsubscribe: vi.fn().mockRejectedValue(new Error('secret-id failed')),
          }),
        },
      }
      const failRes = await unsubscribeBrowserPush(regFailing)
      expect(failRes.ok).toBe(false)
      if (!failRes.ok) {
        expect(failRes.reason).not.toContain('secret-id')
      }
    })
  })

  describe('buildPushDeviceLabel', () => {
    it('returns clean non-sensitive labels for Chrome, Edge, Android, Safari, Firefox, and unknown UAs', () => {
      expect(
        buildPushDeviceLabel(
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        ),
      ).toBe('Chrome · Windows')

      expect(
        buildPushDeviceLabel(
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0',
        ),
      ).toBe('Edge · Windows')

      expect(
        buildPushDeviceLabel(
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
        ),
      ).toBe('Chrome · Android')

      expect(
        buildPushDeviceLabel(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15',
        ),
      ).toBe('Safari · macOS')

      expect(
        buildPushDeviceLabel(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
        ),
      ).toBe('Safari · iOS')

      expect(
        buildPushDeviceLabel(
          'Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0',
        ),
      ).toBe('Firefox · Linux')

      const weirdUa = 'CustomInternalBot/9.9 (SecretBuildHash=deadbeef1234)'
      const fallback = buildPushDeviceLabel(weirdUa)
      expect(fallback).toBe('此浏览器')
      expect(fallback).not.toContain('SecretBuildHash')
      expect(buildPushDeviceLabel('')).toBe('此浏览器')
    })
  })

  describe('getOrCreateDeviceId', () => {
    it('persists a stable opaque deviceId under dsh-notification.device-id.v1.<scopeHash> and isolates by origin and scopeKey', () => {
      const storage = createMemoryStorage()

      const id1 = getOrCreateDeviceId(storage, 'https://dsh.example', 'scope-aaa')
      const id2 = getOrCreateDeviceId(storage, 'https://dsh.example', 'scope-aaa')
      expect(id1).toBe(id2)
      expect(id1.length).toBeGreaterThanOrEqual(16)

      const storedKeys = Array.from(storage.store.keys())
      expect(storedKeys).toHaveLength(1)
      expect(storedKeys[0]).toMatch(/^dsh-notification\.device-id\.v1\.[0-9a-f]+$/)

      // Different scopeKey on same origin gets isolated storage key and distinct ID
      const idOtherScope = getOrCreateDeviceId(storage, 'https://dsh.example', 'scope-bbb')
      expect(idOtherScope).not.toBe(id1)

      // Different origin with same scopeKey gets isolated storage key and distinct ID
      const idOtherOrigin = getOrCreateDeviceId(storage, 'https://other.example', 'scope-aaa')
      expect(idOtherOrigin).not.toBe(id1)
      expect(idOtherOrigin).not.toBe(idOtherScope)

      expect(storage.store.size).toBe(3)
    })

    it('returns a volatile opaque ID if storage is unavailable or throws', () => {
      const brokenStorage = {
        getItem: vi.fn(() => {
          throw new Error('SecurityError: storage blocked')
        }),
        setItem: vi.fn(() => {
          throw new Error('QuotaExceededError')
        }),
        removeItem: vi.fn(),
      }

      const idA = getOrCreateDeviceId(brokenStorage, 'https://dsh.example', 'scope-aaa')
      const idB = getOrCreateDeviceId(null, 'https://dsh.example', 'scope-aaa')
      expect(typeof idA).toBe('string')
      expect(idA.length).toBeGreaterThanOrEqual(16)
      expect(typeof idB).toBe('string')
      expect(idB.length).toBeGreaterThanOrEqual(16)
      expect(idA).not.toBe(idB)
    })
  })
})
