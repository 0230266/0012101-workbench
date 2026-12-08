# 更新记录

## 1.1.0 — 2026-12-08

### 安全与健壮性
- 新增本地 API token：启动时随机生成并注入首页，`/api` 请求需带 `x-workbench-token`；支持 `WORKBENCH_TOKEN` 固定、`WORKBENCH_AUTH=off` 关闭。前端由 `public/api-auth.js` 统一注入，无需改动主逻辑。
- Base URL 增加私网/本机地址拦截，仅 Ollama、自定义网关与资料库检索（RAG）放行；继续禁止账号密码与非 http(s) 协议。
- 请求体上限从 50MB 降到 10MB，并支持 `Content-Length` 预检与 `MAX_BODY_BYTES` 配置。
- SSE 增加 15 秒心跳，避免长时间生成被代理/防火墙掐断。
- 上游返回 `finish_reason=length` / `stop_reason=max_tokens` / `MAX_TOKENS` 时，向前端透出 `truncated`，由 `public/notice.js` 弹提示。
- `/healthz` 健康检查端点；支持 `HEAD` 请求；SIGINT/SIGTERM 优雅退出（5 秒收尾）。
- 新增结构化用量日志 `logs/workbench.log`（JSON 行，已 gitignore）。

### 架构与工程化
- 拆分 `src/security.js`、`src/sse.js`、`src/prices.js`、`src/logger.js`，`server.js` 只保留路由与协议适配。
- 价目表独立并补全主流型号；未收录型号返回 `null`，不再瞎估。
- 新增 `node:test` 单元测试 16 项：URL/私网/token、SSE 解析与心跳、价目表。
- CI 增加 `npm test`、healthz 探活、首页 token 注入校验、未带 token 必须 401 的鉴权冒烟。
- 新增 `SECURITY.md`、`CHANGELOG.md`；README 目录结构、Node 版本（20+）、安全说明同步更新。

## 1.0.0 — 2026-11-30

- 首个版本：11 家服务商、流式输出、多模型对比（最多 3 路）、多模型协作（MoA / 接力 / 评审）、思考过程折叠、对话本地保存、Markdown 导出、全量导入导出、图片附件压缩、请求统计条、本机资料库全文检索（RAG）。
