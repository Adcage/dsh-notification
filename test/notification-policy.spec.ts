import { describe, expect, it } from 'vitest'
import type { MinimalOnlineEvent, NotificationEventKind, OnlineEvent } from '../src/notification-event.ts'
import {
  CLICK_BEHAVIOR_VALUES,
  DEFAULT_EVENT_RULES,
  DEFAULT_PREVIEW_LENGTH,
  DEFAULT_SHARED_NOTIFICATION_DEFAULTS,
  EVENT_NOTIFY_MODES,
  NOTIFY_WHEN_VALUES,
  evaluateNotificationPolicy,
  normalizeSharedDefaults,
  resolveEffectiveNotificationPolicy,
  type ClickBehavior,
  type DeviceForegroundState,
  type DevicePreferenceOverrides,
  type NotifyWhen,
  type PolicyEvaluationInput,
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
