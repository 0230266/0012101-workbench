# 多模型 AI 工作台

> 0012101 的工作台 · 仓库地址 <https://github.com/0230266/0012101-workbench>

一个跑在本机的多模型对话工作台：同一个界面里接入 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、智谱 GLM、Kimi、通义千问、硅基流动、OpenRouter、Ollama 本地模型，以及任意 OpenAI 兼容接口。

纯 Node.js 实现，**零第三方依赖**，不需要 `npm install`。

## 启动

双击 `启动工作台.bat`，或在目录内执行：

```powershell
node server.js
```

浏览器打开 <http://localhost:8787>。

> 需要 Node.js 20+（推荐 20/22，`package.json` 的 `engines` 已锁定）。默认只监听 `127.0.0.1`，不对外网开放。

## 首次配置

1. 点左下角「服务商与密钥」，把对应服务商的 API Key 粘进去，保存。
2. 点「测试连接」验证 Key 是否可用；点「拉取模型列表」可以把该服务商的可用模型同步到右上角下拉框。
3. 顶部选择服务商 + 模型，直接开聊。

密钥默认只存在本机浏览器 localStorage。若不想放在浏览器里，可复制 `config.example.json` 为 `config.json`，把 Key 写进去，本地服务会自动使用（界面上会显示「服务端已配置」）。`config.json` 已在 `.gitignore` 中，不会误提交。

## 功能

- **多模型统一入口**：OpenAI 兼容协议、Anthropic 原生协议、Gemini 原生协议三类适配器，新增服务商只要在 `server.js` 的 `PROVIDERS` 里加一行。
- **流式输出**：SSE 逐字返回，显示首字延迟、总耗时、输入/输出 token。
- **多模型对比**：同一条问题同时发给最多 3 个模型，几栏并排流式作答，结果保存在对话里。
- **多模型协作**（三种协同策略）：
  - **汇总（MoA）**：N 个模型并行作答同一问题，再由指定的汇总模型融合成一份最终结论，去重、纠错、补齐。
  - **接力**：模型按顺序接力，后一棒在前一棒的输出上继续完善，最后一棒即最终结果。
  - **评审**：A 起草 → B 严格评审 → A 按评审意见修订定稿，全过程可见，每一步都能单独查看。
  协作过程按步骤完整展示、可中途停止，最终结论会作为后续对话的上下文。
- **自定义模型 ID**：下拉框选「✎ 自定义模型…」，任何新模型不用改代码。
- **资料库检索（RAG）**：接入本机文件管理系统的全文检索，把命中片段作为上下文再交给模型；在 `config.json` 配 `rag.baseUrl` 与 `rag.token` 即可。
- **对话管理**：本地保存全部对话，支持搜索、删除、单条重新生成；全量对话可导出/导入 JSON，按 id 去重合并。
- **编辑后重发**：点用户气泡右侧的 ✎ 修改提问，这条之后的回答会作废并自动重发。
- **请求统计**：每条回答显示耗时、首字延迟、输入/输出 tokens、估算费用、缓存命中与工具调用。
- **图片附件**：支持随消息发送图片，前端自动压到最长边 1280、JPEG 0.82，避免撑爆存储和请求体。
- **参数面板**：temperature、最大输出 tokens、系统提示词，按需调节。
- **导出**：当前对话一键导出 Markdown；侧栏对话双击即可改名。
- **思考过程**：DeepSeek R1、Gemini thinking 等模型的 reasoning 内容单独折叠展示，不混入正文。
- **用量日志**：每次调用追加一行 JSON 到 `logs/workbench.log`，只记服务商、模型、耗时、tokens、状态，不记密钥和正文。

## 目录结构

```
0012101-workbench/
├── server.js              本地服务入口：路由、上游适配、静态资源
├── src/
│   ├── security.js        Base URL 校验、私网拦截、来源校验、token 比较
│   ├── sse.js             上游 SSE 解析 + 下行心跳
│   ├── prices.js          费用估算价目表
│   └── logger.js          结构化用量日志
├── public/
│   ├── index.html
│   ├── style.css
│   ├── app.js             前端主逻辑：渲染、Markdown、流式、对比、设置
│   ├── api-auth.js        给 /api 请求自动带本地 token
│   ├── notice.js          回答被 max_tokens 截断时提示
│   ├── p2-ui.js           全量导入导出、统计条、图片附件、资料库检索、双击改名、编辑后重发
│   └── storage-guard.js   localStorage 容量保护
├── test/                  node:test 单元测试（安全校验、SSE、价目表）
├── .github/workflows/     CI：语法 + 测试 + 冒烟 + 鉴权校验
├── config.example.json    服务端密钥与资料库配置示例
├── SECURITY.md            安全说明与漏洞反馈方式
├── CHANGELOG.md           版本记录
├── 启动工作台.bat
└── package.json
```

