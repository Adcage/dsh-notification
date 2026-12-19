/**
 * Safe notification content formatting, local Markdown cleanup,
 * grapheme-safe truncation, and privacy redaction.
 *
 * Kept dependency-free so both the host and browser halves share identical
 * formatting and redaction behavior.
 */

import type { NotificationEventKind, OnlineEvent } from './notification-event.ts'

export const DEFAULT_PREVIEW_LENGTH = 120
export const UNNAMED_SESSION_ZH = '未命名会话'
export const UNNAMED_SESSION_EN = 'Untitled session'

export const ALLOWED_TEMPLATE_TOKENS = [
  'session',
  'event',
  'workspace',
  'duration',
  'preview',
] as const
export type AllowedTemplateToken = (typeof ALLOWED_TEMPLATE_TOKENS)[number]

export interface ContentPrivacyOptions {
  readonly hideContent: boolean
  readonly showWorkspaceName: boolean
  readonly showPreview: boolean
  readonly previewLength: number
  readonly locale?: 'zh' | 'en'
  readonly titleTemplate?: string
  readonly bodyTemplate?: string
}

export type BuildNotificationContentOptions = ContentPrivacyOptions

export interface FormattedNotification {
  readonly title: string
  readonly body: string
  readonly tag: string
}

type Locale = 'zh' | 'en'

const EVENT_LABELS: Record<Locale, Record<NotificationEventKind, string>> = {
  zh: {
    completed: '回答完成',
    failed: '执行失败',
    stopped: '已主动停止',
    question: '等待你回答',
    approval: '等待你批准操作',
    'plan-review': '等待你审阅计划',
  },
  en: {
    completed: 'Response completed',
    failed: 'Execution failed',
    stopped: 'Stopped',
    question: 'Waiting for your answer',
    approval: 'Waiting for approval',
    'plan-review': 'Waiting for plan review',
  },
}

const GENERIC_HIDDEN_TITLES: Record<Locale, Record<NotificationEventKind, string>> = {
  zh: {
    completed: 'DSH · 有新的回答',
    failed: 'DSH · 新的会话提醒',
    stopped: 'DSH · 新的会话提醒',
    question: 'DSH · 等待处理',
    approval: 'DSH · 等待处理',
    'plan-review': 'DSH · 等待处理',
  },
  en: {
    completed: 'DSH · New response',
    failed: 'DSH · New session alert',
    stopped: 'DSH · New session alert',
    question: 'DSH · Action needed',
    approval: 'DSH · Action needed',
    'plan-review': 'DSH · Action needed',
  },
}

const GENERIC_BODY: Record<Locale, Record<NotificationEventKind, string>> = {
  zh: {
    completed: '本轮回答已完成。',
    failed: '本次执行未完成，请回到会话查看。',
    stopped: '本轮回答已主动停止。',
    question: '有一个问题等你回答。',
    approval: '有一个操作需要你回到会话确认。',
    'plan-review': '有一份计划等待你在会话中审阅。',
  },
  en: {
    completed: 'This turn is completed.',
    failed: 'Execution failed. Open the session to inspect.',
    stopped: 'This turn was stopped by you.',
    question: 'A question is waiting for your answer.',
    approval: 'An action is waiting for your approval in the session.',
    'plan-review': 'A plan is waiting for your review in the session.',
  },
}

const HIDDEN_BODY: Record<Locale, string> = {
  zh: '打开 DSH 查看详情。',
  en: 'Open DSH to view details.',
}

const CODE_PLACEHOLDER = '[代码]'
const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?:\s*:?-{2,}:?\s*)?\|?\s*$/
const SINGLE_COL_TABLE_SEP_RE = /^\s*\|\s*:?-{2,}:?\s*\|\s*$/
const HORIZONTAL_RULE_RE = /^\s*(?:[-*_]\s*){3,}$/
const REF_LINK_DEF_RE = /^\s*\[[^\]]+\]:\s*\S+.*$/

