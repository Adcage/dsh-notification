import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { NotificationEventKind, OnlineEvent } from '../src/notification-event.ts'
import {
  ExternalChannelDispatcher,
  createExternalChannelAdapter,
  validateExternalWebhookUrl,
  type ExternalChannelConfig,
  type ExternalChannelPreset,
} from '../src/host/external-channels.ts'

const CANARY_SESSION_ID = 'sess-CANARY-SESSION-98765'
const CANARY_TITLE = 'CANARY_SECRET_SESSION_TITLE'
const CANARY_WORKSPACE = 'CANARY_PRIVATE_WORKSPACE'
const CANARY_PREVIEW = 'CANARY_CONFIDENTIAL_ANSWER_PREVIEW'
const CANARY_SECRET = 'CANARY_HMAC_SECRET_KEY_42'
const CANARY_URL_TOKEN = 'CANARY_WEBHOOK_PATH_TOKEN_99'
const CANARY_CHAT_ID = '-100CANARYCHATID'

function makeEvent(
  overrides: Partial<OnlineEvent> & { kind?: NotificationEventKind } = {},
): OnlineEvent {
  const kind = overrides.kind ?? 'completed'
  const base = {
    version: 1 as const,
    eventId: overrides.eventId ?? 'v1:0123456789abcdef0123456789abcdef',
    sessionId: overrides.sessionId ?? CANARY_SESSION_ID,
    occurredAt: overrides.occurredAt ?? 1_735_000_000_000,
    ...(overrides.durationMs !== undefined ? { durationMs: overrides.durationMs } : {}),
    ...(overrides.title !== undefined ? { title: overrides.title } : { title: CANARY_TITLE }),
    ...(overrides.workspaceName !== undefined
      ? { workspaceName: overrides.workspaceName }
      : { workspaceName: CANARY_WORKSPACE }),
    ...(overrides.preview !== undefined ? { preview: overrides.preview } : { preview: CANARY_PREVIEW }),
  }

  if (kind === 'question' || kind === 'approval' || kind === 'plan-review') {
    return {
      ...base,
      kind,
      requestKey: 'req-001',
    }
  }
  return {
    ...base,
    kind,
    turn: 3,
  }
}

function makeOkResponse(status = 200): Response {
  const isNullBody = status === 204 || status === 205 || status === 304
  return new Response(isNullBody ? null : JSON.stringify({ ok: true }), {
    status,
    headers: isNullBody ? undefined : { 'content-type': 'application/json' },
  })
}

function captureFetch(status = 200) {
  const calls: Array<{
    url: string
    method: string
    headers: Record<string, string>
    body: string
    redirect?: RequestInit['redirect']
  }> = []

  const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const headersRecord: Record<string, string> = {}
    if (init?.headers) {
      const h = new Headers(init.headers)
      h.forEach((value, key) => {
        headersRecord[key.toLowerCase()] = value
      })
    }
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: headersRecord,
      body: typeof init?.body === 'string' ? init.body : '',
      redirect: init?.redirect,
    })
    return makeOkResponse(status)
  })

  return { fetchImpl, calls }
}

