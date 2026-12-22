# Codex Manage SSH 远程会话改造任务清单

> 状态：阶段 2 实现完成，已完成两个真实 SSH host 的并行验收
> 
> 目标：只在一台电脑上安装 Codex Manage，通过本机 OpenSSH 连接一个或多个远程主机；远程主机负责运行 `codex app-server`、访问项目文件和执行工具。Codex Manage 不保存远端 SSH 私钥或 Codex 凭证。

## 1. 方案边界

### 1.1 目标

- 保留现有 Web/H5 界面、会话、审批、模型选择和事件流。
- 将当前“本机启动 `codex app-server`”扩展为“本机或 SSH 启动 `codex app-server`”。
- 第一版使用 `ssh -T <alias> codex app-server` 作为 stdio JSON-RPC 通道，不直接暴露公网 WebSocket。
- 后续支持多个远程主机、远程会话恢复、断线重连和后台任务。

### 1.2 非目标

- 不在远程主机安装完整 Codex Manage Web/UI。
- 不通过 Web UI 上传或保存 SSH 私钥。
- 不让前端传入任意 SSH host、任意远程命令或任意私钥路径。
- 不把远程主机的 `~/.codex/auth.json`、会话原始文件或密钥返回给浏览器。
- 第一版不实现公网 app-server WebSocket listener。

### 1.3 运行前提

远程主机仍需要准备：

- Codex CLI，并完成远程用户登录；
- 项目目录和项目依赖；
- Git、Node、MCP、skills 等项目所需工具；
- 本机可用的 SSH alias、密钥或 SSH agent；
- 远程用户 login shell 能够找到 `codex`。

## 2. 阶段任务

### 阶段 0：设计和安全边界

- [x] 明确本地 app-server 与 SSH app-server 共用同一 JSON-RPC 协议。
- [x] 明确 Codex Manage 只复用本机 OpenSSH，不接触私钥内容。
- [x] 明确远程会话的执行位置、凭证归属和路径语义。
- [x] 建立本任务文档和阶段验收标准。

验收：文档可以指导后续实现，且不把“远程执行”误解为“中央机器执行后再 SSH 执行命令”。

### 阶段 1：单远程主机 SSH transport

- [x] 将 app-server 启动参数抽象为 local/ssh 两种 transport。
- [x] 增加环境变量配置：transport、SSH alias、远程 Codex 路径。
- [x] 远程 transport 使用 `ssh -T`、`BatchMode=yes`、保活参数，并复用 stdin/stdout/stderr 管道。
- [x] 远程版本检测通过 SSH 执行 `<codex> --version`。
- [x] 保持本地模式默认行为和现有测试不变。
- [x] 增加启动命令、参数和错误处理单元测试。
- [x] 更新 README，记录单远程主机配置和远端前置条件。
- [x] 在真实 SSH 主机上验证初始化、thread/list、turn、审批、停止。

验收：设置 SSH transport 后，Codex Manage 能够启动远端 app-server；未配置 SSH 时本地模式完全兼容。已在 `oracle.server4` 完成真实验证。

### 阶段 2：多主机 runtime registry（实现完成）

- [x] 引入 `AppHostConfig` 配置模型；host 只允许引用服务端预配置的 SSH alias。
- [x] 将单一 `AppRuntime` 扩展为按 `hostId` 管理的 `HostRuntimeRegistry`。
- [x] 每个 host 独立维护 app-server、RuntimeManager、审批、事件订阅、元数据和模型目录。
- [x] 会话列表、创建、详情、输入、恢复、分支、历史续聊、模型、审批和 WebSocket API 增加 host scope。
- [x] 会话模型增加 `hostId`，前端按 `(hostId, sessionId)` 语义使用会话。
- [x] 增加 host 列表、health 诊断、runtime reload 和 host-scoped task API。
- [x] 前端增加 host 选择器，新建会话和后续操作使用当前会话的 host。
- [x] 远程 host 不在管理端错误扫描同名本地 `~/.codex/sessions`；远程历史通过 app-server 获取。
- [x] 增加 HostRuntimeRegistry、host routes、配置解析和真实远程调用测试。

