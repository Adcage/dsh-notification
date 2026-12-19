import { describe, expect, it } from 'vitest'
import type { OnlineEvent } from '../src/notification-event.ts'
import {
  ALLOWED_TEMPLATE_TOKENS,
  DEFAULT_PREVIEW_LENGTH,
  UNNAMED_SESSION_EN,
  UNNAMED_SESSION_ZH,
  buildNotificationContent,
  formatDuration,
  formatPreviewText,
  renderSafeTemplate,
  type BuildNotificationContentOptions,
  type ContentPrivacyOptions,
} from '../src/notification-content.ts'

function countGraphemes(text: string): number {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return Array.from(segmenter.segment(text)).length
}

function makeEvent(overrides: Partial<OnlineEvent> & Pick<OnlineEvent, 'kind'>): OnlineEvent {
  if (overrides.kind === 'question' || overrides.kind === 'approval' || overrides.kind === 'plan-review') {
    return {
      version: 1,
      eventId: 'v1:req-evt-1',
      sessionId: 'sess-secret-internal-id-999',
      occurredAt: 1700000000000,
      requestKey: 'req-1',
      ...overrides,
      kind: overrides.kind,
    }
  }
  return {
    version: 1,
    eventId: 'v1:turn-evt-1',
    sessionId: 'sess-secret-internal-id-999',
    occurredAt: 1700000000000,
    turn: 2,
    ...overrides,
    kind: overrides.kind,
  }
}

