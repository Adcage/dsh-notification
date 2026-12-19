# 后续阶段联合规划文档：Phase 05.5 ～ Phase 09

> 状态：**已规划，待确认后按阶段实施**。编写日期：2026-12-20 · 仓库基线：`9d69daa`（`v0.1.0-alpha.3`）· 已发布包：`@adcage/dsh-notification@0.1.0-alpha.3`（npm `latest` / `alpha`）· 当前已实机验证宿主：DSH `0.2.3-alpha.3`。
> 本文档仅用于规划后续阶段的目标、范围、代码落点、约束与验收标准；**不授权在本轮修改任何业务代码、安装或发布**。

---

## 0. 文档目标与依据

本文档基于以下事实与项目规范编写：

- [项目协作规范](../../AGENTS.md)
- [产品与技术设计](../design.md)
- [DSH 原生能力清单](../dsh-capabilities.md)
- [版本兼容记录](../compatibility.md)
- [Phase 02～05 实施与验收记录](2026-12-19-online-notifications.md)

**当前现状摘要（已从代码与实测确认）**：

- `@adcage/dsh-notification@0.1.0-alpha.3` 已完成在线会话通知核心链路（T01～T10），通过 `pnpm check`（15 个测试文件 / 195 项测试）、隔离 DSH `0.2.3-alpha.3` 安装（含直接从 npm 安装）与 Chrome `159.0.8154.59` / Edge `159.0.4402.55` CDP E2E（各 13/13 通过）。
- **已暴露的首要可用性问题（本次优先在 Phase 05.5 修正）**：
  1. 当前设置入口仅挂载在 `settings.general.group.notifications.item`（“设置 → 通用”最下方），位置过深，用户装完插件进入对话后难以发现；
  2. 新设备默认 `enabled: false`，且不会主动触发权限申请，导致用户在未手动进入通用设置前完全收不到通知。

---

## 1. 用户需求复述与边界划分

### 1.1 用户明确要求（已确认）

1. **独立通知界面（双入口）**：
   - 在 DSH **设置弹窗左侧**提供独立的「通知」菜单项与独立配置页面（不再塞在「通用」设置分组下）；
   - 在 DSH **主界面左侧边栏**也提供独立的「通知」入口，点击后直接打开独立通知主面板（两处共享同一套状态，后续通知记录与设备状态也承载于此）。
2. **默认开启与主动申请权限**：
   - 插件安装后默认开启接收通知（新设备默认期望开启，而非默认关闭）；
   - 在进入页面 / 安装完成加载时、以及系统准备发送通知但浏览器尚未授权时，主动触发一次浏览器通知权限申请。
3. **统一规划后续全部阶段**：将本次入口与默认开启改造及后续 Phase 06～09 合并写入同一份分阶段计划文档。

### 1.2 用户明确暂不做（本次非目标）

- 暂不修改 `plan-review`（等待审阅计划）的通知文案以展示计划摘要；
- 暂不修改“发送测试通知”的文案格式为示例回复预览。

### 1.3 必须如实记录的浏览器客观限制（事实）

- 现代桌面与移动端浏览器（Chrome / Edge / Safari / Firefox）的安全策略可能拦截**无用户手势（user activation）**时的 `Notification.requestPermission()` 调用（或将其静默降级为地址栏安静图标）。
- **落地策略（满足用户意图且不卡死、不循环骚扰）**：
  1. 偏好层面：新设备默认 `enabled: true`（仅当用户主动关闭开关时持久化 `enabled: false`；已显式关闭的老用户不被升级强制重开）；
  2. 权限申请触发链（按顺序、严格防循环）：
     - **进入界面 / 安装加载时**：若 `enabled === true` 且 `Notification.permission === 'default'` 且本会话尚未自动申请过，立即尝试调用一次 `Notification.requestPermission()`；
     - **首次用户手势兜底**：若加载时自动调用被浏览器拒绝/未生效（权限仍为 `default`），在当前页面监听一次性的首次点击/按键交互（`pointerdown` / `keydown`，`{ once: true }`）再次尝试申请，并在独立通知页及可选顶部轻量提示条中提供一键“允许通知”按钮；
     - **即将发送首条通知时**：若用户未关闭开关且权限仍为 `default`、且本会话尚未达到尝试上限，尝试发起一次申请；
     - **防死循环熔断**：一旦权限为 `denied`、或用户点过关闭/拒绝、或超过本会话尝试上限，停止自动弹窗，转为清晰可操作的“请在网站权限中允许通知”指引。

