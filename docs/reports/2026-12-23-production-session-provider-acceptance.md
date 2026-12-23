# 提测报告：会话全量展示与第三方模型 Provider

- **报告日期**：2026-12-23
- **项目**：codex-manage
- **提测对象**：生产问题修复版本（会话列表过滤 + Provider 配置 + 会话级模型切换/恢复）
- **结论**：代码实现、真实页面/API 自测和敏感数据清理已完成；达到提测标准。自动化 e2e 已尝试，但本机缺少 `/usr/bin/chromium`，具体结果见下文。验收实例已启动，可打开系统验收。

## 1. 需求验收矩阵

| 编号 | 验收项 | 结果 | 证据 |
|---|---|---|---|
| S1 | 会话默认可查看 active + archived 全量 | 通过 | 页面显示“共 441 条”；`01-session-all-filter.png` |
| S2 | 可单独筛选未归档/已归档 | 通过 | 页面显示“已归档 共 41 条”；`02-session-archived-visible.png` |
| S3 | 不再按 provider 默认过滤 | 通过 | `thread/list` 显式 `modelProviders: []`；SessionService 测试 |
| S4 | 历史扫描不受固定 1000 条上限影响 | 通过 | cursor 扫描使用 `Number.MAX_SAFE_INTEGER`；单元测试 |
| P1 | Provider 可新增/编辑/删除 | 通过 | `03-provider-list.png`、`04-provider-editor-masked-key.png` |
| P2 | API key 只返回掩码并安全落盘 | 通过 | 页面显示掩码；文件 `0600`；ModelProviderStore 测试 |
| P3 | Provider 模型进入模型选择器 | 通过 | 模型目录返回 `Local Acceptance Custom / gpt-6.3-astra` |
| P4 | 会话可切换并持久化 provider/model | 通过 | `preferredModelProvider` 已保存；PATCH 返回成功 |
| P5 | 历史会话 resume 继续使用偏好 | 通过 | resume 返回 `status: waiting_input`、`model: gpt-6.3-astra` |
| P6 | 不污染用户系统级 Codex 配置 | 通过 | 独立临时 `CODEX_HOME` + provider runtime config 设计 |

## 2. 真实页面/API 自测数据

验收服务地址（临时实例）：`http://127.0.0.1:14319`

| 数据项 | 结果 |
|---|---:|
| 全部会话 | 441 |
| 已归档会话 | 41 |
| 未归档会话（按全量集合差集核对） | 400 |
| Provider 展示 | 2 条 |
| Provider API key 原文是否回传浏览器 | 否 |
| Provider 模型目录 | `Local Acceptance Custom / gpt-6.3-astra` |
| 模型切换后 `preferredModelProvider` | 已保存为管理台内部 provider ID（已脱敏，不在报告展示） |
| resume 状态 | `waiting_input` |
| resume 模型 | `gpt-6.3-astra` |

说明：`actualModelProvider` 由 Codex app-server 返回配置表名称（测试中为 `custom`），与管理台 provider 内部 ID 不同；这属于协议命名空间差异，不代表偏好未保存。管理台内部 preference、resume 模型和状态均已核对。

## 3. 安全核对

- 截图只展示掩码 key；
- 报告、变更记录、git diff 不包含真实 API key；
- Provider 存储文件使用 `0600`，父目录使用 `0700`；
- 编辑 Provider 时空 key 保留旧 key，不会因为前端未回传原文而丢失；
- Provider 运行时配置位于隔离 `CODEX_HOME`，不直接改写用户原始配置；
- 已删除旧临时验收目录和临时 Provider 数据，重新启动干净验收实例；Provider 存储文件当前不存在，并检查仓库文本未出现真实 key。

## 4. 自动化验证

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 通过：43 个测试文件，240 个测试 |
| `npm run build` | 通过：Vite client + esbuild server |
| `npm run test:e2e` | 未通过：Playwright 启动浏览器失败，环境缺少 `/usr/bin/chromium`；构建阶段已通过，未将环境失败伪装为功能通过 |

## 5. 截图证据

截图目录：[`exports/2026-12-23-production-session-provider/`](../../exports/2026-12-23-production-session-provider/)

- [`01-session-all-filter.png`](../../exports/2026-12-23-production-session-provider/01-session-all-filter.png)：全部会话，显示 441 条；
- [`02-session-archived-visible.png`](../../exports/2026-12-23-production-session-provider/02-session-archived-visible.png)：归档筛选，显示 41 条；
- [`03-provider-list.png`](../../exports/2026-12-23-production-session-provider/03-provider-list.png)：Provider 列表和掩码 key；
- [`04-provider-editor-masked-key.png`](../../exports/2026-12-23-production-session-provider/04-provider-editor-masked-key.png)：Provider 编辑器和 key 不回传说明；
- [`05-session-model-provider-picker.png`](../../exports/2026-12-23-production-session-provider/05-session-model-provider-picker.png)：会话模型/provider 选择器，展示第三方 Provider 模型；
- [`06-resume-success.png`](../../exports/2026-12-23-production-session-provider/06-resume-success.png)：会话详情恢复成功状态，展示模型设置与历史会话状态。

## 6. 已知限制

1. Codex app-server 的 provider 返回值与管理台 provider ID 是两套命名空间，报告中已区分；
2. Provider “测试连接”依赖第三方网关的 `/models` 接口，部分只提供 Responses/Chat Completions 的网关可能返回不支持；
3. 运行中会话不强制热替换 provider，保存配置可能返回 `restartRequired`，需等待安全重载后新会话/resume 使用；
4. 自动化浏览器测试依赖本机 Chromium 和可启动的 Codex app-server，环境不可用时以具体日志为准。

## 7. 提测结论

功能已实现，关键路径已通过单元测试、构建和真实页面/API 自测，截图和数据已归档。临时敏感数据已清理，干净验收实例已在 `http://127.0.0.1:14319` 启动，达到提测标准，可通知验收人员打开系统。