describe('T04: notification content formatting & privacy redaction', () => {
  it('exports expected constants', () => {
    expect(DEFAULT_PREVIEW_LENGTH).toBe(120)
    expect(UNNAMED_SESSION_ZH).toBe('未命名会话')
    expect(UNNAMED_SESSION_EN).toBe('Untitled session')
  })

  describe('formatPreviewText', () => {
    it('returns undefined for missing, blank, or markup-only text', () => {
      expect(formatPreviewText(undefined)).toBeUndefined()
      expect(formatPreviewText('')).toBeUndefined()
      expect(formatPreviewText('   \n\t  ')).toBeUndefined()
      expect(formatPreviewText('![screenshot](https://secret.example/img.png)')).toBeUndefined()
      expect(formatPreviewText('#   \n>   \n---')).toBeUndefined()
    })

    it('strips markdown images, links, angle-bracket URLs, and reference definitions without leaking URLs', () => {
      const raw = [
        '### 修复完成',
        '请查看 [登录修复报告](https://internal.example/secret/report?token=abc) 和 [文档][doc-ref]。',
        '![截图](https://cdn.example/private-shot.png)',
        '详情见 <https://hidden.example/private-url> 。',
        '',
        '[doc-ref]: https://ref.example/hidden-ref',
      ].join('\n')

      const formatted = formatPreviewText(raw)
      expect(formatted).toBeDefined()
      expect(formatted).toContain('修复完成')
      expect(formatted).toContain('登录修复报告')
      expect(formatted).toContain('文档')
      expect(formatted).not.toContain('https://')
      expect(formatted).not.toContain('internal.example')
      expect(formatted).not.toContain('cdn.example')
      expect(formatted).not.toContain('hidden.example')
      expect(formatted).not.toContain('ref.example')
      expect(formatted).not.toContain('截图')
      expect(formatted).not.toContain('###')
    })

    it('collapses fenced code blocks without leaking raw code dumps or backticks', () => {
      const raw = [
        '已完成接口改造：',
        '```typescript',
        'const secretApiKey = "sk-secret-dump-1234567890";',
        'export function hugeRawDump() { return secretApiKey; }',
        '```',
        '运行 `pnpm test` 全部通过。',
      ].join('\n')

      const formatted = formatPreviewText(raw)
      expect(formatted).toBeDefined()
      expect(formatted).toContain('已完成接口改造')
      expect(formatted).toContain('[代码]')
      expect(formatted).toContain('运行 pnpm test 全部通过。')
      expect(formatted).not.toContain('```')
      expect(formatted).not.toContain('`')
      expect(formatted).not.toContain('secretApiKey')
      expect(formatted).not.toContain('hugeRawDump')
    })

    it('strips markdown formatting, tables, lists, blockquotes, and collapses whitespace while keeping snake_case', () => {
      const raw = [
        '> **重要提示**：已更新 `auth_token_cache` 与 ~~旧逻辑~~。',
        '',
        '- 检查 _session_id_ 映射',
        '1. 验证 *全部* 场景',
        '',
        '| 模块 | 状态 |',
        '| --- | :---: |',
        '| 登录 | 通过 |',
      ].join('\n')

      const formatted = formatPreviewText(raw)
      expect(formatted).toBeDefined()
      expect(formatted).toContain('重要提示：已更新 auth_token_cache 与 旧逻辑。')
      expect(formatted).toContain('检查 session_id 映射')
      expect(formatted).toContain('验证 全部 场景')
      expect(formatted).toContain('模块 状态 登录 通过')
      expect(formatted).not.toContain('**')
      expect(formatted).not.toContain('~~')
      expect(formatted).not.toContain('---')
      expect(formatted).not.toContain('|')
      expect(formatted).not.toContain('\n')
      expect(formatted).not.toMatch(/\s{2,}/)
    })

    it('does not append ellipsis when cleaned text fits within maxLength', () => {
      const text = '已修复登录问题，12 项测试全部通过。'
      expect(formatPreviewText(text, text.length)).toBe(text)
      expect(formatPreviewText(text, 120)).toBe(text)
      expect(formatPreviewText(text, 120)?.endsWith('…')).toBe(false)
    })

    it('prefers truncating at sentence boundaries in the latter half and appends ellipsis only when truncated', () => {
      const zhText = '第一句已经验证完成并提交。第二句补充了非常长的后续细节说明文字用来触发截断逻辑。'
      // First sentence length is 13 chars; with maxLength=20, 13 >= 10 (50%) and < 20
      const zhResult = formatPreviewText(zhText, 20)
      expect(zhResult).toBe('第一句已经验证完成并提交。…')

      const enText = 'Version 0.2.3 passed all checks. Remaining background cleanup is still running for a long time.'
      // First sentence ends at "checks." (32 chars). With maxLength=50, 32 >= 25 (50%), and 0.2.3 is NOT treated as sentence end.
      const enResult = formatPreviewText(enText, 50)
      expect(enResult).toBe('Version 0.2.3 passed all checks.…')
    })

    it('truncates safely along grapheme clusters for emoji ZWJ sequences, combining diacritics, and CJK', () => {
      // Family ZWJ emoji is 1 grapheme cluster (11 UTF-16 code units)
      const zwjText = '测试👨‍👩‍👧‍👦完成👨‍👩‍👧‍👦继续执行更多步骤直到超出长度限制'
      const truncatedZwj = formatPreviewText(zwjText, 6)
      expect(truncatedZwj).toBeDefined()
      expect(truncatedZwj!.endsWith('…')).toBe(true)
      expect(countGraphemes(truncatedZwj!)).toBeLessThanOrEqual(6)
      // Must not contain lone surrogates or broken ZWJ joiners
      expect(truncatedZwj).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
      expect(truncatedZwj).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
      expect(truncatedZwj).toContain('👨‍👩‍👧‍👦')

      // Combining diacritics: e + U+0301 = 1 grapheme
      const combiningText = 'Cafe\u0301\u0327 test more text after boundary'
      const truncatedCombining = formatPreviewText(combiningText, 5)
      expect(truncatedCombining).toBe('Cafe\u0301\u0327…')
      expect(countGraphemes(truncatedCombining!)).toBeLessThanOrEqual(5)
    })
  })

  describe('formatDuration', () => {
    it('returns undefined for undefined or sub-second durations', () => {
      expect(formatDuration(undefined)).toBeUndefined()
      expect(formatDuration(0)).toBeUndefined()
      expect(formatDuration(999)).toBeUndefined()
      expect(formatDuration(-500)).toBeUndefined()
    })

    it('formats seconds, minutes, and hours with units in zh and en', () => {
      expect(formatDuration(5000, 'zh')).toBe('5 秒')
      expect(formatDuration(5000, 'en')).toBe('5s')

      expect(formatDuration(156_000, 'zh')).toBe('2 分 36 秒')
      expect(formatDuration(156_000, 'en')).toBe('2m 36s')

      expect(formatDuration(3900_000, 'zh')).toBe('1 小时 5 分')
      expect(formatDuration(3900_000, 'en')).toBe('1h 5m')

      expect(formatDuration(3600_000, 'zh')).toBe('1 小时')
      expect(formatDuration(3600_000, 'en')).toBe('1h')
    })
  })

  describe('buildNotificationContent', () => {
    const defaultOptions: ContentPrivacyOptions = {
      hideContent: false,
      showWorkspaceName: true,
      showPreview: true,
      previewLength: 120,
      locale: 'zh',
    }

    it('builds deterministic tag from eventId without leaking title, body, or path', () => {
      const event = makeEvent({
        kind: 'completed',
        title: '登录修复',
        workspaceName: 'dsh-web',
        preview: '完成修复',
      })
      const formatted = buildNotificationContent(event, defaultOptions)
      expect(formatted.tag).toBe(`dsh-notification:${event.eventId}`)
    })

    it('falls back to localized unnamed session label and never sessionId when title is missing', () => {
      const event = makeEvent({ kind: 'completed', preview: '已完成。' })
      const zhRes = buildNotificationContent(event, { ...defaultOptions, locale: 'zh' })
      const enRes = buildNotificationContent(event, { ...defaultOptions, locale: 'en' })

      expect(zhRes.title).toBe(`${UNNAMED_SESSION_ZH} · 回答完成`)
      expect(enRes.title).toBe(`${UNNAMED_SESSION_EN} · Response completed`)
      expect(JSON.stringify(zhRes)).not.toContain(event.sessionId)
      expect(JSON.stringify(enRes)).not.toContain(event.sessionId)
    })

    it('handles all 6 event kinds in zh and en', () => {
      const kinds: Array<{
        kind: OnlineEvent['kind']
        zhLabel: string
        enLabel: string
        preview?: string
      }> = [
        { kind: 'completed', zhLabel: '回答完成', enLabel: 'Response completed', preview: '已修复登录问题。' },
        { kind: 'failed', zhLabel: '执行失败', enLabel: 'Execution failed', preview: '连接目标服务超时。' },
        { kind: 'stopped', zhLabel: '已主动停止', enLabel: 'Stopped', preview: '不应显示停止正文' },
        { kind: 'question', zhLabel: '等待你回答', enLabel: 'Waiting for your answer', preview: '是否保留现有配置？' },
        { kind: 'approval', zhLabel: '等待你批准操作', enLabel: 'Waiting for approval', preview: 'rm -rf /secret/cmd' },
        { kind: 'plan-review', zhLabel: '等待你审阅计划', enLabel: 'Waiting for plan review', preview: '完整计划全文内容' },
      ]

      for (const item of kinds) {
        const event = makeEvent({
          kind: item.kind,
          title: '核心重构',
          workspaceName: '客户端',
          preview: item.preview,
          durationMs: 156_000,
        })

        const zhRes = buildNotificationContent(event, { ...defaultOptions, locale: 'zh' })
        expect(zhRes.title).toBe(`核心重构 · ${item.zhLabel}`)
        expect(zhRes.body).toContain('客户端 · 2 分 36 秒')

        const enRes = buildNotificationContent(event, { ...defaultOptions, locale: 'en' })
        expect(enRes.title).toBe(`核心重构 · ${item.enLabel}`)
        expect(enRes.body).toContain('客户端 · 2m 36s')
      }

      // Stopped must never show as completed or failed
      const stopped = buildNotificationContent(
        makeEvent({ kind: 'stopped', title: 'S1', preview: 'ignored' }),
        defaultOptions,
      )
      expect(stopped.body).toBe('本轮回答已主动停止。')
      expect(stopped.body).not.toContain('ignored')
      expect(stopped.title).not.toContain('完成')
      expect(stopped.title).not.toContain('失败')
    })

    it('renders status-only fallback when completed event has empty or markup-only final answer', () => {
      const event = makeEvent({
        kind: 'completed',
        title: '空正文测试',
        preview: '![only-image](https://secret.example/x.png)',
      })
      const zhRes = buildNotificationContent(event, { ...defaultOptions, locale: 'zh' })
      const enRes = buildNotificationContent(event, { ...defaultOptions, locale: 'en' })

      expect(zhRes.body).toBe('本轮回答已完成。')
      expect(enRes.body).toBe('This turn is completed.')
      expect(zhRes.body).not.toContain('secret.example')
    })

    it('redacts unsafe failure previews (stack trace, credentials, full paths) to generic failure copy', () => {
      const unsafePreviews = [
        'Error: ENOENT at Object.<anonymous> (C:\\Users\\alice\\secret\\app.ts:42:10)',
        'Request failed with Bearer sk-ant-secret1234567890abcdef',
        'Traceback (most recent call last):\n  File "/home/alice/repo/main.py", line 12',
        'Database password=super-secret-pass failed',
      ]

      for (const unsafe of unsafePreviews) {
        const event = makeEvent({ kind: 'failed', title: '测试', preview: unsafe })
        const res = buildNotificationContent(event, { ...defaultOptions, locale: 'zh' })
        expect(res.body).toBe('本次执行未完成，请回到会话查看。')
      }

      const safeEvent = makeEvent({
        kind: 'failed',
        title: '测试',
        preview: '构建超时，请检查依赖下载状态。',
      })
      const safeRes = buildNotificationContent(safeEvent, { ...defaultOptions, locale: 'zh' })
      expect(safeRes.body).toBe('构建超时，请检查依赖下载状态。')
    })

    it('never leaks sentinel markers under hideContent, showPreview=false, showWorkspaceName=false, or approval/plan-review', () => {
      const SENTINEL_TITLE = 'SENTINEL_SECRET_TITLE_XYZ'
      const SENTINEL_WORKSPACE = 'SENTINEL_SECRET_WORKSPACE_XYZ'
      const SENTINEL_PREVIEW = 'SENTINEL_SECRET_PREVIEW_XYZ'
      const SENTINEL_SESSION = 'SENTINEL_SECRET_SESSION_XYZ'

      const allKinds: OnlineEvent['kind'][] = [
        'completed',
        'failed',
        'stopped',
        'question',
        'approval',
        'plan-review',
      ]

      // 1. hideContent: true -> none of title, workspace, preview, sessionId may appear anywhere
      for (const kind of allKinds) {
        for (const locale of ['zh', 'en'] as const) {
          const event = makeEvent({
            kind,
            sessionId: SENTINEL_SESSION,
            title: SENTINEL_TITLE,
            workspaceName: SENTINEL_WORKSPACE,
            preview: SENTINEL_PREVIEW,
            durationMs: 65_000,
          })
          const out = buildNotificationContent(event, {
            hideContent: true,
            showWorkspaceName: true,
            showPreview: true,
            previewLength: 120,
            locale,
          })
          const serialized = JSON.stringify(out)
          expect(serialized).not.toContain(SENTINEL_TITLE)
          expect(serialized).not.toContain(SENTINEL_WORKSPACE)
          expect(serialized).not.toContain(SENTINEL_PREVIEW)
          expect(serialized).not.toContain(SENTINEL_SESSION)
          expect(out.tag).toBe(`dsh-notification:${event.eventId}`)
        }
      }

      // 2. showPreview: false -> preview sentinel never appears for any event kind
      for (const kind of allKinds) {
        const event = makeEvent({
          kind,
          sessionId: SENTINEL_SESSION,
          title: SENTINEL_TITLE,
          workspaceName: SENTINEL_WORKSPACE,
          preview: SENTINEL_PREVIEW,
        })
        const out = buildNotificationContent(event, {
          hideContent: false,
          showWorkspaceName: true,
          showPreview: false,
          previewLength: 120,
          locale: 'zh',
        })
        const serialized = JSON.stringify(out)
        expect(serialized).not.toContain(SENTINEL_PREVIEW)
        expect(serialized).not.toContain(SENTINEL_SESSION)
        if (kind === 'question') {
          expect(out.body.split('\n')[0]).toBe('有一个问题等你回答。')
        }
      }

      // 3. showWorkspaceName: false -> workspace sentinel never appears
      const noWsEvent = makeEvent({
        kind: 'completed',
        sessionId: SENTINEL_SESSION,
        title: SENTINEL_TITLE,
        workspaceName: SENTINEL_WORKSPACE,
        preview: SENTINEL_PREVIEW,
        durationMs: 5000,
      })
      const noWsOut = buildNotificationContent(noWsEvent, {
        hideContent: false,
        showWorkspaceName: false,
        showPreview: true,
        previewLength: 120,
        locale: 'zh',
      })
      expect(JSON.stringify(noWsOut)).not.toContain(SENTINEL_WORKSPACE)
      expect(noWsOut.body).toContain('5 秒')

      // 4. approval and plan-review NEVER show preview even when showPreview: true
      for (const restrictedKind of ['approval', 'plan-review'] as const) {
        const restrictedEvent = makeEvent({
          kind: restrictedKind,
          sessionId: SENTINEL_SESSION,
          title: SENTINEL_TITLE,
          workspaceName: SENTINEL_WORKSPACE,
          preview: SENTINEL_PREVIEW,
        })
        const restrictedOut = buildNotificationContent(restrictedEvent, {
          hideContent: false,
          showWorkspaceName: true,
          showPreview: true,
          previewLength: 120,
          locale: 'zh',
        })
        expect(JSON.stringify(restrictedOut)).not.toContain(SENTINEL_PREVIEW)
      }
    })
  })
})