### 1.4 后续阶段仍待用户确认的关键设计点（不得默认拍板）

以下设计点在进入对应阶段编码前必须先向用户确认：

| 阶段 | 待确认问题 | 候选方向 |
| --- | --- | --- |
| Phase 07 | Web Push 是否默认开启，以及是否允许离线推送携带会话名/预览？ | A：后台推送仍需用户显式点击开启（与在线通知独立开关），离线未同步隐私偏好时仅发通用提示；B：在线开启后自动尝试订阅后台推送 |
| Phase 08 | “未查看时提醒其他设备”的等待延迟与“已查看”判定标准 | 需确认默认等待秒数（如 60 秒 / 180 秒）、是否以任一设备前台查看或点击为准 |
| Phase 09 | 第一批外部通知渠道优先级 | Webhook（通用 HTTP POST）/ 飞书 / 钉钉 / 企业微信 / Telegram / 邮件 |
| Phase 09 | 独立 PWA 插件的公开包名、SW 协作接口与推荐文案 | 需待独立 PWA 项目确定包名与公开接口后再定 |

---

## 2. 后续阶段总览路线图

| Phase | 对应产品路线 | 核心目标 | 建议发布版本 | 依赖关系 |
| --- | --- | --- | --- | --- |
| **Phase 05.5** | v0.1 体验修订 | 独立通知设置页（`settings.section`）+ 主界面侧边栏独立页（`sidebar.panellist` + `main`）、默认开启接收与自动/兜底权限申请 | `0.1.0-alpha.4` | 基于 `0.1.0-alpha.3` |
| **Phase 06** | v0.1 正式发版 | 有头桌面托盘/真实会话验收、HTTPS 与安卓真机验收、多版本 DSH 实机安装回归与 `v0.1.0` 发布准备 | `0.1.0` | 依赖 Phase 05.5 |
| **Phase 07** | v0.2 后台推送 | Web Push 订阅/撤销、VAPID 管理、设备管理、在线与后台双通道去重、关页/锁屏实机记录 | `0.2.0` | 依赖 Phase 06 |
| **Phase 08** | 后续体验 | 工作区/会话级覆盖、免打扰时段、最短耗时/间隔、提示音、自定义模板、本地通知记录、未查看时提醒其他设备 | `0.3.0` | 依赖 Phase 06（跨设备项建议在 Phase 07 后） |
| **Phase 09** | 独立扩展 | 外部通知渠道、与独立 PWA 插件的可选兼容及可关闭互荐 | `0.4.0` | 依赖 Phase 07 + 独立 PWA 进展 |

---

## 3. 全局保持不变项与禁止事项

### 3.1 全局保持不变项

- 包标识保持 `@adcage/dsh-notification`，Cordis Loader 行 `id` 与配置命名空间保持 `dsh-notification`，RPC 通道 `/dsh-notification` 与窄作用域脚本 `/dsh-notification/sw.js` 保持兼容。
- 现有 `context`、`test`、`poll`、`event-detail`、`session-access` 端点入参白名单与 fail-closed 权限校验不变（`remoteAccess.decide`，禁止调用 `allows()`）。
- 隐私底线不变：不泄露思考内容、工具参数、原始异常、凭据、完整路径或推送订阅地址；“隐藏会话和内容”始终优先于所有模板、事件和通道。
- `AGENTS.md` 第 2 节面向普通用户的白话文案原则不变（不用“多档”“策略矩阵”“抑制”“载荷”等术语，数值带单位）。
- **PWA 独立边界不变**：本项目不提供 PWA 安装、清单、桌面图标、独立窗口或整站离线缓存，不注册 `fetch` 监听，不接管站点根作用域。

### 3.2 全局禁止事项

- 禁止直接修改 DSH 本体源码、其他插件或用户日常 `DSH_HOME` 配置；
- 禁止用未实测环境或模拟结果宣称实机通过；
- 禁止在未得到用户确认前自行决定第 1.4 节中标记为“待确认”的设计点；
- 禁止在 Phase 05.5 擅自改动 `plan-review` 摘要或“发送测试通知”文案（用户已明确暂不做）；
- 禁止为了通过测试而删除断言或弱化权限/隐私校验；
- 禁止未经用户明确指令执行 `git push` 或 `npm publish`。

---

# Phase 05.5：独立通知页面与默认开启体验改造

## 1. 当前阶段现状

