# 提测报告：SSH 主机选择、连通性测试与 Provider 自动发现

- **测试日期**：2026-12-23
- **测试环境**：macOS，本地 Codex Manage production build
- **验收地址**：`http://127.0.0.1:14319`
- **验收服务**：已启动，监听 `127.0.0.1:14319`
- **测试账号**：仅使用本地验收账号；报告不记录密码或真实 API Key
- **结论**：达到提测标准，等待产品验收

## 1. 验收范围

| 编号 | 功能 | 结果 |
|---|---|---|
| H-01 | 新增主机弹窗从服务端本地 SSH config 加载 alias | 通过 |
| H-02 | 保留手工填写主机、端口、用户名、密码/私钥 | 通过，新增 password/private_key 两种手工认证模式 |
| H-03 | SSH config 仅返回 alias / hostName / user / port | 通过 |
| H-04 | 新增主机可测试 SSH 连接 | 代码路径与 UI 接入通过；本次未对生产远程 alias 发起实际连接 |
| H-05 | 已配置主机卡片提供测试按钮 | 通过 |
| H-06 | 本地主机测试按钮检查 Codex app-server | 通过 |
| P-01 | Provider 使用 Base URL + API Key 自动加载模型 | 通过 |
| P-02 | Provider 测试按钮检查可用性 | 通过 |
| P-03 | 自动发现模型去重并回填编辑表单 | 通过 |
| P-04 | API Key 不回传、不进入截图或报告 | 通过 |

## 2. 自动化验证

在工作区执行：

```text
npm run typecheck
npm test
npm run build
git diff --check
```

结果：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 通过：43 个测试文件，240 个测试 |
| `npm run build` | 通过：Vite 客户端和 esbuild 服务端均完成 |
| `git diff --check` | 通过 |

## 3. API 自测数据

使用临时本地 mock Provider（`127.0.0.1:18080/v1/models`），响应包含 3 条记录，其中 1 条重复，用于验证去重。

### 3.1 SSH config

```json
{
  "available": true,
  "path": "/Users/fumingzhen/.ssh/config",
  "aliasCount": 93,
  "entryKeys": ["alias", "hostName", "port", "user"]
}
```

实际响应中没有 `IdentityFile`、私钥或 API Key。

### 3.2 本地主机测试

```json
{
  "ok": true,
  "latencyMs": 44,
  "output": "本地 Codex app-server 连接可用"
}
```

页面实际展示示例：`本地主机连接成功 · 本地 Codex app-server 连接可用 · 45 ms`。延迟取决于测试当时的运行状态。

### 3.3 Provider 自动发现

```json
{
  "status": 200,
  "models": ["mock-model-alpha", "mock-model-beta"],
  "error": null
}
```

验证点：重复模型 `mock-model-alpha` 被自动去重，编辑器最终填入 2 个模型。

### 3.4 Provider 测试按钮

UI 测试结果：

```text
Provider 可用 · HTTP 200 · 发现 2 个模型
```

## 4. 页面截图

截图均为本地验收页面，API Key 已被页面掩码；没有保存或展示真实密钥。

1. [新增主机：SSH config alias 选择](../../exports/2026-12-23-host-provider-connectivity/01-ssh-config-host-selector.png)
2. [主机测试按钮：本地主机连接成功](../../exports/2026-12-23-host-provider-connectivity/02-local-host-test.png)
3. [Provider 自动加载模型](../../exports/2026-12-23-host-provider-connectivity/03-provider-auto-discovery.png)
4. [Provider 测试按钮返回 HTTP 200](../../exports/2026-12-23-host-provider-connectivity/04-provider-test-result.png)

## 5. 安全检查

- 未将真实第三方 API Key 写入源码、报告、截图或 Provider 持久化文件；
- 临时 mock key 仅在浏览器表单内用于测试，取消表单后未保存；
- SSH config 模式不读取私钥到浏览器，返回字段固定为 alias / hostName / user / port；手工模式的密码/私钥只通过受保护的管理台请求提交到服务端，主机列表响应不包含凭据；
- 变更日志和错误输出未包含 key；
- 扫描工作区文档和源码未发现形如 `sk-...` 的密钥内容。

## 6. 已知限制与提测说明

1. SSH 测试的真实结果取决于服务端机器的 SSH alias、网络和非交互认证配置；本次为避免触碰生产主机，没有对真实远程 alias 发起连接。
2. 手工密码认证依赖服务端安装 `sshpass`；私钥认证使用临时 `0600` 文件，不依赖 `sshpass`。
3. Provider 自动发现约定 OpenAI 兼容 `GET <baseUrl>/models`；需要特殊认证签名或自定义模型目录接口的服务暂不支持自动发现，但仍可手工填写模型名称。
4. 当前测试按钮展示结果为页面提示，不会保存每次测试历史；如后续需要审计，可追加连接测试记录表。

## 7. 提测结论

实现、自动化测试、构建和本地页面验收均已完成，当前没有阻断提测的问题。请打开验收地址，重点验收：

- 主机管理 → 新增主机 → SSH config 下拉选择；
- 主机卡片 → 测试连接；
- 设置和诊断 → 第三方模型 Provider → 自动加载模型 / 测试 Provider；
- 会话模型选择器中第三方模型是否可切换并正常 resume（该能力已在前一轮实现）。
