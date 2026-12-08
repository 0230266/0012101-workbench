# 更新日志

## 1.1.0 · 2026-12-08

从一个“能跑”的对话页，变成敢长期挂着用的本地工作台。这一版把流式稳定性、安全边界、多模态和本机检索补齐，并把前端拆成可回滚的独立模块。

### 新增功能

- **图片提问**：🖼 选图、自动压到最长边 1280、最多 4 张；OpenAI 直传 `image_url`，Claude 转 `image` block，Gemini 转 `inlineData`。
- **本机资料库检索（RAG）**：📚 开关；`POST /api/rag` 转调本机文件管理系统的全文检索（Bearer 令牌），命中片段附在提问后，统计条显示引用段数。
- **编辑后重发**：点用户气泡 ✎ 改提问，后续回答作废并自动重发。
- **全量导入导出**：侧栏「导出全部 / 导入备份」，按 id 合并、同 id 保留较新，上限 200 条。
- **对话改名**：双击侧栏标题即可。
- **请求统计条**：耗时、首字、输入→输出 token、估算费用、缓存命中、工具名、本页累计。
- **function calling 透传**：三通道工具定义转换，流式增量聚合成 `tool_calls` 事件。
- **Anthropic prompt caching**：系统提示词带 `cache_control: ephemeral`，缓存命中数回传前端。
- **Gemini 思考开关**：`thinkingConfig`，thought 内容走 `reasoning` 事件单独折叠。
- **成本估算**：内置单价表，`done` 事件返回 `cost`。
- **本地访问令牌**：每次启动随机生成，注入首页 `<meta name="api-token">`，`/api/*` 校验 `x-workbench-token`（定长比较）。
- **`/healthz`**：版本、Node 版本、运行时长、令牌开关。
- **SSE 心跳与截断标记**：长任务不再莫名断流；`finish_reason=length` 时 `done.truncated=true`，前端提示可继续。
- **对话元信息日志**：`logs/workbench.log` 每次一行，记服务商/模型/耗时/token/状态，不记密钥与正文。
- **单元测试与 CI**：`security` / `sse` / `prices` 三个模块 + `node:test`，GitHub Actions 跑语法检查与测试。

### 修复

- OpenAI 兼容通道丢失 system 提示词；o1/o3/o4 系列参数不兼容（`max_completion_tokens`、不接受 temperature）。
- `req.on('close')` 在请求体读完时误触发，把正常流掐断；改为监听响应的 close。
- 对话写入 localStorage 超限时静默失败，现由 `storage-guard.js` 兜底并提示。
- 超长对话无预算控制，容易越聊越贵或撞上下文上限；新增 `CONTEXT_CHARS`（默认 60000，图片按 2000 字符折算）。
- Gemini 的 Key 原本拼在 URL 查询串里，会进代理日志与浏览历史；改为 `x-goog-api-key` 请求头。
- Base URL 未校验协议与账号密码；静态资源路径可穿越；跨域请求无来源限制。
- 429 / 5xx 直接失败；现退避重试一次，并带 180 秒上游超时。
- 服务商列表每个请求都读盘解析 `config.json`；改为按 mtime 缓存。
- `config.json` 里写的 `baseUrl` 原本不生效。

### 变更

- Base URL 规则：`127.0.0.1` / `localhost` 默认放行（本地中转、Ollama 常用）；局域网网段默认拦截，需选 Ollama 或「自定义」。
- `PROVIDERS` 默认模型跟进到当前主力型号。
- 前端新能力不再改 `app.js`，统一由 `p2-ui.js` 提供；`app.js` 保持原样，便于回滚。

### 升级提示

- 需要 Node 20+（`.nvmrc` 已标注）。
- 旧版浏览器里的对话数据可直接沿用；首次打开新版会加载令牌与增强模块。
- 想用脚本直连接口：带 `x-workbench-token`，或以 `WORKBENCH_AUTH=off` 启动。
- 想接本机资料库：在 `config.json` 增加 `rag` 段（见 README）。
