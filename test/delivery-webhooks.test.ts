import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HotspotStudio } from "../src/studio.js";
import {
  buildFeishuInteractiveCard,
  computeFeishuSign,
  isInQuietHours,
} from "../src/domain/delivery.js";

test("T7: Feishu HMAC sign, keyword auto-guard, 24KB truncation, and overnight quiet hours", () => {
  const sign = computeFeishuSign(1735360000, "test-secret");
  assert.equal(typeof sign, "string");
  assert.ok(sign.length > 20);

  // Keyword automatically prepended when missing
  const kwCard = buildFeishuInteractiveCard({
    title: "AI 早报",
    subtitle: "测试",
    summary3Lines: ["速览1"],
    bodyMarkdown: "正文不含关键词",
    requiredKeyword: "热点",
  });
  const headerTitle = (kwCard.card.header as { title: { content: string } }).title.content;
  assert.ok(headerTitle.includes("热点"));
  assert.equal(kwCard.truncated, false);

  // 24KB truncation guardrail
  const hugeBody = Array.from({ length: 400 }, (_, i) => `- 第 ${i + 1} 条超长热点分析内容 `.repeat(8)).join("\n");
  const bigCard = buildFeishuInteractiveCard({
    title: "超长报告",
    subtitle: "测试截断",
    summary3Lines: ["速览"],
    bodyMarkdown: hugeBody,
  });
  assert.equal(bigCard.truncated, true);
  assert.ok(bigCard.byteSize <= 24 * 1024 + 512);

  // Quiet hours overnight check
  assert.equal(isInQuietHours({ start: "22:30", end: "07:30" }, new Date("2026-12-28T23:15:00")), true);
  assert.equal(isInQuietHours({ start: "22:30", end: "07:30" }, new Date("2026-12-28T06:45:00")), true);
  assert.equal(isInQuietHours({ start: "22:30", end: "07:30" }, new Date("2026-12-28T09:00:00")), false);
});

test("T7: review gate, mute threshold, real local HTTP Feishu webhook, retry, idempotency, and zero secret leak", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-t7-"));
  const receivedPayloads: Array<Record<string, unknown>> = [];
  let failNextRequests = 0;

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (failNextRequests > 0) {
        failNextRequests--;
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: 500, msg: "temporary upstream error" }));
        return;
      }
      receivedPayloads.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, msg: "success" }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  const mockUrl = `http://127.0.0.1:${addr.port}/open-apis/bot/v2/hook/secret-hook-8899`;

  try {
    const studio = new HotspotStudio({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });

    const ch = studio.delivery.saveChannel({
      name: "飞书-AI核心群",
      channel_type: "feishu_webhook",
      webhook_url: mockUrl,
      signing_secret: "feishu-sign-secret-xyz",
      required_keyword: "热点",
      quiet_hours: { start: "22:30", end: "07:30" },
    }).channel;

    // Channel list never exposes raw URL or secret
    const serialized = JSON.stringify(studio.delivery.listChannels());
    assert.ok(!serialized.includes("secret-hook-8899"));
    assert.ok(!serialized.includes("feishu-sign-secret-xyz"));
    assert.equal(ch.has_signing_secret, true);

    // Test send succeeds with valid sign + keyword
    const testRes = await studio.delivery.testSendChannel(ch.id);
    assert.equal(testRes.ok, true);
    assert.equal(receivedPayloads.length, 1);
    assert.ok(typeof receivedPayloads[0]?.sign === "string");
    assert.equal(
      receivedPayloads[0]?.sign,
      computeFeishuSign(Number(receivedPayloads[0]?.timestamp), "feishu-sign-secret-xyz")
    );

    // Set up direction + review_required task
    const dir = studio.directions.save({
      slug: "ai-push",
      name: "AI 推送测试",
      config: { keywords: ["Agent"], skill_slugs: ["last30days-cn"] },
    }).direction;

    const task = studio.taskRuns.saveTask({
      name: "公司大群早报",
      direction_bindings: [{ direction_id: dir.id, version_mode: "latest" }],
      channel_ids: [ch.id],
      push_mode: "review_required",
      min_score_threshold: 5,
    }).task;

    const triggered = await studio.taskRuns.triggerRun({ taskIdOrName: task.id });
    studio.taskRuns.ingestSkillOutput({
      runId: triggered.run.id,
      skillIdOrSlug: "last30days-cn",
      signals: [
        {
          title: "Agent 工作台成为企业新标配",
          summary: "多源讨论快速升温",
          url: "https://example.test/agent-bench",
          source_ref: "last30days-cn",
          published_at: new Date().toISOString(),
          sample_type: "hotlist",
        },
      ],
    });
    const prep = studio.taskRuns.prepareRunContext(triggered.run.id);
    const report = studio.taskRuns.commitReport({
      runId: triggered.run.id,
      prepToken: prep.prep_token,
      title: "12月28日 AI 商业简报",
      summary_3lines: ["Agent 工作台多源升温"],
      content_md: "## 核心动态\n- Agent 工作台关注度暴涨",
      cited_signal_ids: prep.valid_signal_ids,
    });

    // 1. Blocked by review gate before approval
    const blocked = await studio.delivery.deliverReport(report.id, {
      now: new Date("2026-12-28T09:00:00"),
    });
    assert.equal(blocked.blocked_by_review, true);
    assert.equal(receivedPayloads.length, 1);

    // 2. Simulate full failure (3 consecutive 500s: initial + 2 retries), then one-click retry succeeds
    failNextRequests = 3;
    const failedRes = await studio.delivery.deliverReport(report.id, {
      approved: true,
      now: new Date("2026-12-28T09:00:00"),
      retryDelayMs: 5,
    });
    assert.equal(failedRes.blocked_by_review, false);
    assert.equal(failedRes.deliveries[0]?.status, "failed");
    assert.equal(failedRes.deliveries[0]?.attempt_count, 3);

    const retried = await studio.delivery.retryDelivery(failedRes.deliveries[0]!.id, {
      retryDelayMs: 5,
    });
    assert.equal(retried.status, "sent");
    assert.equal(receivedPayloads.length, 2);

    // 3. Idempotency lock: calling deliverReport again does NOT re-send
    const deduped = await studio.delivery.deliverReport(report.id, {
      approved: true,
      now: new Date("2026-12-28T09:05:00"),
    });
    assert.equal(deduped.deliveries[0]?.status, "sent");
    assert.equal(receivedPayloads.length, 2);

    studio.close();
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
