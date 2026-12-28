# Tasks: Hotspot Studio v1.0（12 条纵向切片，测试随功能同组落地）

> 遵循 `[CTR-001@2.4.2#H3]`：每条任务均附可执行验证命令/断言，测试与功能同组交付；经主人确认本提案后再启动实施。

---

## Phase 1：确定性内核 + Skill 管理 + Webhook 推送 + CLI / MCP（Tasks 1–7）

- [x] **T1. 项目骨架、路径边界护栏与 SQLite WAL 数据库初始化**
  - 建立 `package.json`（Node >= 22 + TypeScript）、`tsconfig.json`、安全数据目录解析（拦截 `.git` 内部目录、未展开占位符与 symlink 穿越）、8 张核心表 DDL（`node:sqlite` WAL）及 `0600` 密钥隔离存储模块。
  - **验证**：`npm test -- test/storage-guard.test.mjs` 断言非法 `HOTSPOT_STUDIO_DATA_HOME` 被拒、WAL 模式启用、密钥文件权限为 `0600` 且脱敏展示无明文泄露。

- [x] **T2. 分析方向（Direction）多版本引擎与 Diff / Rollback**
  - 实现方向创建、编辑自动升版（`v1 → v2 → v3`）、克隆、版本差异计算（`diff`）、基于历史版本生成新版本回滚（绝不删改旧版）与 SHA-256 完整性记录。
  - **验证**：`npm test -- test/direction-versioning.test.mjs` 断言 `v1` 升 `v2` 后 `v1` 不可变、回滚产生 `v4` 且保留 `v2/v3`、Diff 准确输出增删改字段。

- [x] **T3. 独立 Skill 管理模块、统一信号信封与单源隔离熔断**
  - 实现 `skills` 注册表 CRUD、统一信号信封校验与 `raw_snapshots/` 归档、`ingest_skill_output` 入口、单 Skill 独立超时与失败降级披露、只读健康检查（绝不回显明文 Token）。
  - **验证**：`npm test -- test/skill-registry.test.mjs` 断言动态注册新 Skill 立即可被方向绑定、3 源中 1 源超时仍正常完成 2/3 汇合并披露失败源。

- [x] **T4. 首批 3 个内置/预登记上游 Skill 适配器 + 内置模板**
  - 落地 `builtin-rss-hotlist`（免登录 RSS/Atom + 公开热榜解析器）、`deepxiv-cli` 适配器（复用 `~/.local/bin/deepxiv`，含 `trending` 500 降级为 `search --date-from`）、`last30days-cn` 隔离适配及 4 套输出模板（含吸收 `hot-spot` 精华的 `hotspot_script` 模板）。
  - **验证**：`npm test -- test/adapters.test.mjs` 使用本地离线 fixture 与只读实测验证三类适配器均正确归一化为标准信号信封。

- [x] **T5. 多入口汇报任务（Task）、去重同频聚类与上期 Delta 引擎**
  - 实现多任务多时间点配置（绑定 `latest` 或固定方向版本）、不可变 `run_id` 快照、URL/标题指纹去重、跨源同频度 `resonance_count` 计算、单一话题配额裁剪及相对上期报告的 `new / rising / steady / cooling` 自动标定。
  - **验证**：`npm test -- test/convergence.test.mjs` 断言多源同题归并 `resonance_count = 3` 置顶、二期运行准确识别新增与退潮热点、重跑产生新 `run_id` 不覆写旧报告。

- [x] **T6. 零 API Key 两段式编译（`Prepare + Commit`）与人工批注保护**
  - 实现 `prepare_run_context`（生成 `prep_token` + `valid_signal_ids` 白名单 + 方向口径切片）与 `commit_report`（硬校验伪造信号 ID 拦截、防密钥泄露扫描、`user_notes` 只读保护）及本地 Markdown 单向导出。
  - **验证**：`npm test -- test/prepare-commit.test.mjs` 断言伪造信号 ID 返回结构化自愈错误、合法提交落盘成功、重复提交不覆盖既有 `user_notes`。

