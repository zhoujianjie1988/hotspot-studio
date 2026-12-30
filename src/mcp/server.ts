import readline from "node:readline";
import { HotspotError, formatError } from "../errors.js";
import { HotspotStudio } from "../studio.js";

export type McpMode = "readonly" | "agent" | "app";

export interface McpToolDef {
  name: string;
  description: string;
  modes: McpMode[];
  inputSchema: Record<string, unknown>;
}

const ALL_TOOLS: McpToolDef[] = [
  {
    name: "open_hotspot_studio",
    description: "打开 Hotspot Studio 桌面四 Tab 热点工作台面板并返回当前总览快照",
    modes: ["readonly", "agent", "app"],
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "studio_get_overview",
    description: "获取 Hotspot Studio 总览 KPI（方向数、上游 Skill 数、推送通道、待审核与最近报告）",
    modes: ["readonly", "agent", "app"],
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "direction_list",
    description: "列出分析方向及当前最新配置版本",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      properties: { include_archived: { type: "boolean" } },
    },
  },
  {
    name: "direction_save",
    description: "创建或更新分析方向（修改自动升版 v1→v2，绝不覆写历史版本）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["name", "config"],
      properties: {
        id: { type: "string" },
        slug: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        config: { type: "object" },
        change_note: { type: "string" },
      },
    },
  },
  {
    name: "app_direction_versions",
    description: "列出指定方向的全部历史版本快照",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      required: ["direction_id"],
      properties: { direction_id: { type: "string" } },
    },
  },
  {
    name: "app_direction_diff",
    description: "对比同一分析方向两个版本号的配置差异",
    modes: ["readonly", "app"],
    inputSchema: {
      type: "object",
      required: ["direction_id", "from_version", "to_version"],
      properties: {
        direction_id: { type: "string" },
        from_version: { type: "integer" },
        to_version: { type: "integer" },
      },
    },
  },
  {
    name: "app_direction_rollback",
    description: "基于历史版本生成新版本回滚（保留全部中间历史）",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["direction_id", "target_version"],
      properties: {
        direction_id: { type: "string" },
        target_version: { type: "integer" },
      },
    },
  },
  {
    name: "app_direction_clone",
    description: "克隆现有分析方向为一个全新独立方向",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["direction_id", "new_name"],
      properties: {
        direction_id: { type: "string" },
        new_name: { type: "string" },
        new_slug: { type: "string" },
      },
    },
  },
  {
    name: "template_list",
    description: "列出所有内置及自定义输出模板（含章节结构、写作要求与 Markdown 骨架）",
    modes: ["readonly", "agent", "app"],
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "app_template_save",
    description: "新建或更新自定义输出模板（含语言风格、篇幅密度、必含结构块、章节结构、写作指引与 Markdown 骨架）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        tone: { type: "string", enum: ["plain", "executive", "spoken"] },
        density: { type: "string", enum: ["compact", "standard", "deep"] },
        required_blocks: { type: "array", items: { type: "string" } },
        sections: { type: "array", items: { type: "string" } },
        guidance: { type: "string" },
        markdown_skeleton: { type: "string" },
      },
    },
  },
  {
    name: "app_template_delete",
    description: "删除指定的自定义输出模板（内置模板不可删除）",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["template_id"],
      properties: { template_id: { type: "string" } },
    },
  },
  {
    name: "app_skill_toggle",
    description: "启停指定上游 Skill",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["slug", "enabled"],
      properties: { slug: { type: "string" }, enabled: { type: "boolean" } },
    },
  },
  {
    name: "app_channel_delete",
    description: "删除指定推送通道及其 0600 密钥",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["channel_id"],
      properties: { channel_id: { type: "string" } },
    },
  },
  {
    name: "app_report_export",
    description: "将报告单向导出为 Markdown 文件到独立 exports 目录",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["report_id"],
      properties: { report_id: { type: "string" } },
    },
  },
  {
    name: "app_run_list",
    description: "查看最近运行批次（含各上游 Skill 成功/超时/条数状态）",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" }, limit: { type: "integer" } },
    },
  },
  {
    name: "app_run_get",
    description: "查看单个运行批次的详情与信源健康状态",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: { run_id: { type: "string" } },
    },
  },
  {
    name: "app_run_signals",
    description: "查看指定运行批次的归一化信号与同频聚类证据",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: { run_id: { type: "string" } },
    },
  },
  {
    name: "skill_list",
    description: "列出独立 Skill 管理模块中登记的全部上游 Skill 及其健康状态",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      properties: { only_enabled: { type: "boolean" } },
    },
  },
  {
    name: "skill_register",
    description: "登记或更新上游分析 Skill（支持零改代码热插拔）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["slug", "name", "adapter_type"],
      properties: {
        slug: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        adapter_type: { type: "string" },
        domains: { type: "array", items: { type: "string" } },
        auth_mode: { type: "string" },
        command_spec: { type: "object" },
        timeout_sec: { type: "integer" },
        enabled: { type: "boolean" },
      },
    },
  },
  {
    name: "app_skill_health_check",
    description: "对指定上游 Skill 执行只读健康体检（脱敏返回，不泄露 Token）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: { slug: { type: "string" } },
    },
  },
  {
    name: "task_list",
    description: "列出多入口多时间点汇报任务",
    modes: ["readonly", "agent", "app"],
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "app_task_save",
    description: "创建或更新汇报任务（绑定一个或多个方向版本、时间点、模板、通道与直推/审核后推门禁）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["name", "direction_bindings"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        direction_bindings: { type: "array" },
        schedule_type: { type: "string" },
        cron_expr: { type: "string" },
        template_id: { type: "string" },
        channel_ids: { type: "array", items: { type: "string" } },
        push_mode: { type: "string" },
        min_score_threshold: { type: "number" },
        min_item_count: { type: "integer" },
        allow_quiet_override_score: { type: ["number", "null"] },
        enabled: { type: "boolean" },
      },
    },
  },
  {
    name: "app_task_toggle",
    description: "启用或停用指定汇报任务",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["task_id", "enabled"],
      properties: {
        task_id: { type: "string" },
        enabled: { type: "boolean" },
      },
    },
  },
  {
    name: "app_task_delete",
    description: "删除指定汇报任务及其关联运行批次",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: { task_id: { type: "string" } },
    },
  },
  {
    name: "task_trigger",
    description: "触发一次汇报任务采集与汇合，返回不可变 run_id 与聚类结果",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: {
        task_id: { type: "string" },
        trigger_type: { type: "string" },
      },
    },
  },
  {
    name: "ingest_skill_output",
    description: "将 agent_skill 或手动采集的上游分析结果按标准信号信封注入指定批次并重新汇合",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["run_id", "skill_slug", "signals"],
      properties: {
        run_id: { type: "string" },
        skill_slug: { type: "string" },
        signals: { type: "array" },
        raw_text: { type: "string" },
      },
    },
  },
  {
    name: "prepare_run_context",
    description: "两段式零 Key 第一步：生成 prep_token、方向口径、热点簇切片与 valid_signal_ids 白名单",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: { run_id: { type: "string" } },
    },
  },
  {
    name: "commit_report",
    description: "两段式零 Key 第二步：强校验 valid_signal_ids、防密钥泄露、保护 USER_NOTES 并落盘报告",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["run_id", "prep_token", "title", "summary_3lines", "content_md", "cited_signal_ids"],
      properties: {
        run_id: { type: "string" },
        prep_token: { type: "string" },
        title: { type: "string" },
        summary_3lines: { type: "array", items: { type: "string" } },
        content_md: { type: "string" },
        cited_signal_ids: { type: "array", items: { type: "string" } },
        feishu_card: { type: "object" },
      },
    },
  },
  {
    name: "report_get",
    description: "查看报告详情或列出最近报告",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      properties: {
        report_id: { type: "string" },
        task_id: { type: "string" },
      },
    },
  },
  {
    name: "report_update_notes",
    description: "更新报告的人工批注区 USER_NOTES（受只读保护不被 AI 覆盖）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["report_id", "notes"],
      properties: {
        report_id: { type: "string" },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "render_visual_card",
    description: "生成零外链离线 HTML 简报卡片（适配手机端与聊天内联预览）",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      required: ["report_id"],
      properties: { report_id: { type: "string" } },
    },
  },
  {
    name: "app_channel_list",
    description: "列出推送通道（仅返回脱敏尾号，绝不暴露明文 Webhook URL 或 Secret）",
    modes: ["readonly", "agent", "app"],
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "app_channel_save",
    description: "新增或更新推送通道（飞书/通用 Webhook/本地归档），凭据自动存入 0600 隔离区",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["name", "channel_type"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        channel_type: { type: "string" },
        webhook_url: { type: "string" },
        signing_secret: { type: "string" },
        required_keyword: { type: "string" },
        quiet_hours: { type: ["object", "null"] },
        enabled: { type: "boolean" },
      },
    },
  },
  {
    name: "app_channel_test_send",
    description: "向指定推送通道发送测试卡片，验证连通性、加签与关键词校验",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["channel_id"],
      properties: { channel_id: { type: "string" } },
    },
  },
  {
    name: "delivery_approve_and_send",
    description: "审核放行并推送报告至目标通道（遵守静音门槛、静默时段与幂等防重锁）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["report_id"],
      properties: {
        report_id: { type: "string" },
        channel_ids: { type: "array", items: { type: "string" } },
        approve: { type: "boolean" },
        force_resend: { type: "boolean" },
        ignore_quiet_and_threshold: { type: "boolean" },
      },
    },
  },
  {
    name: "delivery_batch_send",
    description: "批量推送多篇报告到指定通道（按序节流发送，支持强制重发与手动忽略静默门槛）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["report_ids", "channel_ids"],
      properties: {
        report_ids: { type: "array", items: { type: "string" } },
        channel_ids: { type: "array", items: { type: "string" } },
        approve: { type: "boolean" },
        force_resend: { type: "boolean" },
        ignore_quiet_and_threshold: { type: "boolean" },
      },
    },
  },
  {
    name: "report_set_review_status",
    description: "更新报告的审核状态（如批量审核通过或驳回）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["report_id", "review_status"],
      properties: {
        report_id: { type: "string" },
        review_status: {
          type: "string",
          enum: ["not_required", "pending_review", "approved", "rejected"],
        },
      },
    },
  },
  {
    name: "app_report_export_hs",
    description: "导出用于 Orca 专属审阅器的 .hsreport.md 文件",
    modes: ["app"],
    inputSchema: {
      type: "object",
      required: ["report_id"],
      properties: { report_id: { type: "string" } },
    },
  },
  {
    name: "delivery_retry",
    description: "针对单条失败的推送记录一键补发（无需重跑分析任务）",
    modes: ["agent", "app"],
    inputSchema: {
      type: "object",
      required: ["delivery_id"],
      properties: { delivery_id: { type: "string" } },
    },
  },
  {
    name: "app_delivery_logs",
    description: "查询推送审计流水（成功、静音跳过、失败原因与重试次数）",
    modes: ["readonly", "agent", "app"],
    inputSchema: {
      type: "object",
      properties: { report_id: { type: "string" }, limit: { type: "integer" } },
    },
  },
];

