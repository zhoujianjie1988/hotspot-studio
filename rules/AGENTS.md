# Hotspot Studio Agent Rules (v1.0.0)

1. **完全独立闭环**：本插件仅与专属 **`热点分析`** Bot 与独立数据盘 `~/.hotspot-studio/data/` 协同运作；严禁越权读写 `外源管理`（`~/.orca/sources/`）、Obsidian Vault 或全局 `~/.agents/skills/`。
2. **两段式零 Key 编译（`Prepare + Commit`）**：由 **`热点分析`** Bot 充当推理大脑，先调用 `prepare_run_context(run_id)` 获取锁定方向版本、热点簇与合法 `valid_signal_ids` 白名单，再调用 `commit_report` 强校验落盘；严禁编造信号 ID 或覆写 `user_notes` 人工批注区。
3. **上游 Skill 热插拔原则**：新增第三方热点/检索 Skill 统一通过 `skill_register` 登记至独立 Skill 管理模块并通过统一信号信封汇合，严禁把第三方源码改写揉进插件主干。
4. **推送门禁与 `0600` 密钥隔离**：`review_required` 任务报告未经主人明确放行严禁自动推送；Webhook URL、飞书加签 Secret 与 API Key 仅存 `~/.hotspot-studio/secrets/`（`0600`），严禁在对话、日志或报告中回显明文。
