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

## 功能

**对话**

- 三类协议适配器（OpenAI 兼容 / Anthropic / Gemini），流式输出，首字延迟、耗时、token、估算费用实时可见。
- 多模型对比：同题并发最多 3 个模型，分栏展示。
- 多模型协作：汇总（MoA）、接力、评审三种策略，过程可展开、可中途停止。
- 思考过程单独折叠（DeepSeek reasoning、Claude thinking、Gemini thought），不混入正文。
- 对话本地保存、搜索、删除、单条重新生成；**双击侧栏标题可改名**。
- **编辑后重发**：点用户气泡右侧的 ✎ 修改提问，这条之后的回答会作废并自动重发。
- **全量导入导出**：侧栏「导出全部」生成 `工作台对话备份-时间.json`，「导入备份」按 id 合并、同 id 保留较新的那份，上限 200 条。

**多模态与资料库**

- 图片提问：🖼 按钮选图，最多 4 张，自动压到最长边 1280（PNG 保透明），随最后一条提问发出；三通道都会转成各自格式（Anthropic `image` block / Gemini `inlineData` / OpenAI `image_url`）。
- 本机资料库检索：📚 开关打开后，每次提问先查本机「文件管理系统」的全文索引，把命中片段附在提问后面，回答会注明文件名。需要在 `config.json` 里配 `rag`，见下。

**工程**

- 请求统计条（输入框下方）：耗时、首字、输入→输出 token、费用、缓存命中、工具名、本页累计。
- 上下文预算：超长对话按字符裁掉最旧的部分，`CONTEXT_CHARS` 默认 60000，图片按 2000 字符折算。
- 工具调用（function calling）透传：三通道都会把工具定义转成上游格式，并把流式增量聚合成 `tool_calls` 事件；前端目前展示工具名，不自动执行。
- Anthropic 系统提示词带 `cache_control: ephemeral`，命中的缓存 token 会出现在统计条里。
- 上游 429 / 5xx 自动退避重试一次；单次请求超时默认 180 秒。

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

## 服务端接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/providers` | 服务商目录、默认模型、服务端是否已配 Key |
| POST | `/api/chat` | 对话主入口，返回 SSE 流 |
| POST | `/api/list-models` | 拉取某服务商的模型列表 |
| POST | `/api/test` | 连通性测试，返回耗时与模型数量 |
| GET | `/api/rag/status` | 资料库地址与令牌是否就绪 |
| POST | `/api/rag` | `{query}` → 命中文件与片段（转调 `GET /api/search/fulltext`） |

`/api/chat` 的 SSE 事件：

- `delta`：正文增量
- `reasoning`：思考增量
- `tool_calls`：聚合后的工具调用（在 `done` 之前发一次）
- `done`：`latencyMs`、`ttftMs`、`usage {input,output,total}`、`cost {usd,inputPer1M,outputPer1M}`、`cache {read,write}`
- `error`：`message`，人类可读的错误说明

环境变量：`PORT`（默认 8787）、`HOST`（默认 127.0.0.1）、`UPSTREAM_TIMEOUT_MS`（默认 180000）、`CONTEXT_CHARS`（默认 60000）。

## 目录结构

```
0012101-workbench/
├── server.js              本地服务：静态资源 + 三协议流式代理 + 资料库代理
├── public/
│   ├── index.html
│   ├── style.css
│   ├── app.js             主界面：渲染、Markdown、流式、对比、协作、设置
│   ├── storage-guard.js   localStorage 配额兜底，防止写满后整页崩溃
│   └── p2-ui.js           增强模块：导入导出、改名、统计条、图片、RAG、编辑重发
├── config.example.json
├── 启动工作台.bat
├── .github/workflows/ci.yml
└── package.json
```

`p2-ui.js` 不依赖 `app.js` 的内部函数，只用它写进 localStorage 的数据和页面上的 DOM 结构，所以 `app.js` 升级或回滚都不会连带坏掉。

## 常见问题

- **端口被占用**：`$env:PORT=8788; node server.js`，或 `PORT=8788 node server.js`。
- **网络连接失败**：检查 Base URL 是否可达；国内直连 OpenAI / Anthropic 一般需要代理或中转，把 Base URL 换成中转地址、服务商选「自定义」即可。
- **回答突然变短或丢前文**：对话超过 `CONTEXT_CHARS` 后会丢弃最早的消息，需要更长上下文就调大这个值。
- **图片发不出去**：单张压完仍很大时会被上游拒绝，换小图或调低分辨率再试。
- **资料库检索总是失败**：确认文件管理系统在跑（默认 8765）、令牌没过期、全文索引已建好。

## 安全边界

- 只监听 `127.0.0.1`，不对外网开放。
- `/api/*` 校验 Origin，只接受本机工作台页面，挡住其它网页借用本地服务转发。
- Gemini 的 Key 放请求头（`x-goog-api-key`），不拼进 URL，避免进代理日志和浏览历史。
- 静态资源做了路径穿越防护；Base URL 只允许 http/https 且不允许内嵌账号密码。
- Key 存在浏览器 localStorage 或本机 `config.json`，都不入库、不上传。

## 开发

```powershell
npm run check     # 三个前端脚本 + server.js 语法检查
node server.js    # 本地起服务
```

改服务商：编辑 `server.js` 的 `PROVIDERS`，加一条 `{ id, name, kind, baseUrl, models }` 即可，前端下拉框会自动出现。

## 版本

当前 `1.1.0`。变更集中在：流式健壮性、安全校验、上下文预算、function calling、Anthropic 缓存、Gemini 思考开关、成本估算、多模态图片、RAG、导入导出与界面增强。

## 许可

MIT
