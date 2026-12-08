# 多模型 AI 工作台

> 0012101 的工作台 · <https://github.com/0230266/0012101-workbench>

同一个界面里接入 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、智谱 GLM、Kimi、通义千问、硅基流动、OpenRouter、Ollama 本地模型，以及任意 OpenAI 兼容接口。

纯 Node.js，**零第三方依赖**，不用 `npm install`；对话与密钥都留在本机。

## 启动

双击 `启动工作台.bat`，或在目录内执行：

```powershell
node server.js
```

浏览器打开 <http://localhost:8787>。需要 Node.js **20 或更高**（见 `.nvmrc`）；默认只监听 `127.0.0.1`。

首页会带上本次启动生成的本地访问令牌，页面里的请求自动携带。用脚本直接调接口时，要么带 `x-workbench-token` 头（从首页 `<meta name="api-token">` 里取），要么以 `WORKBENCH_AUTH=off` 启动关掉这层校验。

## 功能

**对话**

- 三类协议适配器（OpenAI 兼容 / Anthropic / Gemini），流式输出，首字延迟、耗时、token、估算费用实时可见。
- 多模型对比：同题并发最多 3 个模型，分栏展示。
- 多模型协作：汇总（MoA）、接力、评审三种策略，过程可展开、可中途停止。
- 思考过程单独折叠（DeepSeek reasoning、Claude thinking、Gemini thought），不混入正文。
- 对话本地保存、搜索、删除、单条重新生成；**双击侧栏标题可改名**。
- **编辑后重发**：点用户气泡右侧的 ✎ 修改提问，这条之后的回答会作废并自动重发。
- **全量导入导出**：侧栏「导出全部」生成 `工作台对话备份-时间.json`，「导入备份」按 id 合并、同 id 保留较新的那份，上限 200 条。
- 回答因 `max_tokens` 被截断时，页面会提示“可以调高上限或直接说继续”。

**多模态与资料库**

- 图片提问：🖼 按钮选图，最多 4 张，自动压到最长边 1280（PNG 保透明），随最后一条提问发出；三通道都会转成各自格式（Anthropic `image` block / Gemini `inlineData` / OpenAI `image_url`）。
- 本机资料库检索：📚 开关打开后，每次提问先查本机「文件管理系统」的全文索引，把命中片段附在提问后面，回答会注明文件名。需要在 `config.json` 里配 `rag`，见下。

**工程**

- 请求统计条（输入框下方）：耗时、首字、输入→输出 token、费用、缓存命中、工具名、本页累计。
- 上下文预算：超长对话按字符裁掉最旧的部分，`CONTEXT_CHARS` 默认 60000，图片按 2000 字符折算。
- 工具调用（function calling）透传：三通道都会把工具定义转成上游格式，并把流式增量聚合成 `tool_calls` 事件；前端目前展示工具名，不自动执行。
- Anthropic 系统提示词带 `cache_control: ephemeral`，命中的缓存 token 会出现在统计条里。
- 上游 429 / 5xx 自动退避重试一次；单次请求超时默认 180 秒；SSE 有心跳，长任务不会莫名断流。
- 每次对话往 `logs/workbench.log` 追加一行元信息（服务商、模型、耗时、token、状态），不记密钥、不记正文。

## 配置

两种方式，任选其一或混用：

1. 界面「服务商与密钥」里填 Key，存在本机浏览器 localStorage（默认）。
2. 复制 `config.example.json` 为 `config.json`，写进服务端；界面上会显示「服务端已配置」。`config.json` 在 `.gitignore` 里，不会被提交。

```json
{
  "providers": {
    "deepseek": { "apiKey": "sk-...", "baseUrl": "https://api.deepseek.com/v1" },
    "openai":   { "apiKey": "sk-...", "baseUrl": "https://api.openai.com/v1" }
  },
  "rag": {
    "baseUrl": "http://127.0.0.1:8765",
    "token": "文件管理系统的访问令牌",
    "limit": 5
  }
}
```

`rag` 是可选的：`baseUrl` 指向本机文件管理系统，`token` 是它登录后返回的令牌（勾了“记住我”的话，可以在它的 `data/remember.json` 里找到）。`limit` 是引用片段条数，默认 5、最多 20。没配时点 📚 会直接提示去哪配，不会挡住正常提问。

### Base URL 规则

- `127.0.0.1` / `localhost` **默认放行**：one-api、new-api、llama.cpp 这类本地中转直接填本机地址就能用。
- 局域网地址（`10.x`、`192.168.x`、`172.16–31.x`）默认拦截，避免把本地服务当成探测内网的跳板；确实要连内网 GPU 时把服务商选成 **Ollama** 或 **自定义**。
- 只接受 `http` / `https`，且不允许在 URL 里夹带账号密码。

