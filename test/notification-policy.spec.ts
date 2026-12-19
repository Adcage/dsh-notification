import { describe, expect, it } from 'vitest'
import type { MinimalOnlineEvent, NotificationEventKind, OnlineEvent } from '../src/notification-event.ts'
import {
  CLICK_BEHAVIOR_VALUES,
  DEFAULT_EVENT_RULES,
  DEFAULT_PREVIEW_LENGTH,
  DEFAULT_QUIET_HOURS,
  DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  EVENT_NOTIFY_MODES,
  NOTIFY_WHEN_VALUES,
  evaluateNotificationPolicy,
  isWithinQuietHours,
  normalizeSharedDefaults,
  parseTimeMinutes,
  resolveEffectiveNotificationPolicy,
  type ClickBehavior,
  type CrossDeviceCompensationConfig,
  type DeviceForegroundState,
  type DevicePreferenceOverrides,
  type NotifyWhen,
  type PolicyEvaluationInput,
  type QuietHoursRule,
  type ScopeNotificationOverride,
  type SharedNotificationDefaults,
} from '../src/notification-policy.ts'

function makeEvent(kind: NotificationEventKind = 'completed'): MinimalOnlineEvent {
  if (kind === 'completed' || kind === 'failed' || kind === 'stopped') {
    return {
      version: 1,
      eventId: `v1:evt-${kind}`,
      sessionId: 'sess-target',
      kind,
      turn: 1,
      occurredAt: 1_700_000_000_000,
    }
  }
  return {
    version: 1,
    eventId: `v1:evt-${kind}`,
    sessionId: 'sess-target',
    kind,
    requestKey: `req-${kind}`,
    occurredAt: 1_700_000_000_000,
  }
}

function makeInput(overrides: Partial<PolicyEvaluationInput> = {}): PolicyEvaluationInput {
  return {
    event: makeEvent('completed'),
    deviceEnabled: true,
    permission: 'granted',
    scopeReady: true,
    hasSessionAccess: true,
    eventActive: true,
    foregroundState: 'viewing-other-session',
    sharedDefaults: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
    ...overrides,
  }
}

