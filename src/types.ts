import { z } from "zod";

export const BUILTIN_TEMPLATE_IDS = [
  "brief_3min",
  "deep_weekly",
  "hotspot_script",
  "comparison_matrix",
] as const;

export const TemplateIdSchema = z.string().min(1).max(64).default("brief_3min");
export type TemplateId = string;

export const OutputToneSchema = z.enum(["plain", "executive", "spoken"]).default("plain");
export type OutputTone = z.infer<typeof OutputToneSchema>;

export const OutputDensitySchema = z.enum(["compact", "standard", "deep"]).default("standard");
export type OutputDensity = z.infer<typeof OutputDensitySchema>;

export const DEFAULT_OUTPUT_STYLE = {
  tone: "plain" as OutputTone,
  density: "standard" as OutputDensity,
  required_blocks: ["发生了什么", "有什么影响", "参考来源收底"],
  custom_instructions: "",
};

export const OutputStyleSchema = z.object({
  tone: OutputToneSchema,
  density: OutputDensitySchema,
  required_blocks: z
    .array(z.string().min(1))
    .default(["发生了什么", "有什么影响", "参考来源收底"]),
  custom_instructions: z.string().default(""),
});
export type OutputStyleConfig = z.infer<typeof OutputStyleSchema>;

export const DirectionConfigSchema = z.object({
  domain: z.string().min(1).default("general"),
  keywords: z.array(z.string().min(1)).default([]),
  exclude_keywords: z.array(z.string().min(1)).default([]),
  skill_slugs: z.array(z.string().min(1)).default(["builtin-rss-hotlist"]),
  scoring_rubric: z
    .object({
      relevance_weight: z.number().min(0).max(10).default(4),
      resonance_weight: z.number().min(0).max(10).default(3.5),
      freshness_weight: z.number().min(0).max(10).default(2.5),
    })
    .default({ relevance_weight: 4, resonance_weight: 3.5, freshness_weight: 2.5 }),
  max_items_per_topic: z.number().int().min(1).max(20).default(3),
  default_template: TemplateIdSchema.default("brief_3min"),
  analysis_focus: z.string().default(""),
  output_style: OutputStyleSchema.default(DEFAULT_OUTPUT_STYLE),
  rss_feeds: z
    .array(
      z.object({
        name: z.string().min(1),
        url: z.string().url(),
      })
    )
    .default([]),
});

export type DirectionConfig = z.infer<typeof DirectionConfigSchema>;

export interface DirectionRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  current_version: number;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
  config: DirectionConfig;
}

export interface DirectionVersionRecord {
  id: string;
  direction_id: string;
  version: number;
  config: DirectionConfig;
  change_note: string;
  sha256: string;
  created_at: string;
}

export const AdapterTypeSchema = z.enum([
  "builtin_rss",
  "cli",
  "mcp",
  "agent_skill",
  "manual_import",
]);
export type AdapterType = z.infer<typeof AdapterTypeSchema>;

export const AuthModeSchema = z.enum(["none", "api_key", "account_login"]);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const HealthStatusSchema = z.enum([
  "healthy",
  "degraded",
  "auth_required",
  "error",
  "unknown",
]);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const SampleTypeSchema = z.enum([
  "hotlist",
  "rss",
  "api",
  "logged_in",
  "public_search",
  "manual",
]);
export type SampleType = z.infer<typeof SampleTypeSchema>;

export const SignalInputSchema = z.object({
  title: z.string().min(1),
  summary: z.string().default(""),
  url: z.string().default(""),
  source_ref: z.string().default(""),
  published_at: z.string().default(""),
  sample_type: SampleTypeSchema.default("api"),
});
export type SignalInput = z.infer<typeof SignalInputSchema>;

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  adapter_type: AdapterType;
  domains: string[];
  auth_mode: AuthMode;
  command_spec: Record<string, unknown>;
  timeout_sec: number;
  enabled: boolean;
  health_status: HealthStatus;
  last_health_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export const ChannelTypeSchema = z.enum([
  "feishu_webhook",
  "generic_webhook",
  "local_markdown",
]);
export type ChannelType = z.infer<typeof ChannelTypeSchema>;

export const QuietHoursSchema = z
  .object({
    start: z.string().regex(/^\d{2}:\d{2}$/),
    end: z.string().regex(/^\d{2}:\d{2}$/),
  })
  .nullable();
export type QuietHours = z.infer<typeof QuietHoursSchema>;

export interface ChannelRecord {
  id: string;
  name: string;
  channel_type: ChannelType;
  secret_ref: string | null;
  masked_endpoint: string;
  has_signing_secret: boolean;
  required_keyword: string;
  quiet_hours: QuietHours;
  extra_config: Record<string, unknown>;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export const DirectionBindingSchema = z.object({
  direction_id: z.string().min(1),
  version_mode: z.enum(["latest", "pinned"]).default("latest"),
  pinned_version: z.number().int().min(1).optional(),
});
export type DirectionBinding = z.infer<typeof DirectionBindingSchema>;

export interface TaskRecord {
  id: string;
  name: string;
  direction_bindings: DirectionBinding[];
  schedule_type: "cron" | "manual";
  cron_expr: string;
  template_id: TemplateId;
  channel_ids: string[];
  push_mode: "auto" | "review_required";
  min_score_threshold: number;
  min_item_count: number;
  allow_quiet_override_score: number | null;
  enabled: boolean;
  orca_automation_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SkillRunResult {
  skill_id: string;
  skill_slug: string;
  status: "ok" | "timeout" | "auth_required" | "error" | "skipped" | "pending_agent";
  item_count: number;
  duration_ms: number;
  error?: string;
}

export interface RunRecord {
  id: string;
  task_id: string;
  trigger_type: "schedule" | "manual" | "rerun";
  resolved_directions: Array<{
    direction_id: string;
    slug: string;
    name: string;
    version: number;
    config: DirectionConfig;
  }>;
  skill_results: SkillRunResult[];
  status: "collecting" | "prepared" | "committed" | "failed";
  prep_token: string | null;
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SignalRecord {
  id: string;
  run_id: string;
  skill_id: string;
  title: string;
  summary: string;
  url: string;
  source_ref: string;
  published_at: string;
  sample_type: SampleType;
  fingerprint: string;
  cluster_id: string;
  score: number;
  resonance_count: number;
  delta_tag: "new" | "rising" | "steady" | "cooling";
  raw_snapshot_ref: string;
  created_at: string;
}

export interface ReportRecord {
  id: string;
  run_id: string;
  task_id: string;
  template_id: TemplateId;
  title: string;
  summary_3lines: string[];
  content_md: string;
  feishu_card: Record<string, unknown>;
  cited_signal_ids: string[];
  top_score: number;
  item_count: number;
  user_notes: string;
  review_status: "not_required" | "pending_review" | "approved" | "rejected";
  created_at: string;
  updated_at: string;
}

export interface DeliveryRecord {
  id: string;
  report_id: string;
  channel_id: string;
  idempotency_key: string;
  attempt_count: number;
  status: "pending" | "sent" | "skipped_quiet" | "skipped_threshold" | "failed";
  http_status: number | null;
  remote_code: string | null;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}
