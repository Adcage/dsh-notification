import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VAPID_SUBJECT,
  VapidStore,
  type VapidKeyPair,
} from '../src/host/vapid-store.ts'
import {
  PushSubscriptionStore,
  type PushSubscriptionInput,
  type PushSubscriptionKeys,
} from '../src/host/push-subscriptions.ts'
import {
  createVapidAuthHeader,
  encryptWebPushPayload,
  sendWebPush,
} from '../src/host/push-sender.ts'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-notification-push-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makeClientPushKeypair(): {
  readonly ecdh: ReturnType<typeof createECDH>
  readonly keys: PushSubscriptionKeys
  readonly authSecret: Buffer
  readonly publicKey: Buffer
} {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const publicKey = ecdh.getPublicKey()
  const authSecret = randomBytes(16)
  return {
    ecdh,
    publicKey,
    authSecret,
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: authSecret.toString('base64url'),
    },
  }
}

/**
 * Independent RFC 8291 / RFC 8188 aes128gcm client-side decryptor used in tests
 * to verify our sender's ciphertext decrypts to the exact plaintext byte-for-byte.
 */
function decryptAes128GcmPayload(
  encrypted: Uint8Array,
  clientEcdh: ReturnType<typeof createECDH>,
  clientPublicKey: Buffer,
  authSecret: Buffer,
): Buffer {
  const buf = Buffer.from(encrypted)
  expect(buf.length).toBeGreaterThan(86 + 16)

  const salt = buf.subarray(0, 16)
  const recordSize = buf.readUInt32BE(16)
  const keyIdLen = buf.readUInt8(20)
  expect(recordSize).toBe(4096)
  expect(keyIdLen).toBe(65)

  const serverPublicKey = buf.subarray(21, 21 + keyIdLen)
  expect(serverPublicKey[0]).toBe(0x04)

  const ciphertextWithTag = buf.subarray(21 + keyIdLen)
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16)
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16)

  const ecdhSecret = clientEcdh.computeSecret(serverPublicKey)
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    clientPublicKey,
    serverPublicKey,
  ])
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32))

  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
  )
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
  )

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(authTag)
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()])

  // Strip trailing 0x00 padding bytes and final record delimiter 0x02 (RFC 8188 Section 2)
  let end = padded.length - 1
  while (end >= 0 && padded[end] === 0x00) {
    end -= 1
  }
  expect(padded[end]).toBe(0x02)
  return padded.subarray(0, end)
}

function makeSubscriptionInput(overrides?: Partial<PushSubscriptionInput>): PushSubscriptionInput {
  const client = makeClientPushKeypair()
  return {
    deviceId: 'dev-alpha-1',
    deviceLabel: 'Work Laptop',
    endpoint: 'https://push.example.test/subscriptions/sub-alpha-1',
    keys: client.keys,
    allowContentWhenOffline: false,
    ...overrides,
  }
}

describe('Phase 07: VapidStore', () => {
  it('generates a valid P-256 VAPID keypair with 65-byte uncompressed publicKey and default subject', async () => {
    const store = new VapidStore()
    const keys = await store.getKeyPair()

    expect(keys.subject).toBe(DEFAULT_VAPID_SUBJECT)
    expect(DEFAULT_VAPID_SUBJECT).toBe('mailto:dsh-notification@localhost.invalid')

    const pubBytes = Buffer.from(keys.publicKey, 'base64url')
    const privBytes = Buffer.from(keys.privateKey, 'base64url')
    expect(pubBytes.length).toBe(65)
    expect(pubBytes[0]).toBe(0x04)
    expect(privBytes.length).toBe(32)

    // Repeated calls return the same cached keypair
    const second = await store.getKeyPair()
    expect(second.publicKey).toBe(keys.publicKey)
    expect(second.privateKey).toBe(keys.privateKey)
  })

  it('persists keypair atomically to filePath and reloads identical keypair across restarts', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'nested', 'vapid.json')

    const store1 = new VapidStore({
      filePath,
      subject: 'mailto:ops@example.test',
    })
    const generated = await store1.getKeyPair()

    const raw = await readFile(filePath, 'utf8')
    expect(JSON.parse(raw).publicKey).toBe(generated.publicKey)

    const store2 = new VapidStore({
      filePath,
      subject: 'mailto:ops@example.test',
    })
    const reloaded = await store2.getKeyPair()
    expect(reloaded.publicKey).toBe(generated.publicKey)
    expect(reloaded.privateKey).toBe(generated.privateKey)
    expect(reloaded.subject).toBe('mailto:ops@example.test')
  })

  it('never leaks privateKey in toString, toJSON, inspect, or corrupt-file errors', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'vapid.json')
    const store = new VapidStore({ filePath })
    const keys = await store.getKeyPair()

    expect(String(store)).not.toContain(keys.privateKey)
    expect(JSON.stringify(store)).not.toContain(keys.privateKey)
    expect(inspect(store)).not.toContain(keys.privateKey)

    expect(String(keys)).not.toContain(keys.privateKey)
    expect(JSON.stringify(keys)).not.toContain(keys.privateKey)
    expect(inspect(keys)).not.toContain(keys.privateKey)

    const corruptPath = join(dir, 'corrupt-vapid.json')
    const canarySecret = 'CANARY_PRIVATE_SCALAR_NEVER_LEAK_123456'
    await writeFile(corruptPath, `{ "privateKey": "${canarySecret}", broken`, 'utf8')
    const corruptStore = new VapidStore({ filePath: corruptPath })

    await expect(corruptStore.getKeyPair()).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      return !msg.includes(canarySecret)
    })
  })
})

