# DSH 原生能力与分版本差异清单

> 维护起点：2026-12-19 · 最近更新：2026-12-20 · 仓库基线：`ee1c57c`
> 本文长期维护。按 [项目协作规范](../AGENTS.md) 与 [设计文档](design.md) 第 9 节要求：**同一能力在不同 DSH 版本下可能存在接口或行为差异，因此按 DSH 确切版本独立记录，禁止把某一个版本的核查结论推断到其他版本。**

## 1. 记录规则与代表版本基线

### 1.1 验证状态分级

| 状态 | 含义 |
| --- | --- |
| 未验证 | 尚未取得该版本，或尚未检查该版本对应包与接口 |
| 元数据确认 | 仅通过 `npm view` 核实了包发布列表与依赖存在性，尚未阅读源码或实机运行 |
| 文档声明 | 仅见于该版本包 README 或技能参考，尚未对照源码实现 |
| 源码确认 | 已在该确切版本的包源码中核实接口与行为，尚未用独立插件包实机运行 |
| 实机验证 | 已通过独立打包产物在该确切版本的隔离 DSH 环境中安装、加载并运行通过 |

### 1.2 代表版本可达性与关键包存在性

通过 `npm view @deepseek-ai/dsh versions --json` 与各子包发布产物核实（检查日期：2026-12-19）：

- **DSH `0.2.0` 正式版**：npm 上不存在无后缀的 `0.2.0` 正式版（0.2.0 系列仅发布了 `0.2.0-rc.1`、`0.2.0-rc.2`），标为**不可取得（未验证）**，绝不用任何预发布版本冒充。
- **关键包在不同代表版本中的存在性**：

| 关键包 | `0.2.0` 正式版 | `0.2.0-rc.2` | `0.2.1-rc.5` | `0.2.2-rc.5` | `0.2.3-alpha.3` | `0.3.0-rc.4` |
| --- | --- | --- | --- | --- | --- | --- |
| `@deepseek-ai/dsh-package-manifest` | 不可取得 | 存在（元数据确认） | 存在（元数据确认） | 存在（元数据确认） | 存在（源码确认） | 存在（元数据确认） |
| `@deepseek-ai/dsh-host-webserver` | 不可取得 | 存在（元数据确认） | 存在（元数据确认） | 存在（元数据确认） | 存在（源码确认） | 存在（元数据确认） |
| `@deepseek-ai/dsh-client-connection` | 不可取得 | 存在（源码确认） | 存在（源码确认） | 存在（源码确认） | 存在（实机验证） | 存在（源码确认） |
| `@deepseek-ai/dsh-client-ui-settings` | 不可取得 | 存在（元数据确认） | 存在（元数据确认） | 存在（元数据确认） | 存在（源码确认） | 存在（元数据确认） |
| `@deepseek-ai/dsh-client-ui-settings-general` | 不可取得 | 存在（源码确认） | 存在（源码确认） | 存在（源码确认） | 存在（源码确认） | 存在（源码确认） |
| `@deepseek-ai/dsh-app-boot` | 不可取得 | 存在（源码确认） | 存在（源码确认） | 存在（源码确认） | 存在（实机验证） | 存在（源码确认） |
| `@deepseek-ai/dsh-api-remote-access` | 不可取得 | **不存在**（元数据确认） | 存在（元数据确认） | 存在（元数据确认） | 存在（源码确认） | 存在（元数据确认） |
| `@deepseek-ai/dsh-client-ui-account-notifications` | 不可取得 | **不存在**（元数据确认） | **不存在**（元数据确认） | 存在（元数据确认） | 存在（源码确认） | 存在（元数据确认） |

---

## 2. 按 DSH 确切版本分节记录

### 2.1 DSH `0.2.0`（正式版）

- **来源与可达性**：npm 仓库未发布无后缀的 `0.2.0` 正式版。
- **整体状态**：未验证（不可取得）。若未来官方发布或本地取得确切构建，再单独补录本节接口明细。

### 2.2 DSH `0.2.0-rc.2`

- **整体状态**：已对核心子包完成源码核查，尚未做实机安装验证。
- **源码确认结果**：

