import type { DatabaseSync } from "node:sqlite";
import { resolveHomes, type ResolvedHomes } from "./storage/paths.js";
import { openDatabase } from "./storage/db.js";
import { SecretVault } from "./storage/secrets.js";
import { DirectionService } from "./domain/directions.js";
import { SkillRegistryService } from "./domain/skills.js";
import { TaskRunService } from "./domain/tasks-runs.js";
import { DeliveryService } from "./domain/delivery.js";
import { TemplateService } from "./domain/templates.js";

export class HotspotStudio {
  public readonly homes: ResolvedHomes;
  public readonly db: DatabaseSync;
  public readonly secrets: SecretVault;
  public readonly directions: DirectionService;
  public readonly skills: SkillRegistryService;
  public readonly templates: TemplateService;
  public readonly taskRuns: TaskRunService;
  public readonly delivery: DeliveryService;

  constructor(options?: { dataHome?: string; secretsHome?: string; seedDefaults?: boolean }) {
    this.homes = resolveHomes(options);
    this.db = openDatabase(this.homes.dbPath);
    this.secrets = new SecretVault(this.homes.secretsHome);
    this.directions = new DirectionService(this.db);
    this.skills = new SkillRegistryService(this.db, this.homes.rawSnapshotsDir);
    this.templates = new TemplateService(this.db);
    this.taskRuns = new TaskRunService(
      this.db,
      this.directions,
      this.skills,
      this.secrets,
      this.homes.exportsDir,
      this.templates
    );
    this.delivery = new DeliveryService(this.db, this.secrets, this.taskRuns);

    if (options?.seedDefaults !== false) {
      this.skills.seedPhase1Defaults();
    }
  }

  getOverview() {
    const directions = this.directions.list();
    const skills = this.skills.list();
    const channels = this.delivery.listChannels();
    const tasks = this.taskRuns.listTasks();
    const recentReports = this.taskRuns.listReports(undefined, 10);
    const pendingReviews = recentReports.filter((r) => r.review_status === "pending_review").length;
    const recentDeliveries = this.delivery.listDeliveries(undefined, 20);
    const failedDeliveries = recentDeliveries.filter((d) => d.status === "failed").length;

    return {
      data_home: this.homes.dataHome,
      counts: {
        directions: directions.length,
        skills_total: skills.length,
        skills_enabled: skills.filter((s) => s.enabled).length,
        channels_total: channels.length,
        tasks_total: tasks.length,
        reports_recent: recentReports.length,
        pending_reviews: pendingReviews,
        failed_deliveries: failedDeliveries,
      },
      templates: this.templates.list(),
      recent_reports: recentReports.map((r) => ({
        id: r.id,
        run_id: r.run_id,
        task_id: r.task_id,
        title: r.title,
        review_status: r.review_status,
        item_count: r.item_count,
        top_score: r.top_score,
        created_at: r.created_at,
      })),
    };
  }

  renderVisualCard(reportId: string): { report_id: string; html: string } {
    const report = this.taskRuns.getReport(reportId);
    if (!report) {
      throw new Error(`Report not found: ${reportId}`);
    }
    const run = this.taskRuns.getRun(report.run_id);
    const deliveries = this.delivery.listDeliveries(report.id);
    const channelNames = new Map(
      this.delivery.listChannels().map((c) => [c.id, c.name])
    );
    const esc = (s: string) =>
      s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const dirSummary = (run?.resolved_directions ?? [])
      .map((d) => `${d.name} v${d.version}`)
      .join(" · ");

    const statusLabelMap: Record<string, string> = {
      sent: "已发送",
      failed: "失败",
      skipped_quiet: "静默跳过",
      skipped_threshold: "门槛跳过",
    };

    const deliveryBadges =
      deliveries.length === 0
        ? report.review_status === "pending_review"
          ? `<span class="badge warn">⏸ 待人工审核确认推送</span>`
          : `<span class="badge">未推送</span>`
        : deliveries
            .map((d) => {
              const cls =
                d.status === "sent" ? "ok" : d.status === "failed" ? "err" : "warn";
              const chLabel = channelNames.get(d.channel_id) ?? d.channel_id;
              const stLabel = statusLabelMap[d.status] ?? d.status;
              return `<span class="badge ${cls}">${esc(chLabel)}：${esc(stLabel)}</span>`;
            })
            .join(" ");

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(report.title)}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;margin:0;padding:18px;background:#f8fafc;color:#0f172a;line-height:1.75;font-size:14px}
  .card{max-width:760px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:22px 24px;box-shadow:0 1px 3px rgba(15,23,42,.06)}
  h1{font-size:19px;margin:0 0 8px;line-height:1.4}
  .meta{font-size:12px;color:#475569;margin-bottom:12px}
  .summary{background:#eff6ff;border-left:4px solid #2563eb;padding:12px 14px;border-radius:8px;margin-bottom:16px}
  .summary ul{margin:6px 0 0;padding-left:18px}
  .summary li{margin:4px 0}
  .badge{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:#e2e8f0;color:#334155;margin-right:6px}
  .badge.ok{background:#dcfce7;color:#166534}.badge.warn{background:#fef3c7;color:#92400e}.badge.err{background:#fee2e2;color:#991b1b}
  details{border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;margin-top:12px}
  summary{cursor:pointer;font-weight:600;font-size:14px}
  pre{white-space:pre-wrap;font-family:inherit;font-size:14px;line-height:1.75;margin:10px 0 0}
</style>
</head>
<body>
  <div class="card">
    <h1>${esc(report.title)}</h1>
    <div class="meta">${esc(dirSummary || "默认方向")} · ${esc(report.created_at.slice(0, 16).replace("T", " "))}</div>
    <div style="margin-bottom:12px">${deliveryBadges}</div>
    <div class="summary">
      <strong>今日 3 句速览</strong>
      <ul>${report.summary_3lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    </div>
    <details open>
      <summary>报告正文（已核验 ${report.cited_signal_ids.length} 条信源）</summary>
      <pre>${esc(report.content_md)}</pre>
    </details>
    ${
      report.user_notes.trim()
        ? `<details open><summary>人工批注（USER_NOTES）</summary><pre>${esc(report.user_notes)}</pre></details>`
        : ""
    }
  </div>
</body>
</html>`;

    return { report_id: report.id, html };
  }

  close(): void {
    this.db.close();
  }
}
