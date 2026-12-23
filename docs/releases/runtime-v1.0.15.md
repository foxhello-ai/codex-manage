# Codex Manage Runtime v1.0.15 — 会话、Provider 与主机连接能力更新

本版本发布 Web Runtime（Linux / macOS），不发布 Electron Desktop 或 Cloud Platform。

## 变更内容

- 修复会话列表按 provider 默认过滤的问题，支持查看全部 active / archived 会话，并保留归档筛选。
- 增加第三方模型 Provider 配置：服务端安全保存 API Key，支持 Base URL、Provider 测试和 `/models` 自动发现。
- 支持会话级 Provider / 模型切换，并在 resume 时恢复会话偏好，不要求修改系统级 Codex 模型配置。
- 新增主机管理中的 SSH config alias 选择，同时完整保留原有手工主机配置：主机地址、端口、用户名、密码或私钥认证，以及远程 Codex CLI 路径。
- 增加新增主机和已配置主机的连通性测试按钮；密码不进入 SSH 参数，私钥使用临时受限文件。
- 增加声明式 JSON 回复解析扩展，可在不发布客户端版本的情况下配置 XML 回报的结构化展示；未匹配内容继续按原 Markdown 展示。
- 补充变更记录、自动化测试、页面截图和提测报告。

## 验证结果

- `npm run typecheck`：通过
- `npm test`：43 个测试文件、240 个测试通过
- `npm run build`：通过
- `git diff --check`：通过
- 未发现报告、截图和源码中的真实 API Key

## 发布验收

发布工作流会在 `release/v1.0.15` 分支上构建候选运行包，并执行 Linux/systemd、Intel macOS/launchd 和 Apple Silicon macOS/launchd 的安装、升级、回滚及服务验收。正式 Release 应在草稿包验收完成后再发布。

相关报告：

- [会话与 Provider 提测报告](../reports/2026-12-23-production-session-provider-acceptance.md)
- [主机与 Provider 连通性提测报告](../reports/2026-12-23-host-provider-connectivity-acceptance.md)
- [回复解析扩展提测报告](../reports/2026-12-23-response-parser-extension-acceptance.md)