const UNSAFE_FAILURE_PATTERNS: readonly RegExp[] = [
  /\bat\s+[^\s]+\s*\([^)]*:\d+:\d+\)/,
  /^\s*at\s+\S+/m,
  /Traceback \(most recent call last\)/i,
  /File ".*", line \d+/i,
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError|Error|UnhandledPromiseRejection)\s*:/,
  /\bE(?:NOENT|ACCES|PERM|CONNREFUSED|TIMEDOUT|ADDRINUSE)\b/,
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/,
  /\bxox[baprs]-[A-Za-z0-9-]+/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._+/=-]{6,}/i,
  /\b(?:api[_-]?key|secret|token|password|passwd|credential|private[_-]?key|authorization)\s*[:=]\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /[?&](?:token|key|secret|password|auth|sig)=/i,
  /[A-Za-z]:\\[^\s]+/,
  /(?:^|\s)\/(?:Users|home|var|etc|tmp|srv|opt|usr)\/[^\s]+/,
]

function isSafeFailureSummary(text: string): boolean {
  return !UNSAFE_FAILURE_PATTERNS.some((pattern) => pattern.test(text))
}

function splitGraphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    return Array.from(segmenter.segment(text), (entry) => entry.segment)
  }
  return Array.from(text)
}

function isTableSeparatorLine(line: string): boolean {
  return TABLE_SEPARATOR_RE.test(line) || SINGLE_COL_TABLE_SEP_RE.test(line)
}

function stripFencedCodeBlocks(lines: readonly string[]): string[] {
  const result: string[] = []
  let activeFence: { readonly char: '`' | '~'; readonly length: number } | null = null

  for (const line of lines) {
    if (activeFence) {
      const closeMatch = line.match(/^\s*(`{3,}|~{3,})\s*$/)
      const marker = closeMatch?.[1]
      if (marker && marker[0] === activeFence.char && marker.length >= activeFence.length) {
        activeFence = null
      }
      continue
    }

    const openMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    const marker = openMatch?.[1]
    if (marker) {
      const fenceChar = marker[0] as '`' | '~'
      const rest = openMatch?.[2] ?? ''
      const sameLineCloseRe = new RegExp(`${fenceChar}{${marker.length},}\\s*$`)
      if (rest.trim().length > 0 && sameLineCloseRe.test(rest) && !rest.startsWith(fenceChar)) {
        result.push(CODE_PLACEHOLDER)
        continue
      }
      activeFence = { char: fenceChar, length: marker.length }
      result.push(CODE_PLACEHOLDER)
      continue
    }

    result.push(line)
  }

  return result
}

function stripMarkdownToPlainText(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, '\n')
  const rawLines = stripFencedCodeBlocks(normalized.split('\n'))

  const processedLines: string[] = []
  for (let i = 0; i < rawLines.length; i += 1) {
    let line = rawLines[i] ?? ''

    if (REF_LINK_DEF_RE.test(line)) continue
    if (isTableSeparatorLine(line)) continue
    if (HORIZONTAL_RULE_RE.test(line)) continue

    // Strip blockquotes, headings, and list markers at the start of the line
    line = line.replace(/^\s*(?:>\s*)+/, '')
    line = line.replace(/^\s*#{1,6}\s+(.*?)(?:\s+#+\s*)?$/, '$1')
    line = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')

    // Collapse table row pipes into spaces when line is part of a table
    const nextLine = rawLines[i + 1]
    const prevLine = rawLines[i - 1]
    const looksLikeTableRow =
      /^\s*\|/.test(line) ||
      /\|.*\|/.test(line) ||
      (line.includes('|') &&
        ((nextLine !== undefined && isTableSeparatorLine(nextLine)) ||
          (prevLine !== undefined && isTableSeparatorLine(prevLine))))
    if (looksLikeTableRow) {
      line = line.replace(/\|/g, ' ')
    }

    processedLines.push(line)
  }

  let text = processedLines.join(' ')

  // Strip images before links so ![alt](url) does not leave '!' behind
  text = text.replace(/!\[[^\]]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '')
  text = text.replace(/!\[[^\]]*\]\[[^\]]*\]/g, '')

  // Replace links with their visible label only
  text = text.replace(/\[([^\]]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')

  // Strip angle-bracket autolinks
  text = text.replace(/<(?:https?:\/\/|mailto:)[^>\s]+>/gi, '')

  // Unwrap inline code and escaped punctuation
  text = text.replace(/`+([^`\n]+?)`+/g, '$1')
  text = text.replace(/`/g, '')
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, '$1')

  // Strip strikethrough, bold, and italic markers without breaking snake_case
  text = text.replace(/~~([^~\n]+?)~~/g, '$1')
  text = text.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '$1')
  text = text.replace(/___([^_\n]+?)___/g, '$1')
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '$1')
  text = text.replace(/__([^_\n]+?)__/g, '$1')
  text = text.replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?=[^\w*]|$)/g, '$1$2')
  text = text.replace(
    /(?<![A-Za-z0-9_])_([^\s_](?:[^\n]*?[^\s_])?)_(?![A-Za-z0-9_])/g,
    '$1',
  )

  return text.replace(/\s+/g, ' ').trim()
}