- [x] **T7. 推送通道 / Webhook 引擎（飞书卡片 + 加签 + 关键词 + 审核门禁 + 补发）与 CLI / MCP 暴露**
  - 实现飞书自定义机器人互动卡片渲染、HMAC-SHA256 加签、必含关键词预检、24 KB 体积截断护栏、`auto` vs `review_required` 门禁、静音门槛/静默时段跳过、幂等防重锁、退避重试、审计流水与一键补发；完成 `hotspot-studio-cli.mjs`（全 `--json` 自愈报错）与分级 MCP Server（`--mode=readonly|agent|app`）。
  - **验证**：`npm test -- test/delivery-webhooks.test.mjs test/mcp-cli.test.mjs` 通过本地 Mock HTTP Server 校验飞书签名算法、关键词补齐、超长截断、大群待审拦截、静音跳过、断网失败后单条一键补发及 CLI/MCP 端到端协议。

---

## Phase 2：极简四 Tab 桌面工作台 + 手机卡片 + 插件挂载（Tasks 8–10）

- [x] **T8. 四 Tab React 19 单文件桌面工作台 UI**
  - 构建 `ui/`（编译为单文件 `ui/dist/index.html`）：① `汇报中心`（3 行速览 + 推送徽标/放行/补发 + 飞书卡片预览 + 证据溯源 + `USER_NOTES` + 导出）；② `方向与版本`（表单创建/编辑/克隆 + 版本 Diff 与回滚抽屉）；③ `汇报任务`（多任务/多时间点/通道多选/直推与待审切换/立即运行）；④ `进出口与运维`（输入端 Skill 管理 + 输出端 Webhook 脱敏管理与发测试卡 + 审计日志）。
  - **验证**：`npm run build:ui` 零报错产出单文件 bundle，启动本地预览验证 4 Tab 全流程交互（建方向 → 改版看 Diff → 建任务 → 登记 Skill → 配飞书 Webhook 脱敏展示 → 看报告卡片预览）。

- [x] **T9. 手机端 `render_visual_card` 离线卡片 + Orca Manifest v2 Worker**
  - 实现零外链、带 `<details>` 折叠兜底的 `render_visual_card` 卡片渲染；完成 `orca-plugin.json`、`plugin.json`、`.mcp.json`、`dist/orca/worker.js`（含状态栏汇总、面板注册、Orca Automation 定时同步），并软链挂载至 `~/.gemini/config/plugins/hotspot-studio`。
  - **验证**：`npm test -- test/visual-card.test.mjs` 断言卡片离线可渲染且无明文密钥；校验插件清单结构完整且无路径越界。

- [x] **T10. 专属「热点分析」Bot（`~/.orca/bots/bot-8`）正式装载与薄 Skill 落地**
  - 将审核通过的 `bot/SOUL.md` 写入 `~/.orca/bots/bot-8/SOUL.md`，落地插件薄 `skills/hotspot-studio-workflow/SKILL.md` 与 `rules/AGENTS.md`，验证与 `外源管理`、`研读助手`、全局 `~/.agents/skills/` 100% 物理隔离。
  - **验证**：`orca bot list` 正确显示 `bot:热点分析` 定位；验证 `~/.orca/sources/`、Obsidian Vault 与全局 skills 零改动。

---

## Phase 3：混合闭环联调与热插拔真机验收（Tasks 11–12）

- [x] **T11. 通过 Skill 管理模块热插拔接入第二批上游 Skill（`Horizon` / `Agent-Reach`）**
  - 不修改插件核心源码，直接通过 Tab 4「上游 Skill 管理」登记并启用 `Horizon` 与 `Agent-Reach`（按需通道），验证跨多源（内置 RSS + DeepXiv + last30days-cn + Horizon）真实汇合去重与报告生成。
  - **验证**：`git diff src/` 在接入新 Skill 过程中为零代码改动；真实 Run 输出多源同频热点报告并正确落盘。

- [x] **T12. 多时间点定时调度 + Orca 桌面插件实机运行验收**（`local.hotspot-studio 1.0.0` 已获主人授权并在 Orca 中以 `running` 态实机启动；多时间点任务、审核门禁、本地归档与 Mock HTTP 飞书签名/补发单测全绿；真实飞书群 Webhook 按主人要求暂留空，随时可在 Tab 4 填入测试）
  - 配置 2 个不同时间点汇报任务（1 个自动直推测试群、1 个审核后推大群），验证定时触发、飞书真实测试卡片到达、大群待审拦截与人工放行补发、历史版本回滚全链路闭环。
  - **验证**：全部单测与构建全绿（`npm run build && npm test`），真实飞书测试群收到格式正确、加签通过的互动卡片，推送审计日志与回滚验证通过。
