# Design: Hotspot Studio v1.0 架构设计

## 1. 总体分层：单一零宿主依赖内核 × 三种外壳

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                       三种外壳（Thin Shells）                            │
│  ① Orca 常驻四 Tab 工作台 (orca-plugin.json v2 + React 19 单文件 HTML)    │
│  ② 分级 MCP Server (bin/hotspot-studio-mcp.mjs --mode=readonly|agent|app)│
│  ③ 独立 CLI (bin/hotspot-studio-cli.mjs，供 Orca Cron / 终端 / 脚本调用)  │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ 共享内核（无宿主耦合）
┌───────────────────────────────────▼─────────────────────────────────────┐
│                 确定性 TypeScript 内核（Node >= 22）                     │
│  1. Direction & Versioning Engine（方向多版本 v1/v2/Diff/Rollback）       │
│  2. Skill Registry & Envelope Normalizer（上游 Skill 管理 + 统一信封）    │
│  3. Convergence Engine（指纹去重 + 跨源同频打分 + 上期对比 Delta）        │
│  4. Task Scheduler & Run Snapshotter（多任务多时间点 + 不可变 Run）       │
│  5. Zero-Key Prepare/Commit Compiler（有效证据白名单 + USER_NOTES 保护）  │
│  6. Delivery & Webhook Engine（飞书卡片/加签/关键词/审核门禁/幂等/重试）  │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼─────────────────────────────────────┐
│          物理隔离持久化层（独立于代码仓，严禁落入 .git 工作树）           │
│  ~/.hotspot-studio/data/hotspot.sqlite   (Node 22 node:sqlite, WAL)     │
│  ~/.hotspot-studio/data/raw_snapshots/   (不可变上游原始输出归档)        │
│  ~/.hotspot-studio/data/exports/         (单向投影 Markdown/JSON 导出)   │
│  ~/.hotspot-studio/secrets/secrets.json  (0600 独立密钥库，脱敏展示)     │
└─────────────────────────────────────────────────────────────────────────┘
```

## 2. 核心 4 层实体与 SQLite WAL 表设计（8 张核心表）

| 表名 | 职责 | 关键字段与不变量 |
| :--- | :--- | :--- |
| `directions` | 分析方向主表 | `id` (PK), `slug` (UNIQUE), `name`, `current_version`, `status` (`active\|archived`), `created_at`, `updated_at` |
| `direction_versions` | **不可变**方向版本快照 | `id` (PK), `direction_id` (FK), `version` (INT 单调递增), `config_json`（领域、关键词/排除词、绑定 `skill_ids`、0–10 打分维度、单一话题上限配额、默认输出模板）, `change_note`, `sha256`, `created_at` |
| `skills` | 上游 Skill 注册表 | `id` (PK), `slug` (UNIQUE), `name`, `adapter_type` (`builtin_rss\|cli\|mcp\|agent_skill\|manual_import`), `domains_json`, `auth_mode` (`none\|api_key\|account_login`), `command_spec_json`, `timeout_sec`, `enabled`, `health_status` (`healthy\|degraded\|auth_required\|error\|unknown`), `last_health_at`, `last_error` |
| `channels` | 推送通道 / Webhook 注册表 | `id` (PK), `name`, `channel_type` (`feishu_webhook\|generic_webhook\|local_markdown`), `secret_ref`（仅存密钥引用键，**绝不存明文 URL/Secret**）, `masked_endpoint`（如 `...8f3a`）, `required_keyword`, `quiet_hours_json`, `enabled`, `created_at`, `updated_at` |
| `tasks` | 多入口汇报任务表 | `id` (PK), `name`, `direction_ids_json`（支持多方向 + 绑定 `latest` 或指定 `version`）, `schedule_type` (`cron\|manual`), `cron_expr`, `template_id` (`brief_3min\|deep_weekly\|hotspot_script\|comparison_matrix`), `channel_ids_json`, `push_mode` (`auto\|review_required`), `min_score_threshold`, `min_item_count`, `allow_quiet_override_score`, `enabled`, `orca_automation_id` |
| `runs` | **不可变**任务运行批次 | `id` (PK，如 `run_20261228_0830_a1b2`), `task_id` (FK), `trigger_type` (`schedule\|manual\|rerun`), `resolved_directions_json`（锁定本次执行的精确 `direction_id@version`）, `skill_results_json`（每源成功/超时/条数状态）, `status` (`collecting\|prepared\|committed\|failed`), `prep_token`, `created_at`, `finished_at` |
| `signals` | 归一化信号信封 + 聚类归属 | `id` (PK, `sig_...`), `run_id` (FK), `skill_id`, `title`, `summary`, `url`, `source_ref`, `published_at`, `sample_type` (`hotlist\|rss\|api\|logged_in\|public_search\|manual`), `fingerprint`, `cluster_id`, `resonance_count`, `delta_tag` (`new\|rising\|steady\|cooling`), `raw_snapshot_ref` |
| `reports` & `deliveries` | 报告成品 + 推送审计流水 | `reports`: `id`, `run_id`, `template_id`, `summary_3lines_json`, `content_md`, `feishu_card_json`, `cited_signal_ids_json`, `user_notes`（只读保护区）, `review_status` (`not_required\|pending_review\|approved\|rejected`); `deliveries`: `id`, `report_id`, `channel_id`, `idempotency_key` (UNIQUE on success), `attempt_count`, `status` (`pending\|sent\|skipped_quiet\|skipped_threshold\|failed`), `http_status`, `remote_code`, `error_message`, `sent_at` |

## 3. 上游 Skill 统一信号信封与两段式汇合流程

```text
[定时 Cron / 手动点击立即运行]
       │
       ▼
