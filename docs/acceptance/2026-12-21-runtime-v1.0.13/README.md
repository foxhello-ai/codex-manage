# Runtime v1.0.13 安全发布验收 · 2026-12-21

[正式发布](https://github.com/foxhello-ai/codex-manage/releases/tag/v1.0.13) 时间为北京时间 11:32:12。`release/v1.0.13`、`v1.0.13`、annotated `runtime/v1.0.13` 指向同一源码 `bc2571cd59049a3f197bbd5be5cec70c4c49d223`。

## 审查与发布前验证

- 对照 v1.0.12 审查网络监听、默认凭据、静态文件、锁文件和安装升级。补充旧密码升级前检查，避免服务停用后才发现配置不合规；在资源校验阶段保留待输出的文件内容，并拒绝缺失项。
- 发布流程原本仅用 Linux 验收阻止上线。现在先对同一份草稿做三平台验收，发布任务重新下载草稿，检查版本、提交、运行包和安装器的哈希。官网部署和发布均在此之后。
- 隔离目录执行 `npm ci`、`npm audit`、类型检查和构建。审计 0 项，203 项单元/集成通过；桌面和 375px 界面回归 51 项通过，1 项手机专用视口模拟在桌面按设计跳过；另有 2 项真实服务登录、错误密码和登出流程通过。

## 安装与复验

| 环境 | 发布前草稿 | 正式下载复验 |
| --- | --- | --- |
| Linux/systemd | [9 项](linux-draft.json) | [9 项](linux-ci.json) |
| Intel Mac/launchd | [11 项](macos-intel-draft.json) | [11 项](macos-intel-ci.json) |
| Apple Silicon Mac/launchd | [11 项](macos-arm64-draft.json) | [11 项](macos-arm64-ci.json) |

覆盖首次安装、无效密码配置拒绝升级并保留原服务、从 v1.0.12 升级、回滚、恢复、启停、认证和配置保留。额外使用正式发布包在本机完成 [11 项隔离安装检查](macos-local-intel.json) 和 [设置页复验](settings-ui.json)：[1440px](settings-1440.jpg) / [375px](settings-375.jpg) 均显示 v1.0.13。未连接真实模型账号，未替换任何用户运行中的实例。

正式包 SHA-256：`02c34ddd522c5f2c14c8fcb918eef552151e9b2157751338e9f0c59e6792cbe2`。安装器 SHA-256：`588048d919ac4879e6ad350cb012911f16fef134bd49a504765e3e96c09f4a5b`。公开下载、发布前后平台报告和本机复验一致。正式包中未发现 Vite 开发依赖、异常 HTML、源码目录或 sourcemap。

[发布流水线](https://github.com/foxhello-ai/codex-manage/actions/runs/50721543386) · [发布后复验](https://github.com/foxhello-ai/codex-manage/actions/runs/50721973000) · [汇总](release-summary.json) · [发布记录](release-verification.json)