describe('Phase 07: PushSubscriptionStore', () => {
  it('isolates subscriptions by principalKey and strips endpoint and keys from PushDeviceSummary', () => {
    const clock = 100_000
    const store = new PushSubscriptionStore({ now: () => clock })

    const inputA = makeSubscriptionInput({
      deviceId: 'dev-a',
      deviceLabel: 'Alice Phone',
      endpoint: 'https://fcm.googleapis.com/fcm/send/secret-token-a',
    })
    const inputB = makeSubscriptionInput({
      deviceId: 'dev-b',
      deviceLabel: 'Bob Tablet',
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/secret-token-b',
      allowContentWhenOffline: true,
    })

    const summaryA = store.upsert('principal-alice', inputA)
    store.upsert('principal-bob', inputB)

    expect(summaryA).toEqual({
      deviceId: 'dev-a',
      deviceLabel: 'Alice Phone',
      createdAt: 100_000,
      lastActiveAt: 100_000,
      allowContentWhenOffline: false,
    })

    const aliceDevices = store.listDevices('principal-alice')
    expect(aliceDevices).toHaveLength(1)
    expect(aliceDevices[0]?.deviceId).toBe('dev-a')

    const serializedSummary = JSON.stringify(aliceDevices)
    expect(serializedSummary).not.toContain(inputA.endpoint)
    expect(serializedSummary).not.toContain(inputA.keys.p256dh)
    expect(serializedSummary).not.toContain(inputA.keys.auth)
    expect(Object.keys(aliceDevices[0] ?? {}).sort()).toEqual([
      'allowContentWhenOffline',
      'createdAt',
      'deviceId',
      'deviceLabel',
      'lastActiveAt',
    ])

    const bobSubs = store.listSubscriptions('principal-bob')
    expect(bobSubs).toHaveLength(1)
    expect(bobSubs[0]?.deviceId).toBe('dev-b')
    expect(bobSubs[0]?.allowContentWhenOffline).toBe(true)

    expect(store.listDevices('principal-unknown')).toEqual([])
    expect(store.listSubscriptions('principal-unknown')).toEqual([])
  })

  it('rejects invalid endpoints, credentials, oversized URLs, and invalid fields without leaking endpoint or keys', () => {
    const store = new PushSubscriptionStore()
    const valid = makeSubscriptionInput()

    const badEndpoints = [
      'http://push.example.test/sub/secret-path-1',
      'http://127.0.0.1:8080/push/secret-local',
      'https://user:pass@push.example.test/sub/secret-cred',
      'javascript:alert(1)',
      'not-a-url-secret-xyz',
      `https://push.example.test/${'a'.repeat(2049)}`,
    ]

    for (const endpoint of badEndpoints) {
      let caught: unknown
      try {
        store.upsert('p1', { ...valid, endpoint })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      const msg = (caught as Error).message
      expect(msg).not.toContain(endpoint)
      expect(msg).not.toContain(valid.keys.p256dh)
      expect(msg).not.toContain(valid.keys.auth)
    }

    // Loopback http is allowed ONLY when allowLoopbackHttp is explicitly true
    const loopbackStore = new PushSubscriptionStore({ allowLoopbackHttp: true })
    expect(() =>
      loopbackStore.upsert('p1', { ...valid, deviceId: 'dev-1', endpoint: 'http://127.0.0.1:9999/push' }),
    ).not.toThrow()
    expect(() =>
      loopbackStore.upsert('p1', { ...valid, deviceId: 'dev-2', endpoint: 'http://localhost:9999/push' }),
    ).not.toThrow()
    expect(() =>
      loopbackStore.upsert('p1', { ...valid, deviceId: 'dev-3', endpoint: 'http://[::1]:9999/push' }),
    ).not.toThrow()
    expect(() =>
      loopbackStore.upsert('p1', { ...valid, deviceId: 'dev-4', endpoint: 'http://192.168.1.10/push' }),
    ).toThrow()

    // Invalid deviceId, deviceLabel, p256dh, auth
    expect(() => store.upsert('p1', { ...valid, deviceId: 'bad id with spaces!' })).toThrow()
    expect(() => store.upsert('p1', { ...valid, deviceLabel: 'a'.repeat(81) })).toThrow()
    expect(() => store.upsert('p1', { ...valid, deviceLabel: '   ' })).toThrow()
    expect(() =>
      store.upsert('p1', { ...valid, keys: { p256dh: 'invalid+base64/==', auth: valid.keys.auth } }),
    ).toThrow()
    expect(() =>
      store.upsert('p1', { ...valid, keys: { p256dh: valid.keys.p256dh, auth: '' } }),
    ).toThrow()
  })

  it('enforces maxPerPrincipal by evicting oldest lastActiveAt and supports touch, remove, removeByEndpoint, clearPrincipal, flush/load', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'subs.json')
    let now = 1_000
    const store = new PushSubscriptionStore({ filePath, maxPerPrincipal: 2, now: () => now })

    store.upsert('p1', makeSubscriptionInput({ deviceId: 'd1', endpoint: 'https://push.example.test/1' }))
    now = 2_000
    store.upsert('p1', makeSubscriptionInput({ deviceId: 'd2', endpoint: 'https://push.example.test/2' }))

    // Touch d1 so d2 becomes the oldest
    now = 3_000
    expect(store.touch('p1', 'd1')).toBe(true)
    expect(store.touch('p1', 'nonexistent')).toBe(false)

    // Adding d3 evicts d2 (oldest lastActiveAt = 2_000), keeping d1 and d3
    now = 4_000
    store.upsert('p1', makeSubscriptionInput({ deviceId: 'd3', endpoint: 'https://push.example.test/3' }))

    const remainingIds = store.listDevices('p1').map((d) => d.deviceId).sort()
    expect(remainingIds).toEqual(['d1', 'd3'])

    // Persist and reload
    await store.flush()
    const reloaded = new PushSubscriptionStore({ filePath, maxPerPrincipal: 2, now: () => now })
    await reloaded.load()
    expect(reloaded.listDevices('p1').map((d) => d.deviceId).sort()).toEqual(['d1', 'd3'])

    // removeByEndpoint removes only matching endpoint
    expect(reloaded.removeByEndpoint('p1', 'https://push.example.test/3')).toBe(true)
    expect(reloaded.removeByEndpoint('p1', 'https://push.example.test/3')).toBe(false)
    expect(reloaded.listDevices('p1').map((d) => d.deviceId)).toEqual(['d1'])

    // remove and clearPrincipal
    reloaded.upsert('p1', makeSubscriptionInput({ deviceId: 'd4', endpoint: 'https://push.example.test/4' }))
    expect(reloaded.remove('p1', 'd1')).toBe(true)
    expect(reloaded.remove('p1', 'd1')).toBe(false)
    expect(reloaded.clearPrincipal('p1')).toBe(1)
    expect(reloaded.listDevices('p1')).toEqual([])
  })
})

