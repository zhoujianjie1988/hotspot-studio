# Capability Spec: Core Domain（方向多版本、多任务调度、信号汇合与零 Key 编译）

## ADDED Requirements

### Requirement: 方向配置前端可视创建与不可变多版本管理
系统 MUST 支持通过前端与 CLI/MCP 创建、编辑、克隆与归档分析方向（Direction），每次修改方向配置 SHALL 生成新的单调递增不可变版本（`v1`、`v2`、`v3`...），并永久保留历史版本与变更摘要，支持版本差异对比与一键回滚。

#### Scenario: 修改方向配置自动升版且不覆写历史版本
- **WHEN** 用户在前端或 API 修改方向 `ai-tech`（当前 `v1`）的关键词、绑定 Skill 列表或打分权重并保存
- **THEN** 系统 SHALL 创建新版本 `v2` 并更新 `current_version = 2`，`v1` 快照及 SHA-256 校验值保持完全不变，历史运行批次引用的 `ai-tech@v1` 仍可完整回溯。

#### Scenario: 基于历史版本回滚方向配置
- **WHEN** 用户对方向 `ai-tech`（当前 `v3`）执行回滚至 `v1`
- **THEN** 系统 SHALL 以 `v1` 的完整配置生成新的不可变版本 `v4`（记录 `change_note` 注明回滚自 `v1`），绝不删除 `v2` 与 `v3` 的历史记录。

---

### Requirement: 多入口汇报任务与多时间点独立调度
系统 MUST 支持创建多个独立的汇报任务（Task），每个任务可分别绑定 1 个或多个分析方向（支持「跟随最新版」或「锁定指定版本」）、独立触发时间点（Cron 定时或手动触发）、输出模板（`brief_3min` / `deep_weekly` / `hotspot_script` / `comparison_matrix`）与推送通道集合。

#### Scenario: 多个任务在不同时间点独立运行互不覆写
- **WHEN** 任务 `每日 08:30 科技早报` 与 `每周五 17:00 跨赛道周报` 分别触发执行，或同一任务被用户手动重跑
- **THEN** 系统 SHALL 为每次执行分配全局唯一不可变 `run_id`，锁定当时解析出的精确 `direction_id@version`，所有产物与报告按 `run_id` 独立落盘，绝不覆盖任何历史报告。

---

### Requirement: 确定性信号去重、跨源同频打分与上期变化对比
系统 MUST 对同批次采集到的所有标准信号执行 URL 规范化与标题指纹去重，计算跨上游 Skill 同频度（`resonance_count`），并与同一任务上一期已完成报告对比标注生命周期变化（`new` / `rising` / `steady` / `cooling`），且遵守方向配置的单一话题上限配额。

#### Scenario: 多上游 Skill 命中同一热点自动聚合置顶
- **WHEN** 同一热点话题在一次 Run 中分别被 `builtin-rss-hotlist`、`last30days-cn` 与 `deepxiv-cli` 独立采集到
- **THEN** 系统 SHALL 将其归并到同一话题簇并标记 `resonance_count = 3`，保留全部 3 条原始信号 ID 与来源链接用于溯源，且排名权重高于仅单源命中的同分话题。

#### Scenario: 对比上期报告生成增量标签
- **WHEN** 任务存在上一期 `committed` 报告且本期包含新出现话题与热度上升话题
- **THEN** 系统 SHALL 自动将新出现的话题簇标为 `new`、同频/评分明显上升的标为 `rising`，方便用户 3 秒区分新增变化。

---

### Requirement: 两段式零 API Key 编译与人工批注区只读保护
系统 MUST 通过 `prepare_run_context` → `commit_report` 两段式协议由宿主智能体/专属 Bot 完成深度汇合整理与报告生成，严禁在插件内核直连付费 LLM API，并 MUST 校验所有引用均来自合法 `valid_signal_ids` 且严禁覆写用户人工批注区 `user_notes`。

#### Scenario: 提交报告引用伪造信号 ID 被硬拦截
- **WHEN** 调用 `commit_report` 提交的报告内容中包含不在当前批次 `valid_signal_ids` 白名单中的信号 ID 或无效 `prep_token`
- **THEN** 系统 SHALL 拒绝落盘并返回结构化错误（含 `code`、`recovery: "agent"` 与可执行 `fix` 指引），保持原批次状态不变。

#### Scenario: 重出报告保留人工批注不被静默覆写
- **WHEN** 用户在某份报告的 `user_notes` 填写了人工批注，之后再次执行导出或补充提交
- **THEN** 系统 SHALL 完整保留既有 `user_notes` 内容，仅在用户显式调用 `report_update_notes` 时才更新批注区。

---

### Requirement: 数据目录物理隔离与自愈错误契约
系统 MUST 将运行期数据库与快照严格写入 `~/.hotspot-studio/data/`（或 `HOTSPOT_STUDIO_DATA_HOME`），启动时 MUST 拒绝未展开的占位符路径、含 `.git` 工作树内部路径及 symlink 越界路径；所有 CLI 命令支持 `--json` 并在失败时返回结构化自愈报错。

#### Scenario: 启动时数据目录误指向代码仓库内部被拦截
- **WHEN** 用户或环境将 `HOTSPOT_STUDIO_DATA_HOME` 设为包含 `.git` 目录的代码仓内部路径
- **THEN** CLI 与 MCP 启动入口 MUST 立即拒绝写入并返回明确错误码（`code: "INVALID_DATA_HOME"`, `recovery: "user"`）与修复建议。
