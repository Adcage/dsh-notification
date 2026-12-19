/**
 * Dedicated, narrowly scoped Service Worker script and HTTP resource route
 * for dsh-notification.
 *
 * Strictly handles ONLY install (skipWaiting), activate (without claiming
 * DSH pages), and notificationclick (safe non-sensitive click routing).
 * Never intercepts network requests, never uses Cache Storage, never claims
 * root scope, and never interferes with independent PWA plugins.
 */

import type { WebResourceRoute } from '@deepseek-ai/dsh-host-webserver'

export const NOTIFICATION_SW_PATH = '/dsh-notification/sw.js' as const
export const NOTIFICATION_SW_SCOPE = '/dsh-notification/' as const
export const NOTIFICATION_SW_MARKER = 'dsh-notification-sw-v1' as const
export const NOTIFICATION_SW_CLICK_MESSAGE_TYPE = 'dsh-notification:sw-click' as const

export interface NotificationWorkerRoute {
  readonly kind: 'exact'
  readonly path: typeof NOTIFICATION_SW_PATH
  readonly auth: 'anonymous'
  readonly resource: (request?: Request) => Promise<Response>
}

const WORKER_RESPONSE_HEADERS = {
  'content-type': 'text/javascript; charset=utf-8',
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'service-worker-allowed': NOTIFICATION_SW_SCOPE,
} as const

/**
 * Build the minimal, self-contained Service Worker JavaScript source served at
 * `/dsh-notification/sw.js` with narrow scope `/dsh-notification/`.
 */