const CJK_SENTENCE_END_SET: ReadonlySet<string> = new Set(['。', '！', '？', '；', ';'])
const ASCII_SENTENCE_END_SET: ReadonlySet<string> = new Set(['.', '!', '?'])

function findSentenceBoundary(graphemes: readonly string[], budget: number, minBoundary: number): number | undefined {
  for (let i = budget - 1; i >= minBoundary; i -= 1) {
    const ch = graphemes[i]
    if (!ch) continue
    if (CJK_SENTENCE_END_SET.has(ch)) {
      return i + 1
    }
    if (ASCII_SENTENCE_END_SET.has(ch) && graphemes[i + 1] === ' ') {
      return i + 1
    }
  }
  return undefined
}

/**
 * Clean Markdown locally without calling any LLM or external service,
 * and truncate safely by grapheme clusters (preferring sentence boundaries).
 */
export function formatPreviewText(
  rawText: string | undefined,
  maxLength = DEFAULT_PREVIEW_LENGTH,
): string | undefined {
  if (rawText === undefined) return undefined
  if (!Number.isFinite(maxLength) || maxLength <= 0) return undefined

  const limit = Math.floor(maxLength)
  const cleaned = stripMarkdownToPlainText(rawText)
  if (cleaned.length === 0) return undefined

  const graphemes = splitGraphemes(cleaned)
  if (graphemes.length <= limit) {
    return cleaned
  }

  if (limit === 1) {
    return '…'
  }

  const budget = limit - 1
  const minBoundary = Math.ceil(limit * 0.5)
  const boundary = findSentenceBoundary(graphemes, budget, minBoundary)
  const cutIndex = boundary ?? budget

  const head = graphemes.slice(0, cutIndex).join('').trimEnd()
  return head.length > 0 ? `${head}…` : '…'
}

/**
 * Format duration with explicit units in the target locale; returns undefined below 1 second.
 */
export function formatDuration(
  durationMs: number | undefined,
  locale: Locale = 'zh',
): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 1000) {
    return undefined
  }

  const totalSeconds = Math.floor(durationMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    if (locale === 'en') {
      return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
    }
    return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`
  }

  if (minutes > 0) {
    if (locale === 'en') {
      return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
    }
    return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`
  }

  return locale === 'en' ? `${seconds}s` : `${seconds} 秒`
}

function resolvePrimaryBodyLine(
  event: OnlineEvent,
  options: ContentPrivacyOptions,
  locale: Locale,
): string {
  switch (event.kind) {
    case 'completed': {
      if (!options.showPreview) return GENERIC_BODY[locale].completed
      const preview = formatPreviewText(event.preview, options.previewLength)
      return preview ?? GENERIC_BODY[locale].completed
    }
    case 'failed': {
      if (!options.showPreview || event.preview === undefined) {
        return GENERIC_BODY[locale].failed
      }
      const preview = formatPreviewText(event.preview, options.previewLength)
      if (!preview || !isSafeFailureSummary(event.preview) || !isSafeFailureSummary(preview)) {
        return GENERIC_BODY[locale].failed
      }
      return preview
    }
    case 'question': {
      if (!options.showPreview) return GENERIC_BODY[locale].question
      const preview = formatPreviewText(event.preview, options.previewLength)
      return preview ?? GENERIC_BODY[locale].question
    }
    case 'approval':
      return GENERIC_BODY[locale].approval
    case 'plan-review':
      return GENERIC_BODY[locale]['plan-review']
    case 'stopped':
      return GENERIC_BODY[locale].stopped
  }
}