- **已确认的 DSH `0.2.3-alpha.3` 原生槽位（源码确认）**：
  - 设置弹窗左侧独立导航与页面：`ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'notifications', order: 25, label: () => t('nav.label'), locale: NS }, NotificationSettingsPage))`（依据：`@deepseek-ai/dsh-client-ui-settings-general/src/client/index.ts:319`）。
  - 主界面左侧边栏入口与独立主面板：
    - `ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'dsh-notification', order: 25, locale: NS, label: () => t('nav.label') }, NotificationNavIcon))`
    - `ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-notification', locale: NS }, NotificationMainPage))`
    （依据：`@deepseek-ai/dsh-client-ui-schedule/src/client/index.ts:224-253`）。
- **当前缺口**：
  - [slot-adapter.ts](../../src/client/slot-adapter.ts) 当前仅注册到 `settings.general.group.notifications.item`（回退 `settings.general.item`），不在设置左侧独立菜单，也没有主界面侧边栏入口。
  - [device-preference.ts](../../src/client/device-preference.ts) 在无本地存储记录时返回 `{ enabled: false, valid: true }`，导致新安装用户默认完全收不到通知。
  - [index.tsx](../../src/client/index.tsx) 加载与即将发送通知时不会触发权限申请。

## 2. 当前阶段目标

1. 在 DSH 设置弹窗左侧出现独立的「通知」导航项，点击展示完整独立的通知配置页面，同时移除原「设置 → 通用」里的嵌入行，避免两处重复；
2. 在 DSH 主界面左侧边栏出现独立的「通知」入口，点击切换主区域展示独立的通知页面（与设置里的独立通知页共用同一控制器状态，修改即时同步）；
3. 新设备默认开启通知意愿（`enabled: true`），在页面加载、首次交互兜底及即将发送通知时按防循环策略申请浏览器通知权限；
4. 已有用户的显式关闭记录（`enabled: false`）与隐私覆写完整保留，不被升级覆盖；
5. 通过全量 `pnpm check`、隔离 DSH `0.2.3-alpha.3` 安装与真实 Chrome/Edge CDP 端到端验证。

## 3. 当前阶段非目标

- 不修改 `plan-review` 摘要文案，不修改“发送测试通知”文案（用户明确暂不做）；
- 不实现后台推送（Phase 07）、免打扰/模板/历史（Phase 08）或外部渠道（Phase 09）；
- 不扩展 `engines.dsh`（留待 Phase 06 多版本实测）。

## 4. 允许与禁止修改范围

```text
允许修改：
- src/client/slot-adapter.ts：切换为独立设置页（settings.section）与主界面侧边栏（sidebar.panellist + main）挂载适配
- src/client/device-preference.ts：新设备默认 enabled=true，区分“未保存默认开启”与“用户显式关闭”
- src/client/index.tsx：接入双入口挂载、防循环自动/手势/发送前权限申请逻辑
- src/client/SettingsRow.tsx（可重命名或外包 NotificationPage.tsx，保留兼容导出）：适配独立页面排版与权限一键授权条
- src/client/locales.ts / src/client/styles.ts：补齐导航标题、独立页头部及权限引导文案/样式
- docs/design.md：同步更新第 4 节设置入口与默认开启说明
- test/lifecycle.spec.ts、test/device-preference.spec.ts、test/settings.spec.tsx、test/online-notifications.spec.ts

禁止修改：
- src/protocol.ts、src/notification-event.ts、src/notification-content.ts（本阶段不改事件协议与通知内容文案）
- src/host/session-events.ts、src/host/notification-worker.ts（本阶段不改宿主事件识别与 SW 策略）
```

## 5. 详细任务拆分

- [ ] **P55-1：独立设置页与主界面侧边栏双入口适配**
  - 修改 `src/client/slot-adapter.ts`、`src/client/index.tsx`；
  - 优先注册 `settings.section`（`id: 'notifications'`），仅在旧版宿主缺失 `settings.section` 时按能力回退到原 `settings.general.group.notifications.item` / `settings.general.item`（保证设置弹窗内至多 1 个入口，绝不重复渲染）；
  - 同时按能力注册 `sidebar.panellist`（`id: 'dsh-notification'`）与 `main`（`key: 'dsh-notification'`），提供清爽的矢量铃铛图标与独立主页面容器；
  - 确认打开独立主面板时 `activePanelId === 'dsh-notification'`（非 `null`），`TabCoordinator` 判定为 `'other-panel'`，不会误判为“正在查看某个会话”；
  - 全部注册置于 `ctx.effect` 内，插件停用/卸载时彻底释放，不残留空侧栏项或空白面板。