export function buildNotificationWorkerScript(): string {
  return [
    `/* ${NOTIFICATION_SW_MARKER} */`,
    '(function () {',
    "  'use strict';",
    "  var PLUGIN_ID = 'dsh-notification';",
    `  var CLICK_MESSAGE_TYPE = ${JSON.stringify(NOTIFICATION_SW_CLICK_MESSAGE_TYPE)};`,
    '  var KIND_RE = /^[a-z0-9-]{1,32}$/;',
    '  var EVENT_ID_RE = /^[A-Za-z0-9:._-]{1,128}$/;',
    '  var SESSION_ID_RE = /^[^\\s\\x00-\\x1f]{1,256}$/;',
    '  var SCOPE_KEY_RE = /^[0-9a-f]{16,64}$/;',
    '  var CONTROL_CHAR_RE = /[\\x00-\\x1f]/;',
    '',
    '  function extractSafePayload(raw) {',
    "    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;",
    '    if (raw.plugin !== PLUGIN_ID) return null;',
    "    if (typeof raw.kind !== 'string' || !KIND_RE.test(raw.kind)) return null;",
    '',
    '    var clickId =',
    "      typeof raw.clickId === 'string' &&",
    '      raw.clickId.trim().length > 0 &&',
    '      raw.clickId.length <= 128 &&',
    '      !CONTROL_CHAR_RE.test(raw.clickId)',
    '        ? raw.clickId',
    "        : 'sw-' + Date.now().toString(36);",
    '',
    '    var safe = {',
    '      plugin: PLUGIN_ID,',
    '      kind: raw.kind,',
    '      clickId: clickId,',
    '    };',
    "    if (typeof raw.eventId === 'string' && EVENT_ID_RE.test(raw.eventId)) {",
    '      safe.eventId = raw.eventId;',
    '    }',
    "    if (typeof raw.sessionId === 'string' && SESSION_ID_RE.test(raw.sessionId)) {",
    '      safe.sessionId = raw.sessionId;',
    '    }',
    "    if (typeof raw.scopeKey === 'string' && SCOPE_KEY_RE.test(raw.scopeKey)) {",
    '      safe.scopeKey = raw.scopeKey;',
    '    }',
    "    if (typeof raw.isTest === 'boolean') {",
    '      safe.isTest = raw.isTest;',
    '    }',
    '    return safe;',
    '  }',
    '',
    '  function selectTargetClient(sameOriginClients) {',
    '    for (var i = 0; i < sameOriginClients.length; i += 1) {',
    '      if (sameOriginClients[i].focused) return sameOriginClients[i];',
    '    }',
    '    for (var j = 0; j < sameOriginClients.length; j += 1) {',
    "      if (sameOriginClients[j].visibilityState === 'visible') return sameOriginClients[j];",
    '    }',
    '    return sameOriginClients[0];',
    '  }',
    '',
    "  self.addEventListener('install', function (event) {",
    "    if (typeof self.skipWaiting === 'function') {",
    '      var pending = self.skipWaiting();',
    "      if (event && typeof event.waitUntil === 'function') {",
    '        event.waitUntil(pending);',
    '      }',
    '    }',
    '  });',
    '',
    "  self.addEventListener('activate', function (event) {",
    "    if (event && typeof event.waitUntil === 'function') {",
    '      event.waitUntil(Promise.resolve());',
    '    }',
    '  });',
    '',
    "  self.addEventListener('notificationclick', function (event) {",
    '    var notification = event && event.notification;',
    "    if (notification && typeof notification.close === 'function') {",
    '      try {',
    '        notification.close();',
    '      } catch (_) {}',
    '    }',
    '',
    '    var payload = extractSafePayload(notification && notification.data);',
    '    if (!payload) return;',
    '',
    '    var work = (async function () {',
    '      var origin = self.location && self.location.origin;',
    "      if (!origin || origin === 'null') return;",
    "      if (!self.clients || typeof self.clients.matchAll !== 'function') return;",
    '',
    '      var allClients = [];',
    '      try {',
    '        allClients = await self.clients.matchAll({',
    "          type: 'window',",
    '          includeUncontrolled: true,',
    '        });',
    '      } catch (_) {',
    '        return;',
    '      }',
    '      var sameOrigin = [];',
    '      for (var i = 0; i < allClients.length; i += 1) {',
    '        var candidate = allClients[i];',
    "        if (!candidate || typeof candidate.url !== 'string') continue;",
    '        try {',
    '          if (new URL(candidate.url).origin === origin) {',
    '            sameOrigin.push(candidate);',
    '          }',
    '        } catch (_) {}',
    '      }',
    '',
    '      if (sameOrigin.length > 0) {',
    '        var chosen = selectTargetClient(sameOrigin);',
    "        if (chosen && typeof chosen.postMessage === 'function') {",
    '          try {',
    '            chosen.postMessage({ type: CLICK_MESSAGE_TYPE, payload: payload });',
    '          } catch (_) {}',
    '        }',
    "        if (chosen && typeof chosen.focus === 'function') {",
    '          try {',
    '            await chosen.focus();',
    '          } catch (_) {}',
    '        }',
    '        return;',
    '      }',
    '',
    "      if (!payload.isTest && payload.sessionId && typeof self.clients.openWindow === 'function') {",
    '        var relativeTarget =',
    "          '/?dsh_notif_session=' +",
    '          encodeURIComponent(payload.sessionId) +',
    "          '&dsh_notif_click=' +",
    '          encodeURIComponent(payload.clickId);',
    '        var targetUrl = new URL(relativeTarget, origin);',
    '        if (targetUrl.origin === origin) {',
    '          try {',
    '            await self.clients.openWindow(targetUrl.href);',
    '          } catch (_) {}',
    '        }',
    '      }',
    '    })();',
    '',
    "    if (event && typeof event.waitUntil === 'function') {",
    '      event.waitUntil(work);',
    '    }',
    '  });',
    '})();',
    '',
  ].join('\n')
}

/**
 * Create a `WebResourceRoute`-compatible descriptor serving the notification
 * Service Worker script at `/dsh-notification/sw.js` with `Service-Worker-Allowed`.
 */
export function createNotificationWorkerRoute(): NotificationWorkerRoute {
  const script = buildNotificationWorkerScript()
  const route = {
    kind: 'exact' as const,
    path: NOTIFICATION_SW_PATH,
    auth: 'anonymous' as const,
    resource: async (request?: Request): Promise<Response> => {
      const body = request?.method === 'HEAD' ? null : script
      return new Response(body, {
        status: 200,
        headers: WORKER_RESPONSE_HEADERS,
      })
    },
  } satisfies WebResourceRoute

  return route
}