## 服务端接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/healthz` | 健康检查：版本、Node 版本、运行时长、是否开启令牌校验 |
| GET | `/api/providers` | 服务商目录、默认模型、服务端是否已配 Key |
| POST | `/api/chat` | 对话主入口，返回 SSE 流 |
| POST | `/api/list-models` | 拉取某服务商的模型列表 |
| POST | `/api/test` | 连通性测试，返回耗时与模型数量 |
| GET | `/api/rag/status` | 资料库地址与令牌是否就绪 |
| POST | `/api/rag` | `{query}` → 命中文件与片段（转调 `GET /api/search/fulltext`） |

`/api/*` 需要本地令牌（`x-workbench-token`），并校验 Origin 只接受本机页面。

`/api/chat` 的 SSE 事件：

- `delta`：正文增量
- `reasoning`：思考增量
- `tool_calls`：聚合后的工具调用（在 `done` 之前发一次）
- `done`：`latencyMs`、`ttftMs`、`usage {input,output,total}`、`cost {usd,inputPer1M,outputPer1M}`、`cache {read,write}`、`truncated`
- `error`：`message`，人类可读的错误说明

环境变量：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 监听地址 |
| `UPSTREAM_TIMEOUT_MS` | `180000` | 单次上游请求超时 |
| `CONTEXT_CHARS` | `60000` | 上下文预算（字符） |
| `MAX_BODY_BYTES` | `10485760` | 请求体上限（10MB，够带图） |
| `WORKBENCH_AUTH` | 开 | 设 `off` 关闭本地令牌校验（CI / 脚本用） |
| `WORKBENCH_TOKEN` | 随机 | 固定令牌，便于脚本调用 |
| `WORKBENCH_LOG_DIR` | `logs` | 对话元信息日志目录 |

## 目录结构

```
0012101-workbench/
├── server.js              本地服务：静态资源、三协议流式代理、资料库代理、令牌与心跳
├── src/
│   ├── security.js        Base URL 校验、来源校验、定长 token 比较
│   ├── sse.js             SSE 解析与心跳
│   ├── prices.js          单价表与费用估算
│   └── logger.js          对话元信息日志
├── public/
│   ├── index.html         含 __API_TOKEN__ 占位，由服务端启动时替换
│   ├── style.css
│   ├── app.js             主界面：渲染、Markdown、流式、对比、协作、设置
│   ├── storage-guard.js   localStorage 配额兜底
│   ├── api-auth.js        给所有 /api 请求自动带上本地令牌
│   ├── notice.js          截断提示
│   └── p2-ui.js           增强模块：导入导出、改名、统计条、图片、RAG、编辑重发
├── test/                  node:test 单元测试（security / sse / prices）
├── config.example.json
├── 启动工作台.bat
├── .github/workflows/ci.yml
└── package.json
```

`p2-ui.js` 不依赖 `app.js` 的内部函数，只用它写进 localStorage 的数据和页面上的 DOM 结构，所以 `app.js` 升级或回滚都不会连带坏掉。

## 常见问题

- **端口被占用**：`$env:PORT=8788; node server.js`，或 `PORT=8788 node server.js`。
- **接口返回 401**：页面没拿到令牌，刷新即可；脚本调用请带 `x-workbench-token`，或用 `WORKBENCH_AUTH=off` 启动。
- **网络连接失败**：检查 Base URL 是否可达；国内直连 OpenAI / Anthropic 一般需要代理或中转，把 Base URL 换成中转地址、服务商选「自定义」即可。
- **连不上内网模型服务**：服务商选 Ollama / 自定义，或填 `127.0.0.1` 的本机地址。
- **回答突然变短或丢前文**：对话超过 `CONTEXT_CHARS` 后会丢弃最早的消息，需要更长上下文就调大这个值。
- **图片发不出去**：单张压完仍很大时会被上游拒绝，换小图或调低分辨率再试。
- **资料库检索总是失败**：确认文件管理系统在跑（默认 8765）、令牌没过期、全文索引已建好。

## 安全边界

- 只监听 `127.0.0.1`，不对外网开放。
- `/api/*` 双重校验：Origin 只认本机页面，外加每次启动随机生成的本地令牌（定长比较）。
- Base URL 默认拒绝局域网地址，本机回环放行（本地中转与 Ollama 需要）；只允许 http/https，拒绝内嵌账号密码。
- Gemini 的 Key 放请求头（`x-goog-api-key`），不拼进 URL，避免进代理日志和浏览历史。
- 静态资源做了路径穿越防护；请求体有大小上限。
- Key 存在浏览器 localStorage 或本机 `config.json`，都不入库、不上传；日志只记元信息。

## 开发

```powershell
npm run check     # server.js + src/* + public/* 语法检查
npm test          # node:test 单元测试
node server.js    # 本地起服务
```

改服务商：编辑 `server.js` 的 `PROVIDERS`，加一条 `{ id, name, kind, baseUrl, models }` 即可，前端下拉框会自动出现。

## 版本

当前 `1.1.0`。变更集中在：流式健壮性、本地令牌与来源校验、上下文预算、function calling、Anthropic 缓存、Gemini 思考开关、成本估算与日志、多模态图片、RAG、导入导出、编辑重发与界面增强。

## 许可

MIT