1. Collect（确定性调度 + 单源隔离熔断）
   - 内置采集器（RSS/Atom、公开热榜 JSON）与 CLI 适配器（如 deepxiv / last30days-skill-cn）按超时上限并发/限流执行；
   - Agent Skill 类型或手动导入类型：支持 Bot 先跑原 Skill 再调 `ingest_skill_output(run_id, skill_id, items)` 注入标准信封；
   - 单源失败记录在 `runs.skill_results_json`，绝不阻断其余源继续完成。
       │
       ▼
2. Converge（确定性去重、同频打分与上期 Delta）
   - URL 规范化 + 标题相似度指纹去重；
   - 计算跨源同频度 `resonance_count`（不同 `skill_id` 独立命中同一话题簇）；
   - 对比同一 `task_id` 上一次 `committed` Run，自动标注 `🆕 new / 🔥 rising / ➖ steady / 📉 cooling`；
   - 按 Direction 配置的 `0–10` 关键词权重与单一话题配额裁剪候选簇。
       │
       ▼
3. Prepare + Commit（零 API Key 宿主 Bot 推理闭环）
   - `prepare_run_context(run_id)` 输出：锁定方向口径、输出模板规范、精简热点簇切片、源健康摘要（如 `4/5 源成功`）与合法 `valid_signal_ids` 白名单；
   - `热点分析` Bot 推理生成 3 行速览 + 分话题结构化解读 + 飞书卡片要点；
   - `commit_report(run_id, prep_token, payload)` 强校验：所有引用 ID 均在 `valid_signal_ids` 内、不含明文密钥、不覆写既有 `user_notes`。
       │
       ▼
4. Deliver（审核门禁 + 静音过滤 + 幂等推送）
   - 若 `push_mode === "review_required"` → 停在 `pending_review`，桌面/通知提醒主人审核后一键放行；
   - 若 `push_mode === "auto"` → 校验静音门槛与静默时段 → 算飞书加签 + 关键词自检 + 体积截断护栏 → 幂等键防重发 → 失败退避重试 2 次并记审计日志。
