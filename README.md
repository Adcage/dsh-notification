# @adcage/dsh-notification

DeepSeek Harness（DSH）独立会话通知插件。详细产品边界与兼容规范见 [docs/design.md](docs/design.md) 与 [AGENTS.md](AGENTS.md)，DSH 原生能力核对见 [docs/dsh-capabilities.md](docs/dsh-capabilities.md)，版本验证记录见 [docs/compatibility.md](docs/compatibility.md)。

## 安装

```bash
dsh plugin --profile <your-profile> add @adcage/dsh-notification
```

或在 DSH 插件管理界面中安装 `@adcage/dsh-notification`（当前已实机验证 DSH `0.2.3-alpha.3` 与 `0.3.0-rc.4`，自动排除实测不兼容的 `0.2.2-rc.5` 及更早版本）。

## 已实现能力

- **独立通知界面与开箱即用**：提供设置弹窗左侧独立「通知」分区（旧宿主按能力回退）与主界面左侧独立「通知」页面；新设备默认开启接收意图，进入页面、首次交互及通知前受控自动申请浏览器权限（带防循环熔断与一键授权条）。
- **在线会话事件识别**：监听回答完成、执行失败、主动停止以及等待回答/批准/审阅请求，按会话访问权与轮次隔离，过滤子代理中间结果。
- **回答预览与隐私控制**：本地清理 Markdown 并安全截断回答预览，支持隐藏内容、关闭预览、隐藏工作区名称及单趟安全自定义模板（隐藏内容强制覆盖模板）。
- **何时通知、精细控制与设备隔离**：4 层覆盖继承（全局 → 工作区 → 会话/临时静音 → 此设备隐私底线）、跨午夜免打扰时段、最短任务耗时、同一会话最短间隔、Web Audio 轻柔提示音、50 条本地有界通知记录（不存正文）与可选跨设备补提醒。
- **同设备多标签页去重与点击唯一导航**：Web Locks 互斥选举去重；点击优先激活已打开目标会话的标签页，其次通过原生 `openSession` 切换，防止循环开页。
- **后台 Web Push 与双通道去重**：零外部依赖实现 RFC 8292 VAPID ES256 JWT 与 RFC 8291 `aes128gcm` 加密推送，按身份隔离订阅与 404/410 自动清理，支持在线/后台双通道去重（`online-ack`）与设备管理；窄作用域 `/dsh-notification/sw.js` 保持零 `fetch` 拦截、零缓存、零 `clients.claim`。
- **外部通知渠道与 PWA 插件共存**：支持默认关闭的宿主侧 HTTPS Webhook 及飞书/钉钉/企业微信/Telegram 预设（`role('secret')` 脱敏、SSRF 防护、HMAC-SHA256 签名与失败熔断），并与独立 PWA 插件零依赖安全共存。

> 当前验证范围：已完成自动化全量检查（24 个测试文件 / **342/342 项测试**）、V01 多版本同包实装实测（DSH `0.2.3-alpha.3` 与 `0.3.0-rc.4` 双版本全部通过，DSH `0.2.2-rc.5` 实测确认宿主上游 `dsh-client-connection` 缺陷并由 `engines.dsh` 严格拦截），以及真实 Google Chrome 159 与 Microsoft Edge 159 双浏览器 CDP 端到端实测（UI/SW/权限/390px 暗浅色各 12/12 通过 + 真实 DSH 会话轮次通知弹出与点击切回目标会话全过）；真实 HTTPS 穿透与安卓 Chrome 真机锁屏/强杀待真机补充，详情见 [docs/compatibility.md](docs/compatibility.md)。

## 常用命令

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
pnpm check
pnpm pack --pack-destination dist
```

## Windows 隔离验证环境

使用 [scripts/dev-profile.ps1](scripts/dev-profile.ps1) 在仓库内被忽略的 `.dev-home/<dsh-version>/` 目录创建独立测试 profile，不会触碰日常 `DSH_HOME`、日常 profile 或现有服务。

1. 构建并打包本地产物：

```powershell
pnpm check
pnpm pack --pack-destination dist
```

2. 安装本地压缩包到隔离 profile 并核实组合配置（重复测试同一版本的新产物时追加 `-Clean` 或提升版本号）：

```powershell
pwsh -File scripts/dev-profile.ps1 -Clean
```

3. 需要启动隔离 Web 服务进行浏览器实测时，仅绑定回环地址与空闲端口（按 `Ctrl+C` 停止）：

```powershell
pwsh -File scripts/dev-profile.ps1 -StartServer -Port 0
```

> 说明：本地压缩包安装会记录压缩包路径，因此不要删除已安装引用的 `dist/*.tgz` 文件；如需清理隔离环境，重新运行 `-Clean` 或手动删除仓库内的 `.dev-home/` 即可。
