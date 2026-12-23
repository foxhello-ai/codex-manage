# 回复内容解析扩展：声明式 JSON 规则

- **日期**：2026-12-23
- **范围**：Codex Manage 客户端回复渲染、管理台设置、服务端配置存储
- **状态**：已完成实现并通过单元测试、类型检查和构建验证

## 背景

部分自动化回报以 XML 片段返回，例如：

```xml
<heartbeat>
  <automationid>79a48cae-6218-49f7-8d71-9988750c45fe</automationid>
  <decision>DONT_NOTIFY</decision>
  <message>09:06 生产网关健康，订单、回调、入账和商城通知状态均无变化，无新增异常。</message>
</heartbeat>
```

原客户端只把它当作普通 Markdown/文本，导致用户看到 XML 节点内容；每增加一种格式都需要修改客户端代码并重新发布版本。

## 方案

新增**声明式回复解析器**，不执行任意 JavaScript：

- 解析器以 JSON 保存，存储文件为 `<metadataFile>.response-parsers.json`；
- 支持 XML 根节点匹配和字段提取；
- 字段可声明 `text`、`badge`、`datetime`、`multiline` 四种安全渲染方式；
- `required` 字段缺失时不拦截，自动回退到原 Markdown 展示；
- 服务端配置变更后客户端重新加载规则，新消息即可生效，不需要重新发布前端版本；
- 内置 `heartbeat` 解析器开箱即用，也可以在“设置和诊断 → 回复解析扩展”中复制为自定义规则；
- 自定义规则支持新增、编辑 JSON、删除；内置规则不可直接覆盖或删除；
- 配置文件使用原子写入，目录 `0700`、文件 `0600`。

## 自定义规则示例

```json
{
  "name": "订单通知",
  "enabled": true,
  "format": "xml",
  "rootTag": "order_notice",
  "title": "订单通知",
  "fields": [
    { "tag": "orderid", "label": "订单号", "render": "text", "required": true },
    { "tag": "status", "label": "状态", "render": "badge", "required": true },
    { "tag": "message", "label": "消息", "render": "multiline", "required": true }
  ]
}
```

## 接口

```text
GET    /api/response-parsers
POST   /api/response-parsers
PATCH  /api/response-parsers/:parserId
DELETE /api/response-parsers/:parserId
```

GET 对已登录用户开放，写操作仅主账号可用。没有匹配到规则的内容保持现有 Markdown 解析行为，不影响历史消息兼容性。

## 安全边界

- 不支持执行用户上传的 JS/HTML，不使用 `dangerouslySetInnerHTML`；
- XML 字段通过受控标签提取并以 React 文本节点渲染；
- XML 实体会解码，但不会把字段内容当成 HTML；
- 规则字段、rootTag 和渲染类型由服务端校验；
- 配置文件不包含 API Key 或其他凭据。

## 变更文件

- `src/shared/models.ts`：新增响应解析器类型；
- `src/server/services/ResponseParserStore.ts`：内置规则、JSON 持久化、权限文件写入；
- `src/server/routes/responseParsers.ts`：配置 API；
- `src/server/index.ts`：注册路由和 store；
- `src/shared/api.ts`：客户端 API；
- `src/client/responseParser.ts`：XML 规则匹配与字段提取；
- `src/client/App.tsx`：解析器设置、消息卡片和实时消息渲染；
- `src/client/styles.css`：结构化回报卡片和 JSON 编辑器样式；
- `src/client/responseParser.test.ts`、`src/server/services/ResponseParserStore.test.ts`：测试覆盖。

## 验证

- `npm run typecheck`：通过；
- `npm test`：通过；
- `npm run build`：通过；
- `heartbeat` XML 能渲染为结构化卡片；不匹配 XML 仍回退为原始 Markdown；
- 自定义规则可保存并在下一次消息渲染时生效。