当前验收：同一实例已用 `oracle.server4` 和 `eric.foxhello` 验证 host 列表、health、sessions、创建会话、并行发送 turn、详情读取和 WebSocket 隔离。远程附件上传、工作区文件下载、历史 JSONL 命令和桌面问题同步明确返回不支持，避免把远端路径误当作本地路径。

### 阶段 3：远程会话历史和工作区（已完成首轮）

- [x] 远程会话列表使用对应 host 的 app-server `thread/list`，支持分页和搜索。
- [x] 远程详情、恢复、继续输入全部通过对应 host 的 app-server。
- [x] 禁止中央服务按用户输入直接读取远程任意路径。
- [x] 远程 turn 历史通过 `thread/turns/list` 读取，并为 SSH host 生成 RPC 历史版本标识，避免扫描本地 JSONL。
- [x] 对同名 thread、不同 host、不同 cwd 使用 host-scoped API 和 `(hostId, sessionId)` 语义。

验收：远程主机上的历史会话可列出、打开和恢复；同 ID 会话在不同 host 上不会混淆。

### 阶段 4：断线恢复和后台任务（已完成首轮）

- [x] 每个 host 记录 SSH/app-server 状态、最近连接时间、最近请求延迟、失败次数和退出原因。
- [x] SSH/app-server 意外退出后进行最多 5 次指数退避重连，延迟上限 30 秒。
- [x] 重连成功后清理对应 host 的会话列表和模型缓存，后续输入通过 `thread/resume` 恢复远程 thread。
- [x] 增加 host health 探针和手动重连接口，前端诊断页可以逐 host 查看和重连。
- [x] 任务会话持久化运行状态、活动会话、最近错误和完成时间，支持后台任务恢复。
- [ ] 远端 app-server 进程生命周期仍依赖 SSH 连接，跨管理服务重启的长期后台执行需要后续接入远端 supervisor。

验收：浏览器短暂断开不会影响管理端的远程 app-server；SSH 断开后给出重连状态，恢复成功后可以继续已有 thread。远端网络断开期间正在执行的 turn 是否能继续，取决于远端 SSH/app-server 的进程生命周期。

### 阶段 5：安全、可观测性和发布

- [x] 增加主机管理/连接中心页面，展示每个 host 的 transport、SSH alias、Codex 版本、运行状态、PID、延迟和最近连接时间。
- [x] 会话列表和会话详情显示所属执行主机，避免把远程会话误认为本机会话。
- [x] 新建会话按当前 host 加载最近工作目录，并允许输入新的本机或 SSH 远程工作目录。
- [x] 连接中心支持逐 host 刷新状态和手动重连，并展示正常、连接中和异常汇总。
- [ ] 只允许配置中的 SSH alias，不接受任意 host/command。
- [ ] 默认严格 host key 校验，不设置 `StrictHostKeyChecking=no`。
- [ ] 默认使用 `BatchMode=yes`，不在浏览器收集密码或私钥。
- [ ] 日志对 host、路径、命令和错误做脱敏，禁止打印凭证。
- [ ] 增加连接审计、运行态诊断和版本兼容检查。
- [ ] 补充安装文档、升级文档和远程部署验收脚本。
- [ ] 在 Linux/macOS 上完成端到端验证后再开放默认配置。

验收：安全测试通过，远程连接失败可诊断，默认本地模式无回归。

阶段 5 UI 首轮已完成。主机配置仍由服务端启动配置维护，网页不会接收 SSH 私钥、密码或任意命令；后续如需要在线新增/编辑 host，需要另行设计持久化配置和运行时热加载策略。

## 3. 当前实现策略

第一版保持 `CodexAppServerClient` 的 JSON-RPC 逻辑不变，只替换底层子进程启动：

```text
local: spawn(codex, ["app-server"])
ssh:   spawn(ssh, ["-T", ..., alias, remoteCodex, "app-server"])
```