- [ ] **P55-2：默认开启与不覆盖显式关闭的偏好语义**
  - 修改 `src/client/device-preference.ts`；
  - 当本地存储尚无该 `(origin, scopeKey)` 记录时，返回 `{ enabled: true, explicit: false, overrides: {}, valid: true }`（默认开启）；
  - 已有 v1/v2 记录 `{ enabled: false }`（用户显式关闭）时，严格保持 `enabled: false`；
  - 损坏/未知版本记录仍按 V03 保守降级为 `enabled: false` + 隐藏内容，不覆盖原数据；
  - 新增单元测试覆盖 `default_enabled_new_device`、`preserve_explicit_disabled`、`corrupted_stays_conservative`。
- [ ] **P55-3：进入界面、手势兜底与发送前权限申请（含防死循环熔断）**
  - 修改 `src/client/index.tsx`；
  - 新增 `PermissionRequestCoordinator`（纯可测模块或控制器内方法）：
    - 仅当 `snapshot.enabled === true` 且 `permission === 'default'` 时允许触发；
    - 触发点 1（进入界面 / 安装加载完成、`scopeKey` 就绪后）：尝试自动调用 `Notification.requestPermission()` 一次；
    - 触发点 2（若触发点 1 因缺少用户手势未获授权、权限仍为 `default`）：注册一次性 `pointerdown`/`keydown` 捕获监听，在用户首次与页面交互时再尝试申请一次，并在独立通知页顶部展示清晰的“允许浏览器通知”一键按钮；
    - 触发点 3（`handleIncomingOnlineEvent` 准备发出首条通知、但权限仍为 `default` 且未达本会话熔断上限时）：尝试触发一次申请，若授权成功立即继续完成该条通知展示；
    - **熔断条件**：一旦权限变为 `granted` 或 `denied`，或本会话中 `requestPermission()` 已被用户手动关闭/拒绝（`default` 返回或抛错达到上限），立刻移除一次性手势监听并停止自动弹窗，避免反复骚扰。
  - 新增单元测试覆盖：加载尝试、无手势失败后首次点击兜底、发送前申请成功立即补发、`denied` 后零循环弹窗、用户关闭总开关后零申请。
- [ ] **P55-4：独立通知页面布局与样式升级**
  - 修改 `src/client/SettingsRow.tsx`（可导出 `NotificationSettingsPage` 与 `NotificationMainPage` 复用核心内容）、`src/client/locales.ts`、`src/client/styles.ts`；
  - 独立页面采用清晰分区卡片：顶部状态概览（授权状态 + 一键允许/测试按钮）→ 常用规则（此设备接收、何时通知、工作区/预览/长度、点击行为）→ 哪些情况需要通知 → 更多设置（隐藏内容、所有设备默认、通知检查）；
  - 仅使用 `--dsw-alias-*` 主题变量，核验桌面宽屏、设置弹窗与 390px 移动端窄屏暗/浅色无横向溢出。
- [ ] **P55-5：双浏览器真实 E2E 验证与文档同步**
  - 更新 `docs/design.md` 第 4 节（同步独立入口与默认开启行为）；
  - 运行 `pnpm check`、打包 `0.1.0-alpha.4`、在隔离 DSH `0.2.3-alpha.3` 上运行真实 Chrome 159 与 Edge 159 CDP E2E，验证：
    - 主界面左侧栏可见「通知」图标，点击可打开独立主页面；
    - 设置弹窗左侧可见独立「通知」导航项，点击展示独立配置页，且「通用」设置下不再出现重复行；
    - 新设备加载时 `enabled` 默认为开启并按预期触发权限申请，显式关闭并刷新后保持关闭；
    - 0 运行时异常，390px 暗/浅色无溢出。

## 6. 反例与正确写法（Phase 05.5 重点防跑偏）

- **反例 1**：既注册了 `settings.section` 又保留了 `settings.general.group.notifications.item` → 导致设置里出现两套通知配置。
  - **正确写法**：`settings.section` 可用时只注册独立页；仅当旧宿主不存在 `settings.section` 时才回退通用分组。
- **反例 2**：每次 `poll` 收到事件都无条件调用 `Notification.requestPermission()` → 权限被拒或未授权时每次对话结束都弹报错/骚扰用户。
  - **正确写法**：严格通过会话级熔断器控制申请次数；`denied` 或总开关关闭时绝不再调用。

## 7. 验收标准