describe('Phase 09: validateExternalWebhookUrl (URL & SSRF guard)', () => {
  it('allows public https webhook URLs including public IPv4 ranges', () => {
    const validUrls = [
      'https://hooks.example.com/notify/abc',
      'https://open.feishu.cn/open-apis/bot/v2/hook/123',
      'https://93.184.216.34/webhook',
      'https://172.15.255.255/hook',
      'https://172.32.0.1/hook',
    ]

    for (const raw of validUrls) {
      const result = validateExternalWebhookUrl(raw)
      expect(result.ok, `expected ${raw} to be valid`).toBe(true)
      if (result.ok) {
        expect(result.url.protocol).toBe('https:')
      }
    }
  })

  it('rejects non-https protocols, malformed inputs, credentials, control chars, and overly long URLs', () => {
    const rejected = [
      '',
      '   ',
      'not-a-url',
      'http://hooks.example.com/webhook',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'ftp://hooks.example.com/hook',
      'data:text/plain,hello',
      'https://user:pass@hooks.example.com/hook',
      'https://secret-token@hooks.example.com/hook',
      'https://hooks.example.com/hook\nX-Injected: 1',
      'https://hooks.example.com/hook\r\n',
      'https://hooks.example.com/hook\x00',
      `https://hooks.example.com/${'a'.repeat(2049)}`,
    ]

    for (const raw of rejected) {
      const result = validateExternalWebhookUrl(raw)
      expect(result.ok, `expected ${JSON.stringify(raw)} to be rejected`).toBe(false)
      if (!result.ok) {
        expect(result.errorCode).toBeTruthy()
        expect(result.errorCode).not.toContain('pass')
        expect(result.errorCode).not.toContain('secret-token')
      }
    }
  })

  it('blocks private, internal, loopback, link-local, metadata, and IPv4-mapped IPv6 hosts by default', () => {
    const blockedHosts = [
      'https://localhost/hook',
      'https://sub.localhost/hook',
      'https://service.local/hook',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://127.0.0.1/hook',
      'https://127.0.0.2:8443/hook',
      'https://10.0.0.1/hook',
      'https://172.16.0.1/hook',
      'https://172.31.255.254/hook',
      'https://192.168.1.1/hook',
      'https://169.254.169.254/latest/meta-data/',
      'https://0.0.0.0/hook',
      'https://[::1]/hook',
      'https://[fc00::1]/hook',
      'https://[fd12:3456:789a::1]/hook',
      'https://[fe80::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::ffff:169.254.169.254]/hook',
    ]

    for (const raw of blockedHosts) {
      const result = validateExternalWebhookUrl(raw)
      expect(result.ok, `expected ${raw} to be blocked by SSRF guard`).toBe(false)
    }
  })

  it('allows loopback http only when allowLoopbackHttp is true and still blocks non-loopback http or private IPs', () => {
    expect(validateExternalWebhookUrl('http://127.0.0.1:8787/hook', { allowLoopbackHttp: true }).ok).toBe(true)
    expect(validateExternalWebhookUrl('http://localhost:8787/hook', { allowLoopbackHttp: true }).ok).toBe(true)
    expect(validateExternalWebhookUrl('http://[::1]:8787/hook', { allowLoopbackHttp: true }).ok).toBe(true)

    expect(validateExternalWebhookUrl('http://hooks.example.com/hook', { allowLoopbackHttp: true }).ok).toBe(false)
    expect(validateExternalWebhookUrl('https://10.0.0.1/hook', { allowLoopbackHttp: true }).ok).toBe(false)
    expect(validateExternalWebhookUrl('https://169.254.169.254/latest/', { allowLoopbackHttp: true }).ok).toBe(false)
  })

  it('allows private https hosts when allowPrivateNetwork is true but still enforces https', () => {
    expect(validateExternalWebhookUrl('https://10.0.0.1/hook', { allowPrivateNetwork: true }).ok).toBe(true)
    expect(validateExternalWebhookUrl('https://192.168.1.1/hook', { allowPrivateNetwork: true }).ok).toBe(true)
    expect(validateExternalWebhookUrl('http://10.0.0.1/hook', { allowPrivateNetwork: true }).ok).toBe(false)
  })
})

