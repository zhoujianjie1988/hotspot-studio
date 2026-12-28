# Capability Spec: Delivery & Webhooks（飞书/通用 Webhook 管理、审核门禁与审计补发）

## ADDED Requirements

### Requirement: 多通道 Webhook 管理与 0600 密钥物理隔离
系统 MUST 提供独立的推送通道（Channel）管理功能，首期支持 `feishu_webhook`（飞书自定义机器人）、`generic_webhook`（标准 JSON Webhook）与 `local_markdown`（本地目录归档）；所有 Webhook URL 与加签 Secret MUST 独立加密/隔离存储于 `~/.hotspot-studio/secrets/`（`0600` 权限），前端、日志、MCP 返回与数据库导出 SHALL 仅展示脱敏尾号（如 `...8f3a`）。

#### Scenario: 新增飞书 Webhook 通道并脱敏展示
- **WHEN** 用户在前端 Tab 4 添加飞书自定义机器人通道，填入完整 Webhook URL、可选加签 Secret 与必填关键词（如 `热点`）并保存
- **THEN** 系统 SHALL 将完整 URL 与 Secret 写入 `0600` 权限隔离密钥文件，`channels` 表仅保存 `secret_ref` 与 `masked_endpoint`，后续任何查询接口与日志输出均不得出现完整 URL 或明文 Secret。

---

### Requirement: 飞书原生加签、关键词预检、互动卡片与体积护栏
系统向 `feishu_webhook` 推送时 MUST 支持自动计算飞书 HMAC-SHA256 加签（`timestamp` + `sign`）、发送前校验通道配置的 `required_keyword`、默认输出结构化飞书互动卡片（含任务名、期号、源健康条、3 行速览、带 `🆕/🔥` 标签的 Top N 热点与原文链接），并在卡片体积接近上限（>24 KB）时优雅截断保底送达。

#### Scenario: 开启加签与关键词校验的飞书通道测试发送
- **WHEN** 用户对已配置加签 Secret 和关键词 `热点` 的飞书通道点击「发送测试卡片」
- **THEN** 系统 SHALL 自动生成合法 `timestamp` 与 HMAC-SHA256 `sign`，确保测试卡片包含关键词 `热点`，向飞书发送测试互动卡片并即时反馈 HTTP 状态码与飞书业务 `code`（`0` 为成功）。

#### Scenario: 报告内容超长触发飞书体积截断护栏
- **WHEN** 某期报告包含 40 条热点、完整序列化卡片超过 24 KB 上限
- **THEN** 系统 SHALL 保留标题头、源健康条、3 行速览及高分 Top N 热点，在卡片末尾自动附加「其余 M 条完整证据请查看 Hotspot Studio 工作台」，避免因飞书报文超限导致推送失败。

---

### Requirement: 自动直推与审核后推（Review-before-Push）双门禁
系统 MUST 允许按任务配置 `push_mode` 为 `auto`（自动直推）或 `review_required`（审核后推）；当任务配置为 `review_required` 时，报告生成后 SHALL 停留在 `pending_review` 状态，严禁自动外发至任何外部 Webhook，仅在用户显式批准后执行发送。

#### Scenario: 大群任务配置审核后推拦截自动发送
- **WHEN** 绑定公司大群飞书 Webhook 的任务设置 `push_mode = "review_required"` 并完成一次定时运行
- **THEN** 系统 SHALL 生成完整报告与飞书卡片预览并将 `review_status` 置为 `pending_review`，不向飞书发送网络请求；待用户在工作台或聊天中确认放行（`delivery_approve_and_send`）后才触发真实发送。

---

### Requirement: 降噪静音门槛与静默时段过滤
系统 MUST 支持任务级静音门槛（`min_score_threshold`、`min_item_count`）与通道级静默时段（`quiet_hours`）；当本期报告达标热点数为 0 或当前处于静默时段（且未命中高分突发例外）时，系统 SHALL 自动跳过外发并在推送审计流水中记为 `skipped_threshold` 或 `skipped_quiet`。

#### Scenario: 无达标热点时静默跳过避免空报告刷屏
- **WHEN** 某赛道本期运行结果中没有任何热点达到任务设定的 `min_score_threshold`
- **THEN** 系统 SHALL 正常归档报告供查看，但自动跳过飞书 Webhook 推送并在审计流水记录 `status = "skipped_threshold"`。

---

### Requirement: 幂等防重推、失败退避重试与单条一键补发
系统 MUST 为每次 `(report_id, channel_id)` 推送维护幂等锁，防止定时调度重入导致重复刷群；遇到临时网络或限频错误 SHALL 自动执行最多 2 次退避重试并记录完整审计日志；用户 MUST 可针对失败记录一键单条补发而无需重跑分析任务。

#### Scenario: 网络超时失败后一键补发成功
- **WHEN** 某期报告推送飞书因临时网络超时经自动重试仍失败（审计流水记为 `failed` 及具体原因），随后用户在工作台点击「补发」或调用 `delivery_retry`
- **THEN** 系统 SHALL 复用该期已生成的报告与卡片直接重新发送至失败通道，成功后更新审计流水为 `sent` 并锁定防重复发送。
