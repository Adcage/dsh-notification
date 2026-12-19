# DSH 版本兼容性记录

> 遵循 [设计文档](design.md) 第 9.4 节与 [项目协作规范](../AGENTS.md) 要求：按“插件版本 + DSH 确切版本”记录真实环境、通过的能力、限制与验证日期。只检查过源码的版本仍标记为**未验证**，不提前宣称兼容。

## 1. 当前验证产物

| 字段 | 值 |
| --- | --- |
| 插件包名与版本 | `@adcage/dsh-notification@0.4.0` |
| 打包产物 | `dist/release-0.4.0/adcage-dsh-notification-0.4.0.tgz` |
| SHA-256 | `CCD3A5362BAAA5F96E21E21A8BD9F230A121D13809862C0E00FE71A7789D9FF3` |
| 包内容检查（`tar -tf`） | 仅含发布文件：`lib/`、`cordis.patch.yml`、`package.json`、`README.md`、`LICENSE` |
| 当前 `engines.dsh` 声明 | `0.2.3-alpha.3`（严格收敛到已实机验证的版本） |
| 测试宿主环境 | Windows / PowerShell 7 / Node.js `v24.22.0` / pnpm `10.18.1` |

## 2. 分版本兼容矩阵

状态仅使用：**已验证 / 部分支持 / 不兼容 / 未验证**。

