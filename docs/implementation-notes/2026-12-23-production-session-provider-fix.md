# 生产问题修复记录：会话全量展示与第三方模型 Provider

- **日期**：2026-12-23
- **范围**：Codex Manage Web/Server
- **状态**：已完成实现，已完成单元/构建验证，等待提测验收
- **关联问题**：会话列表按默认 provider 过滤、归档会话未展示；模型只能使用系统级配置，无法安全持久化第三方 API 并在会话级切换/恢复。

## 1. 问题与根因

### 1.1 会话列表不全

原实现调用 `thread/list` 时默认只查询未归档会话，并依赖 app-server 的默认模型 provider 过滤；同时历史扫描有固定上限。结果是：

- 已归档会话不进入默认列表；
- 使用其他 provider 的会话可能被 app-server 过滤；
- 超过扫描上限的历史会话无法通过管理台检索。

### 1.2 第三方模型不能按会话使用

原实现的模型目录主要来自 app-server `model/list`，模型选择受系统级 Codex 配置限制。第三方 API key/base URL 只能修改用户系统配置，无法在管理台独立配置，也无法将 provider 偏好与历史会话绑定。

## 2. 实现方案

### 2.1 会话列表

- `SessionService` 将扫描上限调整为 `Number.MAX_SAFE_INTEGER`，通过 cursor 分页持续读取；
- 增加 `archive=all|active|archived` 参数；
- `archive=all` 分别读取 active 和 archived 两组，并去重；
- `thread/list` 显式发送 `modelProviders: []`，避免按 provider 过滤；
- 前端增加“全部 / 未归档 / 已归档”筛选；默认使用“全部”；
- 保留请求去重、5 秒缓存、显式失效和分页逻辑。

相关接口：

```text
GET /api/sessions?archive=all
GET /api/hosts/:hostId/sessions?archive=all
```

### 2.2 Provider 配置

新增 `ModelProviderStore` 和 `/api/model-providers`（以及 host 级等价路由），支持：

- Provider 名称；
- API Base URL；
- 模型列表；
- Responses / Chat Completions 协议；
- API Key 新增、编辑、删除、连接测试；
- Provider 级模型目录合并到管理台模型选择器。

Provider 数据按 host 隔离，落盘文件为：

```text
<metadataFile>.model-providers.json
```

文件采用临时文件 + rename 原子写入，目录 `0700`，文件 `0600`。

### 2.3 API Key 安全策略

- API key 仅在服务端存储和运行时配置生成阶段使用；
- 浏览器 API 响应仅返回 `apiKeyConfigured` 和掩码 `apiKeyMasked`；
- 编辑时提交空 key 表示保留原 key；
- key 不写入变更日志、前端状态、截图报告或错误响应；
- 生成独立临时 `CODEX_HOME`，复制基础配置并注入 provider 配置，避免修改用户原始 `~/.codex/config.toml`；
- sessions / archived_sessions 通过 symlink 复用原历史，不复制历史数据。

### 2.4 会话级模型/provider 偏好

- `SessionMetadataStore` 持久化 `preferredModelProvider`；
- `thread/settings/update`、`thread/resume`、`turn/start` 均支持 provider 参数；
- 历史会话 resume 时先解析持久化模型/provider，再应用到 app-server；
- 模型配置保存后尝试安全重载 app-server；存在运行中会话或重载条件不满足时返回 `restartRequired`，不破坏现有会话；
- model catalog 校验同时支持系统模型与管理台 Provider 模型；
- 会话详情显示当前实际模型和 provider 偏好。

## 3. 兼容性说明

Codex app-server 返回的 `actualModelProvider` 是 app-server 配置表中的 provider 名称（例如 `custom`），而管理台持久化的是内部 provider ID（例如 `codex_manage_<slug>_<suffix>`）。二者属于不同命名空间：管理台使用内部 ID 做唯一绑定，实际运行状态保留 app-server 返回值，避免破坏 app-server 协议。验收时应分别关注“偏好已保存”和“resume/turn 已成功应用”。

## 4. 代码变更范围

- 会话列表：`SessionService`、`sessions`/`hosts` 路由、共享 API、前端会话筛选；
- Provider：`ModelProviderStore`、Provider 路由、`HostRuntimeRegistry`、`CodexAppServerClient`、`ModelCatalogService`；
- 会话模型：`SessionMetadataStore`、`SessionModelService`、`RuntimeManager`、`ModelSelector`、共享模型类型；
- 主机管理：保留并验证既有 `POST /api/hosts` 和动态 host runtime；
- 测试：Provider 存储、会话 active/archived/all、runtime provider 传递、模型选择类型测试；
- 变更记录与提测报告：本文件及 `docs/reports/2026-12-23-production-session-provider-acceptance.md`。

## 5. 验证记录

- `npm run typecheck`：通过；
- `npm test`：43 个测试文件、240 个测试通过；
- `npm run build`：客户端与服务端构建通过；
- `npm run test:e2e`：结果见提测报告；
- 真实页面/API 验收：已验证登录、全部/归档筛选、Provider 配置掩码、模型目录、会话模型 PATCH、历史 resume。

