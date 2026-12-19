# dsh-notification

DeepSeek Harness（DSH）独立会话通知插件。详细产品边界与兼容规范见 [docs/design.md](docs/design.md) 与 [AGENTS.md](AGENTS.md)，DSH 原生能力核对见 [docs/dsh-capabilities.md](docs/dsh-capabilities.md)。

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
