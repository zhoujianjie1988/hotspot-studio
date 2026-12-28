import { HotspotError, formatError } from "../errors.js";
import { HotspotStudio } from "../studio.js";
import { openInBrowser, startStandaloneUiServer } from "../web/server.js";
import { initWorkspace } from "./init.js";

const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "all",
  "enabled",
  "approve",
  "force",
  "open",
  "demo",
]);

function parseArgs(argv: string[]) {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function getStr(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

function printOutput(data: unknown, asJson: boolean) {
  if (asJson) {
    process.stdout.write(JSON.stringify({ ok: true, data }, null, 2) + "\n");
  } else if (typeof data === "string") {
    process.stdout.write(data + "\n");
  } else {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  }
}

export async function runCli(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgs(argv);
  const asJson = Boolean(flags.json);
  const dataHome = getStr(flags, "data-home");
  const secretsHome = getStr(flags, "secrets-home");

  if (positionals.length === 0 || flags.help) {
    const helpText = [
      "hotspot-studio - Local-First 市场热点分析工作台 CLI",
      "",
      "Usage: hotspot-studio <group> <action> [options]",
      "",
      "Groups:",
      "  init [--demo]                            幂等初始化零 Key 示例方向、任务与本地归档",
      "  ui|serve [--port 4321] [--host 127.0.0.1] [--open]  启动独立本地 Web UI 服务",
      "  overview                                 查看工作台总览统计",
      "  direction list|save|versions|diff|rollback  分析方向多版本管理",
      "  skill list|register|health|enable|disable   上游 Skill 管理模块",
      "  channel list|save|test|delete               推送通道 / Webhook 管理",
      "  task list|save|trigger                      多入口汇报任务与运行",
      "  run prepare|commit|ingest                   零 Key 两段式汇合编译",
      "  report list|get|notes|export                报告查阅、批注与导出",
      "  delivery list|send|retry                    推送放行、重试与审计流水",
      "",
      "Global options:",
      "  --data-home <path>       覆盖默认数据目录 (~/.hotspot-studio/data)",
      "  --secrets-home <path>    覆盖默认密钥目录 (~/.hotspot-studio/secrets)",
      "  --json                   以结构化 JSON 格式输出（含自愈报错字段）",
    ].join("\n");
    printOutput(helpText, false);
    return 0;
  }

  const [group, action] = positionals;

  if (group === "init") {
    try {
      const result = initWorkspace({
        dataHome,
        secretsHome,
        demo: Boolean(flags.demo),
      });
      if (asJson) {
        printOutput(result, true);
      } else if (result.already_has_data) {
        printOutput(
          [
            `Hotspot Studio 已跳过初始化（保留现有数据）：${result.data_home}`,
            `现有统计：${result.summary.directions} 个方向 / ${result.summary.tasks} 个任务 / ${result.summary.channels} 个通道 / ${result.summary.skills} 个 Skill`,
            `启动独立 Web UI：hotspot-studio ui --open`,
          ].join("\n"),
          false
        );
      } else {
        printOutput(
          [
            `Hotspot Studio 初始化完成！`,
            `数据目录: ${result.data_home}`,
            `已创建零 Key 示例：`,
            `  - 内置源: ${result.created.skill_slug}`,
            `  - 归档通道: ${result.created.channel_id} (local_markdown)`,
            `  - 分析方向: ${result.created.direction_id} (ai-tech-demo)`,
            `  - 汇报任务: ${result.created.task_id}`,
            `下一步：`,
            ...result.next_steps.map((s) => `  $ ${s}`),
          ].join("\n"),
          false
        );
      }
      return 0;
    } catch (err) {
      const formatted = formatError(err);
      if (asJson) {
        process.stdout.write(JSON.stringify(formatted, null, 2) + "\n");
      } else {
        process.stderr.write(`Error [${formatted.error.code}]: ${formatted.error.message}\nFix: ${formatted.error.fix}\n`);
      }
      return 1;
    }
  }

  if (group === "ui" || group === "serve") {
    try {
      const host = getStr(flags, "host") || "127.0.0.1";
      const portRaw = getStr(flags, "port");
      const port = portRaw !== undefined ? Number(portRaw) : 4321;
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new HotspotError({
          code: "INVALID_PORT",
          message: `非法端口号: ${portRaw}`,
          recovery: "user",
          fix: "请使用 0–65535 之间的整数端口，例如 --port 4321。",
        });
      }

      const handle = await startStandaloneUiServer({
        host,
        port,
        dataHome,
        secretsHome,
      });

      const lines = [
        `🔥 Hotspot Studio Standalone Web UI is running`,
        `   URL:       ${handle.url}`,
        `   Data Home: ${handle.getDataHome()}`,
        `   Press Ctrl+C to stop.`,
      ];
      process.stdout.write(lines.join("\n") + "\n");

      if (flags.open) {
        openInBrowser(handle.url);
      }

      await new Promise<void>((resolve) => {
        let shuttingDown = false;
        const onSignal = () => {
          if (shuttingDown) return;
          shuttingDown = true;
          process.off("SIGINT", onSignal);
          process.off("SIGTERM", onSignal);
          void handle.close().finally(() => {
            process.stdout.write("\nHotspot Studio Web UI stopped cleanly.\n");
            resolve();
          });
        };
        process.on("SIGINT", onSignal);
        process.on("SIGTERM", onSignal);
      });

      return 0;
    } catch (err) {
      const formatted = formatError(err);
      if (asJson) {
        process.stdout.write(JSON.stringify(formatted, null, 2) + "\n");
      } else {
        process.stderr.write(`Error [${formatted.error.code}]: ${formatted.error.message}\nFix: ${formatted.error.fix}\n`);
      }
      return 1;
    }
  }

  let studio: HotspotStudio | null = null;
  try {
    studio = new HotspotStudio({ dataHome, secretsHome });

    if (group === "overview") {
      printOutput(studio.getOverview(), asJson);
      return 0;
    }

    if (group === "direction") {
      if (action === "list") {
        printOutput(studio.directions.list(Boolean(flags.all)), asJson);
        return 0;
      }
      if (action === "save") {
        const configRaw = getStr(flags, "config");
        const config = configRaw ? JSON.parse(configRaw) : {};
        const name = getStr(flags, "name") || getStr(flags, "slug");
        if (!name) {
          throw new HotspotError({
            code: "MISSING_ARGUMENT",
            message: "缺少 --name 参数",
            recovery: "agent",
            fix: '示例: hotspot-studio direction save --slug ai-tech --name "AI赛道" --config \'{"keywords":["Agent"]}\' --json',
          });
        }
        const res = studio.directions.save({
          id: getStr(flags, "id"),
          slug: getStr(flags, "slug"),
          name,
          description: getStr(flags, "description"),
          config,
          change_note: getStr(flags, "note"),
        });
        printOutput(res, asJson);
        return 0;
      }
      if (action === "versions") {
        const id = positionals[2] || getStr(flags, "id");
        if (!id) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少方向 ID/slug", recovery: "agent", fix: "提供方向 ID 或 slug" });
        printOutput(studio.directions.listVersions(id), asJson);
        return 0;
      }
      if (action === "diff") {
        const id = positionals[2] || getStr(flags, "id");
        const fromV = Number(getStr(flags, "from"));
        const toV = Number(getStr(flags, "to"));
        if (!id || !fromV || !toV) {
          throw new HotspotError({ code: "MISSING_ARGUMENT", message: "需要提供方向 ID、--from 与 --to 版本号", recovery: "agent", fix: "hotspot-studio direction diff <id> --from 1 --to 2 --json" });
        }
        printOutput(studio.directions.diff(id, fromV, toV), asJson);
        return 0;
      }
      if (action === "rollback") {
        const id = positionals[2] || getStr(flags, "id");
        const target = Number(getStr(flags, "to"));
        if (!id || !target) {
          throw new HotspotError({ code: "MISSING_ARGUMENT", message: "需要提供方向 ID 与 --to 目标版本号", recovery: "agent", fix: "hotspot-studio direction rollback <id> --to 1 --json" });
        }
        printOutput(studio.directions.rollback(id, target), asJson);
        return 0;
      }
    }

    if (group === "skill") {
      if (action === "list") {
        printOutput(studio.skills.list(Boolean(flags.enabled)), asJson);
        return 0;
      }
      if (action === "register") {
        const slug = getStr(flags, "slug");
        const name = getStr(flags, "name") || slug;
        const adapter = getStr(flags, "adapter") || "cli";
        if (!slug || !name) {
          throw new HotspotError({ code: "MISSING_ARGUMENT", message: "需要 --slug 与 --name", recovery: "agent", fix: "提供 --slug 和 --name" });
        }
        const spec = getStr(flags, "spec") ? JSON.parse(getStr(flags, "spec")!) : {};
        const domains = getStr(flags, "domains") ? getStr(flags, "domains")!.split(",").map((s) => s.trim()).filter(Boolean) : [];
        printOutput(
          studio.skills.register({
            slug,
            name,
            adapter_type: adapter as "cli",
            domains,
            command_spec: spec,
            timeout_sec: getStr(flags, "timeout") ? Number(getStr(flags, "timeout")) : 30,
          }),
          asJson
        );
        return 0;
      }
      if (action === "health") {
        const slug = positionals[2] || getStr(flags, "slug");
        if (!slug) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 Skill slug", recovery: "agent", fix: "hotspot-studio skill health <slug> --json" });
        printOutput(await studio.skills.checkHealth(slug), asJson);
        return 0;
      }
      if (action === "enable" || action === "disable") {
        const slug = positionals[2] || getStr(flags, "slug");
        if (!slug) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 Skill slug", recovery: "agent", fix: "提供 Skill slug" });
        printOutput(studio.skills.setEnabled(slug, action === "enable"), asJson);
        return 0;
      }
    }

    if (group === "channel") {
      if (action === "list") {
        printOutput(studio.delivery.listChannels(), asJson);
        return 0;
      }
      if (action === "save") {
        const name = getStr(flags, "name");
        const type = getStr(flags, "type") || "feishu_webhook";
        if (!name) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 --name", recovery: "agent", fix: "提供通道名称 --name" });
        const quietRaw = getStr(flags, "quiet");
        const quietHours = quietRaw ? JSON.parse(quietRaw) : null;
        printOutput(
          studio.delivery.saveChannel({
            id: getStr(flags, "id"),
            name,
            channel_type: type as "feishu_webhook",
            webhook_url: getStr(flags, "url"),
            signing_secret: getStr(flags, "secret"),
            required_keyword: getStr(flags, "keyword"),
            quiet_hours: quietHours,
          }),
          asJson
        );
        return 0;
      }
      if (action === "test") {
        const id = positionals[2] || getStr(flags, "id");
        if (!id) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少通道 ID/名称", recovery: "agent", fix: "hotspot-studio channel test <id> --json" });
        printOutput(await studio.delivery.testSendChannel(id), asJson);
        return 0;
      }
      if (action === "delete") {
        const id = positionals[2] || getStr(flags, "id");
        if (!id) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少通道 ID/名称", recovery: "agent", fix: "hotspot-studio channel delete <id> --json" });
        printOutput({ deleted: studio.delivery.deleteChannel(id) }, asJson);
        return 0;
      }
    }

    if (group === "task") {
      if (action === "list") {
        printOutput(studio.taskRuns.listTasks(), asJson);
        return 0;
      }
      if (action === "save") {
        const name = getStr(flags, "name");
        const bindingsRaw = getStr(flags, "bindings");
        if (!name || !bindingsRaw) {
          throw new HotspotError({ code: "MISSING_ARGUMENT", message: "需要 --name 与 --bindings JSON", recovery: "agent", fix: "提供任务名称与方向绑定 JSON" });
        }
        printOutput(
          studio.taskRuns.saveTask({
            id: getStr(flags, "id"),
            name,
            direction_bindings: JSON.parse(bindingsRaw),
            schedule_type: (getStr(flags, "schedule") as "cron" | "manual") || "manual",
            cron_expr: getStr(flags, "cron") || "",
            template_id: (getStr(flags, "template") as "brief_3min") || "brief_3min",
            channel_ids: getStr(flags, "channels") ? getStr(flags, "channels")!.split(",").map((s) => s.trim()).filter(Boolean) : [],
            push_mode: (getStr(flags, "push-mode") as "auto" | "review_required") || "review_required",
          }),
          asJson
        );
        return 0;
      }
      if (action === "trigger") {
        const taskId = positionals[2] || getStr(flags, "task");
        if (!taskId) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少任务 ID/名称", recovery: "agent", fix: "hotspot-studio task trigger <task_id> --json" });
        printOutput(await studio.taskRuns.triggerRun({ taskIdOrName: taskId }), asJson);
        return 0;
      }
    }

    if (group === "run") {
      if (action === "prepare") {
        const runId = positionals[2] || getStr(flags, "run");
        if (!runId) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 run_id", recovery: "agent", fix: "hotspot-studio run prepare <run_id> --json" });
        printOutput(studio.taskRuns.prepareRunContext(runId), asJson);
        return 0;
      }
      if (action === "ingest") {
        const runId = getStr(flags, "run");
        const skill = getStr(flags, "skill");
        const signalsRaw = getStr(flags, "signals");
        if (!runId || !skill || !signalsRaw) {
          throw new HotspotError({ code: "MISSING_ARGUMENT", message: "需要 --run、--skill 与 --signals JSON", recovery: "agent", fix: "提供完整参数" });
        }
        printOutput(
          studio.taskRuns.ingestSkillOutput({
            runId,
            skillIdOrSlug: skill,
            signals: JSON.parse(signalsRaw),
          }),
          asJson
        );
        return 0;
      }
      if (action === "commit") {
        const payloadRaw = getStr(flags, "payload");
        if (!payloadRaw) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 --payload JSON", recovery: "agent", fix: "提供 commit JSON payload" });
        printOutput(studio.taskRuns.commitReport(JSON.parse(payloadRaw)), asJson);
        return 0;
      }
    }

    if (group === "report") {
      if (action === "list") {
        printOutput(studio.taskRuns.listReports(getStr(flags, "task")), asJson);
        return 0;
      }
      if (action === "get") {
        const id = positionals[2] || getStr(flags, "id");
        if (!id) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 report_id", recovery: "agent", fix: "提供 report_id" });
        printOutput(studio.taskRuns.getReport(id), asJson);
        return 0;
      }
      if (action === "notes") {
        const id = positionals[2] || getStr(flags, "id");
        const text = getStr(flags, "text") ?? "";
        if (!id) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 report_id", recovery: "agent", fix: "提供 report_id" });
        printOutput(studio.taskRuns.updateUserNotes(id, text), asJson);
        return 0;
      }
      if (action === "export") {
        const id = positionals[2] || getStr(flags, "id");
        if (!id) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 report_id", recovery: "agent", fix: "提供 report_id" });
        printOutput(studio.taskRuns.exportReportMarkdown(id), asJson);
        return 0;
      }
    }

    if (group === "delivery") {
      if (action === "list") {
        printOutput(studio.delivery.listDeliveries(getStr(flags, "report")), asJson);
        return 0;
      }
      if (action === "send") {
        const reportId = positionals[2] || getStr(flags, "report");
        if (!reportId) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 report_id", recovery: "agent", fix: "hotspot-studio delivery send <report_id> --approve --json" });
        printOutput(
          await studio.delivery.deliverReport(reportId, {
            approved: Boolean(flags.approve),
            forceResend: Boolean(flags.force),
          }),
          asJson
        );
        return 0;
      }
      if (action === "retry") {
        const dlvId = positionals[2] || getStr(flags, "id");
        if (!dlvId) throw new HotspotError({ code: "MISSING_ARGUMENT", message: "缺少 delivery_id", recovery: "agent", fix: "hotspot-studio delivery retry <delivery_id> --json" });
        printOutput(await studio.delivery.retryDelivery(dlvId), asJson);
        return 0;
      }
    }

    throw new HotspotError({
      code: "UNKNOWN_COMMAND",
      message: `未知命令: ${positionals.join(" ")}`,
      recovery: "agent",
      fix: "运行 hotspot-studio --help 查看全部可用命令。",
    });
  } catch (err) {
    const formatted = formatError(err);
    if (asJson) {
      process.stdout.write(JSON.stringify(formatted, null, 2) + "\n");
    } else {
      process.stderr.write(`Error [${formatted.error.code}]: ${formatted.error.message}\nFix: ${formatted.error.fix}\n`);
    }
    return 1;
  } finally {
    studio?.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
