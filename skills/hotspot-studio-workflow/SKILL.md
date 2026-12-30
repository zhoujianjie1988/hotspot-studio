---
name: hotspot-studio-workflow
description: Use when managing market hotspot analysis directions (multi-version), scheduling multi-entry hotspot reporting tasks, registering/converging upstream hotspot skills, running zero-Key Prepare+Commit report compilation, or managing Feishu/Webhook delivery gates in Hotspot Studio.
---

# Hotspot Studio Workflow Skill (v1.1.0)

独立市场热点分析工作台位于 `~/.hotspot-studio/data/`（密钥隔离在 `~/.hotspot-studio/secrets/` `0600`），与专属 **`热点分析`** Bot 独立闭环运作。

## 标准流程

1. **总览与工作台入口**：
   - 打开四 Tab 桌面工作台：`open_hotspot_studio`；只读状态统计：`studio_get_overview`。
   - 手机端查看报告或审核前预览：调用 `render_visual_card(report_id)` 输出离线简报卡片。
2. **分析方向（多版本）与多任务调度**：
   - 查看/保存方向：`direction_list`、`direction_save`（自动升版 `v1→v2`，历史版本不可变）、`app_direction_versions`、`app_direction_diff`、`app_direction_rollback`。
   - 管理多时间点汇报任务：`task_list`、`app_task_save`（支持绑定 `latest` 或锁定指定方向版本、配置 `auto` / `review_required` 推送门禁与静音门槛）。
3. **两段式零 Key 汇合编译（`Prepare + Commit`）**：
   - `task_trigger(task_id)` 采集并归一化内置/CLI 源；若绑定了 `agent_skill` 类型上游源，执行只读采集后调用 `ingest_skill_output(run_id, skill_slug, signals)` 注入标准信号信封；
   - `prepare_run_context(run_id)` 获取 `prep_token`、模板与 `editorial_rules`（人类可读写作红线）、源健康摘要、跨源同频热点簇与 `valid_signal_ids` 白名单；
   - 由当前模型严格按 `editorial_rules` 撰写大白话报告后调用 `commit_report` 校验落盘：**3 行速览每句 ≤45 字且禁写源健康日志；一卡一事（发生了什么 / 有什么影响 / 参考来源收底）；正文严禁出现 `sig_xxx`、`slug@vN`、`(steady)` 或爬虫技术名**（证据 ID 仅放 `cited_signal_ids` 参数，严禁覆写 `user_notes`）。
4. **上游 Skill 管理与飞书 Webhook 推送**：
   - 热插拔登记新源：`skill_register` → `app_skill_health_check`；
   - 审核放行与补发：`delivery_approve_and_send(report_id, approve=true)`、`delivery_retry(delivery_id)`、`app_delivery_logs`。