| 插件版本 | DSH 确切版本 | 状态 | 已通过的能力（实测证据） | 已知限制 / 未覆盖项 | 验证日期 |
| --- | --- | --- | --- | --- | --- |
| `@adcage/dsh-notification@0.4.0` | `0.2.3-alpha.3` | **已验证**（Phase 09 全路线终验：双浏览器 UI/SW + 真实会话轮次 E2E + X01 共存） | 产物 `dist/release-0.4.0/adcage-dsh-notification-0.4.0.tgz`（SHA-256 `CCD3A5362BAAA5F96E21E21A8BD9F230A121D13809862C0E00FE71A7789D9FF3`）；`pnpm check` 24 个测试文件 / **342 项全过**（含外部渠道 SSRF/HMAC/熔断/脱敏 19 项 + PWA 共存 X01 六组合 19 项）；隔离 profile `final-0.4.0` 真实 Chrome `159.0.8154.108` 与 Edge `159.0.4402.55` UI/SW/权限/390px 暗浅色 E2E 各 **12/12 通过**，且双浏览器真实 DSH 会话轮次（提示 → AgentLoop → `session/event` → `/dsh-notification/poll` & `event-detail` → 清理 Markdown 的通知弹窗 → 点击通知调用原生 `uiWorkspace.openSession` 切回目标会话）均**全部通过** | 多版本 DSH（`0.2.2-rc.5` / `0.3.0-rc.4`）在当前网络限时内未能下载全量包实装，`engines.dsh` 维持 `0.2.3-alpha.3`；物理安卓真机 HTTPS 穿透与锁屏/强杀实机待真机补充 | 2026-12-20 |
| `@adcage/dsh-notification@0.3.0` | `0.2.3-alpha.3` | **已验证**（Phase 08 精细控制与跨设备协同工程基线） | 产物 `dist/release-0.3.0/adcage-dsh-notification-0.3.0.tgz`（SHA-256 `B31D826BBC1A8A7881BC1B76C9158EA69F676BE29EA4089937A7321F72A22439`）；`pnpm check` 22 个测试文件 / 304 项全过：4 层继承与隐私底线、跨午夜免打扰与等待放行、最短任务耗时（仅完成轮次）、同一会话最短通知间隔、Web Audio 轻柔提示音与自动播放拦截降级、安全单趟自定义模板（隐藏内容强制忽略模板）、按 `(origin, scopeKey)` 隔离的 50 条有界通知记录（不存正文）及默认关闭的跨设备补提醒协调器 | 完整双浏览器最终实机 E2E 与 Phase 09 合并后在终验统一回归 | 2026-12-20 |
| `@adcage/dsh-notification@0.2.0` | `0.2.3-alpha.3` | **已验证**（Phase 07 后台 Web Push 工程基线） | 产物 `dist/release-0.2.0/adcage-dsh-notification-0.2.0.tgz`（SHA-256 `D22931D1979B968804B147E6BD49E5F2A0B2FA83B6E59BCC6F8C9B1B0464228D`）；`pnpm check` 19 个测试文件 / 254 项全过：零第三方运行依赖的 RFC 8292 VAPID ES256 JWT + RFC 8291 `aes128gcm` 端到端加解密往返、按 principal 隔离订阅持久化与 404/410 自动清理、B02 在线/后台双通道去重（`system-requested`/`suppressed`/`expired` 零补发、离线未确认隐私零正文外泄）、SW `push` 与 `pushsubscriptionchange`（保持零 `fetch`/零缓存/零 `clients.claim`）及独立页设备列表/撤销 UI | 真机物理锁屏/彻底退出浏览器/安卓强制停止（B01）待真机环境逐台实测登记 | 2026-12-20 |
| `@adcage/dsh-notification@0.1.0` | `0.2.3-alpha.3` | **已验证**（Phase 06 首版完整回归：双浏览器真实会话轮次 E2E） | 产物 `dist/release-0.1.0/adcage-dsh-notification-0.1.0.tgz`（SHA-256 `E57A5906CD41D00FCB94418677B412E1813EFCBDD0771CF782F3FCE3395A79F6`）；`pnpm check` 16 个测试文件 / 213 项全过；隔离 profile（使用临时本地 Messages SSE 模拟服务、零触碰日常 profile）真实 Chrome `159.0.8154.59` 与 Edge `159.0.4402.55` 跑通完整真实 DSH 会话链路：输入提示 -> DSH 真实 AgentLoop 执行 -> `session/event` (`turn/end`) -> `/dsh-notification/poll` -> `/dsh-notification/event-detail` -> 弹出“端到端真实会话测试 · 回答完成”及去 Markdown 预览与耗时 -> 点击通知调用原生 `uiWorkspace.openSession` 从独立通知页准确切回目标会话 | 多版本 DSH（`0.2.2-rc.5` / `0.3.0-rc.4`）在当前网络下载全量包超时未能实机安装，故 `engines.dsh` 严格维持 `0.2.3-alpha.3`；HTTPS 穿透与安卓真机未测 | 2026-12-20 |
| `@adcage/dsh-notification@0.1.0-alpha.4` | `0.2.3-alpha.3` | **已验证**（Phase 05.5 独立界面与默认开启，Chrome 159 & Edge 159 双浏览器 CDP E2E） | 产物 `dist/p55-0.1.0-alpha.4/adcage-dsh-notification-0.1.0-alpha.4.tgz`（SHA-256 `23E33CC41B46F04C683745BD10F54724A8D3C4DCF906965E9EC3362318A5DD02`）；`pnpm check` 16 个测试文件 / 213 项全过；隔离 profile `p55-0.1.0-alpha.4` 真实 Chrome `159.0.8154.59` 与 Edge `159.0.4402.55` CDP E2E 各 **12/12 通过**（0 异常）：进入自动索权、主界面左侧独立“通知”入口与独立页、一键授权提示条、设置弹窗左侧独立“通知”导航且“通用设置”无重复行、授权后开箱默认开启并自动注册窄作用域 `/dsh-notification/sw.js`（无根作用域劫持）、不手动切开关直接发送测试通知成功、390px 暗浅色零溢出、手动关闭后刷新保留关闭态 | 有头模式 OS 托盘视觉弹窗待人工目视；HTTPS 穿透与安卓真机未测；多版本 DSH 实机安装交接 Phase 06 | 2026-12-20 |
| `@adcage/dsh-notification@0.1.0-alpha.3` | `0.2.3-alpha.3` | **已验证**（npm 预览发布包 + 真实 Chrome 159 CDP 基线） | 产物 `adcage-dsh-notification-0.1.0-alpha.3.tgz`（SHA-256 `AB2DF56AC7E361B5FFD5FBC02D6429A90BC147AABEB782F59C8A3AC4282FC625`）含 `lib/`、`cordis.patch.yml`、`package.json`、`README.md`、`LICENSE`；`pnpm check` 15 个测试文件 / 195 项全过；隔离 profile `release-0.1.0-alpha.3` 组合行 `id: dsh-notification` + `name: '@adcage/dsh-notification'` 与真实 Chrome `159.0.8154.59` CDP E2E **13/13 通过**（0 异常） | 有头模式 OS 托盘视觉弹窗与真实模型对话切窗待人工目视确认；A07/A08 真实 HTTPS 穿透与安卓 Chrome 真机未测；P01 实机非 `owner` 访客账号受阻；多版本 DSH 实机安装交接 Phase 06 | 2026-12-20 |
| `0.1.0-alpha.2` | `0.2.3-alpha.3` | **已验证**（T10 工程、隔离宿主与双浏览器 CDP 基线） | 产物 `dist/online-20261220-001919/dsh-notification-0.1.0-alpha.2.tgz`（SHA-256 `B8A938CD20447206B366EB6DCD182A786F993FD0C8D69D76548260E5E186912D`）仅含发布文件；`pnpm check` 15 个测试文件 / 195 项测试全过（0 失败 0 警告）；隔离环境 `online-20261220-001919`（回环 `127.0.0.1`）实测通过：唯一组合行 `id: dsh-notification`、`window.__DSH_BOOT__` 注入 `.volatile()` `Config` 全部默认值、`/plugins/??dsh-notification/client.js&rev=463896e2fa4f` HTTP 200（228,065 字节）、专用 SW `/dsh-notification/sw.js` HTTP 200（含合法头、标识 `dsh-notification-sw-v1`、零 `fetch`、零 `clients.claim`）、未授权 `/dsh-notification/context` 401、已认证 `context`/`test`/`poll`/`event-detail`/`session-access` 往返与非法字段拒绝；真实 Google Chrome `159.0.8154.59` 与 Microsoft Edge `159.0.4402.55` CDP E2E 各 **13/13 通过**（0 异常、原生设置弹窗与唯一可见通知行、拒权/授权/动态撤权/刷新保留、窄作用域 SW 注册零根劫持、A11 联动与 390px 暗浅色零溢出、双标签页测试通知零广播） | 有头模式 OS 托盘视觉弹窗与真实模型对话切窗待人工目视确认；A07/A08 真实 HTTPS 穿透与安卓 Chrome 真机未测；P01 实机非 `owner` 访客账号受阻于本地单所有者环境；多版本 DSH 实机安装交接 Phase 06 | 2026-12-20 |
| `0.1.0-alpha.2` | `0.2.3-alpha.3` | **已验证**（Phase 01 桌面 Chrome 基线） | 产物 `dist/dsh-notification-0.1.0-alpha.2.tgz`（SHA-256 `1C379BAE2FFC3D03636809EEB77C66381D21AA9485FD93FB1E25052C041D7710`）：隔离安装、配置组合（唯一行）、重启保留、`window.__DSH_BOOT__` 注入、客户端 bundle HTTP 200、未授权 `401` 拒绝、已授权 `context`/`test` 往返、非法载荷拒绝、卸载无残留与重装恢复；真实 Chrome E2E 通过（原生“通知”分组唯一可见行、加载零索权、拒权文案、开启开关、测试通知构造、双标签页零广播、刷新保留、动态撤权禁用、390px 窄屏无溢出、0 运行时错误）；18/18 单元测试通过 | 安卓手机端 HTTPS 实测（F09）经用户确认暂缓；OS 托盘弹窗与 Edge 留待后续业务阶段人工实看 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.0`（正式版） | **未验证** | — | npm 上不存在无后缀的 `0.2.0` 正式版，无法取得安装测试 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.0-rc.2` | **未验证**（源码核查显示缺少核心通信接口） | 仅源码核查：无 `settings.general.group.notifications.item`（客户端适配器可回退 `settings.general.item`），**无 `ctx.connection.rpc.handle`** | 尚未实机安装；因缺少原生受保护 RPC 通道，核心测试链路若要支持需另评估受保护路由适配 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.1-rc.5` | **未验证**（源码核查显示缺少核心通信接口） | 仅源码核查：无 `settings.general.group.notifications.item`，**无 `ctx.connection.rpc.handle`** | 尚未实机安装；核心受保护 RPC 缺失原因同 `0.2.0-rc.2` | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.2-rc.5` | **未验证**（仅源码核查） | 源码确认已有相同签名的 `ctx.connection.rpc.handle`，无通知分组槽位（适配器可回退 `settings.general.item`） | 尚未在独立 `0.2.2-rc.5` 隔离环境中执行真实安装与运行验证 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.3.0-rc.4` | **未验证**（仅源码核查） | 源码确认具备 `settings.general.group.notifications.item`、`ctx.connection.rpc.handle`（含 `auth: 'required'`）与 `evaluatePluginCompatibility` | 尚未在独立 `0.3.0-rc.4` 隔离环境中执行真实安装与运行验证 | 2026-12-19 |

## 3. 兼容策略结论（基于当前证据）

- `0.2.2-rc.5`、`0.2.3-alpha.3`、`0.3.0-rc.4` 的受保护 RPC 接口（`ctx.connection.rpc.handle`）对外签名一致，底层认证机制演进（`admit(req)` → `auth: 'required'`）由 DSH 自身维护，本插件无需为这些版本复制维护线。
- `0.2.2-rc.5` 缺失 `settings.general.group.notifications.item` 槽位，已由 [slot-adapter.ts](../src/client/slot-adapter.ts) 集中按能力回退 `settings.general.item`。
- `0.2.0-rc.2` 与 `0.2.1-rc.5` 尚未引入 `ctx.connection.rpc.handle`；在确认是否有必要为这两个早期预发布版本单独维护回退通道前，不扩大 `engines.dsh` 声明。
