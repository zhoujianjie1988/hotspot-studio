import crypto from "node:crypto";
import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { HotspotError } from "../errors.js";
import { runInTransaction } from "../storage/db.js";
import { assertPathInside } from "../storage/paths.js";
import type { SecretVault } from "../storage/secrets.js";
import {
  DirectionBindingSchema,
  SignalInputSchema,
  TemplateIdSchema,
  type DirectionBinding,
  type ReportRecord,
  type RunRecord,
  type SignalInput,
  type SignalRecord,
  type SkillRunResult,
  type TaskRecord,
  type TemplateId,
} from "../types.js";
import type { DirectionService } from "./directions.js";
import type { SkillRegistryService } from "./skills.js";
import {
  BUILTIN_TEMPLATES,
  EDITORIAL_GUIDELINES,
  type TemplateService,
} from "./templates.js";
import { computeFingerprint, convergeSignals, type ConvergedCluster } from "./convergence.js";
import { runSkillAdapter, type ExecCliLike, type FetchLike } from "../adapters/runner.js";

export class TaskRunService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly directions: DirectionService,
    private readonly skills: SkillRegistryService,
    private readonly secrets: SecretVault,
    private readonly exportsDir: string,
    private readonly templates?: TemplateService
  ) {}

  private mapTask(row: Record<string, unknown>): TaskRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      direction_bindings: JSON.parse(String(row.direction_bindings_json)) as DirectionBinding[],
      schedule_type: row.schedule_type as "cron" | "manual",
      cron_expr: String(row.cron_expr ?? ""),
      template_id: row.template_id as TemplateId,
      channel_ids: JSON.parse(String(row.channel_ids_json ?? "[]")) as string[],
      push_mode: row.push_mode as "auto" | "review_required",
      min_score_threshold: Number(row.min_score_threshold ?? 0),
      min_item_count: Number(row.min_item_count ?? 1),
      allow_quiet_override_score:
        row.allow_quiet_override_score === null || row.allow_quiet_override_score === undefined
          ? null
          : Number(row.allow_quiet_override_score),
      enabled: Number(row.enabled) === 1,
      orca_automation_id: row.orca_automation_id ? String(row.orca_automation_id) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private mapRun(row: Record<string, unknown>): RunRecord {
    return {
      id: String(row.id),
      task_id: String(row.task_id),
      trigger_type: row.trigger_type as RunRecord["trigger_type"],
      resolved_directions: JSON.parse(String(row.resolved_directions_json)),
      skill_results: JSON.parse(String(row.skill_results_json ?? "[]")),
      status: row.status as RunRecord["status"],
      prep_token: row.prep_token ? String(row.prep_token) : null,
      error_message: row.error_message ? String(row.error_message) : null,
      created_at: String(row.created_at),
      finished_at: row.finished_at ? String(row.finished_at) : null,
    };
  }

  private mapSignal(row: Record<string, unknown>): SignalRecord {
    return {
      id: String(row.id),
      run_id: String(row.run_id),
      skill_id: String(row.skill_id),
      title: String(row.title),
      summary: String(row.summary ?? ""),
      url: String(row.url ?? ""),
      source_ref: String(row.source_ref ?? ""),
      published_at: String(row.published_at ?? ""),
      sample_type: row.sample_type as SignalRecord["sample_type"],
      fingerprint: String(row.fingerprint),
      cluster_id: String(row.cluster_id ?? ""),
      score: Number(row.score ?? 0),
      resonance_count: Number(row.resonance_count ?? 1),
      delta_tag: row.delta_tag as SignalRecord["delta_tag"],
      raw_snapshot_ref: String(row.raw_snapshot_ref ?? ""),
      created_at: String(row.created_at),
    };
  }

  private mapReport(row: Record<string, unknown>): ReportRecord {
    return {
      id: String(row.id),
      run_id: String(row.run_id),
      task_id: String(row.task_id),
      template_id: row.template_id as TemplateId,
      title: String(row.title),
      summary_3lines: JSON.parse(String(row.summary_3lines_json ?? "[]")),
      content_md: String(row.content_md),
      feishu_card: JSON.parse(String(row.feishu_card_json ?? "{}")),
      cited_signal_ids: JSON.parse(String(row.cited_signal_ids_json ?? "[]")),
      top_score: Number(row.top_score ?? 0),
      item_count: Number(row.item_count ?? 0),
      user_notes: String(row.user_notes ?? ""),
      review_status: row.review_status as ReportRecord["review_status"],
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listTasks(): TaskRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM tasks ORDER BY updated_at DESC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTask(r));
  }

  getTask(idOrName: string): TaskRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM tasks WHERE id = ? OR name = ?`)
      .get(idOrName, idOrName) as Record<string, unknown> | undefined;
    return row ? this.mapTask(row) : null;
  }

  saveTask(input: {
    id?: string;
    name: string;
    direction_bindings: DirectionBinding[];
    schedule_type?: "cron" | "manual";
    cron_expr?: string;
    template_id?: TemplateId;
    channel_ids?: string[];
    push_mode?: "auto" | "review_required";
    min_score_threshold?: number;
    min_item_count?: number;
    allow_quiet_override_score?: number | null;
    enabled?: boolean;
  }): { task: TaskRecord; created: boolean } {
    if (!input.direction_bindings || input.direction_bindings.length === 0) {
      throw new HotspotError({
        code: "INVALID_TASK_CONFIG",
        message: "汇报任务至少需要绑定 1 个分析方向。",
        recovery: "agent",
        fix: "在 direction_bindings 中传入至少 1 个有效方向 ID。",
      });
    }
    const bindings = input.direction_bindings.map((b) => DirectionBindingSchema.parse(b));
    for (const b of bindings) {
      const dir = this.directions.getByIdOrSlug(b.direction_id);
      if (!dir) {
        throw new HotspotError({
          code: "DIRECTION_NOT_FOUND",
          message: `任务绑定的方向不存在: ${b.direction_id}`,
          recovery: "agent",
          fix: "先创建方向或调用 direction_list 获取有效方向 ID。",
        });
      }
      b.direction_id = dir.id;
      if (b.version_mode === "pinned") {
        if (!b.pinned_version || !this.directions.getVersion(dir.id, b.pinned_version)) {
          throw new HotspotError({
            code: "DIRECTION_VERSION_NOT_FOUND",
            message: `方向 ${dir.slug} 不存在锁定版本 v${b.pinned_version}`,
            recovery: "agent",
            fix: "检查 direction_versions 并设置有效 pinned_version。",
          });
        }
      }
    }

    const templateId = TemplateIdSchema.parse(input.template_id ?? "brief_3min");
    const resolvedTpl =
      this.templates?.get(templateId) ??
      (Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, templateId)
        ? BUILTIN_TEMPLATES[templateId]
        : null);
    if (!resolvedTpl) {
      throw new HotspotError({
        code: "TEMPLATE_NOT_FOUND",
        message: `未找到输出模板: ${templateId}`,
        recovery: "agent",
        fix: "请调用 template_list 查看可用内置及自定义模板 ID。",
      });
    }
    const now = new Date().toISOString();
    const existing = input.id ? this.getTask(input.id) : this.getTask(input.name);

    if (!existing) {
      const id = `tsk_${crypto.randomBytes(6).toString("hex")}`;
      this.db
        .prepare(
          `INSERT INTO tasks (
            id, name, direction_bindings_json, schedule_type, cron_expr, template_id,
            channel_ids_json, push_mode, min_score_threshold, min_item_count,
            allow_quiet_override_score, enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.name.trim(),
          JSON.stringify(bindings),
          input.schedule_type ?? "manual",
          input.cron_expr ?? "",
          templateId,
          JSON.stringify(input.channel_ids ?? []),
          input.push_mode ?? "review_required",
          input.min_score_threshold ?? 0,
          input.min_item_count ?? 1,
          input.allow_quiet_override_score ?? null,
          input.enabled === false ? 0 : 1,
          now,
          now
        );
      return { task: this.getTask(id)!, created: true };
    }

    this.db
      .prepare(
        `UPDATE tasks
         SET name = ?, direction_bindings_json = ?, schedule_type = ?, cron_expr = ?,
             template_id = ?, channel_ids_json = ?, push_mode = ?, min_score_threshold = ?,
             min_item_count = ?, allow_quiet_override_score = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        input.name.trim(),
        JSON.stringify(bindings),
        input.schedule_type ?? existing.schedule_type,
        input.cron_expr ?? existing.cron_expr,
        templateId,
        JSON.stringify(input.channel_ids ?? existing.channel_ids),
        input.push_mode ?? existing.push_mode,
        input.min_score_threshold ?? existing.min_score_threshold,
        input.min_item_count ?? existing.min_item_count,
        input.allow_quiet_override_score === undefined
          ? existing.allow_quiet_override_score
          : input.allow_quiet_override_score,
        input.enabled === undefined ? (existing.enabled ? 1 : 0) : input.enabled ? 1 : 0,
        now,
        existing.id
      );
    return { task: this.getTask(existing.id)!, created: false };
  }

  setTaskEnabled(taskIdOrName: string, enabled: boolean): TaskRecord {
    const existing = this.getTask(taskIdOrName);
    if (!existing) {
      throw new HotspotError({
        code: "TASK_NOT_FOUND",
        message: `未找到汇报任务: ${taskIdOrName}`,
        recovery: "agent",
        fix: "请调用 task_list 获取有效的任务 ID。",
      });
    }
    this.db
      .prepare(`UPDATE tasks SET enabled = ?, updated_at = ? WHERE id = ?`)
      .run(enabled ? 1 : 0, new Date().toISOString(), existing.id);
    return this.getTask(existing.id)!;
  }

  deleteTask(taskIdOrName: string): boolean {
    const existing = this.getTask(taskIdOrName);
    if (!existing) return false;
    const res = this.db.prepare(`DELETE FROM tasks WHERE id = ?`).run(existing.id);
    return Number(res.changes ?? 0) > 0;
  }

  getRun(runId: string): RunRecord | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(runId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRun(row) : null;
  }

  listRuns(taskId?: string, limit = 30): RunRecord[] {
    const rows = taskId
      ? (this.db
          .prepare(`SELECT * FROM runs WHERE task_id = ? ORDER BY created_at DESC LIMIT ?`)
          .all(taskId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM runs ORDER BY created_at DESC LIMIT ?`)
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapRun(r));
  }

  getSignalsForRun(runId: string): SignalRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM signals WHERE run_id = ? ORDER BY resonance_count DESC, score DESC`)
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSignal(r));
  }

  private getPreviousClustersForTask(taskId: string, excludeRunId: string) {
    const prevRun = this.db
      .prepare(
        `SELECT id FROM runs
         WHERE task_id = ? AND status = 'committed' AND id != ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(taskId, excludeRunId) as { id: string } | undefined;
    if (!prevRun) return [];

    const prevSignals = this.getSignalsForRun(prevRun.id);
    const byCluster = new Map<string, { headline: string; score: number; resonance_count: number }>();
    for (const sig of prevSignals) {
      if (!byCluster.has(sig.cluster_id)) {
        byCluster.set(sig.cluster_id, {
          headline: sig.title,
          score: sig.score,
          resonance_count: sig.resonance_count,
        });
      }
    }
    return [...byCluster.values()];
  }

  private reconvergeRun(runId: string): ConvergedCluster[] {
    const run = this.getRun(runId);
    if (!run) {
      throw new HotspotError({
        code: "RUN_NOT_FOUND",
        message: `未找到运行批次: ${runId}`,
        recovery: "agent",
        fix: "检查 run_id 是否有效。",
      });
    }
    const rawSignals = this.getSignalsForRun(runId);
    const prevClusters = this.getPreviousClustersForTask(run.task_id, runId);
    const { updatedSignals, clusters } = convergeSignals({
      signals: rawSignals,
      directions: run.resolved_directions.map((d) => d.config),
      previousClusters: prevClusters,
    });

    const updateStmt = this.db.prepare(
      `UPDATE signals
       SET cluster_id = ?, score = ?, resonance_count = ?, delta_tag = ?
       WHERE id = ?`
    );
    const keepIds = new Set(updatedSignals.map((s) => s.id));
    runInTransaction(this.db, () => {
      for (const s of rawSignals) {
        if (!keepIds.has(s.id)) {
          this.db.prepare(`DELETE FROM signals WHERE id = ?`).run(s.id);
        }
      }
      for (const s of updatedSignals) {
        updateStmt.run(s.cluster_id, s.score, s.resonance_count, s.delta_tag, s.id);
      }
    });
    return clusters;
  }

  async triggerRun(params: {
    taskIdOrName: string;
    triggerType?: "schedule" | "manual" | "rerun";
    fetchImpl?: FetchLike;
    execCliImpl?: ExecCliLike;
  }): Promise<{ run: RunRecord; clusters: ConvergedCluster[] }> {
    const task = this.getTask(params.taskIdOrName);
    if (!task) {
      throw new HotspotError({
        code: "TASK_NOT_FOUND",
        message: `未找到汇报任务: ${params.taskIdOrName}`,
        recovery: "agent",
        fix: "先调用 task_list 查看已有任务 ID 或名称。",
      });
    }

    const resolvedDirections: RunRecord["resolved_directions"] = [];
    const skillSlugSet = new Set<string>();

    for (const binding of task.direction_bindings) {
      const dir = this.directions.getByIdOrSlug(binding.direction_id);
      if (!dir) {
        throw new HotspotError({
          code: "DIRECTION_NOT_FOUND",
          message: `方向不存在: ${binding.direction_id}`,
          recovery: "user",
          fix: "请检查该任务绑定的方向配置。",
        });
      }
      const verNum =
        binding.version_mode === "pinned" && binding.pinned_version
          ? binding.pinned_version
          : dir.current_version;
      const ver = this.directions.getVersion(dir.id, verNum);
      if (!ver) {
        throw new HotspotError({
          code: "DIRECTION_VERSION_NOT_FOUND",
          message: `方向 ${dir.slug} 不存在版本 v${verNum}`,
          recovery: "user",
          fix: "更新任务绑定到有效版本号。",
        });
      }
      resolvedDirections.push({
        direction_id: dir.id,
        slug: dir.slug,
        name: dir.name,
        version: ver.version,
        config: ver.config,
      });
      for (const slug of ver.config.skill_slugs) skillSlugSet.add(slug);
    }

    const now = new Date();
    const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 12);
    const runId = `run_${stamp}_${crypto.randomBytes(3).toString("hex")}`;
    const createdAt = now.toISOString();

    this.db
      .prepare(
        `INSERT INTO runs (id, task_id, trigger_type, resolved_directions_json, skill_results_json, status, created_at)
         VALUES (?, ?, ?, ?, '[]', 'collecting', ?)`
      )
      .run(
        runId,
        task.id,
        params.triggerType ?? "manual",
        JSON.stringify(resolvedDirections),
        createdAt
      );

    // Run each bound skill with independent isolation
    const mergedDirectionConfig = {
      ...resolvedDirections[0]!.config,
      keywords: Array.from(new Set(resolvedDirections.flatMap((d) => d.config.keywords))),
      rss_feeds: resolvedDirections.flatMap((d) => d.config.rss_feeds),
    };

    const skillResults: SkillRunResult[] = [];
    const insertSignal = this.db.prepare(
      `INSERT INTO signals (
        id, run_id, skill_id, title, summary, url, source_ref, published_at,
        sample_type, fingerprint, cluster_id, score, resonance_count, delta_tag,
        raw_snapshot_ref, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 1, 'new', ?, ?)`
    );

    await Promise.all(
      [...skillSlugSet].map(async (slug) => {
        const skill = this.skills.getByIdOrSlug(slug);
        if (!skill) {
          skillResults.push({
            skill_id: slug,
            skill_slug: slug,
            status: "error",
            item_count: 0,
            duration_ms: 0,
            error: `Skill "${slug}" 未在 Skill 管理模块中登记`,
          });
          return;
        }
        const out = await runSkillAdapter({
          skill,
          directionConfig: mergedDirectionConfig,
          fetchImpl: params.fetchImpl,
          execCliImpl: params.execCliImpl,
        });
        skillResults.push(out.result);

        let snapshotRef = "";
        if (out.rawPayload) {
          snapshotRef = this.skills.saveRawSnapshot(runId, skill.slug, out.rawPayload);
        }
        for (const raw of out.signals) {
          const parsed = SignalInputSchema.parse(raw);
          const sigId = `sig_${crypto.randomBytes(6).toString("hex")}`;
          const fp = computeFingerprint(parsed.title, parsed.url);
          insertSignal.run(
            sigId,
            runId,
            skill.id,
            parsed.title.trim(),
            parsed.summary.trim(),
            parsed.url.trim(),
            parsed.source_ref.trim(),
            parsed.published_at.trim(),
            parsed.sample_type,
            fp,
            snapshotRef,
            createdAt
          );
        }
      })
    );

    this.db
      .prepare(`UPDATE runs SET skill_results_json = ? WHERE id = ?`)
      .run(JSON.stringify(skillResults), runId);

    const clusters = this.reconvergeRun(runId);
    return { run: this.getRun(runId)!, clusters };
  }

  ingestSkillOutput(params: {
    runId: string;
    skillIdOrSlug: string;
    signals: SignalInput[];
    rawText?: string;
  }): { inserted: number; clusters: ConvergedCluster[] } {
    const run = this.getRun(params.runId);
    if (!run) {
      throw new HotspotError({
        code: "RUN_NOT_FOUND",
        message: `未找到运行批次: ${params.runId}`,
        recovery: "agent",
        fix: "先调用 task_trigger 创建批次，再使用返回的 run_id 注入信号。",
      });
    }
    if (run.status === "committed") {
      throw new HotspotError({
        code: "RUN_ALREADY_COMMITTED",
        message: `批次 ${run.id} 已完成并不可变，禁止追加信号。`,
        recovery: "agent",
        fix: "请调用 task_trigger 重新创建新的运行批次。",
      });
    }
    const skill = this.skills.getByIdOrSlug(params.skillIdOrSlug);
    if (!skill) {
      throw new HotspotError({
        code: "SKILL_NOT_FOUND",
        message: `未登记的上游 Skill: ${params.skillIdOrSlug}`,
        recovery: "agent",
        fix: "先调用 skill_register 登记该 Skill。",
      });
    }

    const now = new Date().toISOString();
    const snapshotRef = this.skills.saveRawSnapshot(
      run.id,
      skill.slug,
      params.rawText || JSON.stringify(params.signals, null, 2)
    );

    const insertSignal = this.db.prepare(
      `INSERT INTO signals (
        id, run_id, skill_id, title, summary, url, source_ref, published_at,
        sample_type, fingerprint, cluster_id, score, resonance_count, delta_tag,
        raw_snapshot_ref, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 1, 'new', ?, ?)`
    );

    let inserted = 0;
    for (const raw of params.signals) {
      const parsed = SignalInputSchema.parse(raw);
      const sigId = `sig_${crypto.randomBytes(6).toString("hex")}`;
      const fp = computeFingerprint(parsed.title, parsed.url);
      insertSignal.run(
        sigId,
        run.id,
        skill.id,
        parsed.title.trim(),
        parsed.summary.trim(),
        parsed.url.trim(),
        parsed.source_ref.trim(),
        parsed.published_at.trim(),
        parsed.sample_type,
        fp,
        snapshotRef,
        now
      );
      inserted++;
    }

    const updatedResults = run.skill_results.filter((r) => r.skill_id !== skill.id);
    updatedResults.push({
      skill_id: skill.id,
      skill_slug: skill.slug,
      status: "ok",
      item_count: inserted,
      duration_ms: 0,
    });
    this.db
      .prepare(`UPDATE runs SET skill_results_json = ? WHERE id = ?`)
      .run(JSON.stringify(updatedResults), run.id);

    const clusters = this.reconvergeRun(run.id);
    return { inserted, clusters };
  }

  prepareRunContext(runId: string) {
    const run = this.getRun(runId);
    if (!run) {
      throw new HotspotError({
        code: "RUN_NOT_FOUND",
        message: `未找到运行批次: ${runId}`,
        recovery: "agent",
        fix: "先通过 task_trigger 获取合法 run_id。",
      });
    }
    const task = this.getTask(run.task_id)!;
    const clusters = this.reconvergeRun(run.id);
    const allSignals = this.getSignalsForRun(run.id);
    const validSignalIds = allSignals.map((s) => s.id);
    const prepToken = `prep_${crypto.randomBytes(12).toString("hex")}`;

    this.db
      .prepare(`UPDATE runs SET status = 'prepared', prep_token = ? WHERE id = ?`)
      .run(prepToken, run.id);

    const okCount = run.skill_results.filter((r) => r.status === "ok").length;
    const totalCount = run.skill_results.length;
    const failedSkills = run.skill_results
      .filter((r) => r.status !== "ok" && r.status !== "skipped")
      .map((r) => `${r.skill_slug}(${r.status})`);

    const sourceHealthSummary =
      failedSkills.length === 0
        ? `${okCount}/${totalCount} 源成功`
        : `${okCount}/${totalCount} 源成功，未纳入：${failedSkills.join("、")}`;

    const deltaLabelMap: Record<string, string> = {
      new: "新冒头",
      rising: "持续升温",
      steady: "持续关注",
      cooling: "热度退潮",
    };

    const resolvedTemplate =
      this.templates?.get(task.template_id) ??
      BUILTIN_TEMPLATES[task.template_id] ??
      BUILTIN_TEMPLATES.brief_3min!;

    const toneLabelMap: Record<string, string> = {
      plain: "大白话直给（结论先行、不说空话）",
      executive: "专业简报（客观克制、数据优先）",
      spoken: "口语播报（自然顺口、适合口播与分享）",
    };
    const densityLabelMap: Record<string, string> = {
      compact: "精简（每方向 Top 3 条重点）",
      standard: "标准（每方向 Top 5 条重点）",
      deep: "深度拆解（含脉络、正反观点与影响）",
    };

    return {
      run_id: run.id,
      task_id: task.id,
      task_name: task.name,
      prep_token: prepToken,
      template: {
        ...resolvedTemplate,
        tone_label_zh: toneLabelMap[resolvedTemplate.tone ?? "plain"] ?? "大白话直给",
        density_label_zh: densityLabelMap[resolvedTemplate.density ?? "standard"] ?? "标准",
      },
      editorial_rules: EDITORIAL_GUIDELINES,
      resolved_directions: run.resolved_directions.map((d) => ({
        slug: d.slug,
        name: d.name,
        version: d.version,
        domain: d.config.domain,
        keywords: d.config.keywords,
        exclude_keywords: d.config.exclude_keywords ?? [],
        analysis_focus:
          d.config.analysis_focus?.trim() ||
          d.config.output_style?.custom_instructions?.trim() ||
          "",
      })),
      source_health_summary: sourceHealthSummary,
      source_health_display_note:
        "工作台顶部已自动展示信源覆盖状态，严禁把源健康披露或失败信源技术名写入 summary_3lines。",
      skill_results: run.skill_results,
      valid_signal_ids: validSignalIds,
      clusters: clusters.map((c) => ({
        cluster_id: c.cluster_id,
        headline: c.headline,
        score: c.score,
        resonance_count: c.resonance_count,
        delta_tag: c.delta_tag,
        delta_label_zh: deltaLabelMap[c.delta_tag] ?? "持续关注",
        signals: c.signals.map((s) => ({
          id: s.id,
          skill_id: s.skill_id,
          title: s.title,
          summary: s.summary,
          url: s.url,
          source_ref: s.source_ref,
          published_at: s.published_at,
          sample_type: s.sample_type,
        })),
      })),
    };
  }

  private validateReportReadability(params: {
    title: string;
    summary_3lines: string[];
    content_md: string;
  }): void {
    const stripMdUrls = (text: string) => text.replace(/\]\((https?:\/\/[^)\s]+)\)/gi, "](url)");
    const proseWithoutUrls = stripMdUrls(
      `${params.title}\n${params.summary_3lines.join("\n")}\n${params.content_md}`
    );

    const issues: string[] = [];

    const leakedSigMatch = proseWithoutUrls.match(/\bsig_[a-z0-9]{6,}\b/i);
    if (leakedSigMatch) {
      issues.push(
        `标题/速览/正文中混入了内部信号编号（如 ${leakedSigMatch[0]}）；信号溯源只需放进 cited_signal_ids 参数，正文请删除所有 sig_xxx，改为末尾「参考来源」一行中文链接。`
      );
    }

    const leakedSlugMatch = proseWithoutUrls.match(
      /[（(]\s*[a-z0-9]+(?:-[a-z0-9]+)*@v\d+\s*[)）]/i
    );
    if (leakedSlugMatch) {
      issues.push(
        `标题或正文中混入了内部方向代号（${leakedSlugMatch[0]}），请改为自然中文方向名（如「股市热点」「科技与 AI」）。`
      );
    }

    const leakedDeltaMatch = proseWithoutUrls.match(
      /(?:[\u4e00-\u9fff】》」"'）)]\s*[（(]\s*(?:steady|rising|cooling|new)\s*[)）]|（\s*(?:steady|rising|cooling|new)\s*）)/i
    );
    if (leakedDeltaMatch) {
      issues.push(
        `正文中混入了英文内部状态标签（${leakedDeltaMatch[0].trim()}），请改为中文表述或删除。`
      );
    }

    const summaryDiagRe =
      /(源健康披露|builtin-rss-hotlist|last30days-cn|horizon-radar|deepxiv-cli|未纳入[:：]|原生搜索降级)/i;
    const summaryText = params.summary_3lines.join("\n");
    const diagMatch = summaryText.match(summaryDiagRe);
    if (diagMatch) {
      issues.push(
        `summary_3lines 中夹杂了系统/爬虫运维信息（${diagMatch[0]}）；3 行速览只写面向读者的核心新闻结论，信源覆盖已由工作台顶部状态条自动展示。`
      );
    }

    const MAX_SUMMARY_LINE_CHARS = 90;
    const longLineIdx = params.summary_3lines.findIndex((line) => {
      const visible = line.replace(/\*\*/g, "").trim();
      return visible.length > MAX_SUMMARY_LINE_CHARS;
    });
    if (longLineIdx !== -1) {
      const visibleLen = params.summary_3lines[longLineIdx]!.replace(/\*\*/g, "").trim().length;
      issues.push(
        `summary_3lines 第 ${longLineIdx + 1} 条过长（${visibleLen} 字，上限 ${MAX_SUMMARY_LINE_CHARS} 字）；请压缩为 1 句核心结论（建议 25–45 字，格式：主题词：一句话结论）。`
      );
    }

    if (issues.length > 0) {
      throw new HotspotError({
        code: "REPORT_READABILITY_VIOLATION",
        message: `报告未通过可读性质量门禁：\n- ${issues.join("\n- ")}`,
        recovery: "agent",
        fix: "请按 prepare_run_context 返回的 editorial_rules 改写为干净、大白话、无机器码的中文报告后重新调用 commit_report。",
        details: { issues },
      });
    }
  }

  commitReport(params: {
    runId: string;
    prepToken: string;
    title: string;
    summary_3lines: string[];
    content_md: string;
    cited_signal_ids: string[];
    feishu_card?: Record<string, unknown>;
  }): ReportRecord {
    const run = this.getRun(params.runId);
    if (!run) {
      throw new HotspotError({
        code: "RUN_NOT_FOUND",
        message: `未找到运行批次: ${params.runId}`,
        recovery: "agent",
        fix: "请提供有效的 run_id。",
      });
    }
    if (!run.prep_token || run.prep_token !== params.prepToken) {
      throw new HotspotError({
        code: "INVALID_PREP_TOKEN",
        message: "prep_token 无效或未先调用 prepare_run_context。",
        recovery: "agent",
        fix: `先调用 prepare_run_context("${run.id}") 获取最新 prep_token 再提交。`,
      });
    }

    const signals = this.getSignalsForRun(run.id);
    const validSet = new Set(signals.map((s) => s.id));
    const invalidIds = params.cited_signal_ids.filter((id) => !validSet.has(id));
    if (invalidIds.length > 0) {
      throw new HotspotError({
        code: "INVALID_SIGNAL_CITATION",
        message: `报告引用了不存在于当前批次的信号 ID: ${invalidIds.join(", ")}`,
        recovery: "agent",
        fix: "仅允许引用 prepare_run_context 返回的 valid_signal_ids 白名单中的信号 ID。",
        details: { invalidIds },
      });
    }

    const leakReason = this.secrets.detectLeak(
      `${params.title}\n${params.summary_3lines.join("\n")}\n${params.content_md}\n${JSON.stringify(params.feishu_card ?? {})}`
    );
    if (leakReason) {
      throw new HotspotError({
        code: "SECRET_LEAK_BLOCKED",
        message: `安全门禁拦截报告提交：${leakReason}`,
        recovery: "agent",
        fix: "移除报告中的明文 Webhook URL、Secret 或 API Key 后重新提交。",
      });
    }

    this.validateReportReadability({
      title: params.title,
      summary_3lines: params.summary_3lines,
      content_md: params.content_md,
    });

    const task = this.getTask(run.task_id)!;
    const topScore = signals.reduce((m, s) => Math.max(m, s.score), 0);
    const clusterSet = new Set(signals.map((s) => s.cluster_id).filter(Boolean));
    const itemCount = clusterSet.size || signals.length;
    const now = new Date().toISOString();

    const existing = this.getReportByRun(run.id);
    const reviewStatus: ReportRecord["review_status"] =
      task.push_mode === "review_required" ? "pending_review" : "not_required";

    const feishuCard = params.feishu_card ?? {};

    if (!existing) {
      const reportId = `rpt_${crypto.randomBytes(6).toString("hex")}`;
      runInTransaction(this.db, () => {
        this.db
          .prepare(
            `INSERT INTO reports (
              id, run_id, task_id, template_id, title, summary_3lines_json, content_md,
              feishu_card_json, cited_signal_ids_json, top_score, item_count,
              user_notes, review_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
          )
          .run(
            reportId,
            run.id,
            task.id,
            task.template_id,
            params.title.trim(),
            JSON.stringify(params.summary_3lines.slice(0, 5)),
            params.content_md,
            JSON.stringify(feishuCard),
            JSON.stringify(params.cited_signal_ids),
            topScore,
            itemCount,
            reviewStatus,
            now,
            now
          );
        this.db
          .prepare(`UPDATE runs SET status = 'committed', finished_at = ? WHERE id = ?`)
          .run(now, run.id);
      });
      return this.getReport(reportId)!;
    }

    // Preserve existing user_notes strictly!
    this.db
      .prepare(
        `UPDATE reports
         SET title = ?, summary_3lines_json = ?, content_md = ?, feishu_card_json = ?,
             cited_signal_ids_json = ?, top_score = ?, item_count = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        params.title.trim(),
        JSON.stringify(params.summary_3lines.slice(0, 5)),
        params.content_md,
        JSON.stringify(feishuCard),
        JSON.stringify(params.cited_signal_ids),
        topScore,
        itemCount,
        now,
        existing.id
      );
    return this.getReport(existing.id)!;
  }

  getReport(reportId: string): ReportRecord | null {
    const row = this.db.prepare(`SELECT * FROM reports WHERE id = ?`).get(reportId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapReport(row) : null;
  }

  getReportByRun(runId: string): ReportRecord | null {
    const row = this.db.prepare(`SELECT * FROM reports WHERE run_id = ?`).get(runId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapReport(row) : null;
  }

  listReports(taskId?: string, limit = 30): ReportRecord[] {
    const rows = taskId
      ? (this.db
          .prepare(`SELECT * FROM reports WHERE task_id = ? ORDER BY created_at DESC LIMIT ?`)
          .all(taskId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM reports ORDER BY created_at DESC LIMIT ?`)
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapReport(r));
  }

  updateUserNotes(reportId: string, notes: string): ReportRecord {
    const report = this.getReport(reportId);
    if (!report) {
      throw new HotspotError({
        code: "REPORT_NOT_FOUND",
        message: `未找到报告: ${reportId}`,
        recovery: "agent",
        fix: "请检查 report_id。",
      });
    }
    this.db
      .prepare(`UPDATE reports SET user_notes = ?, updated_at = ? WHERE id = ?`)
      .run(notes, new Date().toISOString(), report.id);
    return this.getReport(report.id)!;
  }

  setReportReviewStatus(
    reportId: string,
    reviewStatus: ReportRecord["review_status"]
  ): ReportRecord {
    const report = this.getReport(reportId);
    if (!report) {
      throw new HotspotError({
        code: "REPORT_NOT_FOUND",
        message: `未找到报告: ${reportId}`,
        recovery: "agent",
        fix: "请检查 report_id。",
      });
    }
    this.db
      .prepare(`UPDATE reports SET review_status = ?, updated_at = ? WHERE id = ?`)
      .run(reviewStatus, new Date().toISOString(), report.id);
    return this.getReport(report.id)!;
  }

  exportReportMarkdown(reportId: string): { filePath: string; content: string } {
    const report = this.getReport(reportId);
    if (!report) {
      throw new HotspotError({
        code: "REPORT_NOT_FOUND",
        message: `未找到报告: ${reportId}`,
        recovery: "agent",
        fix: "请检查 report_id。",
      });
    }
    const run = this.getRun(report.run_id);
    const dirSummary = (run?.resolved_directions ?? [])
      .map((d) => `${d.name} v${d.version}`)
      .join(" · ");

    const md = [
      `# ${report.title}`,
      ``,
      `> 覆盖方向：${dirSummary || "默认方向"} · 生成时间：${report.created_at.slice(0, 16).replace("T", " ")}`,
      ``,
      `## 今日 3 句速览`,
      ...report.summary_3lines.map((line) => `- ${line}`),
      ``,
      report.content_md,
      ...(report.user_notes.trim()
        ? [``, `---`, ``, `## 人工批注（USER_NOTES）`, ``, report.user_notes]
        : []),
      ``,
    ].join("\n");

    const fileName = `${report.id}_${report.run_id}.md`;
    const filePath = assertPathInside(this.exportsDir, fileName);
    fs.writeFileSync(filePath, md, { encoding: "utf8", mode: 0o600 });
    return { filePath, content: md };
  }

  exportReportHsFile(reportId: string): {
    filePath: string;
    content: string;
    report: ReportRecord;
  } {
    const report = this.getReport(reportId);
    if (!report) {
      throw new HotspotError({
        code: "REPORT_NOT_FOUND",
        message: `未找到报告: ${reportId}`,
        recovery: "agent",
        fix: "请检查 report_id。",
      });
    }
    const run = this.getRun(report.run_id);
    const task = this.getTask(report.task_id);
    const dirSummary = (run?.resolved_directions ?? [])
      .map((d) => `${d.name} v${d.version}`)
      .join(" · ");
    const safeTitle = report.title.replace(/"/g, '\\"');
    const safeTaskName = (task?.name ?? "").replace(/"/g, '\\"');

    const content = [
      `---`,
      `hotspot_studio: true`,
      `report_id: "${report.id}"`,
      `run_id: "${report.run_id}"`,
      `task_id: "${report.task_id}"`,
      `task_name: "${safeTaskName}"`,
      `title: "${safeTitle}"`,
      `directions: "${dirSummary}"`,
      `review_status: "${report.review_status}"`,
      `item_count: ${report.item_count}`,
      `top_score: ${report.top_score}`,
      `created_at: "${report.created_at}"`,
      `---`,
      ``,
      `# ${report.title}`,
      ``,
      `## 今日 3 句速览`,
      ...report.summary_3lines.map((line) => `- ${line}`),
      ``,
      report.content_md,
      ...(report.user_notes.trim()
        ? [``, `---`, ``, `## 人工批注（USER_NOTES）`, ``, report.user_notes]
        : []),
      ``,
    ].join("\n");

    const fileName = `${report.id}.hsreport.md`;
    const filePath = assertPathInside(this.exportsDir, fileName);
    fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
    return { filePath, content, report };
  }
}