const SAFE_TEMPLATE_TOKEN_RE = /\{(session|event|workspace|duration|preview)\}/g

/**
 * Render a user-supplied notification template in a single pass.
 *
 * Replaces ONLY literal `{session}`, `{event}`, `{workspace}`, `{duration}`, and
 * `{preview}` tokens so substituted text containing token-like strings is NEVER
 * double-expanded. Collapses excess spaces and blank lines cleanly, returning
 * `undefined` if nothing non-empty remains.
 */
export function renderSafeTemplate(
  template: string,
  variables: Partial<Record<(typeof ALLOWED_TEMPLATE_TOKENS)[number], string>>,
): string | undefined {
  if (typeof template !== 'string') return undefined

  const replaced = template.replace(SAFE_TEMPLATE_TOKEN_RE, (_match, token: string) => {
    const value = variables[token as AllowedTemplateToken]
    return typeof value === 'string' ? value : ''
  })

  const cleanedLines = replaced
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)

  if (cleanedLines.length === 0) return undefined
  return cleanedLines.join('\n')
}

function resolveSafeTemplatePreview(
  event: OnlineEvent,
  options: BuildNotificationContentOptions,
): string {
  if (!options.showPreview) return ''
  switch (event.kind) {
    case 'completed':
    case 'question':
      return formatPreviewText(event.preview, options.previewLength) ?? ''
    case 'failed': {
      if (event.preview === undefined) return ''
      const preview = formatPreviewText(event.preview, options.previewLength)
      if (!preview || !isSafeFailureSummary(event.preview) || !isSafeFailureSummary(preview)) {
        return ''
      }
      return preview
    }
    case 'approval':
    case 'plan-review':
    case 'stopped':
      return ''
  }
}

/**
 * Assemble a privacy-compliant notification payload from a validated OnlineEvent.
 */
export function buildNotificationContent(
  event: OnlineEvent,
  options: BuildNotificationContentOptions,
): FormattedNotification {
  const locale: Locale = options.locale ?? 'zh'
  const tag = `dsh-notification:${event.eventId}`

  // CRITICAL PRIVACY INVARIANT: hideContent ignores custom templates completely.
  if (options.hideContent) {
    return {
      title: GENERIC_HIDDEN_TITLES[locale][event.kind],
      body: HIDDEN_BODY[locale],
      tag,
    }
  }

  const sessionName =
    event.title?.trim() || (locale === 'en' ? UNNAMED_SESSION_EN : UNNAMED_SESSION_ZH)
  const eventLabel = EVENT_LABELS[locale][event.kind]
  const defaultTitle = `${sessionName} · ${eventLabel}`

  const primaryLine = resolvePrimaryBodyLine(event, options, locale)
  const workspaceName = options.showWorkspaceName ? event.workspaceName?.trim() : undefined
  const durationText = formatDuration(event.durationMs, locale)
  const metaLine = [workspaceName, durationText].filter(Boolean).join(' · ')
  const defaultBody = metaLine ? `${primaryLine}\n${metaLine}` : primaryLine

  const hasCustomTitle =
    typeof options.titleTemplate === 'string' && options.titleTemplate.trim().length > 0
  const hasCustomBody =
    typeof options.bodyTemplate === 'string' && options.bodyTemplate.trim().length > 0

  if (!hasCustomTitle && !hasCustomBody) {
    return { title: defaultTitle, body: defaultBody, tag }
  }

  const templateVariables: Record<AllowedTemplateToken, string> = {
    session: sessionName,
    event: eventLabel,
    workspace: workspaceName ?? '',
    duration: durationText ?? '',
    preview: resolveSafeTemplatePreview(event, options),
  }

  const title = hasCustomTitle
    ? (renderSafeTemplate(options.titleTemplate!, templateVariables) ?? defaultTitle)
    : defaultTitle
  const body = hasCustomBody
    ? (renderSafeTemplate(options.bodyTemplate!, templateVariables) ?? defaultBody)
    : defaultBody

  return { title, body, tag }
}
