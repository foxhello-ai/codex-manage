# Codex Manage Runtime v1.0.16 — 外部队列与 SSH 会话修复

本版本发布 Web Runtime（Linux / macOS），不发布 Electron Desktop 或 Cloud Platform。

## 变更内容

- 修复通过本机桌面外部队列发送消息时，Manage 乐观消息与桌面历史消息重复展示的问题；队列消息在历史确认后只展示一次。
- 修复 SSH 远程会话的外部队列输入被错误附加本机桌面设置的问题；远程会话继续使用远程 Codex 进程自己的模型、权限和设置。
- 修复 host-scoped 路由无条件拒绝 `useDesktopSettings` 的问题：本机 host 继续支持桌面设置，SSH host 忽略过期客户端标志并正常接收文字队列。
- 增加重复消息、SSH 队列路由和本机 host 路由回归测试及 H5 UI 测试。

## 验证结果

- `npm run typecheck`：通过
- `npm test`：43 个测试文件、245 个测试通过
- `npm run build`：通过
- `git diff --check`：通过

## 发布验收

发布工作流会在 `release/v1.0.16` 分支上构建运行包，并执行 Linux/systemd、Intel macOS/launchd 和 Apple Silicon macOS/launchd 的安装、升级、回滚及服务验收。
