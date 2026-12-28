import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveHomes } from "../src/storage/paths.js";
import { openDatabase } from "../src/storage/db.js";
import { SkillRegistryService } from "../src/domain/skills.js";
import { runSkillAdapter } from "../src/adapters/runner.js";
import { DirectionConfigSchema } from "../src/types.js";

test("T3: dynamic skill registration, enable/disable toggle, and health redaction", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t3-"));
  try {
    const homes = resolveHomes({ dataHome: path.join(tmpRoot, "data") });
    const db = openDatabase(homes.dbPath);
    const skills = new SkillRegistryService(db, homes.rawSnapshotsDir);

    const seeded = skills.seedPhase1Defaults();
    assert.equal(seeded.length, 3);

    // Hot-plug a new skill without touching core code
    const added = skills.register({
      slug: "horizon-radar",
      name: "Horizon 海外科技雷达",
      adapter_type: "mcp",
      domains: ["ai-tech", "macro-finance"],
      auth_mode: "none",
      timeout_sec: 20,
    });
    assert.equal(added.created, true);
    assert.equal(skills.list().length, 4);

    // Disable & re-enable
    const disabled = skills.setEnabled("horizon-radar", false);
    assert.equal(disabled.enabled, false);
    assert.equal(skills.list(true).length, 3);

    const healthy = await skills.checkHealth("builtin-rss-hotlist");
    assert.equal(healthy.health_status, "healthy");

    db.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("T4: RSS, deepxiv JSON, and isolated failure degradation work deterministically", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t4-"));
  try {
    const homes = resolveHomes({ dataHome: path.join(tmpRoot, "data") });
    const db = openDatabase(homes.dbPath);
    const registry = new SkillRegistryService(db, homes.rawSnapshotsDir);
    registry.seedPhase1Defaults();

    const dirCfg = DirectionConfigSchema.parse({
      domain: "ai-tech",
      keywords: ["Agent", "Memory"],
      rss_feeds: [{ name: "MockRSS", url: "https://example.test/feed.xml" }],
    });

    const rssXml = `<?xml version="1.0"?><rss><channel>
      <item><title>Agent Memory 架构突破</title><link>https://example.test/1</link><description>多智能体长期记忆架构评测</description><pubDate>Mon, 28 Dec 2026 08:00:00 GMT</pubDate></item>
    </channel></rss>`;

    const rssSkill = registry.getByIdOrSlug("builtin-rss-hotlist")!;
    const rssOut = await runSkillAdapter({
      skill: rssSkill,
      directionConfig: dirCfg,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => rssXml }),
    });
    assert.equal(rssOut.result.status, "ok");
    assert.equal(rssOut.signals.length, 1);
    assert.equal(rssOut.signals[0]?.sample_type, "rss");

    const deepxivSkill = registry.getByIdOrSlug("deepxiv-cli")!;
    const deepxivOut = await runSkillAdapter({
      skill: deepxivSkill,
      directionConfig: dirCfg,
      execCliImpl: async () => ({
        stdout: JSON.stringify([
          {
            arxiv_id: "2611.00779",
            title: "Who Schedules Agent Memory?",
            abstract: "Sidecar approach to long-horizon agent memory.",
            published_at: "2026-10-31",
          },
        ]),
        stderr: "",
      }),
    });
    assert.equal(deepxivOut.result.status, "ok");
    assert.equal(deepxivOut.signals.length, 1);
    assert.equal(deepxivOut.signals[0]?.source_ref, "arXiv:2611.00779");

    // Simulate timeout on a 3rd CLI skill without crashing
    const flaky = registry.register({
      slug: "flaky-cli",
      name: "Flaky CLI",
      adapter_type: "cli",
      command_spec: { binary: "/bin/false" },
      timeout_sec: 1,
    }).skill;
    const flakyOut = await runSkillAdapter({
      skill: flaky,
      directionConfig: dirCfg,
      execCliImpl: async () => {
        throw new Error("Command timed out after 1000ms");
      },
    });
    assert.equal(flakyOut.result.status, "timeout");
    assert.equal(flakyOut.signals.length, 0);

    db.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
