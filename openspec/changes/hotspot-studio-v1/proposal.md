# Proposal: Hotspot Studio v1.0（市场热点分析工作台插件 + 专属「热点分析」Bot）

## 1. 背景与目标

用户需要一套**完全独立自闭环**的市场热点分析系统，解决以下 4 个核心痛点：
1. **方向多变且需可追溯**：市场热点关注领域覆盖科技/AI、宏观财经、消费口碑、自媒体选题等多个方向，需要**前端可视化创建与编辑方向配置**，并支持**多版本管理（`v1/v2/...` 差异对比、回滚、报告锁定版本）**。
2. **多任务多时间点并发运作**：需要同时管理多个独立的「热点汇报任务」（如每日 08:30 科技早报、每周五 17:00 资本市场周报、临时 72h 专题跟踪），在不同时间点独立分析、汇总、输出、归档，互不串台、互不覆盖。
3. **上游分析 Skill 可持续扩展而非硬改写**：需要复用已调研的优质开源 Skill（`last30days-skill-cn`、`deepxiv`、内置免登录 RSS/热榜，后续热插拔 `Horizon`、`Agent-Reach` 等），由插件通过**独立 Skill 管理模块**统一登记、调度与**信号汇合去重**，而不是把第三方项目拆开魔改揉进主代码。
4. **安全可控的多群推送闭环**：需要面向飞书等渠道提供完整的 **Webhook 推送管理**（互动卡片排版、飞书加签 Secret 与必含关键词校验、自动直推 vs 大群审核后推门禁、静音门槛与静默时段、幂等防重、失败重试与一键补发）。

## 2. 核心设计选择（独立闭环 & 零额外 API Key）

- **完全独立解耦**：独立代码仓 `~/orca/projects/hotspot-studio`、独立数据盘 `~/.hotspot-studio/data/`、独立密钥目录 `~/.hotspot-studio/secrets/`（`0600`）、独立专属 Bot **`热点分析`**（`~/.orca/bots/bot-8`）。**不依赖、不跨调用 `外源管理` 或 `研读助手`**。
- **确定性内核 + 宿主 Bot 零 Key 两段式推理（`Prepare + Commit`）**：采集、标准化信封、指纹去重、跨源同频打分、上期变化对比（`🆕新冒头 / 🔥升温 / 📉退潮`）、Webhook 签名与防重推由确定性 TypeScript/SQLite 内核完成；深度汇合整理与报告撰写由 **`热点分析`** Bot 自身模型通过 `prepare_run_context` → `commit_report` 零额外 API Key 完成，强校验 `valid_signal_ids` 防编造。
- **分批上架策略**：Phase 1 先将「Skill 管理模块 + 统一信封协议」做透并自带首批最稳 3 源（内置免登录 RSS/热榜、`deepxiv`、`last30days-skill-cn`）+ 吸收 `hot-spot` 精华作为内置「选题/口播」报告模板；Phase 2 通过已建好的 Skill 管理模块热插拔接入 `Horizon`、`Agent-Reach` 作为真实扩展验收。

## 3. 契约对齐映射

### 🛡️ 硬边界（严格遵守）
- `[CTR-001@2.4.2#H1]` 本次 `propose` 阶段仅产出 OpenSpec 契约与 `bot/SOUL.md` 草案，**不编写业务源码**，待主人确认后进入实施。
- `[CTR-001@2.4.2#H2]` `specs/*.md` 仅约束外部可观测行为（`SHALL/MUST` + `WHEN/THEN`），内部架构决策放 `design.md`。
- `[CTR-001@2.4.2#H3]` `tasks.md` 每条任务附明确验证命令/测试断言，测试随功能同组落地。
- `[CTR-002@1.0.0#R8]` 方向版本、Run 批次、历史报告与原始信号快照保持**不可变历史**，重跑产出新 Run 编号绝不覆写旧报告；人工批注区 `USER_NOTES` 受只读保护。
- `[Safety/Secrets]` Webhook URL、飞书加签 Secret、上游 Skill Token 仅存于 `0600` 隔离区，严禁写入 Git、SQLite 导出、日志或明文回显。

### 🧭 Comply-or-Explain 裁剪说明
- **不引入 DuckDB，直接采用 Node 22 内置 `node:sqlite`（WAL）**：市场热点单日数据量在数百至数千条信号级，无需 OLAP 引擎，内置 `node:sqlite` 零编译依赖、支持多智能体并发读、运维最轻。
- **不引入 `MediaCrawler` 与 Playwright 重浏览器爬虫**：`MediaCrawler` 已于 2026-12 合规删库，且重浏览器硬爬存在高风控/封号风险；本系统通过可插拔 Skill 协议与免登录底座规避爬虫维护黑洞。

## 4. 显式 Non-Goals（首期坚决不做）
- ❌ 不内置通用反爬破解或 Playwright 模拟刷屏爬虫；
- ❌ 不在插件进程内直连第三方付费 LLM API（不引入额外 API Key 账单）；
- ❌ 不自动跨 Bot 修改 `外源管理` 或直接写入 Obsidian Vault（仅提供一键复制/导出 Markdown）；
- ❌ 不做多租户云端账号体系或对外公网 SaaS 托管（坚持 Local-First 个人工作台）。