- `pnpm check` 全部通过（含新增的双入口生命周期、默认开启、防循环自动申请测试）；
- 真实 Chrome 与 Edge CDP E2E 验证主侧栏入口、设置独立导航、零重复入口、默认开启与权限申请行为全部通过；
- 未改动 `plan-review` 文案与测试通知文案。

---

# Phase 06：`v0.1.0` 完整回归、多版本兼容验证与发布准备

## 1. 当前阶段现状

- 当前 `engines.dsh` 仅声明已实机验证的 `0.2.3-alpha.3`；
- `0.2.2-rc.5` 与 `0.3.0-rc.4` 仅完成了源码核查（`未验证`）；`0.2.0` 正式版在 npm 上不可取得；
- 仍有 4 类真机/外部环境验收未闭环：有头桌面 OS 托盘弹窗与真实对话（`P03`）、HTTPS 穿透与安卓 Chrome 真机（`A07`、`A08`）、独立非 `owner` 共享访客实机（`P01`）。

## 2. 当前阶段目标

完成 `v0.1` 在线通知的全平台实机验收与多版本 DSH 兼容核实，用**同一份安装包**产出真实跨版本兼容矩阵，做好 `@adcage/dsh-notification@0.1.0` 正式版发布准备。

## 3. 当前阶段非目标

- 不在 Phase 06 引入 Web Push（Phase 07）、免打扰/提示音/模板/历史（Phase 08）或外部渠道（Phase 09）；
- 不为无法取得的版本伪造兼容声明。

## 4. 详细任务拆分

- [ ] **P06-1：有头桌面实机验收（Windows Chrome & Edge，`P03` / `A01`～`A06`）**
  - 在有头桌面 Windows 环境下，开启系统通知中心，验证实际气泡可见、点击通知聚焦已有 B 标签页、不丢失 A 草稿、设置独立页与主面板操作流畅；
  - 逐项按 `docs/plans/2026-12-19-online-notifications.md` §5.2 格式登记桌面 Chrome 与 Edge 的系统托盘及焦点实测记录。
- [ ] **P06-2：HTTPS 穿透与安卓 Chrome 真机实测（`A07`、`A08`）**
  - 在获准的稳定 HTTPS 穿透入口下连接电脑与安卓 Chrome 真机（仅安装通知插件、不安装 PWA）；
  - 验证安卓在线系统通知（含 `/dsh-notification/sw.js` `showNotification` 路径）、点击响应、电脑看 B 时手机独立提醒、关闭手机不影响电脑；
  - 如安卓端暴露出 SW 生命周期或点击切窗边界差异，仅在适配层最小修复并补回归测试。
- [ ] **P06-3：多版本 DSH 同包实机回归（`V01`、`V02`）**
  - 在独立隔离目录（`.dev-home/<version>/`）安装测试代表版本：`0.2.2-rc.5`、`0.2.3-alpha.3`、`0.3.0-rc.4`（及最新稳定版，若届时已发布 `0.2.0` 正式版则同步实测）；
  - 用同一份打包产物分别验证安装、配置组合、双入口/回退槽位、事件往返与卸载无残留；
  - 根据实测结果审慎确定 `engines.dsh` 范围（仅包含真实跑通的上下界），不把未测版本写为已支持。
- [ ] **P06-4：非 `owner` 共享访客实机权限核验（`P01`）**
  - 在启用了 LiveShare / 共享访客角色的隔离环境中，验证无权访客 0 事件、有权访客仅收授权会话轮次且不收 `owner`-only 等待请求、中途撤权立即停止下发、且无法修改“所有设备的默认设置”。
- [ ] **P06-5：`v0.1.0` 发布准备与收口**
  - 更新 `docs/compatibility.md`、`docs/dsh-capabilities.md`、`docs/design.md` 与 `README.md`；
  - 核查打包产物 `tar -tf`、无敏感信息、版本号升至 `0.1.0`，等待用户明确指令后执行 npm 发布与 Git tag。

## 5. 验收标准

- `A01`～`A11`、`V01`～`V03`、`P01`～`P05` 全部具备明确实测记录（无“待测”悬空项；如某外部条件经用户确认豁免，须记录明确理由与限制）；
- `engines.dsh` 与 `docs/compatibility.md` 实测表 100% 一致。

---

# Phase 07：`v0.2` 后台推送（Web Push）与离线/在线去重

> **前置确认 Gate**：开始 Phase 07 编码前，必须先与用户确认第 1.4 节关于“后台推送默认开关与离线隐私策略”的待确认项。

## 1. 当前阶段现状