export class HotspotMcpServer {
  constructor(
    private readonly studio: HotspotStudio,
    private readonly mode: McpMode = "agent"
  ) {}

  getTools(): McpToolDef[] {
    return ALL_TOOLS.filter((t) => t.modes.includes(this.mode));
  }

  async dispatchTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const allowed = this.getTools().find((t) => t.name === name);
    if (!allowed) {
      throw new HotspotError({
        code: "TOOL_NOT_AVAILABLE_IN_MODE",
        message: `工具 "${name}" 在当前 MCP 模式 (${this.mode}) 下不可用。`,
        recovery: "agent",
        fix: `当前模式允许的工具为: ${this.getTools().map((t) => t.name).join(", ")}`,
      });
    }

    switch (name) {
      case "open_hotspot_studio":
        return {
          panel_id: "hotspot-studio:workbench",
          title: "热点工作台",
          overview: this.studio.getOverview(),
        };
      case "studio_get_overview":
        return this.studio.getOverview();
      case "direction_list":
        return this.studio.directions.list(Boolean(args.include_archived));
      case "direction_save":
        return this.studio.directions.save({
          id: args.id as string | undefined,
          slug: args.slug as string | undefined,
          name: String(args.name),
          description: args.description as string | undefined,
          config: (args.config as Record<string, unknown>) ?? {},
          change_note: args.change_note as string | undefined,
        });
      case "app_direction_versions":
        return this.studio.directions.listVersions(String(args.direction_id));
      case "app_direction_diff":
        return this.studio.directions.diff(
          String(args.direction_id),
          Number(args.from_version),
          Number(args.to_version)
        );
      case "app_direction_rollback":
        return this.studio.directions.rollback(
          String(args.direction_id),
          Number(args.target_version)
        );
      case "app_direction_clone":
        return this.studio.directions.clone(
          String(args.direction_id),
          String(args.new_name),
          args.new_slug as string | undefined
        );
      case "template_list":
        return this.studio.templates.list();
      case "app_template_save":
        return this.studio.templates.save({
          id: args.id as string | undefined,
          name: String(args.name ?? ""),
          description: args.description as string | undefined,
          tone: args.tone as "plain" | "executive" | "spoken" | undefined,
          density: args.density as "compact" | "standard" | "deep" | undefined,
          required_blocks: Array.isArray(args.required_blocks)
            ? (args.required_blocks as string[])
            : undefined,
          sections: Array.isArray(args.sections) ? (args.sections as string[]) : undefined,
          guidance: args.guidance as string | undefined,
          markdown_skeleton: args.markdown_skeleton as string | undefined,
        });
      case "app_template_delete":
        return { deleted: this.studio.templates.delete(String(args.template_id)) };
      case "app_skill_toggle":
        return this.studio.skills.setEnabled(String(args.slug), Boolean(args.enabled));
      case "app_channel_delete":
        return { deleted: this.studio.delivery.deleteChannel(String(args.channel_id)) };
      case "app_report_export":
        return this.studio.taskRuns.exportReportMarkdown(String(args.report_id));
      case "app_report_export_hs":
        return this.studio.taskRuns.exportReportHsFile(String(args.report_id));
      case "app_run_list":
        return this.studio.taskRuns.listRuns(
          args.task_id as string | undefined,
          args.limit ? Number(args.limit) : 30
        );
      case "app_run_get":
        return this.studio.taskRuns.getRun(String(args.run_id));
      case "app_run_signals":
        return this.studio.taskRuns.getSignalsForRun(String(args.run_id));
      case "skill_list":
        return this.studio.skills.list(Boolean(args.only_enabled));
      case "skill_register":
        return this.studio.skills.register({
          slug: String(args.slug),
          name: String(args.name),
          description: args.description as string | undefined,
          adapter_type: String(args.adapter_type) as "cli",
          domains: args.domains as string[] | undefined,
          auth_mode: args.auth_mode as "none" | undefined,
          command_spec: args.command_spec as Record<string, unknown> | undefined,
          timeout_sec: args.timeout_sec ? Number(args.timeout_sec) : undefined,
          enabled: args.enabled as boolean | undefined,
        });
      case "app_skill_health_check":
        return this.studio.skills.checkHealth(String(args.slug));
      case "task_list":
        return this.studio.taskRuns.listTasks();
      case "app_task_save":
        return this.studio.taskRuns.saveTask({
          id: args.id as string | undefined,
          name: String(args.name),
          direction_bindings: args.direction_bindings as never,
          schedule_type: args.schedule_type as "cron" | "manual" | undefined,
          cron_expr: args.cron_expr as string | undefined,
          template_id: args.template_id as "brief_3min" | undefined,
          channel_ids: args.channel_ids as string[] | undefined,
          push_mode: args.push_mode as "auto" | "review_required" | undefined,
          min_score_threshold:
            args.min_score_threshold !== undefined ? Number(args.min_score_threshold) : undefined,
          min_item_count:
            args.min_item_count !== undefined ? Number(args.min_item_count) : undefined,
          allow_quiet_override_score: args.allow_quiet_override_score as number | null | undefined,
          enabled: args.enabled as boolean | undefined,
        });
      case "app_task_toggle":
        return this.studio.taskRuns.setTaskEnabled(String(args.task_id), Boolean(args.enabled));
      case "app_task_delete":
        return { deleted: this.studio.taskRuns.deleteTask(String(args.task_id)) };
      case "task_trigger":
        return this.studio.taskRuns.triggerRun({
          taskIdOrName: String(args.task_id),
          triggerType: (args.trigger_type as "manual" | "schedule" | "rerun") ?? "manual",
        });
      case "ingest_skill_output":
        return this.studio.taskRuns.ingestSkillOutput({
          runId: String(args.run_id),
          skillIdOrSlug: String(args.skill_slug),
          signals: args.signals as never,
          rawText: args.raw_text as string | undefined,
        });
      case "prepare_run_context":
        return this.studio.taskRuns.prepareRunContext(String(args.run_id));
      case "commit_report":
        return this.studio.taskRuns.commitReport({
          runId: String(args.run_id),
          prepToken: String(args.prep_token),
          title: String(args.title),
          summary_3lines: args.summary_3lines as string[],
          content_md: String(args.content_md),
          cited_signal_ids: args.cited_signal_ids as string[],
          feishu_card: args.feishu_card as Record<string, unknown> | undefined,
        });
      case "report_get":
        return args.report_id
          ? this.studio.taskRuns.getReport(String(args.report_id))
          : this.studio.taskRuns.listReports(args.task_id as string | undefined);
      case "report_update_notes":
        return this.studio.taskRuns.updateUserNotes(String(args.report_id), String(args.notes));
      case "report_set_review_status":
        return this.studio.taskRuns.setReportReviewStatus(
          String(args.report_id),
          String(args.review_status) as "not_required" | "pending_review" | "approved" | "rejected"
        );
      case "render_visual_card":
        return this.studio.renderVisualCard(String(args.report_id));
      case "app_channel_list":
        return this.studio.delivery.listChannels();
      case "app_channel_save":
        return this.studio.delivery.saveChannel({
          id: args.id as string | undefined,
          name: String(args.name),
          channel_type: String(args.channel_type) as "feishu_webhook",
          webhook_url: args.webhook_url as string | undefined,
          signing_secret: args.signing_secret as string | undefined,
          required_keyword: args.required_keyword as string | undefined,
          quiet_hours: args.quiet_hours as never,
          enabled: args.enabled as boolean | undefined,
        });
      case "app_channel_test_send":
        return this.studio.delivery.testSendChannel(String(args.channel_id));
      case "delivery_approve_and_send":
        return this.studio.delivery.deliverReport(String(args.report_id), {
          channelIds: args.channel_ids as string[] | undefined,
          approved: args.approve !== false,
          forceResend: Boolean(args.force_resend),
          ignoreQuietAndThreshold: Boolean(args.ignore_quiet_and_threshold),
        });
      case "delivery_batch_send":
        return this.studio.delivery.batchDeliverReports({
          reportIds: (args.report_ids as string[] | undefined) ?? [],
          channelIds: (args.channel_ids as string[] | undefined) ?? [],
          approved: args.approve !== false,
          forceResend: Boolean(args.force_resend),
          ignoreQuietAndThreshold: Boolean(args.ignore_quiet_and_threshold),
        });
      case "delivery_retry":
        return this.studio.delivery.retryDelivery(String(args.delivery_id));
      case "app_delivery_logs":
        return this.studio.delivery.listDeliveries(
          args.report_id as string | undefined,
          args.limit ? Number(args.limit) : 50
        );
      default:
        throw new HotspotError({
          code: "UNKNOWN_TOOL",
          message: `未实现的 MCP 工具: ${name}`,
          recovery: "agent",
          fix: "检查工具名是否正确。",
        });
    }
  }

  async handleJsonRpc(req: {
    jsonrpc?: string;
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
  }): Promise<Record<string, unknown> | null> {
    if (req.method === "notifications/initialized") {
      return null;
    }
    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "hotspot-studio", version: "1.1.0" },
        },
      };
    }
    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          tools: this.getTools().map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        },
      };
    }
    if (req.method === "tools/call") {
      const toolName = String(req.params?.name ?? "");
      const toolArgs = (req.params?.arguments as Record<string, unknown> | undefined) ?? {};
      try {
        const result = await this.dispatchTool(toolName, toolArgs);
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        const formatted = formatError(err);
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(formatted, null, 2) }],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  serveStdio(): void {
    const rl = readline.createInterface({ input: process.stdin, terminal: false });
    rl.on("line", async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const req = JSON.parse(trimmed);
        const resp = await this.handleJsonRpc(req);
        if (resp) {
          process.stdout.write(JSON.stringify(resp) + "\n");
        }
      } catch (err) {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32700,
              message: err instanceof Error ? err.message : "Parse error",
            },
          }) + "\n"
        );
      }
    });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const modeArg = process.argv.find((a) => a.startsWith("--mode="));
  const mode = (modeArg ? modeArg.split("=")[1] : "agent") as McpMode;
  const dataHomeArg = process.argv.find((a) => a.startsWith("--data-home="));
  const dataHome = dataHomeArg ? dataHomeArg.split("=")[1] : undefined;
  const studio = new HotspotStudio({ dataHome });
  const server = new HotspotMcpServer(studio, mode);
  server.serveStdio();
}
