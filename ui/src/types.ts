export interface TemplateItem {
  id: string;
  name: string;
  description: string;
  tone?: OutputTone;
  density?: OutputDensity;
  required_blocks?: string[];
  sections: string[];
  guidance: string;
  markdown_skeleton: string;
  is_builtin?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface OverviewData {
  data_home: string;
  counts: {
    directions: number;
    skills_total: number;
    skills_enabled: number;
    channels_total: number;
    tasks_total: number;
    reports_recent: number;
    pending_reviews: number;
    failed_deliveries: number;
  };
  templates: TemplateItem[];
}

export type OutputTone = "plain" | "executive" | "spoken";
export type OutputDensity = "compact" | "standard" | "deep";

export interface OutputStyleConfig {
  tone: OutputTone;
  density: OutputDensity;
  required_blocks: string[];
  custom_instructions: string;
}

export const DEFAULT_OUTPUT_STYLE: OutputStyleConfig = {
  tone: "plain",
  density: "standard",
  required_blocks: ["发生了什么", "有什么影响", "参考来源收底"],
  custom_instructions: "",
};

export const OUTPUT_BLOCK_OPTIONS = [
  "发生了什么",
  "有什么影响",
  "下一步关注",
  "正反观点",
  "参考来源收底",
] as const;

export function formatOutputTone(tone: string | undefined): string {
  switch (tone) {
    case "executive":
      return "专业简报";
    case "spoken":
      return "口语播报";
    case "plain":
    default:
      return "大白话直给";
  }
}

export function formatOutputDensity(density: string | undefined): string {
  switch (density) {
    case "compact":
      return "精简 (Top 3)";
    case "deep":
      return "深度拆解";
    case "standard":
    default:
      return "标准 (Top 5)";
  }
}

export interface DirectionItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  current_version: number;
  config: {
    domain: string;
    keywords: string[];
    exclude_keywords: string[];
    skill_slugs: string[];
    max_items_per_topic: number;
    default_template: string;
    analysis_focus?: string;
    output_style?: OutputStyleConfig;
    rss_feeds: Array<{ name: string; url: string }>;
  };
}

export interface DirectionVersion {
  version: number;
  change_note: string;
  sha256: string;
  created_at: string;
}

export interface SkillItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  adapter_type: string;
  domains: string[];
  auth_mode: string;
  timeout_sec: number;
  enabled: boolean;
  health_status: string;
  last_error: string | null;
}

export interface ChannelItem {
  id: string;
  name: string;
  channel_type: string;
  masked_endpoint: string;
  has_signing_secret: boolean;
  required_keyword: string;
  quiet_hours: { start: string; end: string } | null;
  enabled: boolean;
}

export interface TaskItem {
  id: string;
  name: string;
  direction_bindings: Array<{
    direction_id: string;
    version_mode: "latest" | "pinned";
    pinned_version?: number;
  }>;
  schedule_type: "cron" | "manual";
  cron_expr: string;
  template_id: string;
  channel_ids: string[];
  push_mode: "auto" | "review_required";
  min_score_threshold: number;
  min_item_count: number;
  enabled: boolean;
  orca_automation_id: string | null;
}

export interface ReportItem {
  id: string;
  run_id: string;
  task_id: string;
  template_id: string;
  title: string;
  summary_3lines: string[];
  content_md: string;
  cited_signal_ids: string[];
  top_score: number;
  item_count: number;
  user_notes: string;
  review_status: string;
  created_at: string;
}

