# Capability Spec: Skill Registry（独立上游 Skill 管理模块与统一信号信封）

## ADDED Requirements

### Requirement: 上游 Skill 独立注册与零改代码热插拔
系统 MUST 提供独立的 Skill 管理模块（CLI / MCP / 前端 Tab 4），支持登记、编辑、启停与移除上游采集/分析 Skill，覆盖 `builtin_rss`、`cli`、`mcp`、`agent_skill` 与 `manual_import` 五种适配类型；新增外部 Skill SHALL 无需修改插件核心源码即可被任意分析方向勾选绑定。

#### Scenario: 新增并启用第三方分析 Skill 后立即可用于分析方向
- **WHEN** 用户在前端「上游 Skill 管理」或通过 `skill_register` 登记一个新 Skill（如 `horizon-radar`），填写名称、领域标签、适配类型、调用命令与超时秒数并完成健康检测
- **THEN** 该 Skill SHALL 立即可在「方向与版本」页面的上游 Skill 勾选清单中出现，被方向选中后即可参与后续批次的采集与汇合。

---

### Requirement: 统一信号信封（Normalized Signal Envelope）输入契约
系统 MUST 要求所有上游 Skill 的产出在进入汇合层前统一归一化为标准信号信封（必含 `title`、`summary`、`url` 或 `source_ref`、`published_at`、`skill_id`、`sample_type`），并提供 `ingest_skill_output` 入口承接 Agent Skill 或手动导入的分析结果。

#### Scenario: 异构上游 Skill 产出统一进入汇合流水线
- **WHEN** `builtin-rss-hotlist` 输出 RSS 条目、`deepxiv-cli` 输出 arXiv 论文 JSON、`last30days-cn` 通过 `ingest_skill_output` 注入中文跨平台调研摘要
- **THEN** 系统 SHALL 将三者全部标准化存入 `signals` 表并各自归档原始快照至 `raw_snapshots/`，随后统一参与去重、跨源同频打分与报告生成。

---

### Requirement: 单 Skill 隔离熔断与降级透明披露
系统 MUST 对每个上游 Skill 施加独立超时与异常隔离；当某次 Run 中部分 Skill 超时、限流或未授权时，系统 SHALL 不中止整次汇报任务，而是照常完成其余成功源的汇合，并在报告与 Run 元数据中显式披露成功/失败源清单。

#### Scenario: 单个上游 Skill 超时或未授权时的降级交付
- **WHEN** 某次 Run 绑定了 3 个上游 Skill，其中 1 个触发超时或返回 `auth_required`
- **THEN** 系统 SHALL 正常汇合其余 2 个成功 Skill 的信号产出报告，并在 Run 状态与报告顶部显著标注 `2/3 源成功（<失败源名> 超时/待授权未纳入）`，绝不编造该源数据。

---

### Requirement: Skill 健康体检与授权状态脱敏展示
系统 MUST 为每个已登记 Skill 提供一键只读健康检查（`healthy` / `degraded` / `auth_required` / `error`），且在检查结果与注册清单中 MUST 仅记录授权类型与密钥引用键，严禁存储或回显任何明文 Token 或 Cookie。

#### Scenario: 前端点击测试单个 Skill 连通性
- **WHEN** 用户在 Tab 4 对 `deepxiv-cli` 点击「健康检测」
- **THEN** 系统 SHALL 执行只读探测命令（如 `deepxiv health`）并更新其 `health_status` 与 `last_health_at`，返回脱敏后的健康摘要，绝不泄露 `~/.env` 中的明文 Token。