- 当前仅支持在线通知（至少打开一个可运行的 DSH 页面）；
- `/dsh-notification/sw.js` 已具备窄作用域与 `notificationclick`，但尚未注册 `push`、`pushsubscriptionchange` 事件，宿主尚未包含 VAPID 密钥管理、订阅持久化与 Push 投递模块。

## 2. 当前阶段目标

在不依赖 PWA 插件的前提下，通过标准 Web Push 支持“关闭网页 / 手机锁屏后仍接收通知”，并实现订阅管理、失效自动撤销、在线与后台双通道去重，逐台设备如实记录平台投递限制。

## 3. 当前阶段非目标

- 不引入 PWA 应用清单、安装提示或页面离线缓存（`fetch` 监听依旧严格禁止）；
- 不承诺“彻底退出浏览器 / 强制停止应用 / 断网”时必然送达；
- 不在本阶段实现第三方外部渠道（留到 Phase 09）。

## 4. 允许修改与新增落点

```text
新增/修改：
- src/host/vapid-store.ts：VAPID 密钥对生成与安全持久化（仅存宿主配置/数据目录，私钥不暴露到日志、诊断或客户端）
- src/host/push-subscriptions.ts：按 principal + deviceId 隔离的推送订阅存储、过期/410 清理与设备列表管理
- src/host/push-sender.ts：基于标准 Web Push 协议的加密投递（须先评估并引入最小标准依赖，如 web-push，或原生 Web Crypto VAPID 实现）
- src/host/notification-worker.ts：扩展 push 与 pushsubscriptionchange 事件，仍严禁 fetch 与 clients.claim
- src/protocol.ts / src/index.ts：新增受认证 RPC 端点（push-vapid-key、push-subscribe、push-unsubscribe、push-devices、online-ack）
- src/client/push-manager.ts：浏览器 PushManager 订阅/退订、状态检测与降级提示
- src/client/SettingsRow.tsx / NotificationPage：增加“关闭网页后也接收通知”开关与已订阅设备管理
- test/push-subscriptions.spec.ts、test/push-dedup.spec.ts、test/notification-worker.spec.ts
```

## 5. 详细任务拆分

- [ ] **P07-1：宿主 VAPID 密钥与订阅生命周期**
  - 首次启用后台推送时在宿主数据目录生成并持久化 VAPID 密钥对（私钥绝不写入日志、配置导出或发往客户端）；
  - 订阅记录按 `principal` 隔离，包含非敏感设备标签、创建时间与最近活跃时间，**推送 endpoint 与加密密钥绝不写入诊断、日志或跨页消息**；
  - 收到 `404`/`410` 失效响应时立即删除该订阅并标记需要重新开启，不无限重试。
- [ ] **P07-2：在线与后台双通道协调去重（`B02` 核心）**
  - 事件产生时先等待极短在线确认窗口（或在线端收到事件后回传轻量 `online-ack`：`system-requested` / `suppressed` / `expired`）；
  - **强制规则**：
    - 在线端返回 `system-requested`（已请求展示）、`suppressed`（按规则不发）或 `expired`（已失效）→ **绝对不补发后台推送**；
    - 仅当该设备无在线活跃页面或在线确认超时且设备已订阅后台推送、且会话权限仍有效时，才发起 Web Push；
    - 同一设备若因竞态同时到达在线与后台通道，SW 与页面通过共同的 `eventId` 与 `tag: dsh-notification:<eventId>` 去重，同设备最多展示一次。
- [ ] **P07-3：离线隐私保护与 SW `push` 处理**
  - 推送前在宿主端按接收者权限与隐私设置构造加密载荷；**若离线且无法确认该设备允许展示正文，一律发送通用提示，绝不把完整回答发往第三方推送服务**；
  - 扩展 `/dsh-notification/sw.js` 监听 `push` 与 `pushsubscriptionchange`，展示通知并复用既有 `notificationclick` 安全跳转逻辑；仍保持零 `fetch`、零缓存、窄作用域。
- [ ] **P07-4：设备管理与撤销界面**
  - 在独立通知页提供白话开关“关闭网页后也接收通知”及简短说明（“完全退出浏览器或系统限制后台运行时，可能收不到通知。”）；
  - 提供“已开启后台通知的设备”列表，支持撤销当前设备或移除失效设备。
- [ ] **P07-5：关闭页面/锁屏/退进程实机验证（`B01`、`B02`）**
  - 分别在 Windows Chrome/Edge 与安卓 Chrome 上逐项测试并记录：① 关闭标签页、② 关闭浏览器窗口、③ 手机锁屏、④ 彻底退出浏览器、⑤ 安卓强制停止应用；
  - 如实区分“关闭标签页”与“彻底退出浏览器”的实测送达与点击结果。

