# 变更记录：SSH 主机选择、主机连通性测试与 Provider 自动发现

- **日期**：2026-12-23
- **范围**：Codex Manage Web / Server
- **状态**：已实现，已完成自动化测试、构建和真实页面自测，等待提测验收
- **关联需求**：新增主机从本地 `~/.ssh/config` 选择；主机与 Provider 增加测试按钮；第三方 Provider 根据 API Key 和 Base URL 自动加载模型。

## 1. 变更内容

### 1.1 新增主机：保留手工凭据，并增加 SSH config 选择

新增主机现在保留两种连接方式，不会强制用户先操作服务器配置：

- **SSH config alias**：从服务端本地 `~/.ssh/config` 选择 alias；
- **手工配置**：直接填写主机地址、端口、用户名，并选择密码或私钥内容。

新增 `SshConfigService`，由服务端读取运行 Codex Manage 进程用户的 `~/.ssh/config`，并只返回安全的连接元信息：

- `alias`
- `hostName`
- `user`
- `port`

Wildcard host（例如 `*`、`?`、包含通配符的 Host）会被过滤。`IdentityFile`、私钥内容、代理跳转配置不会返回浏览器。

新增接口：

```text
GET /api/hosts/ssh-config
```

新增主机弹窗支持：

- 从下拉列表选择 alias；
- 仍可手工修改 alias；
- 切换为手工模式后填写主机、端口、用户名；
- 支持 SSH 密码或私钥内容；
- 显示实际配置文件路径；
- 显示远程 Codex CLI 路径；
- 保存前可以点击“测试 SSH 连接”。

SSH config 模式仍然只保存 SSH alias 和远程 CLI 路径；手工模式的密码/私钥仅保存到服务端受限权限的 host store，不出现在主机列表响应、浏览器状态或截图中。密码认证通过服务端的 `sshpass -e` 子进程环境传递，不放入命令参数；私钥认证使用服务端临时 `0600` 文件，并在连接进程退出后清理。

### 1.2 主机测试按钮

新增接口：

```text
POST /api/hosts/test-ssh
POST /api/hosts/:hostId/test
```

SSH 主机测试由服务端执行：

```text
ssh -T -o BatchMode=yes -o ConnectTimeout=10 <alias> <remote-codex> --version
```

因此浏览器不会接触私钥，也不会执行任意浏览器传入的 shell 命令。

已配置主机卡片增加“测试连接”按钮。对本地主机，使用本地 Codex app-server 的健康检查（`thread/list`）而不是伪造 SSH 测试，返回本地 app-server 可用性和延迟。

### 1.3 Provider 自动加载模型

新增接口：

```text
POST /api/model-providers/discover
POST /api/hosts/:hostId/model-providers/discover
```

接口使用 Provider 的 Base URL 和 API Key 请求：

```text
<baseUrl>/models
Authorization: Bearer <apiKey>
```

兼容以下常见响应形态：

```json
{"data":[{"id":"model-a"},{"id":"model-b"}]}
```

或：

```json
{"models":[{"id":"model-a"},{"id":"model-b"}]}
```

返回模型会去重，并在 Provider 编辑器中填充到“模型名称”字段。Provider 编辑器新增：

- “自动加载模型”按钮；
- “测试 Provider”按钮；
- 测试结果展示 HTTP 状态码和发现的模型数量。

编辑已保存 Provider 时，API Key 留空表示继续使用服务端已保存的 key。

## 2. 安全与兼容性

- SSH config API 不返回 `IdentityFile`，更不会返回私钥内容；
- API Key 只在服务端持久化和请求时使用；浏览器只显示掩码；
- 测试用的 API Key 仅为临时本地 mock 值，未保存到 Provider 存储；
- 本次自测没有使用真实第三方 API Key；
- Provider 自动发现按 OpenAI 兼容 `/models` 约定实现，不支持需要特殊签名或非标准模型目录接口的服务；
- SSH config 连接测试需要服务端具备对应 alias、网络路由和可用的非交互式认证方式；手工密码认证需要服务端安装 `sshpass`，私钥认证不依赖 `sshpass`。

## 3. 代码范围

- `src/server/services/SshConfigService.ts`
- `src/server/services/HostRuntimeRegistry.ts`
- `src/server/routes/hosts.ts`
- `src/server/services/ModelProviderStore.ts`
- `src/server/routes/modelProviders.ts`
- `src/shared/api.ts`
- `src/client/App.tsx`
- 对应单元测试和现有 Provider / host 测试

## 4. 追溯与验证

- 变更未覆盖已有会话全量展示、Provider 会话模型切换、回复解析扩展实现；本次在其基础上追加主机和 Provider 可用性配置能力；
- 测试结果详见 [`docs/reports/2026-12-23-host-provider-connectivity-acceptance.md`](../reports/2026-12-23-host-provider-connectivity-acceptance.md)；
- 页面截图保存在 `exports/2026-12-23-host-provider-connectivity/`。