| 能力 | `0.2.0-rc.2` 实际接口情况 | 依据位置 | 验证状态 |
| --- | --- | --- | --- |
| 插件兼容校验 | 无 `evaluatePluginCompatibility`（`dsh-app-boot` 尚未引入统一兼容检查函数） | `@deepseek-ai/dsh-app-boot@0.2.0-rc.2` | 源码确认 |
| 原生通知设置入口 | **无** `settings.general.group.notifications.item`；仅提供 `settings.general.item` | `@deepseek-ai/dsh-client-ui-settings-general@0.2.0-rc.2` | 源码确认 |
| 宿主-浏览器受保护通信 | **无** `ctx.connection.rpc.handle`，`WebRoute` 无 `auth: 'required'` | `@deepseek-ai/dsh-client-connection@0.2.0-rc.2` | 源码确认 |
| 资源级访问控制 | **无** `@deepseek-ai/dsh-api-remote-access` 包 | npm 发布清单 | 元数据确认 |

### 2.3 DSH `0.2.1-rc.5`

- **整体状态**：已对核心子包完成源码核查，尚未做实机安装验证。
- **相对 `0.2.0-rc.2` 的变化**：新增 `@deepseek-ai/dsh-api-remote-access` 包；设置槽位、通信与启动兼容检查与 `0.2.0-rc.2` 一致。

| 能力 | `0.2.1-rc.5` 实际接口情况 | 依据位置 | 验证状态 |
| --- | --- | --- | --- |
| 插件兼容校验 | 仍无 `evaluatePluginCompatibility` | `@deepseek-ai/dsh-app-boot@0.2.1-rc.5` | 源码确认 |
| 原生通知设置入口 | **无** `settings.general.group.notifications.item`；仅提供 `settings.general.item` | `@deepseek-ai/dsh-client-ui-settings-general@0.2.1-rc.5` | 源码确认 |
| 宿主-浏览器受保护通信 | **无** `ctx.connection.rpc.handle`，`WebRoute` 无 `auth: 'required'` | `@deepseek-ai/dsh-client-connection@0.2.1-rc.5` | 源码确认 |
| 资源级访问控制 | 已引入 `@deepseek-ai/dsh-api-remote-access` | npm 发布清单 | 元数据确认 |

### 2.4 DSH `0.2.2-rc.5`

- **整体状态**：已对核心子包完成源码核查，尚未做实机安装验证。
- **相对 `0.2.1-rc.5` 的变化**：引入了 `ctx.connection.rpc.handle` 与 `evaluatePluginCompatibility`，新增 `@deepseek-ai/dsh-client-ui-account-notifications`；但通用设置尚未细分“通知”分组。

| 能力 | `0.2.2-rc.5` 实际接口情况 | 依据位置 | 验证状态 |
| --- | --- | --- | --- |
| 插件兼容校验 | 已引入 `evaluatePluginCompatibility`（支持 `engines.dsh`） | `@deepseek-ai/dsh-app-boot@0.2.2-rc.5` | 源码确认 |
| 原生通知设置入口 | **无** `settings.general.group.notifications.item`；仅提供 `settings.general.item` | `@deepseek-ai/dsh-client-ui-settings-general@0.2.2-rc.5` | 源码确认 |
| 宿主-浏览器受保护通信 | **已有** `ctx.connection.rpc.handle(channel, handler)`，且 `ConnectionRpcHandler` 签名 `(endpoint, payload, signal, peer)` 与 `0.2.3-alpha.3` 一致；内部由 `this.admit(req)` 执行认证与 401/403 拦截 | `@deepseek-ai/dsh-client-connection@0.2.2-rc.5/src/rpc.ts`、`src/rpc-host.ts` | 源码确认 |

### 2.5 DSH `0.2.3-alpha.3`（当前本机基线）

