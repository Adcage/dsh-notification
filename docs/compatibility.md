# DSH 版本兼容性记录

> 遵循 [设计文档](design.md) 第 9.4 节与 [项目协作规范](../AGENTS.md) 要求：按“插件版本 + DSH 确切版本”记录真实环境、通过的能力、限制与验证日期。只检查过源码的版本仍标记为**未验证**，不提前宣称兼容。

## 1. 当前验证产物

| 字段 | 值 |
| --- | --- |
| 插件包名与版本 | `dsh-notification@0.1.0-alpha.2` |
| 打包产物 | `dist/dsh-notification-0.1.0-alpha.2.tgz` |
| SHA-256 | `1C379BAE2FFC3D03636809EEB77C66381D21AA9485FD93FB1E25052C041D7710` |
| 当前 `engines.dsh` 声明 | `0.2.3-alpha.3`（严格收敛到已实机验证的版本） |
| 测试宿主环境 | Windows / PowerShell 7 / Node.js `v24.22.0` / pnpm `10.18.1` |

## 2. 分版本兼容矩阵

状态仅使用：**已验证 / 部分支持 / 不兼容 / 未验证**。

| 插件版本 | DSH 确切版本 | 状态 | 已通过的能力（实测证据） | 已知限制 / 未覆盖项 | 验证日期 |
| --- | --- | --- | --- | --- | --- |
| `0.1.0-alpha.2` | `0.2.3-alpha.3` | **部分支持**（服务端与协议链路已实机验证；真机浏览器弹窗待人工核验） | 隔离安装、配置组合（唯一行 `dsh-notification`）、重启保留、`window.__DSH_BOOT__` 注入、客户端 bundle HTTP 200 加载、未授权 `401` 拒绝、已授权 `context`/`test` 往返、非法载荷拒绝、卸载无残留与重装恢复；18/18 单元测试通过 | 尚未在桌面 Chrome/Edge 图形界面与安卓 Chrome HTTPS 真机上完成视觉、系统弹窗和点击聚焦人工验收 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.0`（正式版） | **未验证** | — | npm 上不存在无后缀的 `0.2.0` 正式版，无法取得安装测试 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.0-rc.2` | **未验证**（源码核查显示缺少核心通信接口） | 仅源码核查：无 `settings.general.group.notifications.item`（客户端适配器可回退 `settings.general.item`），**无 `ctx.connection.rpc.handle`** | 尚未实机安装；因缺少原生受保护 RPC 通道，核心测试链路若要支持需另评估受保护路由适配 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.1-rc.5` | **未验证**（源码核查显示缺少核心通信接口） | 仅源码核查：无 `settings.general.group.notifications.item`，**无 `ctx.connection.rpc.handle`** | 尚未实机安装；核心受保护 RPC 缺失原因同 `0.2.0-rc.2` | 2026-12-19 |
| `0.1.0-alpha.2` | `0.2.2-rc.5` | **未验证**（仅源码核查） | 源码确认已有相同签名的 `ctx.connection.rpc.handle`，无通知分组槽位（适配器可回退 `settings.general.item`） | 尚未在独立 `0.2.2-rc.5` 隔离环境中执行真实安装与运行验证 | 2026-12-19 |
| `0.1.0-alpha.2` | `0.3.0-rc.4` | **未验证**（仅源码核查） | 源码确认具备 `settings.general.group.notifications.item`、`ctx.connection.rpc.handle`（含 `auth: 'required'`）与 `evaluatePluginCompatibility` | 尚未在独立 `0.3.0-rc.4` 隔离环境中执行真实安装与运行验证 | 2026-12-19 |

## 3. 兼容策略结论（基于当前证据）

- `0.2.2-rc.5`、`0.2.3-alpha.3`、`0.3.0-rc.4` 的受保护 RPC 接口（`ctx.connection.rpc.handle`）对外签名一致，底层认证机制演进（`admit(req)` → `auth: 'required'`）由 DSH 自身维护，本插件无需为这些版本复制维护线。
- `0.2.2-rc.5` 缺失 `settings.general.group.notifications.item` 槽位，已由 [slot-adapter.ts](../src/client/slot-adapter.ts) 集中按能力回退 `settings.general.item`。
- `0.2.0-rc.2` 与 `0.2.1-rc.5` 尚未引入 `ctx.connection.rpc.handle`；在确认是否有必要为这两个早期预发布版本单独维护回退通道前，不扩大 `engines.dsh` 声明。