远程工作目录不通过 shell 拼接，而由 `thread/start`、`thread/resume` 等 app-server 参数传递。SSH alias 和远程 Codex 可执行路径来自服务端配置，不来自浏览器请求。

## 4. 阶段记录

### 2026-12-21

- 完成阶段 0：方案边界、任务分阶段和验收标准。
- 阶段 2 已完成首轮实现：`HostRuntimeRegistry`、host-scoped API、前端 host 选择器、远程路径隔离和测试。
- 阶段 1 已完成代码实现：单远程主机 SSH transport、远程版本检测、配置校验、单元测试和 README。
- 阶段 1 已完成真实 SSH 端到端验收：`oracle.server4`（远程用户 `ubuntu`，Codex CLI `0.169.0`）。验证了 SSH 连接、远程 app-server 初始化、健康检查、远程会话列表、新建会话、发送 turn、模型返回 `SSH_E2E_OK`、会话完成和退出清理。

### 阶段 1 真实验收记录（2026-12-21）

测试目标：使用本机 Codex Manage，通过 SSH alias `oracle.server4` 连接远端 Codex，而不是在本机启动 Codex CLI。

测试结果：

- SSH alias 可用，远程用户为 `ubuntu`，远程主机为 `instance-20260917-0400`。
- 远程 Codex 路径为 `/home/ubuntu/.local/bin/codex`。
- 远程版本检测通过：`codex-cli 0.169.0`。
- 远程 app-server JSON-RPC `initialize` 成功。
- Codex Manage `/api/config` 返回 `transport: "ssh"`、`target: "oracle.server4"`、`status: "ready"`、`initialized: true`。
- `/api/health` 返回 `ok: true`。
- `/api/sessions` 成功读取远程会话列表。
- 新建 `/home/ubuntu` 会话成功。
- 发送用户消息成功，远程 turn 完成，agent 返回 `SSH_E2E_OK`。
- 服务退出时 SSH/app-server 子进程能够清理。

本次验证使用的关键配置：

```text
CODEX_MANAGE_TRANSPORT=ssh
CODEX_MANAGE_SSH_ALIAS=oracle.server4
CODEX_MANAGE_REMOTE_CODEX_PATH=codex
```

### 阶段 2 真实验收记录（2026-12-21）

使用配置 `CODEX_MANAGE_HOSTS=[{"id":"oracle","transport":"ssh","sshAlias":"oracle.server4"}]` 启动 Codex Manage，并通过登录后的 HTTP API 验证：

- `/api/hosts` 返回 `oracle`、`transport=ssh`、`target=oracle.server4`、`status=ready`。
- `/api/hosts/oracle/sessions` 成功读取远端会话列表，并为每个会话注入 `hostId=oracle`。
- `/api/hosts/oracle/sessions` 创建 `/home/ubuntu` 远程会话成功。
- `/api/hosts/oracle/sessions/:id/input` 成功发送消息，远端 app-server 返回运行态。
- `/api/hosts/oracle/sessions/:id?turns=false` 成功读取详情，workspace 为远端 `/home/ubuntu`。
- 远程文件下载接口返回明确的 `501 REMOTE_FILE_DOWNLOAD_UNSUPPORTED`，没有在管理端读取同名本地路径。

测试结果：

```text
npm test       -> 37 个测试文件，216 个测试通过
npm run build  -> 通过
ssh oracle.server4 'hostname && codex --version'
-> instance-20260917-0400 / codex-cli 0.169.0
```

### 阶段 2 双 SSH host 并行验收记录（2026-12-21）

使用同一个 Codex Manage 实例，同时配置并启动两个 SSH host：

```json
[
  {
    "id": "oracle",
    "name": "Oracle Server",
    "transport": "ssh",
    "sshAlias": "oracle.server4",
    "remoteCodexCliPath": "codex"
  },
  {
    "id": "eric",
    "name": "Eric MacBook Air",
    "transport": "ssh",
    "sshAlias": "eric.foxhello",
    "remoteCodexCliPath": "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
  }
]
```

验收结果：

