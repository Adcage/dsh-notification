# @adcage/dsh-notification

DeepSeek Harness（DSH）独立会话通知插件。详细产品边界与兼容规范见 [docs/design.md](docs/design.md) 与 [AGENTS.md](AGENTS.md)，DSH 原生能力核对见 [docs/dsh-capabilities.md](docs/dsh-capabilities.md)，版本验证记录见 [docs/compatibility.md](docs/compatibility.md)。

## 安装

```bash
dsh plugin --profile <your-profile> add @adcage/dsh-notification@alpha
```

或在 DSH 插件管理界面中安装 `@adcage/dsh-notification`（当前预览版已验证 DSH `0.2.3-alpha.3`）。

## 已实现能力

- **在线会话事件识别**：监听回答完成、执行失败、主动停止以及等待回答/批准/审阅请求，按会话访问权与轮次隔离，过滤子代理中间结果。
- **回答预览与隐私控制**：本地清理 Markdown 并安全截断回答预览，支持隐藏内容、关闭预览及隐藏工作区名称，不在通知或诊断中暴露敏感字段。
- **何时通知与设备偏好隔离**：宿主共享默认设置配合按来源、实例与身份隔离的此设备偏好，支持按事件类型配置与可理解的通知检查诊断。
- **同设备多标签页去重**：汇总标签页前台会话状态并通过 Web Locks 互斥选举，避免同一设备的多个标签页重复弹出通知。
- **点击通知唯一导航**：优先激活已打开目标会话的标签页，其次在可用 DSH 页面中通过原生 `openSession` 切换，防止循环开页。
- **原生设置与窄作用域通知脚本**：集成到“设置 → 通用 → 通知”分组，并按需提供 `/dsh-notification/sw.js` 专用通知脚本（零 `fetch` 拦截、不接管根作用域）。

> 当前验证范围：已完成自动化全量检查（15 个测试文件 / 195 项测试）、隔离 DSH `0.2.3-alpha.3` 宿主验证与真实 Chrome 159 / Edge 159 CDP 端到端实测（各 13/13 通过）；有头模式 OS 系统托盘视觉、真实 HTTPS 穿透、安卓 Chrome 真机及多版本 DSH 实机安装尚待后续实测，详情见 [docs/compatibility.md](docs/compatibility.md)。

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
