import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveHomes } from "../src/storage/paths.js";
import { openDatabase } from "../src/storage/db.js";
import { SecretVault } from "../src/storage/secrets.js";
import { DirectionService } from "../src/domain/directions.js";
import { SkillRegistryService } from "../src/domain/skills.js";
import { TaskRunService } from "../src/domain/tasks-runs.js";
import { HotspotError } from "../src/errors.js";

test("T5-T6: multi-source resonance clustering, delta tagging, immutable runs, and Prepare/Commit guardrails", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t56-"));
  try {
    const homes = resolveHomes({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });
    const db = openDatabase(homes.dbPath);
    const vault = new SecretVault(homes.secretsHome);
    const directions = new DirectionService(db);
    const skills = new SkillRegistryService(db, homes.rawSnapshotsDir);
    const taskRuns = new TaskRunService(db, directions, skills, vault, homes.exportsDir);

    skills.seedPhase1Defaults();

    const dir = directions.save({
      slug: "ai-tech",
      name: "AI 科技",
      config: {
        domain: "ai-tech",
        keywords: ["Agent", "Memory", "MCP"],
        skill_slugs: ["builtin-rss-hotlist", "deepxiv-cli", "last30days-cn"],
        rss_feeds: [{ name: "MockFeed", url: "https://example.test/rss.xml" }],
      },
    }).direction;

    const task = taskRuns.saveTask({
      name: "每日 08:30 科技早报",
      direction_bindings: [{ direction_id: dir.id, version_mode: "latest" }],
      schedule_type: "cron",
      cron_expr: "30 8 * * *",
      template_id: "brief_3min",
      push_mode: "review_required",
    }).task;

    // Run 1: RSS + deepxiv + agent-injected last30days-cn all hit "Agent Memory"
    const rssXml = `<?xml version="1.0"?><rss><channel>
      <item><title>Agent Memory 架构成为2026新热点</title><link>https://example.test/agent-mem</link><description>多智能体长期记忆成为焦点</description><pubDate>${new Date().toUTCString()}</pubDate></item>
      <item><title>单源小众硬件评测</title><link>https://example.test/solo</link><description>普通单源新闻</description><pubDate>${new Date().toUTCString()}</pubDate></item>
    </channel></rss>`;

    const run1 = await taskRuns.triggerRun({
      taskIdOrName: task.id,
      triggerType: "schedule",
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => rssXml }),
      execCliImpl: async () => ({
        stdout: JSON.stringify([
          {
            arxiv_id: "2611.00779",
            title: "Agent Memory 架构成为2026新热点论文综述",
            abstract: "Long-horizon Agent Memory architecture study.",
            published_at: new Date().toISOString(),
          },
        ]),
        stderr: "",
      }),
    });

    // Inject 3rd source via ingestSkillOutput (last30days-cn)
    const injected = taskRuns.ingestSkillOutput({
      runId: run1.run.id,
      skillIdOrSlug: "last30days-cn",
      signals: [
        {
          title: "Agent Memory 架构成为2026新热点",
          summary: "知乎与小红书近7天讨论升温",
          url: "https://example.test/agent-mem",
          source_ref: "last30days-cn",
          published_at: new Date().toISOString(),
          sample_type: "hotlist",
        },
      ],
    });

    assert.equal(injected.inserted, 1);
    const topCluster = injected.clusters[0]!;
    assert.equal(topCluster.resonance_count, 3);
    assert.equal(topCluster.delta_tag, "new");

    const prep = taskRuns.prepareRunContext(run1.run.id);
    assert.ok(prep.prep_token.startsWith("prep_"));
    assert.ok(prep.valid_signal_ids.length >= 3);

    // Reject fabricated signal IDs
    assert.throws(
      () =>
        taskRuns.commitReport({
          runId: run1.run.id,
          prepToken: prep.prep_token,
          title: "非法引用测试",
          summary_3lines: ["测试"],
          content_md: "内容",
          cited_signal_ids: ["sig_fake_999999"],
        }),
      (err: unknown) => err instanceof HotspotError && err.code === "INVALID_SIGNAL_CITATION"
    );

    // Commit valid report
    const report1 = taskRuns.commitReport({
      runId: run1.run.id,
      prepToken: prep.prep_token,
      title: "12月28日 AI 科技早报",
      summary_3lines: ["Agent Memory 成为三源同频头号热点"],
      content_md: "## 核心热点\n- Agent Memory 架构全面爆发",
      cited_signal_ids: topCluster.signal_ids,
    });
    assert.equal(report1.review_status, "pending_review");

    // Protect user_notes on re-commit
    taskRuns.updateUserNotes(report1.id, "人工批注：本周重点跟进 Agent Memory");
    const recom = taskRuns.commitReport({
      runId: run1.run.id,
      prepToken: prep.prep_token,
      title: "12月28日 AI 科技早报（润色版）",
      summary_3lines: ["Agent Memory 持续领跑"],
      content_md: "## 核心热点\n- 更新版解读",
      cited_signal_ids: topCluster.signal_ids,
    });
    assert.equal(recom.user_notes, "人工批注：本周重点跟进 Agent Memory");

    // Run 2 on same task must create a brand-new immutable run_id and detect delta
    const run2 = await taskRuns.triggerRun({
      taskIdOrName: task.id,
      triggerType: "rerun",
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => rssXml }),
      execCliImpl: async () => ({ stdout: "[]", stderr: "" }),
    });
    assert.notEqual(run2.run.id, run1.run.id);
    assert.equal(taskRuns.listRuns(task.id).length, 2);

    db.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