- `/api/hosts` 同时返回两个 `ready` host。Oracle 版本为 `codex-cli 0.169.0`，Eric 版本为 `codex-cli 0.179.0-alpha.5.1`。
- `/api/hosts/oracle/sessions` 和 `/api/hosts/eric/sessions` 均能读取各自远程历史，会话返回正确的 `hostId`。
- 两个 host 同时创建会话，工作区分别为远程 `/home/ubuntu` 和 `/Users/eric`。
- 两个 host 同时发送输入，Oracle 返回 `ORACLE_PARALLEL_OK`，Eric 返回 `ERIC_PARALLEL_OK`。
- Oracle turn 在约 2.5 秒完成。Eric turn 在约 108 秒完成，期间连接保持正常，最终返回正确结果。这个耗时属于远端模型调用延迟，未出现会话串线或 SSH 断开。
- 两个 host 的 WebSocket snapshot 都只包含对应 `threadId` 的 runtime 和事件，未发现跨 host 或跨 session 事件。
- 会话详情中的 `hostId`、远程 workspace、turn 状态和 assistant 输出均正确。

因此，阶段 2 的核心目标已经通过双真实 SSH host 并行验收。

### 阶段 3/4 实现记录（2026-12-21）

- `SessionService` 对 SSH host 使用远程 app-server 元数据生成 `historyPage.version`，不对远程路径执行本地 `stat` 或 JSONL 扫描。
- `CodexAppServerClient` 记录请求计数、失败计数、最近成功请求、请求延迟和断开时间。
- `AppRuntime` 增加独立的 host 级重连状态，意外退出后最多自动重连 5 次，并提供 `ensureReady` 和 `checkConnection`。
- `/api/hosts/:hostId/health` 增加连接探针、延迟、错误和重连诊断。
- `/api/hosts/:hostId/runtime/reconnect` 提供主用户手动重连。
- 任务文件增加状态字段，任务会话创建后记录运行态，失败任务可以通过 `/api/hosts/:hostId/tasks/:id/recover` 恢复最近会话。
- 设置页增加逐 host 诊断和重连按钮，任务面板显示后台任务状态。

真实验收结果：

- `oracle.server4` health 探针返回 `ok=true`，实测 RPC 延迟约 304ms。`eric.foxhello` 返回 `ok=true`，实测 RPC 延迟约 139ms。
- 手动终止 Oracle host 的 SSH app-server 子进程后，连接状态先变为 `reconnecting`，约 5 秒内恢复为 `ready`，PID 发生变化，自动重连次数为 1。
- 重连后读取原 Oracle 会话详情成功，并通过 `thread/resume` 继续输入，返回 `RECONNECT_RESUME_OK`。
- 远程历史详情返回形如 `remote:<updatedAt>:<preview>:<turnCount>` 的版本标识，使用同一版本再次请求时返回 `unchanged=true`，没有重新读取 turn。
- 创建后台任务会持久化 `status=running`、`activeSessionId` 和 `lastRunAt`。任务恢复接口可以重新绑定最近会话，任务完成后状态根据远程会话历史变为 `completed`。

### `oracle.server2` 并行验收预检查（2026-12-21）

SSH 连接本身可用：

```text
hostname: instance-20260909-0900
user: ubuntu
address: 158.101.2.247:22
```

但当前不能加入 Codex 多主机并行验收，原因是远端尚未准备 Codex 运行环境：

- `codex --version`：`command not found`
- `/home/ubuntu/.codex/auth.json`：不存在
- `/home/ubuntu/.codex/sessions`：不存在
- SSH alias 原本配置了 `LocalForward 5901`；当前 Codex SSH transport 已增加 `-o ClearAllForwardings=yes`，不会让 app-server 启动受到该本地端口转发影响。

待 `oracle.server2` 安装并登录 Codex CLI 后，可使用以下配置加入并行验收：

```json
{
  "id": "oracle2",
  "name": "Oracle Server 2",
  "transport": "ssh",
  "sshAlias": "oracle.server2",
  "remoteCodexCliPath": "codex"
}
```
