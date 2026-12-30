import { DatabaseSync } from "node:sqlite";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS directions (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS direction_versions (
  id TEXT PRIMARY KEY,
  direction_id TEXT NOT NULL REFERENCES directions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  config_json TEXT NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(direction_id, version)
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  adapter_type TEXT NOT NULL CHECK (adapter_type IN ('builtin_rss', 'cli', 'mcp', 'agent_skill', 'manual_import')),
  domains_json TEXT NOT NULL DEFAULT '[]',
  auth_mode TEXT NOT NULL DEFAULT 'none' CHECK (auth_mode IN ('none', 'api_key', 'account_login')),
  command_spec_json TEXT NOT NULL DEFAULT '{}',
  timeout_sec INTEGER NOT NULL DEFAULT 30,
  enabled INTEGER NOT NULL DEFAULT 1,
  health_status TEXT NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('healthy', 'degraded', 'auth_required', 'error', 'unknown')),
  last_health_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  channel_type TEXT NOT NULL CHECK (channel_type IN ('feishu_webhook', 'generic_webhook', 'local_markdown')),
  secret_ref TEXT,
  masked_endpoint TEXT NOT NULL DEFAULT '',
  has_signing_secret INTEGER NOT NULL DEFAULT 0,
  required_keyword TEXT NOT NULL DEFAULT '',
  quiet_hours_json TEXT NOT NULL DEFAULT 'null',
  extra_config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'plain',
  density TEXT NOT NULL DEFAULT 'standard',
  required_blocks_json TEXT NOT NULL DEFAULT '["发生了什么","有什么影响","参考来源收底"]',
  sections_json TEXT NOT NULL DEFAULT '[]',
  guidance TEXT NOT NULL DEFAULT '',
  markdown_skeleton TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  direction_bindings_json TEXT NOT NULL,
  schedule_type TEXT NOT NULL DEFAULT 'manual' CHECK (schedule_type IN ('cron', 'manual')),
  cron_expr TEXT NOT NULL DEFAULT '',
  template_id TEXT NOT NULL DEFAULT 'brief_3min',
  channel_ids_json TEXT NOT NULL DEFAULT '[]',
  push_mode TEXT NOT NULL DEFAULT 'review_required' CHECK (push_mode IN ('auto', 'review_required')),
  min_score_threshold REAL NOT NULL DEFAULT 0,
  min_item_count INTEGER NOT NULL DEFAULT 1,
  allow_quiet_override_score REAL,
  enabled INTEGER NOT NULL DEFAULT 1,
  orca_automation_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('schedule', 'manual', 'rerun')),
  resolved_directions_json TEXT NOT NULL,
  skill_results_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('collecting', 'prepared', 'committed', 'failed')),
  prep_token TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  source_ref TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT '',
  sample_type TEXT NOT NULL CHECK (sample_type IN ('hotlist', 'rss', 'api', 'logged_in', 'public_search', 'manual')),
  fingerprint TEXT NOT NULL,
  cluster_id TEXT NOT NULL DEFAULT '',
  score REAL NOT NULL DEFAULT 0,
  resonance_count INTEGER NOT NULL DEFAULT 1,
  delta_tag TEXT NOT NULL DEFAULT 'new' CHECK (delta_tag IN ('new', 'rising', 'steady', 'cooling')),
  raw_snapshot_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary_3lines_json TEXT NOT NULL DEFAULT '[]',
  content_md TEXT NOT NULL,
  feishu_card_json TEXT NOT NULL DEFAULT '{}',
  cited_signal_ids_json TEXT NOT NULL DEFAULT '[]',
  top_score REAL NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 0,
  user_notes TEXT NOT NULL DEFAULT '',
  review_status TEXT NOT NULL DEFAULT 'not_required' CHECK (review_status IN ('not_required', 'pending_review', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'skipped_quiet', 'skipped_threshold', 'failed')),
  http_status INTEGER,
  remote_code TEXT,
  error_message TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_direction_versions_dir ON direction_versions(direction_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signals_run ON signals(run_id, cluster_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_report ON deliveries(report_id, channel_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deliveries_sent_idempotent
  ON deliveries(idempotency_key) WHERE status = 'sent';
`;

function migrateTasksTemplateConstraint(db: DatabaseSync): void {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'`)
    .get() as { sql?: string } | undefined;
  const ddl = String(row?.sql ?? "");
  if (!ddl.includes("CHECK (template_id IN")) {
    return;
  }

  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    runInTransaction(db, () => {
      db.exec(`
        CREATE TABLE tasks_migrated (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          direction_bindings_json TEXT NOT NULL,
          schedule_type TEXT NOT NULL DEFAULT 'manual' CHECK (schedule_type IN ('cron', 'manual')),
          cron_expr TEXT NOT NULL DEFAULT '',
          template_id TEXT NOT NULL DEFAULT 'brief_3min',
          channel_ids_json TEXT NOT NULL DEFAULT '[]',
          push_mode TEXT NOT NULL DEFAULT 'review_required' CHECK (push_mode IN ('auto', 'review_required')),
          min_score_threshold REAL NOT NULL DEFAULT 0,
          min_item_count INTEGER NOT NULL DEFAULT 1,
          allow_quiet_override_score REAL,
          enabled INTEGER NOT NULL DEFAULT 1,
          orca_automation_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO tasks_migrated (
          id, name, direction_bindings_json, schedule_type, cron_expr, template_id,
          channel_ids_json, push_mode, min_score_threshold, min_item_count,
          allow_quiet_override_score, enabled, orca_automation_id, created_at, updated_at
        )
        SELECT
          id, name, direction_bindings_json, schedule_type, cron_expr, template_id,
          channel_ids_json, push_mode, min_score_threshold, min_item_count,
          allow_quiet_override_score, enabled, orca_automation_id, created_at, updated_at
        FROM tasks;
        DROP TABLE tasks;
        ALTER TABLE tasks_migrated RENAME TO tasks;
      `);
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

function migrateReportTemplatesColumns(db: DatabaseSync): void {
  const cols = db
    .prepare(`PRAGMA table_info(report_templates)`)
    .all() as Array<{ name?: string }>;
  const existing = new Set(cols.map((c) => String(c.name ?? "")));
  if (existing.size === 0) return;

  if (!existing.has("tone")) {
    db.exec(`ALTER TABLE report_templates ADD COLUMN tone TEXT NOT NULL DEFAULT 'plain';`);
  }
  if (!existing.has("density")) {
    db.exec(`ALTER TABLE report_templates ADD COLUMN density TEXT NOT NULL DEFAULT 'standard';`);
  }
  if (!existing.has("required_blocks_json")) {
    db.exec(
      `ALTER TABLE report_templates ADD COLUMN required_blocks_json TEXT NOT NULL DEFAULT '["发生了什么","有什么影响","参考来源收底"]';`
    );
  }
}

export function openDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  migrateTasksTemplateConstraint(db);
  migrateReportTemplatesColumns(db);
  return db;
}

/**
 * Run a synchronous SQLite mutation inside a BEGIN IMMEDIATE transaction so
 * concurrent writers honor PRAGMA busy_timeout instead of failing mid-upgrade,
 * and rollback errors never mask the original exception.
 */
export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback failure when SQLite has already aborted the transaction.
    }
    throw err;
  }
}