describe('Phase 09: External channel presets & HMAC-SHA256 signing', () => {
  it('formats payloads correctly for all 5 presets (webhook, feishu, dingtalk, wecom, telegram)', async () => {
    const event = makeEvent({
      kind: 'completed',
      title: 'Deploy Service',
      workspaceName: 'api-repo',
      preview: 'All checks passed.',
      durationMs: 12_000,
    })

    const presets: Array<{
      preset: ExternalChannelPreset
      chatId?: string
      assertBody: (parsed: Record<string, unknown>) => void
    }> = [
      {
        preset: 'webhook',
        assertBody: (parsed) => {
          expect(parsed.plugin).toBe('dsh-notification')
          expect(parsed.kind).toBe('completed')
          expect(parsed.eventId).toBe(event.eventId)
          expect(parsed.time).toBe(event.occurredAt)
          expect(typeof parsed.title).toBe('string')
          expect(typeof parsed.body).toBe('string')
          expect(parsed.title).toContain('Deploy Service')
          expect(parsed.body).toContain('All checks passed.')
          expect(parsed).not.toHaveProperty('sessionId')
        },
      },
      {
        preset: 'feishu',
        assertBody: (parsed) => {
          expect(parsed.msg_type).toBe('text')
          const content = parsed.content as { text?: string }
          expect(typeof content?.text).toBe('string')
          expect(content.text).toContain('\n')
          expect(content.text).toContain('Deploy Service')
        },
      },
      {
        preset: 'dingtalk',
        assertBody: (parsed) => {
          expect(parsed.msgtype).toBe('text')
          const text = parsed.text as { content?: string }
          expect(typeof text?.content).toBe('string')
          expect(text.content).toContain('\n')
          expect(text.content).toContain('Deploy Service')
        },
      },
      {
        preset: 'wecom',
        assertBody: (parsed) => {
          expect(parsed.msgtype).toBe('text')
          const text = parsed.text as { content?: string }
          expect(typeof text?.content).toBe('string')
          expect(text.content).toContain('\n')
          expect(text.content).toContain('Deploy Service')
        },
      },
      {
        preset: 'telegram',
        chatId: '-100123456',
        assertBody: (parsed) => {
          expect(parsed.chat_id).toBe('-100123456')
          expect(typeof parsed.text).toBe('string')
          expect(parsed.text).toContain('\n')
          expect(parsed.text).toContain('Deploy Service')
        },
      },
    ]

    for (const item of presets) {
      const { fetchImpl, calls } = captureFetch(200)
      const adapter = createExternalChannelAdapter(
        {
          id: `ch-${item.preset}`,
          preset: item.preset,
          enabled: true,
          url: `https://hooks.example.com/${item.preset}`,
          chatId: item.chatId,
          privacyMode: 'summary',
        },
        { fetchImpl },
      )

      const result = await adapter.send(event, { hideContentGlobal: false, locale: 'en' })
      expect(result).toEqual({ channelId: `ch-${item.preset}`, ok: true, status: 200 })
      expect(calls).toHaveLength(1)
      expect(calls[0]?.method).toBe('POST')
      expect(calls[0]?.redirect).toBe('manual')
      const parsed = JSON.parse(calls[0]!.body) as Record<string, unknown>
      item.assertBody(parsed)
    }
  })

  it('omits chat_id in telegram payload when chatId is not configured', async () => {
    const { fetchImpl, calls } = captureFetch(200)
    const adapter = createExternalChannelAdapter(
      {
        id: 'tg-no-chat',
        preset: 'telegram',
        enabled: true,
        url: 'https://api.telegram.org/bot123/sendMessage',
      },
      { fetchImpl },
    )

    const result = await adapter.send(makeEvent(), { locale: 'en' })
    expect(result.ok).toBe(true)
    const parsed = JSON.parse(calls[0]!.body) as Record<string, unknown>
    expect(parsed).not.toHaveProperty('chat_id')
    expect(typeof parsed.text).toBe('string')
  })

  it('attaches valid HMAC-SHA256 signature header when secret is provided and omits it otherwise', async () => {
    const { fetchImpl: signedFetch, calls: signedCalls } = captureFetch(200)
    const signedAdapter = createExternalChannelAdapter(
      {
        id: 'signed-hook',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/signed',
        secret: CANARY_SECRET,
      },
      { fetchImpl: signedFetch },
    )

    await signedAdapter.send(makeEvent(), { locale: 'zh' })
    expect(signedCalls).toHaveLength(1)
    const rawBody = signedCalls[0]!.body
    const expectedSig =
      'sha256=' + createHmac('sha256', CANARY_SECRET).update(rawBody).digest('hex')
    expect(signedCalls[0]!.headers['x-dsh-notification-signature']).toBe(expectedSig)

    const { fetchImpl: unsignedFetch, calls: unsignedCalls } = captureFetch(200)
    const unsignedAdapter = createExternalChannelAdapter(
      {
        id: 'unsigned-hook',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/unsigned',
        secret: '',
      },
      { fetchImpl: unsignedFetch },
    )

    await unsignedAdapter.send(makeEvent(), { locale: 'zh' })
    expect(unsignedCalls[0]!.headers['x-dsh-notification-signature']).toBeUndefined()
  })
})