```

## 4. 飞书 Webhook 签名与卡片安全设计

- **签名算法**：飞书自定义机器人开启加签时，计算 `stringToSign = "${timestamp}\n${secret}"`，使用 `HMAC-SHA256(key=stringToSign, data="")` 并 Base64 编码，填入 `timestamp` 与 `sign`。
- **关键词预检**：若通道配置了 `required_keyword`（如 `热点`），发包前校验卡片标题/正文是否包含该词；缺失时自动在卡片页眉前缀补齐或显式报错提示，避免无声触发飞书 `19024` 拒收。
- **体积护栏**：序列化 JSON 超过 `24 KB` 时，按优先级保留：彩色标题头 + 源健康条 + 3 行速览 + 前 K 条高分热点，并在底部追加「其余 N 条已归档在 Hotspot Studio 工作台」，确保 100% 合法送达。
- **密钥隔离**：`~/.hotspot-studio/secrets/secrets.json` 文件模式强制 `0600`，键为 `secret_ref`（UUID），值为 `{ webhookUrl, signingSecret?, apiKey? }`；任何 API/MCP/UI 响应中禁止返回明文，只返回脱敏尾号。

## 5. MCP 工具分级暴露与四 Tab 工作台对接

- **Agent 常用工具（`--mode=agent`，精简控制在 ~14 个高频工具，防上下文膨胀）**：
  - 入口与总览：`open_hotspot_studio`、`studio_get_overview`、`render_visual_card`
  - 方向与任务：`direction_list`、`direction_save`（自动升版）、`task_list`、`task_trigger`
  - 汇合与零 Key 编译：`ingest_skill_output`、`prepare_run_context`、`commit_report`
  - 报告与批注：`report_get`、`report_update_notes`
  - 集成与推送：`skill_list`、`skill_register`、`delivery_approve_and_send`、`delivery_retry`
- **工作台内部 RPC（`--mode=app`）**：额外暴露细粒度 CRUD（`app_direction_diff`、`app_direction_rollback`、`app_channel_save`、`app_channel_test_send`、`app_skill_health_check`、`app_delivery_logs`、`app_task_save`、`app_sync_orca_schedule`）。
- **四 Tab 工作台布局（对齐 `EXP-003` 与 `Trace Studio`）**：
  1. `汇报中心`（Reports）：任务/时间线列表 + 顶部 3 行速览 + 推送状态徽标/审核放行/补发 + 飞书卡片预览 + 证据溯源 + `USER_NOTES` 批注 + 导出 Markdown；
  2. `方向与版本`（Directions）：可视化创建/编辑/克隆表单 + 右侧 `v1/v2/v3` 版本抽屉（Diff 对比 + 一键回滚）；
  3. `汇报任务`（Tasks）：多入口多时间点任务配置 + 方向版本绑定 + 推送通道多选 + 直推/审核门禁 + 静音门槛 + 一键立即运行；
  4. `进出口与运维`（Integrations & Ops）：输入端「上游 Skill 管理（增删改/启停/体检）」+ 输出端「Webhook 通道管理（飞书加签/关键词/脱敏/发测试卡）」+「运行与推送审计日志」。

## 6. 首批内置与第二批热插拔 Skill 规划

- **Phase 1 随 MVP 内置登记（3 采集源 + 1 输出模板）**：
  1. `builtin-rss-hotlist`：免登录 RSS/Atom + 公开科技/财经/热榜聚合（零外部依赖，随时可跑通）；
  2. `deepxiv-cli`：复用本机已隔离安装并验通的 `~/.local/bin/deepxiv`（学术 + 1stAuthor 15 垂直库）；
  3. `last30days-cn`：接入 `Jesseovo/last30days-skill-cn`（中文 8 平台近 30 天讨论 + 每日热榜）；
  4. 内置输出模板 `hotspot_script`：吸收 `Irissunsun/hot-spot` 精华（72h 爆款评分维度 + 黄金 3 秒口播结构）。
- **Phase 2 通过 Skill 管理模块热插拔接入（验证零改代码扩展性）**：
  5. `horizon-radar`（`Thysrael/Horizon` 海外科技/财经/RSS 雷达 / MCP）；
  6. `agent-reach`（`Panniantong/Agent-Reach` 按需通道：YouTube/B站字幕、Reddit、V2EX、雪球）。