## 6. 验收标准

- `B01`、`B02` 全部场景完成实测并按平台记录真实送达率与平台限制；
- 订阅撤销后零推送、被规则排除的事件零补发、离线未确认隐私时零正文外泄；
- 推送地址与 VAPID 私钥在所有日志、诊断、导出与跨页消息中 0 出现。

---

# Phase 08：后续体验增强（精细控制与跨设备协同）

> **前置确认 Gate**：实施“未查看时提醒其他设备”前，必须与用户确认第 1.4 节中的等待延迟与“已查看”定义。

## 1. 当前阶段目标

在不破坏首版简单易用默认值的前提下，为高频多会话用户提供可按需展开的精细化控制能力：工作区/会话覆盖、免打扰时段、最短耗时与间隔、提示音、自定义模板、本地通知记录与可选跨设备补偿。

## 2. 当前阶段非目标

- 不把复杂高级项堆到主界面的默认首屏（坚持“常用项置顶、少用项按需展开”）；
- 默认仍保持“各设备独立”，不悄悄启用跨设备补偿。

## 3. 详细任务拆分

- [ ] **P08-1：工作区与会话级通知覆盖**
  - 明确 4 层继承链：`所有设备默认 → 工作区覆盖 → 会话覆盖 → 此设备关闭/隐藏隐私底线`；
  - 任一层均可一键“恢复跟随上级”；在规则引擎 `src/notification-policy.ts` 中增加纯函数表驱动测试覆盖全部优先级边界。
- [ ] **P08-2：免打扰时段、最短任务耗时与最短通知间隔**
  - **免打扰时段**：按设备本地时区配置起止时间（支持跨午夜，如 `23:00`～`08:00`），可选“等待批准/回答时是否仍提醒”；
  - **最短任务耗时**：默认 `0 秒`（不过滤），用户可设带单位数值（如 `10 秒`、`30 秒`），仅作用于 `completed` 轮次，不吞等待请求与执行失败；
  - **最短通知间隔**：按会话节流，默认 `0 秒`，带明确单位（如 `1 分钟`、`5 分钟`），并在通知检查中显示清晰中文原因（如“没有提醒，因为处于免打扰时段”）。
- [ ] **P08-3：提示音与自定义通知模板**
  - **提示音**：默认关闭，开启时在独立通知页提供“试听”按钮；遵循浏览器自动播放限制，被拦截时诚实说明不报错；
  - **自定义模板**：提供有限安全变量（`{session}`、`{event}`、`{workspace}`、`{duration}`、`{preview}`），**“隐藏会话和内容”开启时强制忽略自定义模板**，防止绕过隐私保护。
- [ ] **P08-4：本地通知记录（独立通知主面板）**
  - 在主界面独立「通知」面板提供最近有界记录（例如最多 50 条、按 `(origin, scopeKey)` 隔离）；
  - 默认仅记录时间、事件类型、会话展示名、工作区、结果状态，**默认不持久化回答正文**；支持点击直达会话与一键清空。
- [ ] **P08-5：可选“未查看时提醒其他设备”**
  - 默认关闭；开启后须清晰展示参与设备、等待时长（带单位）和“如何判定已查看”；
  - 仅在用户明确启用且目标事件在主设备超时未被查看、且事件仍有效时向已开启参与的其他设备发送一次补偿提醒；未开启时严禁改变默认各设备独立行为。

## 4. 验收标准

- 每个新增功能均有清晰的作用范围标注、明确单位、关闭开关与“恢复默认”路径；
- 隐藏内容模式可覆盖模板、记录与所有新增通道，零敏感内容泄露；
- 所有新增规则均有对应表驱动单元测试及窄屏/暗浅色回归。

---

# Phase 09：独立扩展（外部通知渠道与独立 PWA 插件共存）

> **前置确认 Gate**：开始 Phase 09 前，必须与用户确认第一批外部通知渠道清单，并与独立 PWA 项目对齐公开接口约定。

## 1. 当前阶段目标

1. 在保持默认不外发的前提下，提供可扩展的外部通知渠道架构（如 Webhook / 即时通讯机器人 / 邮件等）；
2. 与独立开发的 PWA 插件建立零强依赖、互不破坏的可选兼容与可关闭互荐机制。

## 2. 详细任务拆分

