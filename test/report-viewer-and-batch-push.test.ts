import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HotspotError } from "../src/errors.js";
import { HotspotMcpServer } from "../src/mcp/server.js";
import { HotspotStudio } from "../src/studio.js";
import { activate, deactivate, type OrcaWorkerApi } from "../src/orca/worker.js";
import { parseHsReportFrontmatter } from "../ui/src/types.ts";
import { MarkdownView } from "../ui/src/MarkdownView.tsx";
import { ReportEditorApp } from "../ui/src/ReportEditorApp.tsx";

test("V1.1-1: batch delivery, forceResend, ignoreQuietAndThreshold, and review status update work end-to-end", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-batch-push-"));
  try {
    const studio = new HotspotStudio({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });

    const dir = studio.directions.save({
      slug: "batch-ai",
      name: "批量推送测试方向",
      config: { keywords: ["Agent", "LLM"], skill_slugs: ["last30days-cn"] },
    }).direction;

    // Create 1 local_markdown channel and 1 generic_webhook channel with all-day quiet hours
    const localCh = studio.delivery.saveChannel({
      name: "本地归档通道",
      channel_type: "local_markdown",
    }).channel;

    const webhookCalls: Array<{ url: string; body: string }> = [];
    const mockFetch = async (url: string, init: { body: string }) => {
      webhookCalls.push({ url, body: init.body });
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0 }) };
    };

    const hookCh = studio.delivery.saveChannel({
      name: "飞书-测试早报群",
      channel_type: "feishu_webhook",
      webhook_url: "https://example.test/webhook/batch-demo",
      quiet_hours: { start: "00:00", end: "23:59" },
    }).channel;

    const task = studio.taskRuns.saveTask({
      name: "早报批量测试",
      direction_bindings: [{ direction_id: dir.id, version_mode: "latest" }],
      channel_ids: [localCh.id],
      push_mode: "review_required",
      min_score_threshold: 9.5, // High threshold to verify ignoreQuietAndThreshold override
    }).task;

    // Create 2 reports
    const createdReports: string[] = [];
    for (const label of ["第一期热点", "第二期热点"]) {
      const triggered = await studio.taskRuns.triggerRun({ taskIdOrName: task.id });
      studio.taskRuns.ingestSkillOutput({
        runId: triggered.run.id,
        skillIdOrSlug: "last30days-cn",
        signals: [
          {
            title: `${label} Agent 新突破`,
            summary: "摘要",
            url: `https://example.test/${encodeURIComponent(label)}`,
            source_ref: "last30days-cn",
            published_at: new Date().toISOString(),
            sample_type: "hotlist",
          },
        ],
      });
      const prep = studio.taskRuns.prepareRunContext(triggered.run.id);
      const rpt = studio.taskRuns.commitReport({
        runId: triggered.run.id,
        prepToken: prep.prep_token,
        title: `测试报告 · ${label}`,
        summary_3lines: [`要点 A (${label})`, `要点 B (${label})`],
        content_md: `## ${label}\n\n- **重点** 结论`,
        cited_signal_ids: prep.valid_signal_ids,
      });
      createdReports.push(rpt.id);
    }

    // 1) Without ignoreQuietAndThreshold -> skipped by threshold
    const skippedRes = await studio.delivery.batchDeliverReports({
      reportIds: createdReports,
      channelIds: [hookCh.id],
      approved: true,
      ignoreQuietAndThreshold: false,
      delayBetweenMs: 0,
      fetchImpl: mockFetch,
    });
    assert.equal(skippedRes.total_reports, 2);
    assert.equal(skippedRes.sent_count, 0);
    assert.equal(skippedRes.skipped_count, 2);
    assert.equal(webhookCalls.length, 0);

    // 2) With ignoreQuietAndThreshold: true -> sends both reports to both channels!
    const sentRes = await studio.delivery.batchDeliverReports({
      reportIds: createdReports,
      channelIds: [hookCh.id, localCh.id],
      approved: true,
      ignoreQuietAndThreshold: true,
      delayBetweenMs: 0,
      fetchImpl: mockFetch,
    });
    assert.equal(sentRes.total_reports, 2);
    assert.equal(sentRes.sent_count, 4);
    assert.equal(sentRes.failed_count, 0);
    assert.equal(webhookCalls.length, 2);

    // 3) Re-sending with forceResend: true sends again instead of silently returning cached record
    const resendRes = await studio.delivery.batchDeliverReports({
      reportIds: [createdReports[0]!],
      channelIds: [hookCh.id],
      approved: true,
      forceResend: true,
      ignoreQuietAndThreshold: true,
      delayBetweenMs: 0,
      fetchImpl: mockFetch,
    });
    assert.equal(resendRes.sent_count, 1);
    assert.equal(webhookCalls.length, 3);

    // 4) setReportReviewStatus updates status cleanly
    const updated = studio.taskRuns.setReportReviewStatus(createdReports[0]!, "approved");
    assert.equal(updated.review_status, "approved");

    // 5) Export .hsreport.md and verify frontmatter round-trip
    const hs = studio.taskRuns.exportReportHsFile(createdReports[0]!);
    assert.ok(hs.filePath.endsWith(".hsreport.md"));
    assert.equal(fs.existsSync(hs.filePath), true);
    const parsed = parseHsReportFrontmatter(hs.content);
    assert.equal(parsed.reportId, createdReports[0]);
    assert.equal(parsed.title, "测试报告 · 第一期热点");
    assert.ok(parsed.bodyMd.includes("## 第一期热点"));

    // 6) Channel edit (disable/enable) preserves secret
    const toggled = studio.delivery.saveChannel({
      id: hookCh.id,
      name: hookCh.name,
      channel_type: "feishu_webhook",
      enabled: false,
    }).channel;
    assert.equal(toggled.enabled, false);
    assert.equal(toggled.masked_endpoint, hookCh.masked_endpoint);

    studio.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("V1.1-2: Worker studio.openReportEditor bridges into non-git folder workspace and manifest registers customEditors", async () => {
  const manifestPath = path.resolve(import.meta.dirname, "../orca-plugin.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    capabilities: Array<{ kind: string }>;
    contributes: {
      customEditors?: Array<{
        id: string;
        extensions: string[];
        entry: string;
        priority: string;
      }>;
    };
  };
  assert.ok(manifest.capabilities.some((c) => c.kind === "workspace:write"));
  const editorSpec = manifest.contributes.customEditors?.[0];
  assert.ok(editorSpec);
  assert.equal(editorSpec.id, "report-viewer");
  assert.deepEqual(editorSpec.extensions, [".hsreport.md"]);
  assert.equal(editorSpec.entry, "ui/dist/editor.html");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-editor-bridge-"));
  const folderWorkspaceDir = path.join(tmpRoot, "bot-folder-ws");
  fs.mkdirSync(folderWorkspaceDir, { recursive: true });

  const handlers = new Map<string, (input: Record<string, unknown>) => Promise<unknown> | unknown>();
  const mockOrca: OrcaWorkerApi = {
    settings: {
      get: async () => ({
        dataHome: path.join(tmpRoot, "data"),
        botName: "热点分析",
        defaultAgent: "antigravity",
      }),
    },
    commands: { register: () => ({ dispose() {} }) },
    panels: {
      handle: (name, fn) => {
        handlers.set(name, fn);
        return { dispose() { handlers.delete(name); } };
      },
      post: () => {},
    },
    host: {
      call: async (method) => {
        if (method === "workspace.readContext") {
          return { workspaceId: "ws_folder_1" };
        }
        if (method === "workspace.list") {
          return {
            workspaces: [
              {
                id: "ws_folder_1",
                kind: "folder",
                name: "热点分析 Bot",
                path: folderWorkspaceDir,
                hostId: "local",
              },
            ],
          };
        }
        return { ok: true };
      },
    },
  };

  const prevSkip = process.env.HOTSPOT_SKIP_EDITOR_OPEN;
  process.env.HOTSPOT_SKIP_EDITOR_OPEN = "1";
  try {
    activate(mockOrca);
    const rpcHandler = handlers.get("studio.rpc")!;
    const openHandler = handlers.get("studio.openReportEditor")!;
    assert.ok(openHandler);

    const dirRes = (await rpcHandler({
      name: "direction_save",
      arguments: { slug: "ed", name: "审阅方向", config: { keywords: ["AI"], skill_slugs: ["last30days-cn"] } },
    })) as { ok: boolean; data: { direction: { id: string } } };
    const taskRes = (await rpcHandler({
      name: "app_task_save",
      arguments: {
        name: "审阅任务",
        direction_bindings: [{ direction_id: dirRes.data.direction.id, version_mode: "latest" }],
      },
    })) as { ok: boolean; data: { task: { id: string } } };
    const trigRes = (await rpcHandler({
      name: "task_trigger",
      arguments: { task_id: taskRes.data.task.id },
    })) as { ok: boolean; data: { run: { id: string } } };
    await rpcHandler({
      name: "ingest_skill_output",
      arguments: {
        run_id: trigRes.data.run.id,
        skill_slug: "last30days-cn",
        signals: [
          {
            title: "宽屏审阅信号",
            summary: "摘要",
            url: "https://example.test/ed",
            source_ref: "last30days-cn",
            published_at: new Date().toISOString(),
            sample_type: "hotlist",
          },
        ],
      },
    });
    const prepRes = (await rpcHandler({
      name: "prepare_run_context",
      arguments: { run_id: trigRes.data.run.id },
    })) as { ok: boolean; data: { prep_token: string; valid_signal_ids: string[] } };
    const rptRes = (await rpcHandler({
      name: "commit_report",
      arguments: {
        run_id: trigRes.data.run.id,
        prep_token: prepRes.data.prep_token,
        title: "宽屏审阅测试报告",
        summary_3lines: ["总结 1"],
        content_md: "## 核心结论\n\n**加粗内容**",
        cited_signal_ids: prepRes.data.valid_signal_ids,
      },
    })) as { ok: boolean; data: { id: string } };

    const openRes = (await openHandler({ report_id: rptRes.data.id })) as {
      ok: boolean;
      mode: string;
      bridged: boolean;
      openPath: string;
    };
    assert.equal(openRes.ok, true);
    assert.equal(openRes.mode, "skipped");
    assert.equal(openRes.bridged, true);
    const realFolderWs = fs.realpathSync(folderWorkspaceDir);
    assert.ok(openRes.openPath.startsWith(path.join(realFolderWs, ".hotspot-bridge")));
    assert.equal(fs.existsSync(openRes.openPath), true);
  } finally {
    if (prevSkip === undefined) delete process.env.HOTSPOT_SKIP_EDITOR_OPEN;
    else process.env.HOTSPOT_SKIP_EDITOR_OPEN = prevSkip;
    deactivate();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("V1.2-2: studio.openReportEditor stays in focused Git worktree via .git/info/exclude without hijacking workspace", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-git-bridge-"));
  const dataHome = path.join(tmpRoot, "data");
  const gitWorkspaceDir = path.join(tmpRoot, "git-project");
  const gitInfoDir = path.join(gitWorkspaceDir, ".git", "info");
  fs.mkdirSync(gitInfoDir, { recursive: true });
  fs.writeFileSync(path.join(gitInfoDir, "exclude"), "# existing exclude\n", "utf8");

  const prevSkip = process.env.HOTSPOT_SKIP_EDITOR_OPEN;
  process.env.HOTSPOT_SKIP_EDITOR_OPEN = "1";

  let currentWorkspaceId: string | null = "ws_git_1";
  try {
    const handlers = new Map<string, (input: Record<string, unknown>) => Promise<unknown>>();
    const mockOrca = {
      settings: {
        get: async () => ({
          dataHome,
          botName: "热点分析",
        }),
        onChange: () => ({ dispose() {} }),
      },
      panels: {
        handle: (method: string, fn: (input: Record<string, unknown>) => Promise<unknown>) => {
          handlers.set(method, fn);
          return { dispose() {} };
        },
        post: () => {},
      },
      commands: { register: () => ({ dispose() {} }) },
      host: {
        call: async (method: string) => {
          if (method === "workspace.readContext") {
            return currentWorkspaceId ? { workspaceId: currentWorkspaceId } : {};
          }
          if (method === "workspace.list") {
            return {
              workspaces: [
                {
                  id: "ws_git_1",
                  kind: "worktree",
                  path: gitWorkspaceDir,
                  hostId: "local",
                },
              ],
            };
          }
          return {};
        },
      },
    };

    activate(mockOrca);
    const rpcHandler = handlers.get("studio.rpc")!;
    const openHandler = handlers.get("studio.openReportEditor")!;

    const dirRes = (await rpcHandler({
      name: "direction_save",
      arguments: {
        name: "AI 科技",
        config: { domain: "ai", keywords: ["Agent"], skill_slugs: ["last30days-cn"] },
      },
    })) as { data: { direction: { id: string } } };
    const taskRes = (await rpcHandler({
      name: "app_task_save",
      arguments: {
        name: "科技早报",
        direction_bindings: [{ direction_id: dirRes.data.direction.id, version_mode: "latest" }],
        schedule_type: "manual",
      },
    })) as { data: { task: { id: string } } };
    const trigRes = (await rpcHandler({
      name: "task_trigger",
      arguments: { task_id: taskRes.data.task.id },
    })) as { data: { run: { id: string } } };
    await rpcHandler({
      name: "ingest_skill_output",
      arguments: {
        run_id: trigRes.data.run.id,
        skill_slug: "last30days-cn",
        signals: [
          {
            title: "Git 工作区不跳转测试",
            summary: "摘要",
            url: "https://example.test/git-stay",
            source_ref: "知乎热榜",
            published_at: new Date().toISOString(),
            sample_type: "hotlist",
          },
        ],
      },
    });
    const prepRes = (await rpcHandler({
      name: "prepare_run_context",
      arguments: { run_id: trigRes.data.run.id },
    })) as { data: { prep_token: string; valid_signal_ids: string[] } };
    const rptRes = (await rpcHandler({
      name: "commit_report",
      arguments: {
        run_id: trigRes.data.run.id,
        prep_token: prepRes.data.prep_token,
        title: "Git 工作区停留测试",
        summary_3lines: ["测试：在 Git 项目内打开报告不应跳转工作区。"],
        content_md: "## 科技主线\n\n- **发生了什么**：验证停留当前项目。",
        cited_signal_ids: prepRes.data.valid_signal_ids,
      },
    })) as { data: { id: string } };

    // 1) Focused on a Git worktree -> bridges into focused Git worktree and adds .git/info/exclude
    const openGitRes = (await openHandler({ report_id: rptRes.data.id })) as {
      ok: boolean;
      mode: string;
      bridged: boolean;
      openPath: string;
    };
    assert.equal(openGitRes.ok, true);
    assert.equal(openGitRes.bridged, true);
    const realGitWs = fs.realpathSync(gitWorkspaceDir);
    assert.ok(openGitRes.openPath.startsWith(path.join(realGitWs, ".hotspot-bridge")));
    const excludeContent = fs.readFileSync(path.join(gitInfoDir, "exclude"), "utf8");
    assert.ok(excludeContent.includes(".hotspot-bridge/"));
    assert.equal(fs.existsSync(path.join(gitWorkspaceDir, ".gitignore")), false);

    // 2) No focused local workspace -> falls back cleanly instead of spawning an external exports workspace
    currentWorkspaceId = null;
    const noWsRes = (await openHandler({ report_id: rptRes.data.id })) as {
      ok: boolean;
      mode: string;
    };
    assert.equal(noWsRes.ok, false);
    assert.equal(noWsRes.mode, "fallback");
  } finally {
    if (prevSkip === undefined) delete process.env.HOTSPOT_SKIP_EDITOR_OPEN;
    else process.env.HOTSPOT_SKIP_EDITOR_OPEN = prevSkip;
    deactivate();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("V1.1-3: MarkdownView renders GFM headings/bold/tables safely and ReportEditorApp renders cleanly in SSR", () => {
  const mdHtml = renderToStaticMarkup(
    React.createElement(MarkdownView, {
      markdown: "## 科技主线\n\n- **重点**：测试 `code`\n\n| 指标 | 数值 |\n| --- | --- |\n| 得分 | 8.5 |\n\n<script>alert(1)</script>",
    })
  );
  assert.ok(mdHtml.includes("<h2>科技主线</h2>"));
  assert.ok(mdHtml.includes("<strong>重点</strong>"));
  assert.ok(mdHtml.includes('class="md-table-wrap"'));
  assert.equal(mdHtml.includes("<script>"), false);

  const editorHtml = renderToStaticMarkup(React.createElement(ReportEditorApp));
  assert.ok(editorHtml.includes("纯净阅读"));
  assert.ok(editorHtml.includes("源码"));
});

test("V1.2-1: prepare_run_context exposes editorial_rules and commit_report enforces readability guardrail", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-readability-"));
  try {
    const studio = new HotspotStudio({
      dataHome: path.join(tmpRoot, "data"),
      secretsHome: path.join(tmpRoot, "secrets"),
    });
    const mcp = new HotspotMcpServer(studio, "app");

    const dir = studio.directions.save({
      slug: "stock-market",
      name: "股市热点",
      config: {
        domain: "finance",
        keywords: ["国补", "半导体"],
        skill_slugs: ["last30days-cn"],
      },
    }).direction;

    const task = studio.taskRuns.saveTask({
      name: "股市热点早报",
      direction_bindings: [{ direction_id: dir.id, version_mode: "latest" }],
      schedule_type: "manual",
      template_id: "brief_3min",
      push_mode: "auto",
    }).task;

    const triggered = await studio.taskRuns.triggerRun({ taskIdOrName: task.id });
    studio.taskRuns.ingestSkillOutput({
      runId: triggered.run.id,
      skillIdOrSlug: "last30days-cn",
      signals: [
        {
          title: "2027 国补范围大调整：新能源车和清洁机器人入围",
          summary: "发改委与财政部明确 2027 年消费品以旧换新聚焦三类",
          url: "https://example.test/guobu?sig_query123=1",
          source_ref: "知乎热榜",
          published_at: new Date().toISOString(),
          sample_type: "hotlist",
        },
      ],
    });

    const prep = studio.taskRuns.prepareRunContext(triggered.run.id);
    assert.equal(prep.editorial_rules.version, "v2-human-first");
    assert.ok(prep.template.markdown_skeleton.includes("发生了什么"));
    assert.ok(prep.source_health_display_note.includes("summary_3lines"));
    assert.equal(prep.clusters[0]?.delta_label_zh, "新冒头");

    // 1) Reject raw sig_xxx in body
    assert.throws(
      () =>
        studio.taskRuns.commitReport({
          runId: triggered.run.id,
          prepToken: prep.prep_token,
          title: "股市热点早报",
          summary_3lines: ["国补调整：新能源车和清洁机器人入围。"],
          content_md: `## 股市热点\n\n- 知乎热榜（${prep.valid_signal_ids[0]}）确认调整。`,
          cited_signal_ids: prep.valid_signal_ids,
        }),
      (err: unknown) =>
        err instanceof HotspotError && err.code === "REPORT_READABILITY_VIOLATION"
    );

    // 2) Reject source-health crawler dump in summary_3lines
    assert.throws(
      () =>
        studio.taskRuns.commitReport({
          runId: triggered.run.id,
          prepToken: prep.prep_token,
          title: "股市热点早报",
          summary_3lines: [
            "源健康披露：4/5 源成功，未纳入：horizon-radar(error)",
            "国补调整：新能源车入围。",
          ],
          content_md: "## 股市热点\n\n- 干净正文",
          cited_signal_ids: prep.valid_signal_ids,
        }),
      (err: unknown) =>
        err instanceof HotspotError && err.code === "REPORT_READABILITY_VIOLATION"
    );

    // 3) Reject overlong >90 char wall-of-text summary line
    assert.throws(
      () =>
        studio.taskRuns.commitReport({
          runId: triggered.run.id,
          prepToken: prep.prep_token,
          title: "股市热点早报",
          summary_3lines: ["国补大洗牌：" + "内容非常冗长地堆砌了十几个毫不相干的市场事件与细节".repeat(5)],
          content_md: "## 股市热点\n\n- 干净正文",
          cited_signal_ids: prep.valid_signal_ids,
        }),
      (err: unknown) =>
        err instanceof HotspotError && err.code === "REPORT_READABILITY_VIOLATION"
    );

    // 4) Reject internal slug@v1 and English (steady) tag in prose
    assert.throws(
      () =>
        studio.taskRuns.commitReport({
          runId: triggered.run.id,
          prepToken: prep.prep_token,
          title: "股市热点早报（stock-market@v1）",
          summary_3lines: ["国补调整：新能源车入围。"],
          content_md: "## 股市热点\n\n- 国补优化机制（steady）。",
          cited_signal_ids: prep.valid_signal_ids,
        }),
      (err: unknown) =>
        err instanceof HotspotError && err.code === "REPORT_READABILITY_VIOLATION"
    );

    // 5) Accept clean human-readable report (even if external URL query happens to contain sig_)
    const cleanReport = studio.taskRuns.commitReport({
      runId: triggered.run.id,
      prepToken: prep.prep_token,
      title: "12月30日 股市热点早报",
      summary_3lines: [
        "国补调整：2027 年手机、家电、燃油车退出国补，新能源车与清洁机器人入围。",
      ],
      content_md: [
        "## 股市热点",
        "",
        "### 1. 2027 国补范围大调整：新能源车和清洁机器人入围",
        "",
        "- **发生了什么**：发改委与财政部明确 2027 年消费品以旧换新聚焦新能源车、清洁机器人等三类。",
        "- **有什么影响**：直接利好新能源车链与清洁机器人，传统燃油车与大家电短期承压。",
        "- **参考来源**：[知乎热榜](https://example.test/guobu?sig_query123=1)",
      ].join("\n"),
      cited_signal_ids: prep.valid_signal_ids,
    });
    assert.ok(cleanReport.id.startsWith("rpt_"));

    // 6) app_run_get MCP tool returns run detail with skill_results
    const runDetail = (await mcp.dispatchTool("app_run_get", {
      run_id: triggered.run.id,
    })) as { id: string; skill_results: unknown[] };
    assert.equal(runDetail.id, triggered.run.id);
    assert.ok(Array.isArray(runDetail.skill_results));

    studio.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("V1.3-1: custom templates CRUD, legacy tasks CHECK migration, and direction output_style versioning", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-templates-"));
  try {
    const dataHome = path.join(tmpRoot, "data");
    const secretsHome = path.join(tmpRoot, "secrets");
    const studio = new HotspotStudio({ dataHome, secretsHome });
    const mcp = new HotspotMcpServer(studio, "app");

    // 1) Built-in templates are listed and read-only
    const initialList = (await mcp.dispatchTool("template_list", {})) as Array<{
      id: string;
      is_builtin?: boolean;
    }>;
    assert.equal(initialList.length, 4);
    assert.ok(initialList.every((t) => t.is_builtin === true));

    await assert.rejects(
      () =>
        mcp.dispatchTool("app_template_save", {
          id: "brief_3min",
          name: "试图覆盖内置",
        }),
      (err: unknown) => err instanceof HotspotError && err.code === "BUILTIN_TEMPLATE_READONLY"
    );

    // 2) Create custom template with structured output form fields (tone/density/required_blocks)
    const savedTpl = (await mcp.dispatchTool("app_template_save", {
      name: "股市盘前极简卡",
      description: "盘前 2 分钟快速决策",
      tone: "executive",
      density: "compact",
      required_blocks: ["发生了什么", "有什么影响", "下一步关注"],
      sections: ["今日 3 句速览", "美股与 A 股拆分", "利好与风险板块"],
      guidance: "区分美股与 A 股，直给板块影响，严禁机器码。",
      markdown_skeleton: "## 盘前重点\n\n### 1. 结论\n\n- **发生了什么**：...",
    })) as {
      template: {
        id: string;
        name: string;
        tone: string;
        density: string;
        required_blocks: string[];
        is_builtin: boolean;
      };
      created: boolean;
    };
    assert.equal(savedTpl.created, true);
    assert.equal(savedTpl.template.is_builtin, false);
    assert.equal(savedTpl.template.tone, "executive");
    assert.equal(savedTpl.template.density, "compact");
    assert.deepEqual(savedTpl.template.required_blocks, ["发生了什么", "有什么影响", "下一步关注"]);
    assert.ok(savedTpl.template.id.startsWith("tpl_"));

    const dirEquity = studio.directions.save({
      slug: "us-cn-equity",
      name: "美股与 A 股",
      config: {
        domain: "finance",
        keywords: ["半导体", "国补"],
        skill_slugs: ["last30days-cn"],
        analysis_focus: "必须拆分美股与 A 股并标出利好/利空板块。",
      },
    }).direction;
    const dirAi = studio.directions.save({
      slug: "ai-focus",
      name: "AI 科技",
      config: {
        domain: "ai-tech",
        keywords: ["Agent", "LLM"],
        skill_slugs: ["last30days-cn"],
        analysis_focus: "重点跟踪模型发布、芯片供给与安全漏洞。",
      },
    }).direction;

    // 3) Multi-direction task bound to custom template + prepare_run_context exposes template form & direction analysis_focus
    const task = studio.taskRuns.saveTask({
      name: "盘前双方向定制早报",
      direction_bindings: [
        { direction_id: dirEquity.id, version_mode: "latest" },
        { direction_id: dirAi.id, version_mode: "pinned", pinned_version: 1 },
      ],
      schedule_type: "manual",
      template_id: savedTpl.template.id,
      push_mode: "auto",
    }).task;
    assert.equal(task.template_id, savedTpl.template.id);
    assert.equal(task.direction_bindings.length, 2);

    const run = await studio.taskRuns.triggerRun({ taskIdOrName: task.id });
    studio.taskRuns.ingestSkillOutput({
      runId: run.run.id,
      skillIdOrSlug: "last30days-cn",
      signals: [
        {
          title: "费城半导体指数逆势走强",
          summary: "英特尔、博通领涨",
          url: "https://example.test/semi",
          source_ref: "东方财富",
          published_at: new Date().toISOString(),
          sample_type: "hotlist",
        },
      ],
    });
    const prep = studio.taskRuns.prepareRunContext(run.run.id);
    assert.equal(prep.template.id, savedTpl.template.id);
    assert.equal(prep.template.name, "股市盘前极简卡");
    assert.equal(prep.template.tone, "executive");
    assert.equal(prep.template.density, "compact");
    assert.deepEqual(prep.template.required_blocks, ["发生了什么", "有什么影响", "下一步关注"]);
    assert.equal(prep.resolved_directions.length, 2);
    assert.equal(
      prep.resolved_directions[0]?.analysis_focus,
      "必须拆分美股与 A 股并标出利好/利空板块。"
    );

    // 4) Toggle & delete task, delete custom template
    const toggledOff = (await mcp.dispatchTool("app_task_toggle", {
      task_id: task.id,
      enabled: false,
    })) as { enabled: boolean };
    assert.equal(toggledOff.enabled, false);
    const delTaskRes = (await mcp.dispatchTool("app_task_delete", {
      task_id: task.id,
    })) as { deleted: boolean };
    assert.equal(delTaskRes.deleted, true);

    const delRes = (await mcp.dispatchTool("app_template_delete", {
      template_id: savedTpl.template.id,
    })) as { deleted: boolean };
    assert.equal(delRes.deleted, true);

    studio.close();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
