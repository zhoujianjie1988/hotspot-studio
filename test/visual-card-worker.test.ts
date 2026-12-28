import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HotspotStudio } from "../src/studio.js";
import { activate, deactivate, type OrcaWorkerApi } from "../src/orca/worker.js";

test("T9: renderVisualCard generates offline zero-external-link HTML card without leaking secrets", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t9-card-"));
  try {
    const studio = new HotspotStudio({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });
    const dir = studio.directions.save({
      slug: "mobile-card",
      name: "手机端卡片测试",
      config: { keywords: ["Agent"], skill_slugs: ["last30days-cn"] },
    }).direction;
    const task = studio.taskRuns.saveTask({
      name: "早报",
      direction_bindings: [{ direction_id: dir.id, version_mode: "latest" }],
      push_mode: "review_required",
    }).task;
    const run = await studio.taskRuns.triggerRun({ taskIdOrName: task.id });
    studio.taskRuns.ingestSkillOutput({
      runId: run.run.id,
      skillIdOrSlug: "last30days-cn",
      signals: [
        {
          title: "多智能体热点卡片测试",
          summary: "摘要",
          url: "https://example.test/x",
          source_ref: "last30days-cn",
          published_at: new Date().toISOString(),
          sample_type: "hotlist",
        },
      ],
    });
    const prep = studio.taskRuns.prepareRunContext(run.run.id);
    const report = studio.taskRuns.commitReport({
      runId: run.run.id,
      prepToken: prep.prep_token,
      title: "手机端离线早报",
      summary_3lines: ["结论 1", "结论 2"],
      content_md: "## 热点正文",
      cited_signal_ids: prep.valid_signal_ids,
    });

    const card = studio.renderVisualCard(report.id);
    assert.ok(card.html.includes("<details"));
    assert.ok(card.html.includes("手机端离线早报"));
    assert.ok(card.html.includes("待人工审核确认推送"));
    assert.ok(!card.html.includes("<script src="));
    studio.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("T9: Orca manifest v2 and trusted-worker RPC/automation lifecycle work cleanly", async () => {
  const manifestPath = path.resolve(import.meta.dirname, "../orca-plugin.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.execution, "trusted-worker");
  assert.equal(manifest.id, "hotspot-studio");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t9-worker-"));
  const handlers = new Map<string, (input: Record<string, unknown>) => Promise<unknown> | unknown>();
  const hostCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];

  const mockOrca: OrcaWorkerApi = {
    settings: {
      get: async () => ({
        dataHome: path.join(tmpRoot, "data"),
        botName: "热点分析",
        defaultAgent: "antigravity",
      }),
    },
    commands: {
      register: () => ({ dispose() {} }),
    },
    panels: {
      handle: (name, fn) => {
        handlers.set(name, fn);
        return { dispose() { handlers.delete(name); } };
      },
      post: () => {},
    },
    host: {
      call: async (method, params) => {
        hostCalls.push({ method, params });
        if (method === "automation.list") return { automations: [] };
        if (method === "workspace.readContext") return { workspace: { id: "ws_test_1" } };
        if (method === "automation.create") return { automationId: "auto_123" };
        return { ok: true };
      },
    },
  };

  try {
    activate(mockOrca);
    const rpcHandler = handlers.get("studio.rpc")!;
    assert.ok(rpcHandler);

    const ov = (await rpcHandler({ name: "studio_get_overview", arguments: {} })) as {
      ok: boolean;
      data: { counts: { skills_total: number } };
    };
    assert.equal(ov.ok, true);
    assert.equal(ov.data.counts.skills_total, 3);

    // Create direction + cron task via worker RPC, then sync Orca automation
    const dirRes = (await rpcHandler({
      name: "direction_save",
      arguments: { slug: "ai", name: "AI赛道", config: { keywords: ["AI"] } },
    })) as { ok: boolean; data: { direction: { id: string } } };
    assert.equal(dirRes.ok, true);

    const taskRes = (await rpcHandler({
      name: "app_task_save",
      arguments: {
        name: "每日早报",
        direction_bindings: [{ direction_id: dirRes.data.direction.id, version_mode: "latest" }],
        schedule_type: "cron",
        cron_expr: "30 8 * * *",
      },
    })) as { ok: boolean; data: { task: { id: string } } };
    assert.equal(taskRes.ok, true);

    const syncHandler = handlers.get("studio.syncTaskAutomation")!;
    const synced = (await syncHandler({ task_id: taskRes.data.task.id })) as {
      ok: boolean;
      automationId: string;
      schedule: string;
    };
    assert.equal(synced.ok, true);
    assert.equal(synced.automationId, "auto_123");
    assert.equal(synced.schedule, "FREQ=DAILY;BYHOUR=8;BYMINUTE=30");
    assert.ok(hostCalls.some((c) => c.method === "statusBar.update"));
  } finally {
    deactivate();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
