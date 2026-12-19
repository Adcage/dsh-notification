/**
 * Localized user-facing copy for dsh-notification.
 * Follows AGENTS.md section 2: plain language, clear scope, no developer jargon.
 */

export const en = {
  'device.title': 'Receive notifications on this device',
  'device.description': 'Applies only to this browser and does not change other devices.',
  'permission.default': 'Turn on to let this browser ask for notification permission.',
  'permission.denied': 'Notifications are blocked by this browser. Allow notifications in site permissions.',
  'permission.unsupported': 'System notifications are not supported in this browser.',
  'scope.loading': 'Connecting to host…',
  'scope.unavailable': 'Could not confirm the current session connection. Refresh or try again later.',
  'save.failed': 'Could not save settings on this device. Please try again.',
  'test.button': 'Send test notification',
  'test.sending': 'Sending…',
  'test.title': 'DSH Test Notification',
  'test.body': 'This device can receive notifications.',
  'test.requested': 'Host responded and system notification was requested.',
  'test.failed.host': 'Could not reach the host for a test notification. Check your connection and try again.',
  'test.failed.display': 'Host responded, but this browser could not display a system notification.',
  'test.failed.notAllowed': 'Notification permission is unavailable or turned off; test notification was not shown.',
} as const

export const zh: Record<keyof typeof en, string> = {
  'device.title': '此设备接收通知',
  'device.description': '仅影响当前浏览器，不会更改其他设备的设置。',
  'permission.default': '开启后，浏览器会询问是否允许显示通知。',
  'permission.denied': '浏览器已阻止通知。请在网站权限中允许通知。',
  'permission.unsupported': '当前浏览器不支持系统通知。',
  'scope.loading': '正在连接宿主…',
  'scope.unavailable': '暂时无法确认当前连接身份，请刷新页面或稍后重试。',
  'save.failed': '无法保存此设备的设置，请重试。',
  'test.button': '发送测试通知',
  'test.sending': '正在发送…',
  'test.title': 'DSH 测试通知',
  'test.body': '此设备可以接收通知。',
  'test.requested': '宿主已响应，已向系统请求显示测试通知。',
  'test.failed.host': '无法联系宿主发送测试通知，请确认连接正常后重试。',
  'test.failed.display': '宿主已响应，但当前浏览器无法显示系统通知。',
  'test.failed.notAllowed': '通知权限已失效或开关已关闭，未显示测试通知。',
}

export type NotificationLocaleKey = keyof typeof en
export type NotificationTranslate = (key: NotificationLocaleKey) => string
