import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveHomes } from "../src/storage/paths.js";
import { openDatabase } from "../src/storage/db.js";
import { DirectionService } from "../src/domain/directions.js";

test("T2: direction multi-versioning keeps history immutable, computes diff, and rolls back as new version", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t2-"));
  try {
    const homes = resolveHomes({ dataHome: path.join(tmpRoot, "data") });
    const db = openDatabase(homes.dbPath);
    const svc = new DirectionService(db);

    const v1 = svc.save({
      slug: "ai-tech",
      name: "科技与AI赛道",
      config: {
        domain: "ai-tech",
        keywords: ["Agent", "LLM"],
        skill_slugs: ["builtin-rss-hotlist"],
      },
      change_note: "初始版本",
    });
    assert.equal(v1.created, true);
    assert.equal(v1.direction.current_version, 1);
    const v1Sha = v1.version.sha256;

    const v2 = svc.save({
      id: v1.direction.id,
      name: "科技与AI赛道",
      config: {
        domain: "ai-tech",
        keywords: ["Agent", "LLM", "具身智能"],
        skill_slugs: ["builtin-rss-hotlist", "deepxiv-cli"],
      },
      change_note: "新增具身智能与 DeepXiv",
    });
    assert.equal(v2.created, false);
    assert.equal(v2.direction.current_version, 2);

    // v1 snapshot must remain untouched
    const v1After = svc.getVersion(v1.direction.id, 1)!;
    assert.equal(v1After.sha256, v1Sha);
    assert.deepEqual(v1After.config.keywords, ["Agent", "LLM"]);

    // diff v1 -> v2
    const diff = svc.diff(v1.direction.id, 1, 2);
    const changedFields = diff.changes.map((c) => c.field).sort();
    assert.deepEqual(changedFields, ["keywords", "skill_slugs"]);

    // rollback to v1 creates v3 without deleting v2
    const rolled = svc.rollback(v1.direction.id, 1);
    assert.equal(rolled.direction.current_version, 3);
    assert.equal(rolled.version.sha256, v1Sha);
    assert.equal(svc.listVersions(v1.direction.id).length, 3);

    // clone creates independent direction at v1
    const cloned = svc.clone(v1.direction.id, "科技AI副本", "ai-tech-copy");
    assert.equal(cloned.current_version, 1);
    assert.deepEqual(cloned.config.keywords, ["Agent", "LLM"]);

    db.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