- [ ] **P09-1：外部通知渠道抽象与安全凭据管理**
  - 定义统一的宿主渠道适配器接口（`NotificationChannelAdapter`）：含独立启用开关、独立触发条件、独立隐私脱敏级别（默认仅发事件状态或受控摘要，绝不发原始思考/工具参数/异常堆栈）、独立“发送测试”按钮与失败诊断；
  - 所有渠道 Webhook URL、Token、SMTP 密码在宿主配置 schema 中强制标记 `role('secret')`，自动脱敏且绝不回传浏览器或写入日志/导出；
  - 外部渠道失败不影响本地浏览器在线通知与 Web Push。
- [ ] **P09-2：首批外部渠道实现（按用户确认清单）**
  - 优先实现通用 HTTPS Webhook（支持自定义签名的只读 JSON 负载与超时/熔断保护，禁止 SSRF 访问未授权内网敏感地址或按宿主策略明确提示）及用户选定的 IM 渠道；
  - 每个渠道配套脱敏单元测试与故障回退测试。
- [ ] **P09-3：与独立 PWA 插件的可选兼容与可关闭互荐**
  - 优先保持互不重叠的 Service Worker 作用域（本插件维持 `/dsh-notification/`，PWA 插件管理自身作用域）；
  - 若未来双方确认需要共享注册，须通过显式版本化契约声明唯一注册所有者、点击事件移交协议与对方卸载后的自动降级恢复；无法确认归属时保留现状，绝不覆盖或注销对方注册；
  - 在独立通知页“相关插件”区域增加可关闭互荐条目：检测到 PWA 插件已安装时自动隐藏；绝不放进系统通知、不弹窗、不自动安装。
- [ ] **P09-4：双向共存矩阵验证（`X01`）**
  - 分别实测 6 种组合：① 仅装通知插件、② 仅装 PWA 插件、③ 先装通知再装 PWA、④ 先装 PWA 再装通知、⑤ 停用/卸载通知插件、⑥ 停用/卸载 PWA 插件；
  - 验证无强依赖、无抢占注册、无重复通知、无残留报错，另一方设置与主路径完整保留。

## 3. 验收标准

- `X01` 六种安装/启停组合全部通过并有实机记录；
- 外部渠道凭据零明文泄露、默认全关、可独立停用，且遵守“隐藏会话和内容”全局底线。

---

## 4. 全局测试与验收总表

| 类别 | 覆盖范围 | 必须验证的防跑偏边界 |
| --- | --- | --- |
| 单元测试 | 偏好默认值、权限申请熔断器、4 层覆盖继承、免打扰/节流、模板脱敏、Push 去重状态机、外部渠道脱敏 | 新设备默认开启不覆盖老用户显式关闭；`denied` 零循环；隐私优先于模板 |
| 集成测试 | 双入口状态同步、在线+Push 竞态去重、跨设备补偿延迟取消、外部渠道隔离失败 | 关闭网页后不重复推已在线展示过的事件；任一渠道失败不阻断其他渠道 |
| 真实浏览器 E2E | Chrome & Edge CDP 实测双入口、权限申请、390px 暗/浅色、SW 窄作用域零根劫持 | 设置页不再重复挂载；独立主面板不误判为前台会话 |
| 跨版本实装回归 | 同一安装包在多版本 DSH 隔离安装、升级迁移与卸载 | `engines.dsh` 仅覆盖真实跑通版本，不以源码核查替代实装 |
| 真机与共存实测 | Windows 有头托盘、HTTPS 安卓 Chrome（`A07`/`A08`/`B01`/`B02`）、PWA 共存（`X01`） | 区分关闭标签页与彻底退出浏览器；双插件互不破坏 |

---

## 5. 后续 AI 执行守则

1. 后续 AI 实施上述任一 Phase 前，必须先核对本文件对应阶段的“当前阶段非目标”“禁止修改范围”与第 1.4 节的“待确认设计点”。
2. 如代码现状或目标 DSH 版本的实际接口与本文档描述不一致，必须立即停止并向用户说明差异，不得自行猜测或复制 DSH 内部私有实现。
3. 标记为“待确认”的设计点在未获用户确认前不得擅自实现，也不得按所谓最佳实践默认拍板。
4. 禁止在未获用户确认时修改本文明确排除的内容（如当前用户明确暂不做的 `plan-review` 摘要与测试通知文案）。
5. 每个阶段严格按 TDD 与原子化提交推进，完成新鲜验证后方可汇报通过；未经用户明确要求，禁止执行 `git push` 或 `npm publish`。
