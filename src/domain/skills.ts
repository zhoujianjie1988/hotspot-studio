import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { HotspotError } from "../errors.js";
import { assertPathInside } from "../storage/paths.js";
import {
  AdapterTypeSchema,
  AuthModeSchema,
  type AdapterType,
  type AuthMode,
  type HealthStatus,
  type SkillRecord,
} from "../types.js";

const execFileAsync = promisify(execFile);

function redactOutput(text: string): string {
  return text
    .replace(/(sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,})/gi, "[REDACTED]")
    .replace(/(token\s*[=:]\s*)([^\s"',}]+)/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/)[A-Za-z0-9-]+/gi, "$1[REDACTED]")
    .slice(0, 400);
}

export class SkillRegistryService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly rawSnapshotsDir: string
  ) {}

  private mapRow(row: Record<string, unknown>): SkillRecord {
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      description: String(row.description ?? ""),
      adapter_type: row.adapter_type as AdapterType,
      domains: JSON.parse(String(row.domains_json ?? "[]")) as string[],
      auth_mode: row.auth_mode as AuthMode,
      command_spec: JSON.parse(String(row.command_spec_json ?? "{}")) as Record<string, unknown>,
      timeout_sec: Number(row.timeout_sec ?? 30),
      enabled: Number(row.enabled) === 1,
      health_status: row.health_status as HealthStatus,
      last_health_at: row.last_health_at ? String(row.last_health_at) : null,
      last_error: row.last_error ? String(row.last_error) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  list(onlyEnabled = false): SkillRecord[] {
    const rows = this.db
      .prepare(
        onlyEnabled
          ? `SELECT * FROM skills WHERE enabled = 1 ORDER BY created_at ASC`
          : `SELECT * FROM skills ORDER BY created_at ASC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRow(r));
  }

  getByIdOrSlug(idOrSlug: string): SkillRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM skills WHERE id = ? OR slug = ?`)
      .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  register(input: {
    slug: string;
    name: string;
    description?: string;
    adapter_type: AdapterType;
    domains?: string[];
    auth_mode?: AuthMode;
    command_spec?: Record<string, unknown>;
    timeout_sec?: number;
    enabled?: boolean;
  }): { skill: SkillRecord; created: boolean } {
    const adapterType = AdapterTypeSchema.parse(input.adapter_type);
    const authMode = AuthModeSchema.parse(input.auth_mode ?? "none");
    const slug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) {
      throw new HotspotError({
        code: "INVALID_SKILL_SLUG",
        message: `Skill slug 非法: "${input.slug}"`,
        recovery: "agent",
        fix: "请使用小写字母、数字、连字符或下划线作为 slug（如 horizon-radar）。",
      });
    }

    const now = new Date().toISOString();
    const existing = this.getByIdOrSlug(slug);
    if (!existing) {
      const id = `skl_${crypto.randomBytes(6).toString("hex")}`;
      this.db
        .prepare(
          `INSERT INTO skills (
            id, slug, name, description, adapter_type, domains_json, auth_mode,
            command_spec_json, timeout_sec, enabled, health_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?)`
        )
        .run(
          id,
          slug,
          input.name.trim(),
          input.description ?? "",
          adapterType,
          JSON.stringify(input.domains ?? []),
          authMode,
          JSON.stringify(input.command_spec ?? {}),
          input.timeout_sec ?? 30,
          input.enabled === false ? 0 : 1,
          now,
          now
        );
      return { skill: this.getByIdOrSlug(id)!, created: true };
    }

    this.db
      .prepare(
        `UPDATE skills
         SET name = ?, description = ?, adapter_type = ?, domains_json = ?,
             auth_mode = ?, command_spec_json = ?, timeout_sec = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        input.name.trim(),
        input.description ?? existing.description,
        adapterType,
        JSON.stringify(input.domains ?? existing.domains),
        authMode,
        JSON.stringify(input.command_spec ?? existing.command_spec),
        input.timeout_sec ?? existing.timeout_sec,
        input.enabled === undefined ? (existing.enabled ? 1 : 0) : input.enabled ? 1 : 0,
        now,
        existing.id
      );
    return { skill: this.getByIdOrSlug(existing.id)!, created: false };
  }

  setEnabled(idOrSlug: string, enabled: boolean): SkillRecord {
    const skill = this.getByIdOrSlug(idOrSlug);
    if (!skill) {
      throw new HotspotError({
        code: "SKILL_NOT_FOUND",
        message: `未找到上游 Skill: ${idOrSlug}`,
        recovery: "agent",
        fix: "先调用 skill_list 获取已登记的 Skill slug。",
      });
    }
    this.db
      .prepare(`UPDATE skills SET enabled = ?, updated_at = ? WHERE id = ?`)
      .run(enabled ? 1 : 0, new Date().toISOString(), skill.id);
    return this.getByIdOrSlug(skill.id)!;
  }

  remove(idOrSlug: string): boolean {
    const skill = this.getByIdOrSlug(idOrSlug);
    if (!skill) return false;
    this.db.prepare(`DELETE FROM skills WHERE id = ?`).run(skill.id);
    return true;
  }

  updateHealth(id: string, status: HealthStatus, errorMessage: string | null): SkillRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE skills SET health_status = ?, last_health_at = ?, last_error = ?, updated_at = ? WHERE id = ?`
      )
      .run(status, now, errorMessage ? redactOutput(errorMessage) : null, now, id);
    return this.getByIdOrSlug(id)!;
  }

  async checkHealth(idOrSlug: string): Promise<SkillRecord> {
    const skill = this.getByIdOrSlug(idOrSlug);
    if (!skill) {
      throw new HotspotError({
        code: "SKILL_NOT_FOUND",
        message: `未找到上游 Skill: ${idOrSlug}`,
        recovery: "agent",
        fix: "先调用 skill_list 确认 Skill slug。",
      });
    }

    if (skill.adapter_type === "builtin_rss" || skill.adapter_type === "manual_import") {
      return this.updateHealth(skill.id, "healthy", null);
    }

    if (skill.adapter_type === "agent_skill" || skill.adapter_type === "mcp") {
      const skillPath = typeof skill.command_spec.skill_path === "string"
        ? skill.command_spec.skill_path
        : null;
      if (skillPath && !fs.existsSync(skillPath)) {
        return this.updateHealth(
          skill.id,
          "degraded",
          `未检测到本地 Skill 目录: ${path.basename(skillPath)}（仍支持通过 ingest_skill_output 注入）`
        );
      }
      return this.updateHealth(skill.id, "healthy", null);
    }

    // CLI health check
    const binary = String(skill.command_spec.binary ?? "");
    const healthArgs = Array.isArray(skill.command_spec.health_args)
      ? (skill.command_spec.health_args as string[])
      : ["--help"];

    if (!binary) {
      return this.updateHealth(skill.id, "error", "未配置 CLI 可执行路径 command_spec.binary");
    }

    try {
      const { stdout, stderr } = await execFileAsync(binary, healthArgs, {
        timeout: Math.min(skill.timeout_sec, 15) * 1000,
        env: process.env,
      });
      const combined = `${stdout}\n${stderr}`;
      if (/auth_required|credentials_missing|not logged in|401|403/i.test(combined)) {
        return this.updateHealth(skill.id, "auth_required", redactOutput(combined));
      }
      return this.updateHealth(skill.id, "healthy", null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.updateHealth(skill.id, "error", redactOutput(msg));
    }
  }

  saveRawSnapshot(runId: string, skillSlug: string, rawPayload: string): string {
    const fileName = `${runId}_${skillSlug}_${crypto.randomBytes(3).toString("hex")}.txt`;
    const target = assertPathInside(this.rawSnapshotsDir, fileName);
    fs.writeFileSync(target, rawPayload, { encoding: "utf8", mode: 0o600 });
    return fileName;
  }

  seedPhase1Defaults(): SkillRecord[] {
    const defaults = [
      {
        slug: "builtin-rss-hotlist",
        name: "内置免登录 RSS 与公开热榜",
        description: "零依赖免登录底座采集器：支持 RSS/Atom 订阅源与公开 JSON 热榜聚合。",
        adapter_type: "builtin_rss" as const,
        domains: ["ai-tech", "macro-finance", "consumer-brand", "content-topic"],
        auth_mode: "none" as const,
        command_spec: {
          default_feeds: [
            { name: "Hacker News Frontpage", url: "https://hnrss.org/frontpage" },
            { name: "36氪快讯", url: "https://36kr.com/feed" },
          ],
        },
        timeout_sec: 20,
      },
      {
        slug: "deepxiv-cli",
        name: "DeepXiv 科技文献与 1stAuthor 垂直库",
        description:
          "调用本机隔离安装的 deepxiv-sdk CLI，支持 arXiv/bioRxiv/medRxiv 检索与 1stAuthor 15 垂直专业库。",
        adapter_type: "cli" as const,
        domains: ["ai-tech", "academic", "macro-finance"],
        auth_mode: "api_key" as const,
        command_spec: {
          parser: "deepxiv",
          binary: path.join(process.env.HOME || "", ".local/bin/deepxiv"),
          health_args: ["health"],
          limit: 8,
        },
        timeout_sec: 25,
      },
      {
        slug: "last30days-cn",
        name: "last30days-skill-cn 中文跨平台热点与热榜",
        description:
          "承接 Jesseovo/last30days-skill-cn 覆盖中文 8 平台近 30 天讨论与每日热榜（支持 CLI 执行或 Agent 注入标准信封）。",
        adapter_type: "agent_skill" as const,
        domains: ["consumer-brand", "content-topic", "ai-tech", "macro-finance"],
        auth_mode: "none" as const,
        command_spec: {
          repo: "Jesseovo/last30days-skill-cn",
          hotlist_url: "https://jesseovo.github.io/last30days-skill-cn/",
          instructions:
            "运行 last30days-cn 获取今日全网热榜或主题近 7–30 天跨平台讨论，再通过 ingest_skill_output 注入标准信号信封。",
        },
        timeout_sec: 45,
      },
    ];

    const results: SkillRecord[] = [];
    for (const item of defaults) {
      if (!this.getByIdOrSlug(item.slug)) {
        results.push(this.register(item).skill);
      } else {
        results.push(this.getByIdOrSlug(item.slug)!);
      }
    }
    return results;
  }
}
