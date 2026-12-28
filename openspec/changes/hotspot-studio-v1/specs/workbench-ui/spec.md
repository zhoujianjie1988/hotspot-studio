# Capability Spec: Workbench UI & Orca Plugin（四 Tab 桌面工作台、手机卡片与专属 Bot 协同）

## ADDED Requirements

### Requirement: Orca Manifest v2 常驻四 Tab 桌面工作台
系统 MUST 提供符合 Orca `manifestVersion: 2`（`trusted-worker`）的插件清单（`orca-plugin.json`、`plugin.json`、`.mcp.json`）及单文件 HTML 四 Tab 桌面工作台，覆盖 **`汇报中心`**、**`方向与版本`**、**`汇报任务`** 与 **`进出口与运维`** 四大主视图，做到 3 秒看懂、零冗余视图。

#### Scenario: 打开四 Tab 桌面工作台完成核心配置与审阅闭环
- **WHEN** 用户在 Orca 打开「热点工作台」面板或智能体调用 `open_hotspot_studio`
- **THEN** 工作台 SHALL 正常加载四大 Tab：
  - `汇报中心` 展示任务/时间线报告、3 行速览、推送状态徽标、飞书卡片预览、证据溯源、`USER_NOTES` 批注与一键导出 Markdown；
  - `方向与版本` 支持表单创建/编辑/克隆方向及右侧抽屉查看 `v1/v2/...` Diff 与一键回滚；
  - `汇报任务` 支持创建多时间点定时/手动任务、绑定方向版本、多选通道、配置直推/审核后推与一键立即运行；
  - `进出口与运维` 统一管理输入端（上游 Skill 增删改/启停/体检）、输出端（Webhook 脱敏管理/发测试卡片）与运行/推送审计日志。

---

### Requirement: 手机端聊天内联简报卡片与免 ID 口令兜底
系统 MUST 提供 `render_visual_card` MCP 工具生成零外链、含 `<details>` 原生折叠兜底的内联简报卡片，确保用户在手机真机无法加载桌面面板时仍可清晰阅读报告并执行常用指令（查看最新一期、审核放行推送、触发指定任务重跑）。

#### Scenario: 手机端查看最新热点简报并确认放行推送
- **WHEN** 用户在手机端向 **`热点分析`** Bot 发送「看今天早报」或「确认推送最新一期」
- **THEN** Bot SHALL 返回渲染清晰的离线简报卡片或执行 `delivery_approve_and_send` 并回传推送结果回执，不依赖桌面插件面板即可完成闭环。

---

### Requirement: 与专属「热点分析」Bot 完全独立闭环运行
系统 MUST 仅与专属 **`热点分析`** Bot（`~/.orca/bots/bot-8`）及自身插件数据盘协同运作，严禁跨 Bot 依赖或静默读写 `外源管理`（`~/.orca/sources/`）、`研读助手`（Obsidian Vault）或宿主日常工作区代码。

#### Scenario: 独立运行期间零污染其他 Bot 与工作区
- **WHEN** `热点分析` Bot 执行定时采集、两段式汇合报告生成与飞书推送全流程
- **THEN** 所有写入操作 SHALL 严格限定在 `~/.hotspot-studio/data/` 与 `~/.hotspot-studio/secrets/` 内，`~/.orca/sources/`、Obsidian Vault 与全局 `~/.agents/skills/` 保持零改动。