describe('Phase 09: Privacy floor & secret redaction', () => {
  it('defaults to status-only and forces status-only when hideContentGlobal is true with zero canary leakage', async () => {
    const event = makeEvent({
      kind: 'completed',
      sessionId: CANARY_SESSION_ID,
      title: CANARY_TITLE,
      workspaceName: CANARY_WORKSPACE,
      preview: CANARY_PREVIEW,
    })

    const cases: Array<{ privacyMode?: 'status-only' | 'summary'; hideContentGlobal?: boolean }> = [
      { privacyMode: undefined, hideContentGlobal: false },
      { privacyMode: 'status-only', hideContentGlobal: false },
      { privacyMode: 'summary', hideContentGlobal: true },
    ]

    for (const c of cases) {
      const { fetchImpl, calls } = captureFetch(200)
      const adapter = createExternalChannelAdapter(
        {
          id: 'privacy-ch',
          preset: 'webhook',
          enabled: true,
          url: `https://hooks.example.com/${CANARY_URL_TOKEN}`,
          secret: CANARY_SECRET,
          chatId: CANARY_CHAT_ID,
          privacyMode: c.privacyMode,
        },
        { fetchImpl },
      )

      const res = await adapter.send(event, { hideContentGlobal: c.hideContentGlobal, locale: 'zh' })
      expect(res.ok).toBe(true)
      const wireBody = calls[0]!.body

      for (const canary of [
        CANARY_TITLE,
        CANARY_WORKSPACE,
        CANARY_PREVIEW,
        CANARY_SESSION_ID,
        CANARY_SECRET,
        CANARY_URL_TOKEN,
        CANARY_CHAT_ID,
      ]) {
        expect(wireBody).not.toContain(canary)
      }
    }
  })

  it('filters unsafe failure stack traces and credentials even in summary mode', async () => {
    const { fetchImpl, calls } = captureFetch(200)
    const adapter = createExternalChannelAdapter(
      {
        id: 'summary-ch',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/summary',
        privacyMode: 'summary',
      },
      { fetchImpl },
    )

    const failureEvent = makeEvent({
      kind: 'failed',
      title: 'Build Job',
      workspaceName: 'web-app',
      preview: 'TypeError: boom at run (/Users/dev/app.ts:42:9) token=sk-secret1234567890',
    })

    const res = await adapter.send(failureEvent, { hideContentGlobal: false, locale: 'en' })
    expect(res.ok).toBe(true)
    const wireBody = calls[0]!.body
    expect(wireBody).not.toContain('TypeError')
    expect(wireBody).not.toContain('/Users/dev/app.ts')
    expect(wireBody).not.toContain('sk-secret1234567890')
    expect(wireBody).not.toContain(CANARY_SESSION_ID)
  })

  it('redacts url, secret, and chatId from adapter toJSON, toString, and dispatcher.listPublicSummaries', () => {
    const adapter = createExternalChannelAdapter({
      id: 'ch-secret',
      preset: 'telegram',
      enabled: true,
      url: `https://api.telegram.org/${CANARY_URL_TOKEN}/sendMessage`,
      secret: CANARY_SECRET,
      chatId: CANARY_CHAT_ID,
      privacyMode: 'summary',
    })

    const dispatcher = new ExternalChannelDispatcher([adapter])
    const serializedAdapter = JSON.stringify(adapter)
    const stringifiedAdapter = String(adapter)
    const summaries = dispatcher.listPublicSummaries()
    const serializedSummaries = JSON.stringify(summaries)

    expect(summaries).toEqual([
      {
        id: 'ch-secret',
        preset: 'telegram',
        enabled: true,
        privacyMode: 'summary',
        configured: true,
      },
    ])

    for (const surface of [serializedAdapter, stringifiedAdapter, serializedSummaries]) {
      expect(surface).not.toContain(CANARY_URL_TOKEN)
      expect(surface).not.toContain(CANARY_SECRET)
      expect(surface).not.toContain(CANARY_CHAT_ID)
      expect(surface).not.toContain('https://')
    }
  })
})

