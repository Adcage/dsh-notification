# DSH 原生能力与分版本差异清单

> 维护起点：2026-12-19 · 最近更新：2026-12-19 · 仓库基线：`5cc9f37`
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
- **本版实机证据**：使用独立安装包 `dsh-notification@0.1.0-alpha.2` 在隔离 `.dev-home/0.2.3-alpha.3` 完成安装、组合、启动回环服务、客户端 bundle 托管、未授权 `401` 拒绝、已授权 `context`/`test` 往返、非法载荷拒绝、卸载无残留与重装恢复；并通过真实 Chrome 浏览器完成原生“通知”分组唯一可见行渲染、加载零索权、拒权引导、开启与测试通知、双标签页隔离、刷新保留偏好、动态撤权及 390px 窄屏无溢出实测（0 运行时报错）。

| 能力 | 公开入口（`0.2.3-alpha.3`） | 依据位置 | 权限与作用范围 | 复用决定 | 未覆盖需求 | 替代实现的移除条件 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 插件清单与版本兼容校验 | `package.json` 的 `dsh.bundle.patch`、`dsh.client`、`engines.dsh`、`peerDependencies` | `@deepseek-ai/dsh-package-manifest/src/types.ts`、`@deepseek-ai/dsh-app-boot/src/plugin-compatibility.ts` | 有 `engines.dsh` 时只校验它并忽略 peers，使用 `semver.satisfies(..., { includePrerelease: true })` | **直接复用** | 需与旧版兼容检查规则对齐 | 不适用 | **实机验证**（隔离安装与组合通过） |
| 宿主与浏览器生命周期 | 宿主 `exports["."]` + `cordis.patch.yml` + `ctx.effect`；浏览器 `exports["./client"]` + `dsh.client.immediately: true` + `window.__ModuleLoader__.load` | `@deepseek-ai/dsh-client-modules/README.md` | 宿主行控制启停与释放；客户端包 `id` 与包名一致，通过 `window.__DSH_BOOT__` 注入并由 `/plugins/...` 提供 | **直接复用** | 浏览器 `apply` 需自包 `try/catch` 防止阻断壳启动 | DSH 保证外部客户端插件 `apply` 异常完全隔离 | **实机验证**（加载、boot graph、bundle HTTP 200、卸载与重装通过；GUI 视觉渲染待浏览器人工实看） |
| 原生通知设置入口 | `ctx.slots.inject` + `ctx.slots.register` 注册到 `settings.general.group.notifications.item` | `@deepseek-ai/dsh-client-ui-settings-general/src/client/index.ts`、`GeneralGroup.tsx` | 归属“设置 → 通用 → 通知”分组；无条目时分组不渲染 | **直接复用**（`src/client/slot-adapter.ts` 对缺失分组的旧版回退 `settings.general.item`） | `0.2.2-rc.5` 及更早版本无该分组 | 所有支持版本均提供 `settings.general.group.notifications.item` 后移除回退 | **实机验证**（真实 Chrome 验证原生“通知”分组仅渲染 1 个可见行） |
| 宿主配置与表单同步 | 宿主 `Config` + 浏览器 `ctx.configForms.get(entryId)` | `@deepseek-ai/dsh-client-ui-settings/README.md` | **宿主共享**，写入会同步到所有设备 | **仅用于后续共享偏好**，不用于此设备开关 | 无法表达按设备独立的偏好 | DSH 提供公开且带身份隔离的设备级偏好服务 | 源码确认 |
| 设备级本地偏好存储 | 无统一公开服务；官方客户端插件按模块使用 `localStorage` | `@deepseek-ai/dsh-client-ui-conversation/src/client/stores.ts` | 仅限当前浏览器来源（origin），默认不含身份隔离 | **最小自研**（`src/client/device-preference.ts`） | 按 `origin + 宿主实例 + 脱敏身份键` 隔离，处理保存失败 | DSH 提供公开的按设备与身份隔离的客户端偏好服务 | 单元测试通过（多设备真机切换待实测） |
| 宿主-浏览器受保护通信 | 宿主 `ctx.connection.rpc.handle('/dsh-notification', handler)`；浏览器 `ctx.connection.rpc.call('/dsh-notification', endpoint, payload, signal)` | `@deepseek-ai/dsh-client-connection/src/rpc-host.ts`、`src/rpc.ts`、`src/client/rpc.ts` | 挂载 `auth: 'required'` 前缀路由；自带 Host/Origin 围栏、认证、`peer.principal`、`rpcId` 校验与点对点响应 | **直接复用** | `0.2.0-rc.2`、`0.2.1-rc.5` 无此 API | `0.2.2-rc.5+` 均原生可用；若需支持更早版需单独评估受保护路由适配 | **实机验证**（未授权 401、已授权 `context`/`test` 200、非法载荷拒绝均实测通过） |
| 宿主 HTTP 路由与同源静态脚本 | `ctx.webServer.register({ kind, path, auth, handler/resource })` | `@deepseek-ai/dsh-host-webserver/src/index.ts` | 默认 `auth: 'required'`；源码未发现阻断 `worker-src` 的默认 CSP | **按需复用**（仅当安卓实机确认需专用通知脚本时启用） | 需在安卓 HTTPS 真机验证窄作用域 Service Worker | 目标安卓浏览器无需 Service Worker 即可展示系统通知 | 源码确认（安卓真机待实测） |
| 本地化与主题样式 | `ctx.locale.register(ns, dicts)`、`ctx.locale.bind(ns)`、`--dsw-alias-*` CSS 变量 | `@deepseek-ai/dsh-client-locale/src/client/index.ts`、`DeveloperToolsRow.module.css` | 随语言和深浅色主题联动 | **直接复用** | 自有控件遵循原生布局与 `--dsw-alias-*` 变量，不深度导入宿主内部原语 | DSH 提供版本化稳定外部 UI 原语包 | 单元测试通过（浅深主题与手机窄屏视觉待实测） |
| 浏览器系统通知能力 | 无现成封装（`dsh-client-ui-account-notifications` 仅渲染侧栏账号公告卡片） | `@deepseek-ai/dsh-client-ui-account-notifications/README.md` | 依赖站点级 `Notification.permission` | **最小自研**（`src/client/test-notification.ts`） | DSH 本体无浏览器系统通知封装 | DSH 官方提供满足多设备与隐私要求的系统通知服务 | 单元测试通过（Windows/安卓真机弹窗待实测） |
| 后续 Phase 预查：会话事件与等待请求（暂不接入） | `ctx.remote.$on` 白名单：`api-session/*`、`approval/request`、`user-questions/request` | `@deepseek-ai/dsh-api-remotes/src/remote-events.ts` | 受 `dsh-api-remote-access` 资源权限约束 | **Phase 02 优先复用** | 需核实轮次最终文本提取与权限过滤 | 不适用 | 源码确认 |
| 后续 Phase 预查：会话导航与访问控制（暂不接入） | `workspaceNavigation.openSession(sessionId)`、`ctx.remoteAccess`、`useSessionAccess` | `@deepseek-ai/dsh-client-ui-conversation/src/client/apply.ts`、`@deepseek-ai/dsh-api-remote-access/src/client/index.ts` | 遵守会话访问权 | **Phase 05 优先复用** | 需核实外部插件获取导航接口的方式 | 不适用 | 源码确认 |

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

1. **设置是共享还是本机？** `ctx.configForms` 为宿主共享配置；此设备开关已实现为浏览器本地存储（`src/client/device-preference.ts`），不写入宿主共享设置。
2. **测试结果如何只返回发起页面？** 已复合并实机验证 `ctx.connection.rpc.handle('/dsh-notification', ...)` 与 `ctx.connection.rpc.call('/dsh-notification', 'test', ...)` 的点对点受保护 HTTP 请求-响应，无广播。
3. **退出登录、切换身份后如何避免复用上个身份的偏好？** 宿主在 `/dsh-notification/context` 中根据 `peer.principal` 与实例标识计算 24 位非秘密 `scopeKey`，客户端按 `origin + scopeKey` 隔离本地偏好并在 `connection/reset` 时取消进行中请求、重新拉取 `scopeKey`。
