import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HotspotError } from "../errors.js";
import {
  DirectionConfigSchema,
  type DirectionConfig,
  type DirectionRecord,
  type DirectionVersionRecord,
} from "../types.js";

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return "[" + value.map((item) => stableStringify(item)).join(",") + "]";
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    return (
      "{" +
      entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

function sha256OfConfig(config: DirectionConfig): string {
  return crypto.createHash("sha256").update(stableStringify(config)).digest("hex");
}

function slugify(input: string): string {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || `dir-${crypto.randomBytes(3).toString("hex")}`;
}

export interface DirectionDiffEntry {
  field: string;
  before: unknown;
  after: unknown;
}

export class DirectionService {
  constructor(private readonly db: DatabaseSync) {}

  list(includeArchived = false): DirectionRecord[] {
    const rows = this.db
      .prepare(
        includeArchived
          ? `SELECT d.*, dv.config_json
             FROM directions d
             JOIN direction_versions dv
               ON dv.direction_id = d.id AND dv.version = d.current_version
             ORDER BY d.updated_at DESC`
          : `SELECT d.*, dv.config_json
             FROM directions d
             JOIN direction_versions dv
               ON dv.direction_id = d.id AND dv.version = d.current_version
             WHERE d.status = 'active'
             ORDER BY d.updated_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      description: String(row.description ?? ""),
      current_version: Number(row.current_version),
      status: row.status as "active" | "archived",
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      config: DirectionConfigSchema.parse(JSON.parse(String(row.config_json))),
    }));
  }

  getByIdOrSlug(idOrSlug: string): DirectionRecord | null {
    const row = this.db
      .prepare(
        `SELECT d.*, dv.config_json
         FROM directions d
         JOIN direction_versions dv
           ON dv.direction_id = d.id AND dv.version = d.current_version
         WHERE d.id = ? OR d.slug = ?`
      )
      .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      description: String(row.description ?? ""),
      current_version: Number(row.current_version),
      status: row.status as "active" | "archived",
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      config: DirectionConfigSchema.parse(JSON.parse(String(row.config_json))),
    };
  }

  getVersion(directionId: string, version: number): DirectionVersionRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM direction_versions WHERE direction_id = ? AND version = ?`
      )
      .get(directionId, version) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      direction_id: String(row.direction_id),
      version: Number(row.version),
      config: DirectionConfigSchema.parse(JSON.parse(String(row.config_json))),
      change_note: String(row.change_note ?? ""),
      sha256: String(row.sha256),
      created_at: String(row.created_at),
    };
  }

  listVersions(directionIdOrSlug: string): DirectionVersionRecord[] {
    const dir = this.getByIdOrSlug(directionIdOrSlug);
    if (!dir) {
      throw new HotspotError({
        code: "DIRECTION_NOT_FOUND",
        message: `未找到分析方向: ${directionIdOrSlug}`,
        recovery: "agent",
        fix: "先调用 direction_list 查看可用方向 ID 或 slug。",
      });
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM direction_versions WHERE direction_id = ? ORDER BY version DESC`
      )
      .all(dir.id) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      direction_id: String(row.direction_id),
      version: Number(row.version),
      config: DirectionConfigSchema.parse(JSON.parse(String(row.config_json))),
      change_note: String(row.change_note ?? ""),
      sha256: String(row.sha256),
      created_at: String(row.created_at),
    }));
  }

  save(input: {
    id?: string;
    slug?: string;
    name: string;
    description?: string;
    config: Partial<DirectionConfig>;
    change_note?: string;
  }): { direction: DirectionRecord; version: DirectionVersionRecord; created: boolean } {
    const parsedConfig = DirectionConfigSchema.parse(input.config);
    const now = new Date().toISOString();
    const sha256 = sha256OfConfig(parsedConfig);

    const existing = input.id
      ? this.getByIdOrSlug(input.id)
      : input.slug
        ? this.getByIdOrSlug(input.slug)
        : null;

    if (!existing) {
      const id = `dir_${crypto.randomBytes(6).toString("hex")}`;
      const slug = slugify(input.slug || input.name);
      const versionId = `dv_${crypto.randomBytes(6).toString("hex")}`;
      this.db.exec("BEGIN");
      try {
        this.db
          .prepare(
            `INSERT INTO directions (id, slug, name, description, current_version, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, 'active', ?, ?)`
          )
          .run(id, slug, input.name.trim(), input.description ?? "", now, now);

        this.db
          .prepare(
            `INSERT INTO direction_versions (id, direction_id, version, config_json, change_note, sha256, created_at)
             VALUES (?, ?, 1, ?, ?, ?, ?)`
          )
          .run(
            versionId,
            id,
            JSON.stringify(parsedConfig),
            input.change_note ?? "初始创建 v1",
            sha256,
            now
          );
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }

      const direction = this.getByIdOrSlug(id)!;
      const version = this.getVersion(id, 1)!;
      return { direction, version, created: true };
    }

    const nextVersion = existing.current_version + 1;
    const versionId = `dv_${crypto.randomBytes(6).toString("hex")}`;
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO direction_versions (id, direction_id, version, config_json, change_note, sha256, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          versionId,
          existing.id,
          nextVersion,
          JSON.stringify(parsedConfig),
          input.change_note ?? `更新配置至 v${nextVersion}`,
          sha256,
          now
        );

      this.db
        .prepare(
          `UPDATE directions
           SET name = ?, description = ?, current_version = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.name.trim(),
          input.description ?? existing.description,
          nextVersion,
          now,
          existing.id
        );
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    const direction = this.getByIdOrSlug(existing.id)!;
    const version = this.getVersion(existing.id, nextVersion)!;
    return { direction, version, created: false };
  }

  clone(sourceIdOrSlug: string, newName: string, newSlug?: string): DirectionRecord {
    const src = this.getByIdOrSlug(sourceIdOrSlug);
    if (!src) {
      throw new HotspotError({
        code: "DIRECTION_NOT_FOUND",
        message: `未找到待克隆方向: ${sourceIdOrSlug}`,
        recovery: "agent",
        fix: "先调用 direction_list 获取有效方向 ID。",
      });
    }
    const res = this.save({
      name: newName,
      slug: newSlug || `${src.slug}-copy-${crypto.randomBytes(2).toString("hex")}`,
      description: src.description,
      config: src.config,
      change_note: `克隆自 ${src.slug}@v${src.current_version}`,
    });
    return res.direction;
  }

  diff(
    directionIdOrSlug: string,
    fromVersion: number,
    toVersion: number
  ): {
    direction_id: string;
    from_version: number;
    to_version: number;
    changes: DirectionDiffEntry[];
  } {
    const dir = this.getByIdOrSlug(directionIdOrSlug);
    if (!dir) {
      throw new HotspotError({
        code: "DIRECTION_NOT_FOUND",
        message: `未找到方向: ${directionIdOrSlug}`,
        recovery: "agent",
        fix: "先调用 direction_list 核实方向 ID。",
      });
    }
    const vFrom = this.getVersion(dir.id, fromVersion);
    const vTo = this.getVersion(dir.id, toVersion);
    if (!vFrom || !vTo) {
      throw new HotspotError({
        code: "DIRECTION_VERSION_NOT_FOUND",
        message: `版本不存在: v${fromVersion} 或 v${toVersion}`,
        recovery: "agent",
        fix: "先查看 direction_versions 获取有效版本号。",
      });
    }

    const keys = new Set([
      ...Object.keys(vFrom.config),
      ...Object.keys(vTo.config),
    ]);
    const changes: DirectionDiffEntry[] = [];
    for (const key of keys) {
      const before = (vFrom.config as Record<string, unknown>)[key];
      const after = (vTo.config as Record<string, unknown>)[key];
      if (stableStringify(before) !== stableStringify(after)) {
        changes.push({ field: key, before, after });
      }
    }
    return {
      direction_id: dir.id,
      from_version: fromVersion,
      to_version: toVersion,
      changes,
    };
  }

  rollback(
    directionIdOrSlug: string,
    targetVersion: number
  ): { direction: DirectionRecord; version: DirectionVersionRecord } {
    const dir = this.getByIdOrSlug(directionIdOrSlug);
    if (!dir) {
      throw new HotspotError({
        code: "DIRECTION_NOT_FOUND",
        message: `未找到方向: ${directionIdOrSlug}`,
        recovery: "agent",
        fix: "先调用 direction_list 获取有效方向 ID。",
      });
    }
    const target = this.getVersion(dir.id, targetVersion);
    if (!target) {
      throw new HotspotError({
        code: "DIRECTION_VERSION_NOT_FOUND",
        message: `目标回滚版本不存在: ${dir.slug}@v${targetVersion}`,
        recovery: "agent",
        fix: "检查历史版本号列表后重试。",
      });
    }
    const saved = this.save({
      id: dir.id,
      name: dir.name,
      description: dir.description,
      config: target.config,
      change_note: `回滚自 v${targetVersion}（原 SHA256: ${target.sha256.slice(0, 12)}）`,
    });
    return { direction: saved.direction, version: saved.version };
  }

  archive(directionIdOrSlug: string): void {
    const dir = this.getByIdOrSlug(directionIdOrSlug);
    if (!dir) {
      throw new HotspotError({
        code: "DIRECTION_NOT_FOUND",
        message: `未找到方向: ${directionIdOrSlug}`,
        recovery: "agent",
        fix: "核对方向 ID 后重试。",
      });
    }
    this.db
      .prepare(`UPDATE directions SET status = 'archived', updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), dir.id);
  }
}