describe('Phase 09: Fault isolation, timeout & circuit breaker', () => {
  it('isolates failing, throwing, and timing-out adapters from healthy channels and never leaks secrets', async () => {
    const failingFetch: typeof fetch = vi.fn(async () => makeOkResponse(502))
    const throwingFetch: typeof fetch = vi.fn(async () => {
      throw new Error(
        `ECONNREFUSED https://hooks.example.com/${CANARY_URL_TOKEN} secret=${CANARY_SECRET}`,
      )
    })
    const slowFetch: typeof fetch = vi.fn(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted')
            err.name = 'AbortError'
            reject(err)
          })
        }),
    )
    const { fetchImpl: healthyFetch, calls: healthyCalls } = captureFetch(204)

    const dispatcher = new ExternalChannelDispatcher([
      createExternalChannelAdapter(
        {
          id: 'ch-502',
          preset: 'webhook',
          enabled: true,
          url: `https://hooks.example.com/fail/${CANARY_URL_TOKEN}`,
          secret: CANARY_SECRET,
        },
        { fetchImpl: failingFetch },
      ),
      createExternalChannelAdapter(
        {
          id: 'ch-throw',
          preset: 'feishu',
          enabled: true,
          url: `https://hooks.example.com/throw/${CANARY_URL_TOKEN}`,
          secret: CANARY_SECRET,
        },
        { fetchImpl: throwingFetch },
      ),
      createExternalChannelAdapter(
        {
          id: 'ch-timeout',
          preset: 'dingtalk',
          enabled: true,
          url: `https://hooks.example.com/slow/${CANARY_URL_TOKEN}`,
          secret: CANARY_SECRET,
          timeoutMs: 30,
        },
        { fetchImpl: slowFetch },
      ),
      createExternalChannelAdapter(
        {
          id: 'ch-healthy',
          preset: 'wecom',
          enabled: true,
          url: 'https://hooks.example.com/ok',
        },
        { fetchImpl: healthyFetch },
      ),
    ])

    const results = await dispatcher.dispatch(makeEvent(), { locale: 'zh' })
    expect(results).toHaveLength(4)

    const byId = new Map(results.map((r) => [r.channelId, r]))
    expect(byId.get('ch-502')).toMatchObject({ ok: false, status: 502 })
    expect(byId.get('ch-throw')).toMatchObject({ ok: false, errorCode: 'network-error' })
    expect(byId.get('ch-timeout')).toMatchObject({ ok: false, errorCode: 'timeout' })
    expect(byId.get('ch-healthy')).toEqual({ channelId: 'ch-healthy', ok: true, status: 204 })
    expect(healthyCalls).toHaveLength(1)

    const resultsJson = JSON.stringify(results)
    expect(resultsJson).not.toContain(CANARY_URL_TOKEN)
    expect(resultsJson).not.toContain(CANARY_SECRET)
    expect(resultsJson).not.toContain('ECONNREFUSED')
  })

  it('opens circuit breaker after consecutive failures and recovers after cooldown elapses', async () => {
    let currentTime = 1_000_000
    let shouldFail = true
    const fetchMock = vi.fn(async () => makeOkResponse(shouldFail ? 500 : 200))

    const adapter = createExternalChannelAdapter(
      {
        id: 'ch-cb',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/cb',
      },
      {
        fetchImpl: fetchMock as unknown as typeof fetch,
        now: () => currentTime,
        circuitThreshold: 5,
        circuitCooldownMs: 60_000,
      },
    )

    const event = makeEvent()

    // 5 consecutive failures trigger circuit open
    for (let i = 0; i < 5; i += 1) {
      const res = await adapter.send(event)
      expect(res.ok).toBe(false)
      expect(res.skipped).toBeUndefined()
    }
    expect(fetchMock).toHaveBeenCalledTimes(5)

    // 6th call during cooldown is short-circuited without hitting fetch
    currentTime += 30_000
    const blocked = await adapter.send(event)
    expect(blocked).toEqual({
      channelId: 'ch-cb',
      ok: false,
      skipped: true,
      errorCode: 'circuit-open',
    })
    expect(fetchMock).toHaveBeenCalledTimes(5)

    // Advance past cooldown -> probe executes and recovers on 200
    currentTime += 30_001
    shouldFail = false
    const recovered = await adapter.send(event)
    expect(recovered).toEqual({
      channelId: 'ch-cb',
      ok: true,
      status: 200,
    })
    expect(fetchMock).toHaveBeenCalledTimes(6)

    // Subsequent call continues working normally
    const followUp = await adapter.send(event)
    expect(followUp.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(7)
  })

  it('re-opens circuit breaker immediately when post-cooldown probe fails', async () => {
    let currentTime = 2_000_000
    const fetchMock = vi.fn(async () => makeOkResponse(503))

    const adapter = createExternalChannelAdapter(
      {
        id: 'ch-cb-reopen',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/cb-reopen',
      },
      {
        fetchImpl: fetchMock as unknown as typeof fetch,
        now: () => currentTime,
        circuitThreshold: 2,
        circuitCooldownMs: 10_000,
      },
    )

    const event = makeEvent()
    await adapter.send(event)
    await adapter.send(event)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Blocked during cooldown
    currentTime += 5_000
    expect(await adapter.send(event)).toMatchObject({ skipped: true, errorCode: 'circuit-open' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Probe after cooldown still fails -> re-opens circuit
    currentTime += 5_001
    const probe = await adapter.send(event)
    expect(probe).toMatchObject({ ok: false, status: 503 })
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Immediately short-circuited again
    currentTime += 1_000
    expect(await adapter.send(event)).toMatchObject({ skipped: true, errorCode: 'circuit-open' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('isolates custom adapter that throws synchronously or rejects inside dispatcher.dispatch', async () => {
    const { fetchImpl, calls } = captureFetch(200)
    const brokenSyncAdapter = {
      id: 'ch-broken-sync',
      preset: 'webhook' as const,
      enabled: true,
      send: () => {
        throw new Error(`boom ${CANARY_SECRET}`)
      },
      sendTest: async () => {
        throw new Error(`boom ${CANARY_SECRET}`)
      },
      getPublicSummary: () => ({
        id: 'ch-broken-sync',
        preset: 'webhook' as const,
        enabled: true,
        privacyMode: 'status-only' as const,
        configured: true,
      }),
    }
    const healthyAdapter = createExternalChannelAdapter(
      {
        id: 'ch-ok',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/ok',
      },
      { fetchImpl },
    )

    const dispatcher = new ExternalChannelDispatcher([brokenSyncAdapter, healthyAdapter])
    const results = await dispatcher.dispatch(makeEvent())

    expect(results).toEqual([
      { channelId: 'ch-broken-sync', ok: false, errorCode: 'adapter-error' },
      { channelId: 'ch-ok', ok: true, status: 200 },
    ])
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(results)).not.toContain(CANARY_SECRET)

    const testBroken = await dispatcher.testChannel('ch-broken-sync')
    expect(testBroken).toEqual({
      channelId: 'ch-broken-sync',
      ok: false,
      errorCode: 'adapter-error',
    })
  })
})

describe('Phase 09: allowedKinds, disabled channels & independent sendTest', () => {
  it('skips disabled channels and filtered event kinds, while sendTest runs independently', async () => {
    const { fetchImpl: filteredFetch, calls: filteredCalls } = captureFetch(200)
    const { fetchImpl: disabledFetch, calls: disabledCalls } = captureFetch(200)

    const filteredConfig: ExternalChannelConfig = {
      id: 'ch-approval-only',
      preset: 'webhook',
      enabled: true,
      url: 'https://hooks.example.com/approval-only',
      allowedKinds: ['approval'],
    }

    const disabledConfig: ExternalChannelConfig = {
      id: 'ch-disabled',
      preset: 'feishu',
      enabled: false,
      url: 'https://hooks.example.com/disabled',
    }

    const filteredAdapter = createExternalChannelAdapter(filteredConfig, {
      fetchImpl: filteredFetch,
    })
    const disabledAdapter = createExternalChannelAdapter(disabledConfig, {
      fetchImpl: disabledFetch,
    })

    const dispatcher = new ExternalChannelDispatcher([filteredAdapter, disabledAdapter])

    // Real completed event is filtered by allowedKinds on ch-approval-only and skipped on ch-disabled
    const results = await dispatcher.dispatch(makeEvent({ kind: 'completed' }), { locale: 'en' })
    expect(results).toEqual([
      { channelId: 'ch-approval-only', ok: false, skipped: true, errorCode: 'kind-not-allowed' },
      { channelId: 'ch-disabled', ok: false, skipped: true, errorCode: 'channel-disabled' },
    ])
    expect(filteredCalls).toHaveLength(0)
    expect(disabledCalls).toHaveLength(0)

    // Approval event passes allowedKinds
    const approvalRes = await filteredAdapter.send(makeEvent({ kind: 'approval' }), { locale: 'en' })
    expect(approvalRes).toEqual({ channelId: 'ch-approval-only', ok: true, status: 200 })
    expect(filteredCalls).toHaveLength(1)

    // Independent sendTest succeeds even though allowedKinds only includes 'approval'
    const testRes = await dispatcher.testChannel('ch-approval-only', 'en')
    expect(testRes).toEqual({ channelId: 'ch-approval-only', ok: true, status: 200 })
    expect(filteredCalls).toHaveLength(2)
    const testPayload = JSON.parse(filteredCalls[1]!.body) as Record<string, unknown>
    expect(testPayload.plugin).toBe('dsh-notification')
    expect(testPayload.kind).toBe('test')

    // Unknown channel returns safe channel-not-found error
    const missingRes = await dispatcher.testChannel('does-not-exist')
    expect(missingRes).toEqual({
      channelId: 'does-not-exist',
      ok: false,
      errorCode: 'channel-not-found',
    })
  })

  it('rejects HTTP redirects safely without following to private targets', async () => {
    const redirectFetch: typeof fetch = vi.fn(async () => makeOkResponse(302))
    const adapter = createExternalChannelAdapter(
      {
        id: 'ch-redirect',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/redirect',
      },
      { fetchImpl: redirectFetch },
    )

    const res = await adapter.send(makeEvent())
    expect(res).toEqual({
      channelId: 'ch-redirect',
      ok: false,
      status: 302,
      errorCode: 'redirect-not-allowed',
    })
  })

  it('reports configured: false and skips network call when URL violates SSRF guard, and allows loopback http when opted in', async () => {
    const { fetchImpl: blockedFetch, calls: blockedCalls } = captureFetch(200)
    const blockedAdapter = createExternalChannelAdapter(
      {
        id: 'ch-ssrf',
        preset: 'webhook',
        enabled: true,
        url: 'https://169.254.169.254/latest/meta-data/',
      },
      { fetchImpl: blockedFetch },
    )

    expect(blockedAdapter.getPublicSummary().configured).toBe(false)
    const blockedRes = await blockedAdapter.send(makeEvent())
    expect(blockedRes).toEqual({
      channelId: 'ch-ssrf',
      ok: false,
      errorCode: 'private-network-blocked',
    })
    expect(blockedCalls).toHaveLength(0)

    const { fetchImpl: loopFetch, calls: loopCalls } = captureFetch(200)
    const loopAdapter = createExternalChannelAdapter(
      {
        id: 'ch-loopback',
        preset: 'webhook',
        enabled: true,
        url: 'http://127.0.0.1:8787/hook',
      },
      { fetchImpl: loopFetch, allowLoopbackHttp: true },
    )

    expect(loopAdapter.getPublicSummary().configured).toBe(true)
    const loopRes = await loopAdapter.send(makeEvent())
    expect(loopRes).toEqual({ channelId: 'ch-loopback', ok: true, status: 200 })
    expect(loopCalls).toHaveLength(1)
  })

  it('still strips tool args / plan bodies for approval and plan-review events in summary mode', async () => {
    const { fetchImpl, calls } = captureFetch(200)
    const adapter = createExternalChannelAdapter(
      {
        id: 'ch-wait-summary',
        preset: 'webhook',
        enabled: true,
        url: 'https://hooks.example.com/wait',
        privacyMode: 'summary',
      },
      { fetchImpl },
    )

    await adapter.send(
      makeEvent({
        kind: 'approval',
        title: 'Release Task',
        preview: 'rm -rf /secret/args --token=CANARY_TOOL_ARG',
      }),
      { hideContentGlobal: false, locale: 'en' },
    )
    await adapter.send(
      makeEvent({
        kind: 'plan-review',
        title: 'Architecture Plan',
        preview: 'CONFIDENTIAL_PLAN_BODY_STEP_1',
      }),
      { hideContentGlobal: false, locale: 'en' },
    )

    expect(calls[0]!.body).not.toContain('CANARY_TOOL_ARG')
    expect(calls[1]!.body).not.toContain('CONFIDENTIAL_PLAN_BODY_STEP_1')
  })
})