export interface DeliveryItem {
  id: string;
  report_id: string;
  channel_id: string;
  status: string;
  attempt_count: number;
  http_status: number | null;
  remote_code: string | null;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface SignalItem {
  id: string;
  skill_id: string;
  title: string;
  url: string;
  source_ref: string;
  score: number;
  resonance_count: number;
  delta_tag: string;
}

export interface RunSkillResultItem {
  skill_slug: string;
  status: "ok" | "timeout" | "auth_required" | "error" | "skipped";
  item_count: number;
  duration_ms: number;
  error?: string;
}

export interface RunDetailItem {
  id: string;
  task_id: string;
  status: string;
  resolved_directions: Array<{
    direction_id: string;
    slug: string;
    name: string;
    version: number;
  }>;
  skill_results: RunSkillResultItem[];
  started_at: string;
  finished_at: string | null;
}

export function formatDeltaTag(tag: string): string {
  switch (tag) {
    case "new":
      return "新冒头";
    case "rising":
      return "持续升温";
    case "steady":
      return "持续关注";
    case "cooling":
      return "热度退潮";
    default:
      return tag || "关注";
  }
}

export function formatSkillRunStatus(status: string): {
  label: string;
  tone: "ok" | "warn" | "err" | "neutral";
} {
  switch (status) {
    case "ok":
      return { label: "正常", tone: "ok" };
    case "timeout":
      return { label: "超时", tone: "warn" };
    case "auth_required":
      return { label: "需登录", tone: "warn" };
    case "error":
      return { label: "异常", tone: "err" };
    case "skipped":
      return { label: "已跳过", tone: "neutral" };
    default:
      return { label: status || "未知", tone: "neutral" };
  }
}

export function splitSummaryLead(raw: string): { lead: string; rest: string } {
  const clean = raw.replace(/\*\*/g, "").trim();
  const match = /^([^：:]{2,18})[：:]\s*(.+)$/.exec(clean);
  if (!match) {
    return { lead: "", rest: clean };
  }
  return { lead: match[1]!.trim(), rest: match[2]!.trim() };
}

export function formatCreatedAt(raw: string | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  return raw.slice(0, 16).replace("T", " ");
}

export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function formatReviewStatus(status: string): {
  label: string;
  tone: "ok" | "warn" | "err" | "neutral";
} {
  switch (status) {
    case "pending_review":
      return { label: "待审核", tone: "warn" };
    case "approved":
      return { label: "已审核放行", tone: "ok" };
    case "rejected":
      return { label: "已驳回", tone: "err" };
    case "not_required":
      return { label: "自动直推", tone: "ok" };
    default:
      return { label: status || "未知", tone: "neutral" };
  }
}

export function formatChannelType(type: string): string {
  switch (type) {
    case "feishu_webhook":
      return "飞书 Webhook";
    case "generic_webhook":
      return "通用 Webhook";
    case "local_markdown":
      return "本地归档";
    default:
      return type;
  }
}

export function isExternalChannel(ch: Pick<ChannelItem, "channel_type">): boolean {
  return ch.channel_type !== "local_markdown";
}

export function formatDeliveryStatus(
  status: string,
  channelType?: string
): { label: string; tone: "ok" | "warn" | "err" } {
  switch (status) {
    case "sent":
      return {
        label: channelType === "local_markdown" ? "已归档" : "已发送",
        tone: "ok",
      };
    case "failed":
      return { label: "失败", tone: "err" };
    case "skipped_quiet":
      return { label: "静默跳过", tone: "warn" };
    case "skipped_threshold":
      return { label: "门槛跳过", tone: "warn" };
    default:
      return { label: status || "处理中", tone: "warn" };
  }
}

export interface ParsedHsFrontmatter {
  reportId: string;
  runId: string;
  taskId: string;
  taskName: string;
  title: string;
  directions: string;
  reviewStatus: string;
  createdAt: string;
  bodyMd: string;
}

export function parseHsReportFrontmatter(raw: string): ParsedHsFrontmatter {
  const result: ParsedHsFrontmatter = {
    reportId: "",
    runId: "",
    taskId: "",
    taskName: "",
    title: "",
    directions: "",
    reviewStatus: "",
    createdAt: "",
    bodyMd: raw,
  };
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return result;
  const fmBlock = match[1] ?? "";
  result.bodyMd = (match[2] ?? "").trimStart();

  const readVal = (key: string): string => {
    const lineRe = new RegExp(`^${key}:\\s*(.*)$`, "m");
    const m = lineRe.exec(fmBlock);
    if (!m) return "";
    let v = (m[1] ?? "").trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1).replace(/\\"/g, '"');
    }
    return v;
  };

  result.reportId = readVal("report_id");
  result.runId = readVal("run_id");
  result.taskId = readVal("task_id");
  result.taskName = readVal("task_name");
  result.title = readVal("title");
  result.directions = readVal("directions");
  result.reviewStatus = readVal("review_status");
  result.createdAt = readVal("created_at");
  return result;
}