## 常用 Base URL

| 服务商 | Base URL |
| --- | --- |
| OpenAI | `https://api.openai.com/v1` |
| Anthropic | `https://api.anthropic.com/v1` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` |
| DeepSeek | `https://api.deepseek.com/v1` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` |
| 月之暗面 Kimi | `https://api.moonshot.cn/v1` |
| 阿里通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| 硅基流动 | `https://api.siliconflow.cn/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Ollama 本地 | `http://localhost:11434/v1`（Key 可留空） |

在国内直连 OpenAI / Anthropic 通常需要代理或中转服务，把 Base URL 换成你的中转地址即可（只要是 OpenAI 兼容协议，选「自定义」就能用）。

## 加一个服务商

编辑 `server.js` 顶部的 `PROVIDERS`：

```js
{
  id: 'myapi', name: '我的中转', kind: 'openai',
  baseUrl: 'https://my-proxy.example.com/v1',
  keyUrl: '',
  models: ['gpt-4o', 'deepseek-chat'],
}
```

重启服务即可，前端下拉框自动出现。想在统计条里显示费用估算，再到 `src/prices.js` 加一条对应型号的单价；不加就只显示 tokens，不会瞎算。

## 资料库检索（RAG）

工作台可以把本机「文件管理系统」的全文检索结果当作上下文。密钥只放服务端，不要让浏览器直连：

```json
{
  "rag": {
    "baseUrl": "http://127.0.0.1:8765",
    "token": "你的文件管理系统访问令牌",
    "limit": 5
  }
}
```

- `GET /api/rag/status`：返回是否已配置令牌（不泄露令牌本身）。
- `POST /api/rag`：`{ "query": "关键词", "limit": 5 }`，返回命中的文件名、位置、摘要片段和拼好的上下文。
- RAG 基地址允许本机/内网，因为资料库本来就在本机；其它 `/api/chat` 服务商仍按私网拦截规则处理。

## 安全与本地鉴权

- 服务默认只监听 `127.0.0.1`，并校验 `Origin`，只接受本机工作台页面调用。
- 每次启动会生成随机本地 token，注入首页 `<meta name="api-token">`；所有 `/api` 请求需带 `x-workbench-token` 请求头，防止本机其它程序直接借用你的密钥。
- 首页刷新后 token 会重新下发；如果看到「缺少或错误的本地访问令牌」，刷新页面即可。需要给脚本调用时，可设置 `WORKBENCH_TOKEN=xxx` 固定 token，或 `WORKBENCH_AUTH=off` 关闭鉴权（仅限本机可信环境）。
- Base URL 只允许 http/https，禁止带账号密码；`127.0.0.1` / `localhost` 默认放行（本地中转、llama.cpp 这类自建网关常用），局域网与保留网段默认拦截，只有选 Ollama 或「自定义」才放行，避免被当成 SSRF 跳板。
- 请求体默认上限 10MB，可用 `MAX_BODY_BYTES` 调整；上游长时间无输出时每 15 秒发一次 SSE 心跳，避免代理掐断连接。
- 服务端密钥可放 `config.json`（已 gitignore），避免长期留在浏览器 localStorage。发现安全问题请按 `SECURITY.md` 的方式反馈。

## 环境变量

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `PORT` | `8787` | 监听端口，被占用时可改 |
| `HOST` | `127.0.0.1` | 监听地址，改成 `0.0.0.0` 才会对局域网开放 |
| `WORKBENCH_AUTH` | 开启 | 设为 `off` 关闭本地 token 校验 |
| `WORKBENCH_TOKEN` | 随机 | 固定本地令牌，方便脚本调用 |
| `UPSTREAM_TIMEOUT_MS` | `180000` | 上游无响应超时 |
| `CONTEXT_CHARS` | `60000` | 送模型的上下文预算（按字符，图片折算 2000） |
| `MAX_BODY_BYTES` | `10MB` | 请求体上限 |
| `WORKBENCH_LOG_DIR` | `logs/` | 用量日志目录 |

## 说明

- 所有请求都由本机 `server.js` 转发，浏览器不直接跨域访问各家 API，避免 CORS 问题。
- 对话记录存在浏览器 localStorage，清理浏览器数据会清空历史；重要对话请先导出 JSON 备份。
- 端口被占用时，用 `PORT=8788 node server.js` 换一个端口。
- 健康检查：`GET /healthz` 返回版本、运行时长与鉴权状态，可用于脚本或监控探活。
- 跑测试：`npm test`（Node 20+ 自带 `node:test`，无需安装依赖）；`npm run check` 只做语法检查，改动代码后可以快速过一遍。
