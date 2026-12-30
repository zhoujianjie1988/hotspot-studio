# 🔥 Hotspot Studio（市场热点分析与信号治理工作台）

**Local-First、零额外 LLM API Key 的市场热点雷达与多源信号治理工作台。**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![零 LLM API Key](https://img.shields.io/badge/LLM_API_Key-零依赖_Prepare%2BCommit-orange.svg)](#零-api-key-两段式编译prepare--commit)

Hotspot Studio 采用 **One Core, Multi-Surface（一核多面）** 架构：以单个确定性 TypeScript + Node 22 内置 `node:sqlite`（WAL 并发模式）内核，同时支撑 **五大交互入口**：

- **CLI（`hotspot-studio`）** — 支持全量 `--json` 自愈报错结构、幂等 `init` 快速初始化与脚本化运维。
- **MCP Server（`hotspot-studio-mcp`）** — 分级权限（`--mode=readonly|agent|app`）标准 stdio MCP 服务，原生接入 Claude Code、Cursor、Codex、Antigravity 等任意 MCP 客户端。
- **Agent Skill（`skills/hotspot-studio-workflow/SKILL.md`）** — 规范化智能体工作流说明，指导模型零 Key 执行 `Prepare + Commit` 两段式报告编译。
- **独立本地 Web UI（`hotspot-studio ui`）** — 零新增运行时依赖的本地 HTTP + SSE 服务，在任意浏览器打开四 Tab React 19 工作台（默认 `http://127.0.0.1:4321`）。
- **Orca 桌面插件（`orca-plugin.json`）** — 符合 Orca Manifest v2 `trusted-worker` 规范，提供常驻四 Tab 面板、专属中间宽屏 Markdown 报告审阅器（`.hsreport.md`）、状态栏统计、专属 Bot 派发与原生定时调度同步。

### v1.1.0 升级亮点
- **专属中间宽屏 Markdown 报告审阅器**：新增 `.hsreport.md` 隔离审阅器，离线集成 `marked` + `DOMPurify` 完整 GFM 渲染、修复深色高对比链接配色、顶部独立可折叠「信源覆盖」状态条、底部核验信号证据与直存 SQLite 的人工批注 `USER_NOTES`；通过 `.git/info/exclude` 轻桥接原位打开，**不切项目、不切会话、不污染 Git**。
- **汇报中心双视图与批量选渠道推送**：支持 **精简（默认）/ 详细** 视图切换，卡片多选批量推送/审核/导出；统一渠道选择确认弹窗实时读取运维配置，支持重发（`force_resend`）与手动忽略静默/门槛。
- **人类可读写作规范与硬门禁**：`prepare_run_context` 下发 `editorial_rules`（大白话、一卡一事、来源收底），`commit_report` 强制拦截正文中的 `sig_xxx`、内部代号与速览运维刷屏。
- **方向 / 模板 / 任务单一职责重构**：方向管「主题/信源/分析口径」（多版本 Diff/回滚），模板管「语言风格/篇幅密度/必含结构块/Markdown 骨架」（内置预览 + 自定义模板 CRUD），任务支持**多选方向 + 单选模板（即时预览）+ Cron 快捷预设 + 启停/删除**。

---

## 核心架构与特性

```text
上游热插拔 Skill（输入端）                   确定性治理内核（SQLite WAL）                  多面输出（Multi-Surface）
┌────────────────────────────┐             ┌─────────────────────────────────┐           ┌──────────────────────────┐
│ • 内置免登录 RSS / 热榜    │   标准信封   │ • 分析方向多版本引擎            │           │ • 独立本地 Web UI        │
│ • DeepXiv CLI（可选）      │ ──────────► │   (v1 → v2 差异对比与安全回滚)  │ ────────► │ • 标准 CLI (--json)      │
│ • last30days-cn（可选）    │             │ • 指纹去重与跨源同频共振打分    │           │ • 分级 MCP Server        │
│ • Horizon / Agent-Reach    │             │ • 上期变化标定 (新冒头/升温/退潮)│           │ • 飞书 / 通用 Webhook 卡 │
└────────────────────────────┘             │ • 零 Key 两段式 Prepare+Commit  │           │ • 本地 Markdown 归档     │
                                           │ • 0600 密钥隔离与推送审计流水   │           │ • Orca 桌面插件          │
                                           └─────────────────────────────────┘           └──────────────────────────┘
```

### 零 API Key 两段式编译（`Prepare + Commit`）
Hotspot Studio 后端进程**不直连付费 LLM API，无需配置额外 API Key**：
1. **确定性采集与汇合**：采集内置 RSS/CLI 上游源（或通过 `ingest_skill_output` 注入 Agent 采集结果），完成 URL/标题指纹去重、跨源同频度打分与相对上期报告的趋势变化标定（`🆕新冒头 / 🔥升温 / 📉退潮`）。
2. **`prepare_run_context(run_id)`**：冻结方向版本快照，生成结构化热点簇切片、源健康披露摘要、`prep_token` 及严格的合法信号白名单 `valid_signal_ids`。
3. **`commit_report(...)`**：由你手头正在使用的 AI 客户端（Claude Code / Cursor / Codex / Antigravity / Orca Bot）充当推理大脑撰写报告并提交落盘。内核**强门禁校验**每条引用信号 ID 是否位于白名单内、扫描防密钥泄露，并只读保护人工批注区 `USER_NOTES`。

---

## 3 分钟快速上手

环境要求：**Node.js >= 22.0.0**（使用内置 `node:sqlite`，零原生 C++ 编译依赖）。

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/zhoujianjie1988/hotspot-studio.git
cd hotspot-studio
npm install

# 2. 构建后端内核与单文件 React 19 工作台 UI
npm run build:all

# 3. 幂等初始化零 Key 示例工作区（无需 LLM API Key、无需飞书 Webhook）
node bin/hotspot-studio-cli.mjs init
# （如已执行 npm link，可直接运行：hotspot-studio init）

# 4. 启动独立本地 Web UI（默认严格监听 127.0.0.1:4321）
node bin/hotspot-studio-cli.mjs ui --open
# （别名：hotspot-studio serve --port 4321 --open）
```

`hotspot-studio init` 会自动完成（严格幂等，**若目录已有用户数据绝不覆盖**）：
- 确认启用零依赖 `builtin-rss-hotlist` 内置采集源；
- 创建 `local_markdown` 本地 Markdown 归档通道（免 Webhook）；
- 创建免登录公开 RSS 示例分析方向（`ai-tech-demo`：Hacker News、GitHub Blog、Lobsters）；
- 创建即开即用的每日示例汇报任务，可直接在 Web UI 或命令行点击/执行触发采集。

### 可选：全局安装 CLI 命令
```bash
npm link
hotspot-studio init
hotspot-studio ui --open
```

---

## 独立本地 Web UI（`hotspot-studio ui`）

```bash
hotspot-studio ui \
  --port 4321 \
  --host 127.0.0.1 \
  --data-home ~/.hotspot-studio/data \
  --open
```

- **服务路由**：
  - `GET /` — 返回单文件四 Tab React 19 工作台（`Cache-Control: no-store`）。
  - `GET /api/health` — 健康检查 JSON（仅返回服务状态与非敏感统计，绝不暴露密钥或敏感本地路径）。
  - `POST /api/rpc` — 复用底层工具分发（总览、方向多版本、任务触发、Skill 体检、通道管理、报告批注、推送审批补发、`switchDataHome` 等），并强制执行密钥脱敏与防泄检查。
  - `GET /api/events` — 轻量 SSE 变更推送流，无轮询风暴实时更新视图，页面卸载时严格 `EventSource.close()`。
- **双运行态自动探测**：同一套 UI 前端自动识别 **Orca 插件模式**（`window.orca`）与 **独立浏览器模式**（`/api/rpc` + `/api/events`），自动持久化当前 Tab 与非敏感表单草稿（强剥离 Webhook URL / Secret 字段），并对 Orca 专有 Bot 与定时按钮做友好提示降级。

---

## MCP 配置示例（直接复制粘贴）

Hotspot Studio 提供分级 stdio MCP Server（`bin/hotspot-studio-mcp.mjs`）：
- `--mode=readonly`：仅只读查阅总览、方向、批次信号、报告、推送日志与离线卡片；
- `--mode=agent`（推荐日常 AI 助手使用）：支持方向/任务/Skill 管理、采集触发、两段式 `Prepare + Commit` 编译与审核后推送；
- `--mode=app`：完整管理权限（含 Webhook 通道配置与方向版本回滚）。

将下方 `/path/to/hotspot-studio` 替换为本机仓库路径（或 `npm link` 后直接使用 `hotspot-studio-mcp`）：

### Claude Code
```bash
claude mcp add hotspot_studio -- node /path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs --mode=agent
```
或在项目根目录 `.mcp.json` 中配置：
```json
{
  "mcpServers": {
    "hotspot_studio": {
      "command": "node",
      "args": ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
    }
  }
}
```

### Cursor（`.cursor/mcp.json`）
```json
{
  "mcpServers": {
    "hotspot_studio": {
      "command": "node",
      "args": ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
    }
  }
}
```

### OpenAI Codex（`~/.codex/config.toml`）
```toml
[mcp_servers.hotspot_studio]
command = "node"
args = ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
```

### Antigravity（`mcp_config.json`）
```json
{
  "mcpServers": {
    "hotspot_studio": {
      "command": "node",
      "args": ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
    }
  }
}
```

### Orca 桌面插件
仓库内置完整 `orca-plugin.json`、`plugin.json` 与 `.mcp.json`，可直接校验并装载：
```bash
orca plugin validate /path/to/hotspot-studio
orca plugin dev load /path/to/hotspot-studio
```

---

## 可选上游热插拔 Skill 推荐表

Hotspot Studio 坚持**零改源码热插拔原则**：不捆绑任何第三方开源项目源码。只需在 Web UI「Tab 4 · 进出口与运维」或通过 `hotspot-studio skill register` 登记，即可通过统一信号信封接入汇合去重引擎。

| Skill / 工具 | 适配类型 | 擅长领域与信号覆盖 | 鉴权要求 | 上游来源 |
| :--- | :--- | :--- | :--- | :--- |
| `builtin-rss-hotlist` | `builtin_rss`（内置） | 免登录 RSS/Atom 订阅与公开热榜（HN、GitHub Blog、36氪、Lobsters、自定义源） | 无需登录 | Hotspot Studio 内置 |
| `last30days-skill-cn` | `agent_skill` / `cli` | 中文多平台近 30 天讨论与每日全网热榜 | 免登录 / 按需 | [Jesseovo/last30days-skill-cn](https://github.com/Jesseovo/last30days-skill-cn) |
| `horizon` | `cli` / `agent_skill` | 海外科技与 AI 雷达（HN / GitHub / Reddit / 精选源） | 按需配置 | 社区 Horizon Skill |
| `deepxiv` | `cli` | arXiv / bioRxiv / medRxiv 学术前沿与垂直科研库 | 可选 API Key | `deepxiv-sdk` CLI |
| `agent-reach` | `agent_skill` / `cli` | 按需多平台网页与社区内容只读采集 | 按目标站点 | 社区 Agent-Reach Skill |

---

## 定时调度方案

### 1. Orca Automations（插件模式一键同步）
在 Orca 插件中打开「Tab 3 · 汇报任务」，点击任意 Cron 任务的 **同步到 Orca 定时** 即可自动同步 RFC5545 定时规则。

### 2. 系统 `cron`（Linux / macOS）
```cron
# 每天 08:30 自动触发早报采集汇合
30 8 * * * /usr/local/bin/node /path/to/hotspot-studio/bin/hotspot-studio-cli.mjs task trigger <task_id> --json >> ~/.hotspot-studio/cron.log 2>&1
```

### 3. macOS `launchd`（`~/Library/LaunchAgents/com.hotspot-studio.morning.plist`）
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.hotspot-studio.morning</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/hotspot-studio/bin/hotspot-studio-cli.mjs</string>
    <string>task</string><string>trigger</string><string>YOUR_TASK_ID</string><string>--json</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>8</integer><key>Minute</key><integer>30</integer></dict>
</dict>
</plist>
```

### 4. GitHub Actions（云端定时采集与归档）
```yaml
name: Hotspot Daily Collect
on:
  schedule:
    - cron: "30 0 * * *" # 北京时间 08:30
  workflow_dispatch:
jobs:
  collect:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: npm ci && npm run build
      - run: |
          DATA_DIR="${RUNNER_TEMP}/hotspot-data"
          node bin/hotspot-studio-cli.mjs init --data-home "$DATA_DIR" --json
          TASK_ID=$(node bin/hotspot-studio-cli.mjs task list --data-home "$DATA_DIR" --json | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.data[0].id)")
          node bin/hotspot-studio-cli.mjs task trigger "$TASK_ID" --data-home "$DATA_DIR" --json
```

---

## 安全边界与治理护栏

- **默认严格绑定 `127.0.0.1`**：独立本地 Web UI 绝不默认暴露 `0.0.0.0`；全部路由强制校验 `Host`、`Origin` 与 `Sec-Fetch-Site`，抵御跨站 CSRF 与 DNS-rebinding 攻击。
- **`0600` 密钥隔离区**：Webhook URL、飞书加签 Secret 与可选 API Key 仅存放在 `~/.hotspot-studio/secrets/secrets.json`（目录 `0700`、文件 `0600`），绝不写入 SQLite、Git 仓库、浏览器本地存储或导出的 Markdown；接口列表与 RPC 响应全程脱敏防泄露。
- **`valid_signal_ids` 防幻觉硬门禁**：`commit_report` 强校验每条引用信号 ID 必须出自当次 `prepare_run_context` 白名单，拦截编造来源。
- **不可变历史与 `USER_NOTES` 只读保护**：方向修改自动升版（`v1 → v2`，可 Diff 可回滚）；重跑生成全新 `run_id` 绝不覆写历史报告；人工批注区 `USER_NOTES` 对 AI 严格只读保护。
- **代码仓防误写守卫**：启动时拦截未展开环境变量占位符、符号链接穿越以及任何位于 `.git` 代码仓内部的数据目录。
- **推送门禁与防刷屏**：支持 `review_required`（人工放行后才推送）与 `auto` 两种模式，支持静默时段、静音分数/条数门槛、飞书 24 KB 卡片体积保护、幂等防重锁与失败单条一键补发。

---

## 本地开发与验证

```bash
npm run typecheck      # 后端 TypeScript 类型检查
npm run typecheck:ui   # React 19 前端类型检查
npm run build:all      # 构建后端与单文件 UI 产物
npm test               # 运行全量自动化测试（隔离临时目录）
```

## 开源协议

基于 [MIT License](./LICENSE) 开源 © 2026 zhoujianjie1988