describe('T05: notification policy, defaults, and inheritance', () => {
  describe('defaults and enum exports', () => {
    it('exports exact spec defaults matching §3.3 and design §3–4', () => {
      expect(NOTIFY_WHEN_VALUES).toEqual(['always', 'not-viewing-session', 'not-using-dsh', 'off'])
      expect(EVENT_NOTIFY_MODES).toEqual(['follow', 'always', 'not-viewing-session', 'not-using-dsh', 'off'])
      expect(CLICK_BEHAVIOR_VALUES).toEqual([
        'reuse-session-tab',
        'reuse-recent-dsh-tab',
        'always-new-tab',
      ])
      expect(DEFAULT_PREVIEW_LENGTH).toBe(120)
      expect(DEFAULT_EVENT_RULES).toEqual({
        completed: 'follow',
        failed: 'always',
        question: 'always',
        approval: 'always',
        'plan-review': 'always',
        stopped: 'off',
      })
      expect(DEFAULT_SHARED_NOTIFICATION_DEFAULTS).toEqual({
        when: 'not-viewing-session',
        showWorkspaceName: true,
        showPreview: true,
        previewLength: 120,
        hideContent: false,
        clickBehavior: 'reuse-session-tab',
        events: DEFAULT_EVENT_RULES,
      })
    })
  })

  describe('normalizeSharedDefaults', () => {
    it('accepts empty or partial valid host config as reliable and clamps previewLength to 20..500', () => {
      expect(normalizeSharedDefaults({})).toEqual({
        value: DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        reliable: true,
      })

      const low = normalizeSharedDefaults({
        when: 'not-using-dsh',
        showPreview: false,
        previewLength: 5,
        clickBehavior: 'always-new-tab',
        events: { completed: 'always', stopped: 'follow' },
      })
      expect(low.reliable).toBe(true)
      expect(low.value).toEqual({
        when: 'not-using-dsh',
        showWorkspaceName: true,
        showPreview: false,
        previewLength: 20,
        hideContent: false,
        clickBehavior: 'always-new-tab',
        events: {
          ...DEFAULT_EVENT_RULES,
          completed: 'always',
          stopped: 'follow',
        },
      })

      const high = normalizeSharedDefaults({ previewLength: 999 })
      expect(high.reliable).toBe(true)
      expect(high.value.previewLength).toBe(500)
    })

    it('never throws on malformed, missing, or throwing config and marks reliable=false', () => {
      const throwingConfig = {}
      Object.defineProperty(throwingConfig, 'when', {
        enumerable: true,
        get() {
          throw new Error('boom')
        },
      })

      const invalidInputs: unknown[] = [
        undefined,
        null,
        'not-an-object',
        42,
        [],
        throwingConfig,
        { when: 'smart-mode' },
        { showWorkspaceName: 'yes' },
        { showPreview: 1 },
        { hideContent: null },
        { previewLength: Number.NaN },
        { previewLength: Number.POSITIVE_INFINITY },
        { previewLength: '120' },
        { clickBehavior: 'open-popup' },
        { events: 'invalid' },
        { events: { completed: 'invalid-mode' } },
      ]

      for (const raw of invalidInputs) {
        const res = normalizeSharedDefaults(raw)
        expect(res.reliable, `expected unreliable for ${String(raw)}`).toBe(false)
        expect(res.value.previewLength).toBeGreaterThanOrEqual(20)
        expect(res.value.previewLength).toBeLessThanOrEqual(500)
      }
    })
  })

  describe('16-cell foregroundState x triggerRule matrix (plus unknown state)', () => {
    const matrix: ReadonlyArray<{
      readonly foregroundState: DeviceForegroundState
      readonly triggerRule: NotifyWhen
      readonly deliver: boolean
      readonly outcome: 'system-requested' | 'suppressed'
      readonly reasonCode: 'allowed' | 'rule-off' | 'viewing-target-session' | 'using-dsh'
    }> = [
      // viewing-target-session
      { foregroundState: 'viewing-target-session', triggerRule: 'always', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'viewing-target-session', triggerRule: 'not-viewing-session', deliver: false, outcome: 'suppressed', reasonCode: 'viewing-target-session' },
      { foregroundState: 'viewing-target-session', triggerRule: 'not-using-dsh', deliver: false, outcome: 'suppressed', reasonCode: 'using-dsh' },
      { foregroundState: 'viewing-target-session', triggerRule: 'off', deliver: false, outcome: 'suppressed', reasonCode: 'rule-off' },
      // viewing-other-session
      { foregroundState: 'viewing-other-session', triggerRule: 'always', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'viewing-other-session', triggerRule: 'not-viewing-session', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'viewing-other-session', triggerRule: 'not-using-dsh', deliver: false, outcome: 'suppressed', reasonCode: 'using-dsh' },
      { foregroundState: 'viewing-other-session', triggerRule: 'off', deliver: false, outcome: 'suppressed', reasonCode: 'rule-off' },
      // in-settings-or-other-area
      { foregroundState: 'in-settings-or-other-area', triggerRule: 'always', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'in-settings-or-other-area', triggerRule: 'not-viewing-session', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'in-settings-or-other-area', triggerRule: 'not-using-dsh', deliver: false, outcome: 'suppressed', reasonCode: 'using-dsh' },
      { foregroundState: 'in-settings-or-other-area', triggerRule: 'off', deliver: false, outcome: 'suppressed', reasonCode: 'rule-off' },
      // away
      { foregroundState: 'away', triggerRule: 'always', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'away', triggerRule: 'not-viewing-session', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'away', triggerRule: 'not-using-dsh', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'away', triggerRule: 'off', deliver: false, outcome: 'suppressed', reasonCode: 'rule-off' },
      // unknown (unknown state must NOT be treated as viewing target or using DSH)
      { foregroundState: 'unknown', triggerRule: 'always', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'unknown', triggerRule: 'not-viewing-session', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'unknown', triggerRule: 'not-using-dsh', deliver: true, outcome: 'system-requested', reasonCode: 'allowed' },
      { foregroundState: 'unknown', triggerRule: 'off', deliver: false, outcome: 'suppressed', reasonCode: 'rule-off' },
    ]

    it.each(matrix)(
      'foreground=$foregroundState x rule=$triggerRule -> deliver=$deliver ($reasonCode)',
      ({ foregroundState, triggerRule, deliver, outcome, reasonCode }) => {
        const decision = evaluateNotificationPolicy(
          makeInput({
            foregroundState,
            sharedDefaults: {
              ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
              when: triggerRule,
              events: { ...DEFAULT_EVENT_RULES, completed: 'follow' },
            },
          }),
        )

        expect(decision.deliver).toBe(deliver)
        expect(decision.outcome).toBe(outcome)
        expect(decision.reasonCode).toBe(reasonCode)
        if (decision.deliver) {
          expect(decision.clickBehavior).toBe('reuse-session-tab')
          expect(decision.allowedFields).toEqual({
            includeTitle: true,
            includeWorkspace: true,
            includePreview: true,
            maxPreviewLength: 120,
            hideContent: false,
          })
        }
      },
    )
  })

  describe('fail-closed enforcement order', () => {
    it('blocks when scopeReady is false or hasSessionAccess is false/unknown even if event rule is always', () => {
      const alwaysApproval = makeInput({
        event: makeEvent('approval'),
        foregroundState: 'away',
      })

      expect(evaluateNotificationPolicy({ ...alwaysApproval, scopeReady: false })).toEqual({
        deliver: false,
        outcome: 'unavailable',
        reasonCode: 'access-unconfirmed',
      })
      expect(evaluateNotificationPolicy({ ...alwaysApproval, hasSessionAccess: false })).toEqual({
        deliver: false,
        outcome: 'unavailable',
        reasonCode: 'access-unconfirmed',
      })
      expect(evaluateNotificationPolicy({ ...alwaysApproval, hasSessionAccess: 'unknown' })).toEqual({
        deliver: false,
        outcome: 'unavailable',
        reasonCode: 'access-unconfirmed',
      })
    })

    it('returns expired when eventActive is false (after access check, before permission check)', () => {
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('question'),
            eventActive: false,
            permission: 'denied',
            deviceEnabled: false,
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'expired',
        reasonCode: 'event-expired',
      })
    })

    it('returns unavailable when permission is unsupported, denied, or default (revoked permission stops delivery)', () => {
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('approval'),
            permission: 'unsupported',
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'unavailable',
        reasonCode: 'permission-unsupported',
      })

      for (const permission of ['denied', 'default'] as const) {
        expect(
          evaluateNotificationPolicy(
            makeInput({
              event: makeEvent('approval'),
              permission,
            }),
          ),
        ).toEqual({
          deliver: false,
          outcome: 'unavailable',
          reasonCode: 'permission-not-granted',
        })
      }
    })

    it('suppresses with device-disabled when deviceEnabled is false even when event rule is always', () => {
      const decision = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('approval'),
          deviceEnabled: false,
          foregroundState: 'away',
          deviceOverrides: { when: 'always', events: { approval: 'always' } },
        }),
      )

      expect(decision).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'device-disabled',
      })
    })
  })

  describe('event exceptions, inheritance, and restore-follow', () => {
    it('applies default event rules across all 6 kinds while viewing target session', () => {
      const cases: ReadonlyArray<[NotificationEventKind, boolean, string]> = [
        ['completed', false, 'viewing-target-session'],
        ['failed', true, 'allowed'],
        ['question', true, 'allowed'],
        ['approval', true, 'allowed'],
        ['plan-review', true, 'allowed'],
        ['stopped', false, 'rule-off'],
      ]

      for (const [kind, deliver, reasonCode] of cases) {
        const decision = evaluateNotificationPolicy(
          makeInput({
            event: makeEvent(kind),
            foregroundState: 'viewing-target-session',
          }),
        )
        expect(decision.deliver, `kind=${kind}`).toBe(deliver)
        expect(decision.reasonCode, `kind=${kind}`).toBe(reasonCode)
      }
    })

    it('resolves device when override for following events without breaking explicit shared event exceptions', () => {
      const deviceOverrides: DevicePreferenceOverrides = {
        when: 'not-using-dsh',
      }

      // completed follows effective when ('not-using-dsh') -> suppressed while viewing other session
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            foregroundState: 'viewing-other-session',
            deviceOverrides,
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'using-dsh',
      })

      // approval inherits shared 'always' -> still delivers while viewing other session
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('approval'),
            foregroundState: 'viewing-other-session',
            deviceOverrides,
          }),
        ).deliver,
      ).toBe(true)

      // stopped inherits shared 'off' -> still suppressed when away
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('stopped'),
            foregroundState: 'away',
            deviceOverrides: { when: 'always' },
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'rule-off',
      })
    })

    it('supports overriding an event to follow on device and restoring follow by clearing the device override', () => {
      const sharedDefaults: SharedNotificationDefaults = {
        ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        when: 'not-viewing-session',
        events: { ...DEFAULT_EVENT_RULES, approval: 'always' },
      }

      // Device explicitly sets approval -> 'follow' and when -> 'not-using-dsh'
      const overridden = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('approval'),
          foregroundState: 'viewing-other-session',
          sharedDefaults,
          deviceOverrides: {
            when: 'not-using-dsh',
            events: { approval: 'follow' },
          },
        }),
      )
      expect(overridden).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'using-dsh',
      })

      // User clears device override for approval ("恢复跟随") -> inherits shared 'always' again
      const restored = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('approval'),
          foregroundState: 'viewing-other-session',
          sharedDefaults,
          deviceOverrides: {
            when: 'not-using-dsh',
            events: {},
          },
        }),
      )
      expect(restored.deliver).toBe(true)
    })

    it('allows enabling stopped explicitly on a device override', () => {
      const decision = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('stopped'),
          foregroundState: 'away',
          deviceOverrides: { events: { stopped: 'not-viewing-session' } },
        }),
      )
      expect(decision.deliver).toBe(true)
    })
  })

  describe('privacy restrictions, hideContent, previewLength preservation, and unreliable config', () => {
    it('enforces hideContent even when triggerRule is always and preserves previewLength', () => {
      const policy = resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, {
        hideContent: true,
        showPreview: true,
        showWorkspaceName: true,
        previewLength: 85,
      })

      expect(policy.hideContent).toBe(true)
      expect(policy.showWorkspaceName).toBe(false)
      expect(policy.showPreview).toBe(false)
      expect(policy.previewLength).toBe(85)

      const fullEvent: OnlineEvent = {
        ...makeEvent('approval'),
        title: 'Secret Session',
        workspaceName: 'Secret Repo',
        preview: 'Sensitive details',
      }
      const decision = evaluateNotificationPolicy(
        makeInput({
          event: fullEvent,
          foregroundState: 'viewing-target-session',
          deviceOverrides: { hideContent: true, previewLength: 85 },
        }),
      )

      expect(decision).toEqual({
        deliver: true,
        outcome: 'system-requested',
        reasonCode: 'allowed',
        allowedFields: {
          includeTitle: false,
          includeWorkspace: false,
          includePreview: false,
          maxPreviewLength: 85,
          hideContent: true,
        },
        clickBehavior: 'reuse-session-tab',
      })
    })

    it('preserves previewLength when showPreview is toggled off and restores it when toggled back on', () => {
      const disabled = resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, {
        showPreview: false,
        previewLength: 240,
      })
      expect(disabled.showPreview).toBe(false)
      expect(disabled.previewLength).toBe(240)

      const reenabled = resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, {
        showPreview: true,
        previewLength: disabled.previewLength,
      })
      expect(reenabled.showPreview).toBe(true)
      expect(reenabled.previewLength).toBe(240)
    })

    it('applies conservative privacy when configReliable is false even if defaults/overrides allow content', () => {
      const decision = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('completed'),
          foregroundState: 'away',
          sharedDefaults: {
            ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
            hideContent: false,
            showWorkspaceName: true,
            showPreview: true,
            previewLength: 160,
          },
          deviceOverrides: {
            hideContent: false,
            showWorkspaceName: true,
            showPreview: true,
            clickBehavior: 'reuse-recent-dsh-tab',
          },
          configReliable: false,
        }),
      )

      expect(decision).toEqual({
        deliver: true,
        outcome: 'system-requested',
        reasonCode: 'allowed',
        allowedFields: {
          includeTitle: false,
          includeWorkspace: false,
          includePreview: false,
          maxPreviewLength: 160,
          hideContent: true,
        },
        clickBehavior: 'reuse-recent-dsh-tab',
      })
    })

    it('propagates clickBehavior from device override over shared default', () => {
      const behaviors: readonly ClickBehavior[] = [
        'reuse-session-tab',
        'reuse-recent-dsh-tab',
        'always-new-tab',
      ]
      for (const clickBehavior of behaviors) {
        const decision = evaluateNotificationPolicy(
          makeInput({
            deviceOverrides: { clickBehavior },
          }),
        )
        expect(decision.deliver).toBe(true)
        if (decision.deliver) {
          expect(decision.clickBehavior).toBe(clickBehavior)
        }
      }
    })
  })
})

