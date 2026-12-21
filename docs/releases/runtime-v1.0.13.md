# Codex Manage Runtime v1.0.13 — 安全更新

本次只发布 Web Runtime（Linux / macOS），不发布 Electron Desktop 或 Cloud Platform。建议维护者更新源码和依赖，已安装 Runtime 的用户升级正式运行包。Vite 属于开发依赖，不随生产包安装；升级运行包不能替代对曾经暴露的开发环境进行安全排查。

## 变更与兼容性

- 开发依赖 Vite 升级至 7.3.8，修复 GHSA-p4f5-76q4-ffq7；同步更新 Fastify、WebSocket 及相关依赖锁定版本。
- 开发、预览仅默认监听 `127.0.0.1:14317`，开发 API 为 `127.0.0.1:14318`，不再复用生产端口或预先放行公网域名。禁止将开发端口转发至公网。
- `npm run local:public` 改为构建后启动一体化生产服务。生产默认监听 `127.0.0.1:4310`；现有显式监听配置不被改写。
- 生产环境拒绝空密码和默认密码。升级前先核对 `runtime.env` 中的 `CODEX_WEB_PASSWORD`，如缺失、为空或仍为 `admin`，先设置独立强密码。安装器在切换版本前检查配置，不自动修改用户凭据。
- 静态资源改为按清单打包，构建检查未知文件、软链接和缺失资源。开发环境请从干净检出执行 `npm ci`，不要复用来源不明的依赖和构建目录。

## 验收与回滚

发布前在 Linux/systemd、Intel Mac 和 Apple Silicon Mac/launchd 上验证同一候选包的安装、登录、升级、回滚、配置保留和服务启停。验收不使用真实账号或模型。安装时从本版本 Release 获取 `install-runtime.sh`、运行包及其 SHA-256；macOS 用当前登录用户，Linux 使用实际会话所属用户。升级后在设置页确认 `v1.0.13`。

如出现阻断性回归，可暂时回滚到 v1.0.12 的生产运行包，保留强密码和访问控制；不要重新暴露旧开发服务。遇到可疑入侵请独立排查主机、撤销非必要公网路由并轮换可能泄露的凭据。

## 正式发布记录

北京时间 2026-12-21 11:32:12 发布，源码 `bc2571cd59049a3f197bbd5be5cec70c4c49d223`。三平台发布前验收和正式下载复验均通过。[验收报告](../acceptance/2026-12-21-runtime-v1.0.13/README.md) · [下载](https://github.com/foxhello-ai/codex-manage/releases/tag/v1.0.13)

运行包 SHA-256：`02c34ddd522c5f2c14c8fcb918eef552151e9b2157751338e9f0c59e6792cbe2`。