- **来源与环境**：全局 npm 安装的 `@deepseek-ai/dsh@0.2.3-alpha.3`，Windows / PowerShell 7 / Node.js `v24.22.0` / pnpm `10.18.1`。
- **相对 `0.2.2-rc.5` 的变化**：`dsh-client-ui-settings-general` 新增 `settings.general.group.notifications.item`；`dsh-client-connection` 内部路由从手动 `this.admit(req)` 演进为 `WebRoute.auth = 'required'`（对外 `ctx.connection.rpc.handle` 契约保持不变）。
- **本版实机证据**：
  - **2026-12-19（Phase 01 桌面基线）**：使用 `dsh-notification@0.1.0-alpha.2`（`dist/dsh-notification-0.1.0-alpha.2.tgz`）在隔离 `.dev-home/0.2.3-alpha.3` 完成安装、组合、回环服务、客户端 bundle 托管、未授权 `401`、`context`/`test` 往返、卸载与重装，并通过真实 Chrome 完成设置分组唯一行、加载零索权、拒权引导、测试通知、双标签页隔离、刷新保留、动态撤权及 390px 窄屏无溢出检查（0 运行时报错）。
  - **2026-12-20（T10 隔离宿主实测）**：使用同一版本新构建产物 `dist/online-20261220-001919/dsh-notification-0.1.0-alpha.2.tgz`（SHA-256：`B8A938CD20447206B366EB6DCD182A786F993FD0C8D69D76548260E5E186912D`）在隔离 profile `online-20261220-001919`（回环 `127.0.0.1`、空闲端口）完成验证：唯一组合行 `id: dsh-notification`；`window.__DSH_BOOT__` 注入 `@deepseek-ai/schemastery` `.volatile()` `Config` 全部默认值（`when`、`showWorkspaceName`、`showPreview`、`previewLength: 120`、`hideContent: false`、`clickBehavior`、`events`）；客户端 bundle `/plugins/??dsh-notification/client.js&rev=463896e2fa4f` HTTP 200（228,065 字节）；专用 Service Worker `/dsh-notification/sw.js` HTTP 200（`Content-Type: text/javascript; charset=utf-8`、`Service-Worker-Allowed: /dsh-notification/`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-cache`，包含 `dsh-notification-sw-v1`，零 `fetch` 监听、零 `clients.claim`）；未授权 `/dsh-notification/context` 返回 HTTP 401；已认证 `/dsh-notification/<endpoint>` 往返（`client-request` 信封）通过 `context`（24 位十六进制 `scopeKey`）、`test`（匹配 `requestId`）、`poll` 基线（`cursor=0, events=0`）、`poll` 等待（`waitMs=300`）、`event-detail` 缺失（`active=false`）、`session-access` 不存在（`allowed=false`），以及 `poll`/`test` 非法字段拒绝（`dsh-notification/invalid-request`）。
  - **待补实测项**：浏览器 GUI 托盘弹窗视觉与系统聚焦（Chrome/Edge）、真实 HTTPS 穿透、安卓 Chrome 真机以及独立非 `owner` LiveShare 访客账号实机验证仍待后续实测（自动化测试 `15` 文件 / `195` 用例已覆盖对应逻辑与权限边界）。

| 能力 | 公开入口（`0.2.3-alpha.3`） | 依据位置 | 权限与作用范围 | 复用决定 | 未覆盖需求 | 替代实现的移除条件 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 插件清单与版本兼容校验 | `package.json` 的 `dsh.bundle.patch`、`dsh.client`、`engines.dsh`、`peerDependencies` | `@deepseek-ai/dsh-package-manifest/src/types.ts`、`@deepseek-ai/dsh-app-boot/src/plugin-compatibility.ts` | 有 `engines.dsh` 时只校验它并忽略 peers，使用 `semver.satisfies(..., { includePrerelease: true })` | **直接复用** | 需与旧版兼容检查规则对齐 | 不适用 | **实机验证**（隔离安装与组合通过） |
| 宿主与浏览器生命周期 | 宿主 `exports["."]` + `cordis.patch.yml` + `ctx.effect`；浏览器 `exports["./client"]` + `dsh.client.immediately: true` + `window.__ModuleLoader__.load` | `@deepseek-ai/dsh-client-modules/README.md` | 宿主行控制启停与释放；客户端包 `id` 与包名一致，通过 `window.__DSH_BOOT__` 注入并由 `/plugins/...` 提供 | **直接复用** | 浏览器 `apply` 需自包 `try/catch` 防止阻断壳启动 | DSH 保证外部客户端插件 `apply` 异常完全隔离 | **实机验证**（加载、boot graph、bundle HTTP 200、卸载与重装通过；GUI 视觉渲染待浏览器人工实看） |
| 原生通知设置入口 | `ctx.slots.inject` + `ctx.slots.register` 注册到 `settings.general.group.notifications.item` | `@deepseek-ai/dsh-client-ui-settings-general/src/client/index.ts`、`GeneralGroup.tsx` | 归属“设置 → 通用 → 通知”分组；无条目时分组不渲染 | **直接复用**（`src/client/slot-adapter.ts` 对缺失分组的旧版回退 `settings.general.item`） | `0.2.2-rc.5` 及更早版本无该分组 | 所有支持版本均提供 `settings.general.group.notifications.item` 后移除回退 | **实机验证**（真实 Chrome 验证原生“通知”分组仅渲染 1 个可见行） |
| 宿主配置与表单同步 | 宿主 `Config` + 浏览器 `ctx.configForms.get(entryId)` | `@deepseek-ai/dsh-client-ui-settings/README.md` | **宿主共享**，写入会同步到所有设备 | **仅用于后续共享偏好**，不用于此设备开关 | 无法表达按设备独立的偏好 | DSH 提供公开且带身份隔离的设备级偏好服务 | 源码确认 |
| 设备级本地偏好存储 | 无统一公开服务；官方客户端插件按模块使用 `localStorage` | `@deepseek-ai/dsh-client-ui-conversation/src/client/stores.ts` | 仅限当前浏览器来源（origin），默认不含身份隔离 | **最小自研**（`src/client/device-preference.ts`） | 按 `origin + 宿主实例 + 脱敏身份键` 隔离，处理保存失败 | DSH 提供公开的按设备与身份隔离的客户端偏好服务 | 单元测试通过（多设备真机切换待实测） |
| 宿主-浏览器受保护通信 | 宿主 `ctx.connection.rpc.handle('/dsh-notification', handler)`；浏览器 `ctx.connection.rpc.call('/dsh-notification', endpoint, payload, signal)` | `@deepseek-ai/dsh-client-connection/src/rpc-host.ts`、`src/rpc.ts`、`src/client/rpc.ts` | 挂载 `auth: 'required'` 前缀路由；自带 Host/Origin 围栏、认证、`peer.principal`、`rpcId` 校验与点对点响应 | **直接复用** | `0.2.0-rc.2`、`0.2.1-rc.5` 无此 API | `0.2.2-rc.5+` 均原生可用；若需支持更早版需单独评估受保护路由适配 | **实机验证**（未授权 401、已授权 `context`/`test`/`poll`/`event-detail`/`session-access` 往返及 `dsh-notification/invalid-request` 拒绝均在隔离宿主实测通过） |
| 宿主 HTTP 路由与同源静态脚本 | `ctx.webServer.register({ kind, path, auth, handler/resource })` | `@deepseek-ai/dsh-host-webserver/src/index.ts` | 默认 `auth: 'required'`；源码未发现阻断 `worker-src` 的默认 CSP | **按需复用**（仅当安卓实机确认需专用通知脚本时启用） | 需在安卓 HTTPS 真机验证窄作用域 Service Worker | 目标安卓浏览器无需 Service Worker 即可展示系统通知 | **实机验证**（隔离宿主 `/dsh-notification/sw.js` HTTP 200 及响应头实测通过；HTTPS 与安卓真机待实测） |
| 本地化与主题样式 | `ctx.locale.register(ns, dicts)`、`ctx.locale.bind(ns)`、`--dsw-alias-*` CSS 变量 | `@deepseek-ai/dsh-client-locale/src/client/index.ts`、`DeveloperToolsRow.module.css` | 随语言和深浅色主题联动 | **直接复用** | 自有控件遵循原生布局与 `--dsw-alias-*` 变量，不深度导入宿主内部原语 | DSH 提供版本化稳定外部 UI 原语包 | 单元测试通过（浅深主题与手机窄屏视觉待实测） |
| 浏览器系统通知能力 | 无现成封装（`dsh-client-ui-account-notifications` 仅渲染侧栏账号公告卡片） | `@deepseek-ai/dsh-client-ui-account-notifications/README.md` | 依赖站点级 `Notification.permission` | **最小自研**（`src/client/test-notification.ts`） | DSH 本体无浏览器系统通知封装 | DSH 官方提供满足多设备与隐私要求的系统通知服务 | 单元测试通过（Windows/安卓真机弹窗待实测） |
| 宿主会话事件与轮次生命周期 | `ctx.on('session/event', (session, event) => ...)`（`turn/start`、`turn/end`、`assistant/message`、`session/title`）与 `session.header.origin`；标题/工作区通过 `ctx.sessionTitle`、`ctx.workspaceRegistry` | `@deepseek-ai/dsh-session/src/index.ts`、`src/types.ts`、`@deepseek-ai/dsh-agent-loop/src/agent.ts` | 仅宿主进程可见，不发布历史恢复事件；`origin !== undefined` 标识子代理/侧会话 | **直接复用 + 最小聚合**（`src/host/session-events.ts`） | `ctx.remote.$on` 白名单不含 `session/event`、`turn/end` 或 `assistant/message`；`api-session/status` 仅含 `running` 布尔值，无法区分完成/失败/停止/上限；`turn/end` 不自带耗时或最终正文 | DSH 原生在远程事件中提供带权限过滤、轮次原因与安全预览的会话结束事件 | 源码确认 + 隔离宿主 `poll`/`event-detail` RPC 端点实测（真实活跃会话浏览器 GUI 端到端待补） |
| 等待事项生命周期（批准/问题/计划审阅） | 宿主 waterfall：`approval/request`、`user-questions/request`（通过 `intent.kind` 区分 `question`/`plan-review`/`approval`）；客户端只读映射：`ctx.uiSession.pendingInteractions` | `@deepseek-ai/dsh-user-approval/src/index.ts`、`@deepseek-ai/dsh-user-questions/src/index.ts`、`@deepseek-ai/dsh-plan-mode/src/index.ts`、`@deepseek-ai/dsh-client-ui-session/src/client/index.ts` | 远程 waterfall 仅发往 `owner`；`pendingInteractions` 仅暴露每会话最高优先级项且部分键为每页自增/随机 | **宿主被动监听 + 稳定键**（`return next()` 不消费原交互）；客户端提供兼容适配（`src/client/pending-interactions.ts`） | 客户端无跨标签页一致的审批/无 `callId` 问题键，且高优先级项会遮挡低优先级项 | DSH 为每条等待请求提供跨标签页稳定的全局请求键与生命周期事件 | 源码确认 + 单元/集成测试通过（隔离宿主 `poll`/`event-detail` 端点实测；真实等待交互 GUI 复核待补） |
| 宿主会话级访问控制 | `ctx.remoteAccess.decide({ principal, action, resources: [{ kind: 'session', id }] })` | `@deepseek-ai/dsh-api-remote-access/src/index.ts` | 非 `owner` 必须显式传入 `peer.principal` 经 `decide()` 校验；在 `ctx.connection.rpc.handle` 中 `ctx.invocation` 为 `undefined`，禁止调用 `allows()`（会 fail-open） | **直接复用（强制 fail-closed）** | `ctx.connection.rpc.handle` 不自动做会话资源校验；`remoteAccess` 缺失时对非 `owner` 必须拒绝下发 | DSH 为非 Typert 通道提供统一资源授权拦截 | 源码确认 + 隔离宿主 `session-access` 实测（`allowed=false`）及单元/集成测试；实机非 `owner` 账号受阻于本地单所有者环境 |
| 宿主共享默认配置与写权限 | 宿主导出 `@deepseek-ai/schemastery` `.volatile()` `Config` + `ctx.settings.configure({ auto: false }, ctx.fiber)`；客户端 `ctx.configForms.get('dsh-notification')` + `ctx.remoteAccess` 校验 `settings/mutate` | `@deepseek-ai/dsh-settings/src/schema.ts`、`@deepseek-ai/dsh-client-ui-settings/src/client/config-form.ts`、`@deepseek-ai/dsh-api-gateway/src/index.ts` | `settings/*` 由 Gateway 对非 `owner` 拒绝；注意 `ConfigFormSnapshot.writable` 恒为 `true`，客户端必须另行查 `remoteAccess` 决定是否开放全局写入口 | **直接复用**（全局默认值走共享配置，设备覆盖走本地存储） | 无原生设备级覆盖存储 | DSH 提供原生设备级偏好存储 | **实机验证**（隔离宿主 `window.__DSH_BOOT__` `.volatile()` `Config` 默认值注入已测；多角色共享写权限 GUI 交互待非 `owner` 实测） |
| 前台会话识别与原生会话跳转 | `ctx.layout.panelInfo`（`activePanelId === null`）、`ctx.sessions.list`（`(row.retainedBy.mainView ?? 0) > 0`）、`ctx.workspaces.list`、`ctx.uiWorkspace.openSession(target)` | `@deepseek-ai/dsh-client-ui-layout/src/client/service.ts`、`@deepseek-ai/dsh-client-ui-workspace/src/client/navigation.ts`、`@deepseek-ai/dsh-client-ui-settings-general/src/client/SettingsRoot.tsx` | `openSession` 直接切换主区域并隐藏其他主面板；**关键发现**：原生设置是模态弹窗（`[data-shortcut-modal="settings"]`），打开时 `activePanelId` 仍为 `null` | **直接复用 + 模态状态补充检测** | 无公开 Cordis 服务暴露设置弹窗开关状态 | DSH 暴露设置弹窗或前台会话聚焦状态服务 | 源码确认 + 单元/集成测试通过（桌面浏览器 GUI 真实切换与 OS 聚焦待实测） |
| 专用通知 Service Worker 托管 | `ctx.webServer.register({ kind: 'exact', path: '/dsh-notification/sw.js', auth: 'anonymous', resource })` | `@deepseek-ai/dsh-host-webserver/src/index.ts`、`@deepseek-ai/dsh-client-connection/src/api-request-trust.ts` | 无 CSP 阻断；`writeResponse` 原样透传 `Content-Type`；即便 `auth: 'anonymous'` 仍经过 `isTrustedApiRequest`（Host/Origin/Sec-Fetch-Site）；默认最大作用域自然收敛在 `/dsh-notification/`；Electron 无 `webServer` 需按能力跳过 | **按需提供窄作用域专用脚本**（不注册 `fetch`，不接管根作用域，不借用非本插件注册） | DSH 本体无通知专用 Service Worker | DSH 提供官方通知展示通道 | **实机验证**（隔离宿主 `/dsh-notification/sw.js` HTTP 200、响应头、`dsh-notification-sw-v1` 标识与零 `fetch`/零 `clients.claim` 已测；HTTPS 与安卓真机待实测） |

### 2.6 DSH `0.3.0-rc.4`

- **整体状态**：已对核心子包完成源码核查，尚未做实机安装验证。
- **源码确认结果**：

| 能力 | `0.3.0-rc.4` 实际接口情况 | 依据位置 | 验证状态 |
| --- | --- | --- | --- |
| 插件兼容校验 | 具备 `evaluatePluginCompatibility`（支持 `engines.dsh`） | `@deepseek-ai/dsh-app-boot@0.3.0-rc.4` | 源码确认 |
| 原生通知设置入口 | **已有** `settings.general.group.notifications.item` 与 `settings.general.item` | `@deepseek-ai/dsh-client-ui-settings-general@0.3.0-rc.4` | 源码确认 |
| 宿主-浏览器受保护通信 | **已有** `ctx.connection.rpc.handle`（含 `auth: 'required'`）且 `ConnectionRpcHandler` 签名与 `0.2.3-alpha.3` 一致 | `@deepseek-ai/dsh-client-connection@0.3.0-rc.4/src/rpc.ts` | 源码确认 |

---

## 3. 跨版本接口差异对照（汇总视图）

| 能力 / 接口点 | `0.2.0-rc.2` | `0.2.1-rc.5` | `0.2.2-rc.5` | `0.2.3-alpha.3` | `0.3.0-rc.4` | 适配层策略 |
| --- | --- | --- | --- | --- | --- | --- |
| 兼容校验（`evaluatePluginCompatibility`） | 无（源码确认） | 无（源码确认） | 有（源码确认） | 有（实机验证） | 有（源码确认） | 当前 `engines.dsh` 仅声明已实机验证版本；多版实测后再扩展范围 |
| 通知分组槽位（`settings.general.group.notifications.item`） | **无**，仅 `settings.general.item`（源码确认） | **无**，仅 `settings.general.item`（源码确认） | **无**，仅 `settings.general.item`（源码确认） | **有**（源码确认） | **有**（源码确认） | `src/client/slot-adapter.ts` 优先注册通知分组，缺失时微任务回退 `settings.general.item`，全程至多 1 处 |
| 受保护点对点 RPC（`ctx.connection.rpc.handle`） | **无**（源码确认） | **无**（源码确认） | **有**（内部 `admit(req)`，契约一致，源码确认） | **有**（`auth: 'required'`，**实机验证**） | **有**（`auth: 'required'`，源码确认） | 宿主适配层检测 `typeof rpc?.handle === 'function'`；`0.2.2-rc.5+` 同一代码零改动复用，更早版暂不宣称支持 |
| 资源级访问控制（`@deepseek-ai/dsh-api-remote-access`） | **无此包**（元数据确认） | 有此包（元数据确认） | 有此包（元数据确认） | 有此包（源码确认） | 有此包（元数据确认） | Phase 02+ 按能力检测；无法确认会话权限时不发送 |
| 侧栏账号公告（`@deepseek-ai/dsh-client-ui-account-notifications`） | 无此包（元数据确认） | 无此包（元数据确认） | 有此包（元数据确认） | 仅账号公告卡片（源码确认） | 有此包（元数据确认） | 与本插件无关，不依赖、不冲突 |

---

## 4. 当前基线（`0.2.3-alpha.3`）下的 T01 关键问题结论

1. **设置是共享还是本机？** `ctx.configForms` 为宿主共享配置（通过宿主导出 `@deepseek-ai/schemastery` `.volatile()` `Config` 并关闭自动表单）；此设备开关与设备级覆写保存在浏览器本地存储（`src/client/device-preference.ts`），不写入宿主共享设置。注意 `ConfigFormSnapshot.writable` 恒为 `true`，客户端必须通过 `ctx.remoteAccess` 校验 `settings/mutate` 决定是否允许修改共享默认设置。
2. **测试结果如何只返回发起页面？** 已复合并实机验证 `ctx.connection.rpc.handle('/dsh-notification', ...)` 与 `ctx.connection.rpc.call('/dsh-notification', 'test', ...)` 的点对点受保护 HTTP 请求-响应，无广播。
3. **退出登录、切换身份后如何避免复用上个身份的偏好？** 宿主在 `/dsh-notification/context` 中根据 `peer.principal` 与实例标识计算 24 位非秘密 `scopeKey`，客户端按 `origin + scopeKey` 隔离本地偏好并在 `connection/reset` 时取消进行中请求、重新拉取 `scopeKey`。
4. **只看会话 A 时能否安全观察后台会话 B（不加载 B 历史）？** 源码确认 `ctx.remote.$on` 不转发 `session/event`、`turn/end` 或 `assistant/message`，`api-session/status` 仅提供 `running` 布尔值不足以区分完成/失败/停止/上限。因此采用**宿主被动监听 `session/event`（过滤 `session.header.origin !== undefined` 排除子代理）+ `approval/request` / `user-questions/request`（`return next()` 不消费原交互）**，通过现有受认证 `/dsh-notification` RPC 通道提供长轮询 `poll`（仅发已授权最小事件元数据，首次调用建立基线不重放历史）与按需 `event-detail`（单页中选且策略允许时才按权限与隐私标志拉取标题/工作区/安全预览）。
5. **如何确保事件只给有权者？** 源码确认在 `ctx.connection.rpc.handle` 内 `ctx.invocation` 为 `undefined`，禁止调用 `ctx.remoteAccess.allows()`（会 fail-open）。必须使用 `ctx.remoteAccess.decide({ principal: peer.principal, action: 'session/state', resources: [{ kind: 'session', id }] })`；对等待请求额外要求 `peer.principal.kind === 'owner'`（与 `dsh-api-gateway` 保持一致）；当非 `owner` 且无法调用 `remoteAccess.decide` 时一律 fail-closed（不下发任何事件或标识）。
6. **如何判断前台正在查看目标会话并避免设置页误判？** 同时满足：`document.visibilityState === 'visible'`、`document.hasFocus()`、`ctx.layout.panelInfo.getSnapshot().activePanelId === null`、原生设置弹窗（`[data-shortcut-modal="settings"]`）未打开，且 `ctx.sessions.list` 中 `(row.retainedBy.mainView ?? 0) > 0` 的会话 ID 等于目标会话 ID。
7. **专用通知 Service Worker 是否可行？** 源码确认可通过 `ctx.webServer.register({ kind: 'exact', path: '/dsh-notification/sw.js', auth: 'anonymous', resource })` 提供窄作用域脚本，无 CSP 阻断，透传 `Content-Type`，且受 `isTrustedApiRequest` 保护。脚本仅处理通知展示与 `notificationclick`，不注册 `fetch`、不接管根作用域；客户端展示前严格核对 `registration.active.scriptURL` 归属本插件，绝不借用、覆盖或注销其他插件注册。

> 权限实测注记：当前本地独立隔离环境以宿主所有者（`owner`）身份运行，缺少独立非 `owner` 共享访客账号的实机环境；非 `owner` 有权/无权/运行中撤权边界将在单元测试与宿主 RPC 集成测试中完整覆盖，隔离环境实测报告中明确区分已实测项与无独立受限身份的受阻项，不以 `owner` 代替受限身份。