function localTimeMs(hour: number, minute: number): number {
  return new Date(2026, 5, 15, hour, minute, 0, 0).getTime()
}

describe('Phase 08: 4-layer inheritance, quiet hours, mute, minDuration, minInterval', () => {
  describe('parseTimeMinutes & isWithinQuietHours', () => {
    it('exports DEFAULT_QUIET_HOURS with safe disabled defaults', () => {
      expect(DEFAULT_QUIET_HOURS).toEqual({
        enabled: false,
        start: '23:00',
        end: '08:00',
        allowWaitEvents: true,
      })
    })

    it('strictly validates HH:MM in 00:00..23:59', () => {
      expect(parseTimeMinutes('00:00')).toBe(0)
      expect(parseTimeMinutes('08:30')).toBe(510)
      expect(parseTimeMinutes('23:59')).toBe(1439)

      const invalid = [
        '',
        '8:00',
        '08:5',
        '24:00',
        '23:60',
        '-1:00',
        '08:00:00',
        ' 08:00',
        '08:00 ',
        'ab:cd',
      ]
      for (const value of invalid) {
        expect(parseTimeMinutes(value), `expected invalid for "${value}"`).toBeUndefined()
      }
    })

    it('evaluates same-day quiet hours [start, end) accurately', () => {
      const rule: QuietHoursRule = {
        enabled: true,
        start: '09:00',
        end: '17:00',
        allowWaitEvents: true,
      }
      expect(isWithinQuietHours(rule, localTimeMs(8, 59))).toBe(false)
      expect(isWithinQuietHours(rule, localTimeMs(9, 0))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(12, 30))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(16, 59))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(17, 0))).toBe(false)
    })

    it('evaluates midnight-wrapping quiet hours (e.g. 23:00..08:00) accurately', () => {
      const rule: QuietHoursRule = {
        enabled: true,
        start: '23:00',
        end: '08:00',
        allowWaitEvents: true,
      }
      expect(isWithinQuietHours(rule, localTimeMs(22, 59))).toBe(false)
      expect(isWithinQuietHours(rule, localTimeMs(23, 0))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(23, 59))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(0, 0))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(7, 59))).toBe(true)
      expect(isWithinQuietHours(rule, localTimeMs(8, 0))).toBe(false)
      expect(isWithinQuietHours(rule, localTimeMs(14, 0))).toBe(false)
    })

    it('returns false when quiet hours are missing, disabled, invalid, or start === end', () => {
      expect(isWithinQuietHours(undefined, localTimeMs(23, 30))).toBe(false)
      expect(
        isWithinQuietHours(
          { enabled: false, start: '23:00', end: '08:00', allowWaitEvents: true },
          localTimeMs(23, 30),
        ),
      ).toBe(false)
      expect(
        isWithinQuietHours(
          { enabled: true, start: '22:00', end: '22:00', allowWaitEvents: true },
          localTimeMs(22, 0),
        ),
      ).toBe(false)
      expect(
        isWithinQuietHours(
          { enabled: true, start: '25:00', end: '08:00', allowWaitEvents: true },
          localTimeMs(23, 30),
        ),
      ).toBe(false)
    })
  })

  describe('4-layer inheritance and field resolution', () => {
    it('resolves Phase 08 defaults when no overrides are provided', () => {
      const policy = resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS)
      expect(policy.quietHours).toEqual(DEFAULT_QUIET_HOURS)
      expect(policy.minDurationSeconds).toBe(0)
      expect(policy.minIntervalSeconds).toBe(0)
      expect(policy.soundEnabled).toBe(false)
      expect(policy.titleTemplate).toBeUndefined()
      expect(policy.bodyTemplate).toBeUndefined()
      expect(policy.crossDeviceCompensation).toEqual({ enabled: false, delaySeconds: 30 })
      expect(policy.sessionMuted).toBe(false)
    })

    it('applies 4-layer inheritance: sharedDefaults -> workspaceOverride -> sessionOverride -> deviceOverrides', () => {
      const workspaceRule: ScopeNotificationOverride = {
        when: 'not-using-dsh',
        showPreview: false,
        previewLength: 80,
        minDurationSeconds: 15,
        minIntervalSeconds: 60,
        soundEnabled: true,
        titleTemplate: 'WS: {session}',
        bodyTemplate: 'WS body: {preview}',
        events: { completed: 'always', stopped: 'not-using-dsh' },
      }
      const sessionRule: ScopeNotificationOverride = {
        when: 'always',
        minDurationSeconds: 30,
        titleTemplate: 'SESS: {session}',
        events: { completed: 'off' },
      }
      const deviceOverrides: DevicePreferenceOverrides = {
        workspaceOverrides: { 'ws-1': workspaceRule },
        sessionOverrides: { 'sess-1': sessionRule },
      }

      // Layer 2: workspace overrides shared
      const wsEffective = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        deviceOverrides,
        { workspaceId: 'ws-1', sessionId: 'sess-other' },
      )
      expect(wsEffective.when).toBe('not-using-dsh')
      expect(wsEffective.showPreview).toBe(false)
      expect(wsEffective.previewLength).toBe(80)
      expect(wsEffective.minDurationSeconds).toBe(15)
      expect(wsEffective.minIntervalSeconds).toBe(60)
      expect(wsEffective.soundEnabled).toBe(true)
      expect(wsEffective.titleTemplate).toBe('WS: {session}')
      expect(wsEffective.bodyTemplate).toBe('WS body: {preview}')
      expect(wsEffective.resolvedEventRules.completed).toBe('always')
      expect(wsEffective.resolvedEventRules.stopped).toBe('not-using-dsh')

      // Layer 3: session overrides workspace while inheriting unset workspace fields
      const sessEffective = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        deviceOverrides,
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(sessEffective.when).toBe('always')
      expect(sessEffective.showPreview).toBe(false)
      expect(sessEffective.minDurationSeconds).toBe(30)
      expect(sessEffective.minIntervalSeconds).toBe(60)
      expect(sessEffective.soundEnabled).toBe(true)
      expect(sessEffective.titleTemplate).toBe('SESS: {session}')
      expect(sessEffective.bodyTemplate).toBe('WS body: {preview}')
      expect(sessEffective.resolvedEventRules.completed).toBe('off')
      expect(sessEffective.resolvedEventRules.stopped).toBe('not-using-dsh')

      // Layer 4: explicit top-level deviceOverrides wins over session, workspace, and shared
      const devEffective = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        {
          ...deviceOverrides,
          when: 'off',
          minDurationSeconds: 45,
          soundEnabled: false,
          titleTemplate: 'DEV: {event}',
          events: { completed: 'not-viewing-session' },
        },
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(devEffective.when).toBe('off')
      expect(devEffective.minDurationSeconds).toBe(45)
      expect(devEffective.minIntervalSeconds).toBe(60)
      expect(devEffective.soundEnabled).toBe(false)
      expect(devEffective.titleTemplate).toBe('DEV: {event}')
      expect(devEffective.bodyTemplate).toBe('WS body: {preview}')
      expect(devEffective.resolvedEventRules.completed).toBe('not-viewing-session')
    })

    it('restores parent inheritance when a workspace or session override is removed (restore-follow)', () => {
      const base: DevicePreferenceOverrides = {
        workspaceOverrides: {
          'ws-1': { when: 'not-using-dsh', events: { approval: 'follow' } },
        },
        sessionOverrides: {
          'sess-1': { when: 'always', events: { approval: 'off' } },
        },
      }
      const withSession = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        base,
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(withSession.when).toBe('always')
      expect(withSession.resolvedEventRules.approval).toBe('off')

      // Clear session override -> falls back to workspace override
      const withoutSession = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        { workspaceOverrides: base.workspaceOverrides },
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(withoutSession.when).toBe('not-using-dsh')
      expect(withoutSession.resolvedEventRules.approval).toBe('not-using-dsh')

      // Clear workspace override too -> falls back to shared defaults
      const restoredShared = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        {},
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(restoredShared.when).toBe('not-viewing-session')
      expect(restoredShared.resolvedEventRules.approval).toBe('always')
    })

    it('never allows any layer to bypass hideContent or configReliable === false privacy floor', () => {
      // 1. sharedDefaults.hideContent === true cannot be bypassed by workspace, session, or device
      const sharedFloor = resolveEffectiveNotificationPolicy(
        { ...DEFAULT_SHARED_NOTIFICATION_DEFAULTS, hideContent: true },
        {
          hideContent: false,
          showPreview: true,
          showWorkspaceName: true,
          workspaceOverrides: { 'ws-1': { hideContent: false, showPreview: true } },
          sessionOverrides: { 'sess-1': { hideContent: false, showPreview: true } },
        },
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(sharedFloor.hideContent).toBe(true)
      expect(sharedFloor.showPreview).toBe(false)
      expect(sharedFloor.showWorkspaceName).toBe(false)

      // 2. deviceOverrides.hideContent === true cannot be bypassed by session/workspace
      const deviceFloor = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        {
          hideContent: true,
          workspaceOverrides: { 'ws-1': { hideContent: false, showPreview: true } },
          sessionOverrides: { 'sess-1': { hideContent: false, showPreview: true } },
        },
        { workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(deviceFloor.hideContent).toBe(true)
      expect(deviceFloor.showPreview).toBe(false)
      expect(deviceFloor.showWorkspaceName).toBe(false)

      // 3. configReliable === false cannot be bypassed by any layer
      const unreliableFloor = resolveEffectiveNotificationPolicy(
        DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
        {
          hideContent: false,
          workspaceOverrides: { 'ws-1': { hideContent: false, showPreview: true } },
          sessionOverrides: { 'sess-1': { hideContent: false, showPreview: true } },
        },
        { configReliable: false, workspaceId: 'ws-1', sessionId: 'sess-1' },
      )
      expect(unreliableFloor.hideContent).toBe(true)
      expect(unreliableFloor.showPreview).toBe(false)
      expect(unreliableFloor.showWorkspaceName).toBe(false)
    })

    it('clamps minDurationSeconds, minIntervalSeconds, crossDeviceCompensation.delaySeconds, and template lengths', () => {
      const low = resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, {
        minDurationSeconds: -50,
        minIntervalSeconds: -10,
        titleTemplate: '   ',
        bodyTemplate: '  trimmed body  ',
        crossDeviceCompensation: { enabled: true, delaySeconds: 1 } satisfies CrossDeviceCompensationConfig,
      })
      expect(low.minDurationSeconds).toBe(0)
      expect(low.minIntervalSeconds).toBe(0)
      expect(low.titleTemplate).toBeUndefined()
      expect(low.bodyTemplate).toBe('trimmed body')
      expect(low.crossDeviceCompensation).toEqual({ enabled: true, delaySeconds: 5 })

      const high = resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, {
        minDurationSeconds: 99999,
        minIntervalSeconds: 99999,
        titleTemplate: 'A'.repeat(200),
        bodyTemplate: 'B'.repeat(400),
        crossDeviceCompensation: { enabled: true, delaySeconds: 9999 },
      })
      expect(high.minDurationSeconds).toBe(3600)
      expect(high.minIntervalSeconds).toBe(3600)
      expect(high.titleTemplate?.length).toBe(160)
      expect(high.bodyTemplate?.length).toBe(300)
      expect(high.crossDeviceCompensation).toEqual({ enabled: true, delaySeconds: 600 })
    })

    it('computes sessionMuted accurately based on mutedUntil vs nowMs', () => {
      const overrides: DevicePreferenceOverrides = {
        sessionOverrides: {
          'sess-target': { mutedUntil: 1_700_000_060_000 },
        },
      }
      expect(
        resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, overrides, {
          sessionId: 'sess-target',
          nowMs: 1_700_000_059_999,
        }).sessionMuted,
      ).toBe(true)

      expect(
        resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, overrides, {
          sessionId: 'sess-target',
          nowMs: 1_700_000_060_000,
        }).sessionMuted,
      ).toBe(false)

      expect(
        resolveEffectiveNotificationPolicy(DEFAULT_SHARED_NOTIFICATION_DEFAULTS, overrides, {
          sessionId: 'sess-target',
        }).sessionMuted,
      ).toBe(false)
    })
  })

  describe('evaluateNotificationPolicy Phase 08 suppressions', () => {
    it('suppresses with session-muted while mutedUntil > nowMs and resumes after expiry', () => {
      const overrides: DevicePreferenceOverrides = {
        sessionOverrides: {
          'sess-target': { mutedUntil: 1_700_000_100_000 },
        },
      }

      const muted = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('completed'),
          deviceOverrides: overrides,
          nowMs: 1_700_000_050_000,
        }),
      )
      expect(muted).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'session-muted',
      })

      const expired = evaluateNotificationPolicy(
        makeInput({
          event: makeEvent('completed'),
          deviceOverrides: overrides,
          nowMs: 1_700_000_100_000,
        }),
      )
      expect(expired.deliver).toBe(true)
    })

    it('suppresses during quiet hours and honors allowWaitEvents for wait events', () => {
      const quietAllowWait: QuietHoursRule = {
        enabled: true,
        start: '23:00',
        end: '08:00',
        allowWaitEvents: true,
      }
      const quietBlockWait: QuietHoursRule = {
        enabled: true,
        start: '23:00',
        end: '08:00',
        allowWaitEvents: false,
      }

      // Midnight (01:00): completed suppressed
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            deviceOverrides: { quietHours: quietAllowWait },
            nowMs: localTimeMs(1, 0),
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'quiet-hours',
      })

      // Wait events bypass when allowWaitEvents=true
      for (const kind of ['question', 'approval', 'plan-review'] as const) {
        const res = evaluateNotificationPolicy(
          makeInput({
            event: makeEvent(kind),
            deviceOverrides: { quietHours: quietAllowWait },
            nowMs: localTimeMs(1, 0),
          }),
        )
        expect(res.deliver, `wait kind=${kind} should bypass`).toBe(true)
      }

      // Wait events suppressed when allowWaitEvents=false
      for (const kind of ['question', 'approval', 'plan-review'] as const) {
        const res = evaluateNotificationPolicy(
          makeInput({
            event: makeEvent(kind),
            deviceOverrides: { quietHours: quietBlockWait },
            nowMs: localTimeMs(1, 0),
          }),
        )
        expect(res).toEqual({
          deliver: false,
          outcome: 'suppressed',
          reasonCode: 'quiet-hours',
        })
      }

      // Outside quiet hours (12:00): completed delivered
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            deviceOverrides: { quietHours: quietBlockWait },
            nowMs: localTimeMs(12, 0),
          }),
        ).deliver,
      ).toBe(true)
    })

    it('applies minDurationSeconds only to completed turns, never to failed or wait events', () => {
      const overrides: DevicePreferenceOverrides = { minDurationSeconds: 10 }

      // Short completed turn (< 10s) -> suppressed
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: { ...makeEvent('completed'), durationMs: 9_999 },
            deviceOverrides: overrides,
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'min-duration',
      })

      // Missing durationMs on completed -> treated as 0 -> suppressed
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            deviceOverrides: overrides,
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'min-duration',
      })

      // Exact threshold (10s) -> allowed
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: { ...makeEvent('completed'), durationMs: 10_000 },
            deviceOverrides: overrides,
          }),
        ).deliver,
      ).toBe(true)

      // Failed and wait events are NEVER suppressed by minDurationSeconds
      for (const kind of ['failed', 'question', 'approval', 'plan-review'] as const) {
        expect(
          evaluateNotificationPolicy(
            makeInput({
              event: { ...makeEvent(kind), durationMs: 500 },
              deviceOverrides: overrides,
            }),
          ).deliver,
          `kind=${kind} should not be suppressed by minDurationSeconds`,
        ).toBe(true)
      }
    })

    it('applies minIntervalSeconds to non-wait events only and allows after cooldown', () => {
      const overrides: DevicePreferenceOverrides = { minIntervalSeconds: 60 }
      const lastNotified = 1_700_000_000_000

      // Within 60s -> completed and failed suppressed
      for (const kind of ['completed', 'failed'] as const) {
        expect(
          evaluateNotificationPolicy(
            makeInput({
              event: makeEvent(kind),
              deviceOverrides: overrides,
              nowMs: lastNotified + 59_999,
              lastSessionNotifiedAtMs: lastNotified,
            }),
          ),
        ).toEqual({
          deliver: false,
          outcome: 'suppressed',
          reasonCode: 'min-interval',
        })
      }

      // Wait events are NOT suppressed by minIntervalSeconds
      for (const kind of ['question', 'approval', 'plan-review'] as const) {
        expect(
          evaluateNotificationPolicy(
            makeInput({
              event: makeEvent(kind),
              deviceOverrides: overrides,
              nowMs: lastNotified + 1_000,
              lastSessionNotifiedAtMs: lastNotified,
            }),
          ).deliver,
          `wait kind=${kind} should not be throttled by minIntervalSeconds`,
        ).toBe(true)
      }

      // At/after 60s -> allowed
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            deviceOverrides: overrides,
            nowMs: lastNotified + 60_000,
            lastSessionNotifiedAtMs: lastNotified,
          }),
        ).deliver,
      ).toBe(true)
    })

    it('respects workspaceId in evaluateNotificationPolicy and never lets scope overrides defeat deviceEnabled=false', () => {
      const overrides: DevicePreferenceOverrides = {
        workspaceOverrides: {
          'ws-vip': { when: 'always', events: { completed: 'always' } },
        },
      }

      // Workspace override allows while viewing target session
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            foregroundState: 'viewing-target-session',
            workspaceId: 'ws-vip',
            deviceOverrides: overrides,
          }),
        ).deliver,
      ).toBe(true)

      // Still blocked when deviceEnabled is false
      expect(
        evaluateNotificationPolicy(
          makeInput({
            event: makeEvent('completed'),
            deviceEnabled: false,
            foregroundState: 'away',
            workspaceId: 'ws-vip',
            deviceOverrides: overrides,
          }),
        ),
      ).toEqual({
        deliver: false,
        outcome: 'suppressed',
        reasonCode: 'device-disabled',
      })
    })
  })
})