describe('Phase 08: safe custom notification templates', () => {
  it('exports ALLOWED_TEMPLATE_TOKENS with the exact 5 safe variables', () => {
    expect(ALLOWED_TEMPLATE_TOKENS).toEqual([
      'session',
      'event',
      'workspace',
      'duration',
      'preview',
    ])
  })

  describe('renderSafeTemplate', () => {
    it('replaces allowed tokens in a single pass and never double-expands substituted values', () => {
      const rendered = renderSafeTemplate('[{workspace}] {session} - {event}\n{preview} ({duration})', {
        workspace: 'dsh-app',
        session: '登录修复',
        event: '回答完成',
        duration: '12 秒',
        preview: '输出包含 {session} 和 {workspace} 以及 $& $1 字符',
      })

      expect(rendered).toBe(
        '[dsh-app] 登录修复 - 回答完成\n输出包含 {session} 和 {workspace} 以及 $& $1 字符 (12 秒)',
      )
    })

    it('ignores unknown or prototype tokens and collapses excess whitespace and blank lines', () => {
      const rendered = renderSafeTemplate('  {session}   \n\n\n  {workspace}  \t  {unknown}  \n\n', {
        session: '重构',
        workspace: '',
      })
      expect(rendered).toBe('重构\n{unknown}')
    })

    it('returns undefined when template is blank or empty after substitution', () => {
      expect(renderSafeTemplate('', { session: 'A' })).toBeUndefined()
      expect(renderSafeTemplate('   \n\t  ', { session: 'A' })).toBeUndefined()
      expect(renderSafeTemplate('{workspace} {duration}', { workspace: '', duration: '' })).toBeUndefined()
      expect(renderSafeTemplate('{preview}', {})).toBeUndefined()
    })
  })

  describe('buildNotificationContent with custom templates', () => {
    const baseOptions: BuildNotificationContentOptions = {
      hideContent: false,
      showWorkspaceName: true,
      showPreview: true,
      previewLength: 120,
      locale: 'zh',
    }

    it('renders custom titleTemplate and bodyTemplate with allowed fields', () => {
      const event = makeEvent({
        kind: 'completed',
        title: '权限排查',
        workspaceName: 'dsh-notification',
        preview: '已完成全部检查。',
        durationMs: 25_000,
      })

      const out = buildNotificationContent(event, {
        ...baseOptions,
        titleTemplate: '[{workspace}] {session} ({event})',
        bodyTemplate: '{preview}\n耗时：{duration}',
      })

      expect(out.title).toBe('[dsh-notification] 权限排查 (回答完成)')
      expect(out.body).toBe('已完成全部检查。\n耗时：25 秒')
    })

    it('CRITICAL: completely ignores titleTemplate and bodyTemplate when hideContent is true', () => {
      const event = makeEvent({
        kind: 'completed',
        title: 'SECRET_TITLE',
        workspaceName: 'SECRET_WORKSPACE',
        preview: 'SECRET_PREVIEW',
        durationMs: 30_000,
      })

      const out = buildNotificationContent(event, {
        ...baseOptions,
        hideContent: true,
        titleTemplate: 'CUSTOM_LITERAL {session} {workspace}',
        bodyTemplate: 'CUSTOM_BODY {preview} {duration}',
      })

      expect(out.title).toBe('DSH · 有新的回答')
      expect(out.body).toBe('打开 DSH 查看详情。')
      const serialized = JSON.stringify(out)
      expect(serialized).not.toContain('CUSTOM_LITERAL')
      expect(serialized).not.toContain('CUSTOM_BODY')
      expect(serialized).not.toContain('SECRET_TITLE')
      expect(serialized).not.toContain('SECRET_WORKSPACE')
      expect(serialized).not.toContain('SECRET_PREVIEW')
    })

    it('blocks disallowed workspace/preview and falls back to default when template renders empty', () => {
      const event = makeEvent({
        kind: 'completed',
        title: '测试会话',
        workspaceName: 'HIDDEN_WS',
        preview: 'HIDDEN_PREVIEW',
        durationMs: 10_000,
      })

      const out = buildNotificationContent(event, {
        ...baseOptions,
        showWorkspaceName: false,
        showPreview: false,
        titleTemplate: '{workspace}',
        bodyTemplate: '{preview}',
      })

      // Empty rendered templates fall back to default title/body without leaking disallowed fields
      expect(out.title).toBe('测试会话 · 回答完成')
      expect(out.body).toBe('本轮回答已完成。\n10 秒')
      expect(JSON.stringify(out)).not.toContain('HIDDEN_WS')
      expect(JSON.stringify(out)).not.toContain('HIDDEN_PREVIEW')
    })

    it('never leaks approval, plan-review, stopped, or unsafe failed previews into {preview}', () => {
      const restrictedCases: Array<{ kind: OnlineEvent['kind']; preview: string }> = [
        { kind: 'approval', preview: 'rm -rf /secret/path' },
        { kind: 'plan-review', preview: 'SECRET_PLAN_BODY' },
        { kind: 'stopped', preview: 'SECRET_STOPPED_BODY' },
        { kind: 'failed', preview: 'Error: Bearer sk-secret-token-1234567890' },
      ]

      for (const item of restrictedCases) {
        const out = buildNotificationContent(
          makeEvent({
            kind: item.kind,
            title: '安全会话',
            workspaceName: 'repo',
            preview: item.preview,
          }),
          {
            ...baseOptions,
            bodyTemplate: '{preview}',
          },
        )
        expect(JSON.stringify(out)).not.toContain(item.preview)
      }
    })

    it('prevents double expansion when event preview contains {session} or {workspace}', () => {
      const event = makeEvent({
        kind: 'completed',
        title: 'REAL_SESSION_NAME',
        workspaceName: 'REAL_WS_NAME',
        preview: '模板示例：{session} / {workspace}',
      })

      const out = buildNotificationContent(event, {
        ...baseOptions,
        bodyTemplate: '{preview}',
      })

      expect(out.body).toBe('模板示例：{session} / {workspace}')
      expect(out.body).not.toContain('REAL_SESSION_NAME')
      expect(out.body).not.toContain('REAL_WS_NAME')
    })
  })
})