describe('Phase 07: RFC 8292 VAPID JWT & RFC 8291 aes128gcm push-sender', () => {
  it('creates a valid ES256 VAPID Authorization header verifiable with node:crypto.verify', async () => {
    const store = new VapidStore({ subject: 'mailto:push@example.test' })
    const vapid: VapidKeyPair = await store.getKeyPair()

    const header = createVapidAuthHeader(
      'https://fcm.googleapis.com/fcm/send/some-secret-registration-token',
      vapid,
      { nowSeconds: 1_700_000_000, expirationSeconds: 3600 },
    )

    expect(header.startsWith('vapid t=')).toBe(true)
    const match = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(header)
    expect(match).not.toBeNull()

    const jwt = match![1]!
    const kParam = match![2]!
    expect(kParam).toBe(vapid.publicKey)

    const [hdrB64, payloadB64, sigB64] = jwt.split('.')
    const parsedHeader = JSON.parse(Buffer.from(hdrB64!, 'base64url').toString('utf8'))
    const parsedPayload = JSON.parse(Buffer.from(payloadB64!, 'base64url').toString('utf8'))

    expect(parsedHeader).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(parsedPayload).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: 1_700_003_600,
      sub: 'mailto:push@example.test',
    })

    // Reconstruct EC public key from 65-byte uncompressed point and verify ES256 signature
    const pubRaw = Buffer.from(vapid.publicKey, 'base64url')
    const pubKeyObj = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubRaw.subarray(1, 33).toString('base64url'),
        y: pubRaw.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    })

    const sigBytes = Buffer.from(sigB64!, 'base64url')
    expect(sigBytes.length).toBe(64)

    const validSig = verify(
      'sha256',
      Buffer.from(`${hdrB64}.${payloadB64}`, 'utf8'),
      { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
      sigBytes,
    )
    expect(validSig).toBe(true)
  })

  it('encrypts payload using RFC 8291 aes128gcm and round-trips byte-for-byte with client-side decryption', () => {
    const client = makeClientPushKeypair()
    const originalPayload = JSON.stringify({
      title: 'DSH 新提醒',
      body: '你有一条新的会话提醒。',
      tag: 'dsh-notification:v1:0123456789abcdef',
      data: {
        plugin: 'dsh-notification',
        kind: 'completed',
        eventId: 'v1:0123456789abcdef',
        sessionId: 'sess-42',
        clickId: 'push-click-1',
      },
    })
    const plaintextBytes = Buffer.from(originalPayload, 'utf8')

    const encrypted = encryptWebPushPayload(originalPayload, client.keys)
    // Header (16 salt + 4 rs + 1 idlen + 65 keyid = 86) + plaintext + 1 delimiter + 16 GCM tag
    expect(encrypted.byteLength).toBe(86 + plaintextBytes.byteLength + 1 + 16)

    const decrypted = decryptAes128GcmPayload(
      encrypted,
      client.ecdh,
      client.publicKey,
      client.authSecret,
    )
    expect(Buffer.compare(decrypted, plaintextBytes)).toBe(0)
    expect(JSON.parse(decrypted.toString('utf8'))).toEqual(JSON.parse(originalPayload))
  })

  it('sendWebPush sends encrypted body with VAPID headers, detects 404/410 gone, and never leaks endpoint or privateKey', async () => {
    const store = new VapidStore()
    const vapid = await store.getKeyPair()
    const client = makeClientPushKeypair()
    const secretEndpoint = 'https://push.example.test/send/super-secret-endpoint-token-999'

    const payload = {
      title: 'DSH 新提醒',
      body: '你有一条新的会话提醒。',
      tag: 'dsh-notification:v1:abc',
    }

    // 1. Success (201) + verify encrypted body decrypts on server receipt
    let capturedBody: Uint8Array | undefined
    let capturedHeaders: Headers | undefined
    const okFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers)
      capturedBody = init?.body instanceof Uint8Array ? init.body : undefined
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch

    const okResult = await sendWebPush(
      { endpoint: secretEndpoint, keys: client.keys },
      payload,
      vapid,
      { fetchImpl: okFetch, ttlSeconds: 120, urgency: 'high' },
    )
    expect(okResult).toEqual({ ok: true, status: 201 })
    expect(capturedHeaders?.get('content-encoding')).toBe('aes128gcm')
    expect(capturedHeaders?.get('ttl')).toBe('120')
    expect(capturedHeaders?.get('urgency')).toBe('high')
    expect(capturedHeaders?.get('authorization')?.startsWith('vapid t=')).toBe(true)
    expect(capturedBody).toBeDefined()

    const decrypted = decryptAes128GcmPayload(
      capturedBody!,
      client.ecdh,
      client.publicKey,
      client.authSecret,
    )
    expect(JSON.parse(decrypted.toString('utf8'))).toEqual(payload)

    // 2. 410 Gone & 404 Not Found => gone: true
    for (const status of [404, 410] as const) {
      const goneFetch = vi.fn(async () => new Response('gone', { status })) as unknown as typeof fetch
      const goneResult = await sendWebPush(
        { endpoint: secretEndpoint, keys: client.keys },
        payload,
        vapid,
        { fetchImpl: goneFetch },
      )
      expect(goneResult.ok).toBe(false)
      if (!goneResult.ok) {
        expect(goneResult.gone).toBe(true)
        expect(goneResult.status).toBe(status)
        expect(goneResult.errorCode).not.toContain(secretEndpoint)
        expect(goneResult.errorCode).not.toContain(vapid.privateKey)
      }
    }

    // 3. Network error containing secret endpoint must NEVER leak into errorCode
    const failingFetch = vi.fn(async () => {
      throw new Error(`connect ECONNREFUSED ${secretEndpoint} ${vapid.privateKey}`)
    }) as unknown as typeof fetch
    const netErrResult = await sendWebPush(
      { endpoint: secretEndpoint, keys: client.keys },
      payload,
      vapid,
      { fetchImpl: failingFetch },
    )
    expect(netErrResult.ok).toBe(false)
    if (!netErrResult.ok) {
      expect(netErrResult.gone).toBe(false)
      expect(netErrResult.errorCode).not.toContain(secretEndpoint)
      expect(netErrResult.errorCode).not.toContain(vapid.privateKey)
    }

    // 4. 500 server error => ok: false, gone: false
    const serverErrFetch = vi.fn(
      async () => new Response('upstream error', { status: 503 }),
    ) as unknown as typeof fetch
    const serverErrResult = await sendWebPush(
      { endpoint: secretEndpoint, keys: client.keys },
      payload,
      vapid,
      { fetchImpl: serverErrFetch },
    )
    expect(serverErrResult).toEqual({
      ok: false,
      status: 503,
      gone: false,
      errorCode: 'push_server_error',
    })

    // 5. Request timeout => ok: false, gone: false, errorCode: 'push_timeout'
    const hangingFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        }),
    ) as unknown as typeof fetch
    const timeoutResult = await sendWebPush(
      { endpoint: secretEndpoint, keys: client.keys },
      payload,
      vapid,
      { fetchImpl: hangingFetch, timeoutMs: 25 },
    )
    expect(timeoutResult).toEqual({
      ok: false,
      gone: false,
      errorCode: 'push_timeout',
    })

    // 6. Store stringification never leaks endpoint or keys
    const subStore = new PushSubscriptionStore()
    subStore.upsert('p1', {
      deviceId: 'dev-redact',
      deviceLabel: 'Redact Check',
      endpoint: secretEndpoint,
      keys: client.keys,
    })
    expect(String(subStore)).not.toContain(secretEndpoint)
    expect(JSON.stringify(subStore)).not.toContain(secretEndpoint)
    expect(JSON.stringify(subStore)).not.toContain(client.keys.p256dh)
    expect(JSON.stringify(subStore)).not.toContain(client.keys.auth)
    expect(inspect(subStore)).not.toContain(secretEndpoint)
  })

  it('deduplicates subscriptions by endpoint within the same principal when a browser re-subscribes under a new deviceId', () => {
    const store = new PushSubscriptionStore({ now: () => 1_700_000_000_000 })
    const sharedEndpoint = 'https://push.example.test/subscriptions/same-browser-endpoint'
    const keysA = makeClientPushKeypair().keys
    const keysB = makeClientPushKeypair().keys

    store.upsert('p-owner', {
      deviceId: 'dev-old-id',
      deviceLabel: 'Windows Chrome',
      endpoint: sharedEndpoint,
      keys: keysA,
    })
    store.upsert('p-owner', {
      deviceId: 'dev-new-id',
      deviceLabel: 'Windows Chrome',
      endpoint: sharedEndpoint,
      keys: keysB,
    })

    const devices = store.listDevices('p-owner')
    expect(devices).toHaveLength(1)
    expect(devices[0]?.deviceId).toBe('dev-new-id')
    expect(store.getSubscription('p-owner', 'dev-old-id')).toBeUndefined()
    expect(store.getSubscription('p-owner', 'dev-new-id')?.keys).toEqual(keysB)
  })
})
