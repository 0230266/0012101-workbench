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

> 需要 Node.js 18+（推荐 20/22）。默认只监听 `127.0.0.1`，不对外网开放。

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
- **对话管理**：本地保存全部对话，支持搜索、删除、单条重新生成。
- **参数面板**：temperature、最大输出 tokens、系统提示词，按需调节。
- **导出**：当前对话一键导出 Markdown。
- **思考过程**：DeepSeek R1、Gemini thinking 等模型的 reasoning 内容单独折叠展示，不混入正文。

## 目录结构

```
ai-workbench/
├── server.js              本地服务：静态资源 + 三家协议的流式代理
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js             前端：渲染、Markdown、流式、对比、设置
├── config.example.json    服务端密钥配置示例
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

重启服务即可，前端下拉框自动出现。

## 说明

- 所有请求都由本机 `server.js` 转发，浏览器不直接跨域访问各家 API，避免 CORS 问题。
- 对话记录存在浏览器 localStorage，清理浏览器数据会清空历史；重要对话请先导出。
- 端口被占用时，用 `PORT=8788 node server.js` 换一个端口。
