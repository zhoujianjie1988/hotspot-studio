import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { HotspotStudio } from "../studio.js";
import { HotspotMcpServer } from "../mcp/server.js";
import { formatError } from "../errors.js";

const execFileAsync = promisify(execFile);

export interface Disposable {
  dispose(): void;
}

export interface OrcaWorkerApi {
  settings: {
    get(): Promise<Record<string, unknown>>;
  };
  commands: {
    register(id: string, handler: () => Promise<unknown> | unknown): Disposable;
  };
  panels: {
    handle(
      name: string,
      handler: (input: Record<string, unknown>) => Promise<unknown> | unknown
    ): Disposable;
    post(event: string, payload: unknown): void;
  };
  host: {
    call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
}

interface WorkerSettings {
  dataHome?: string;
  botName: string;
  defaultAgent: string;
}

let activeStudio: HotspotStudio | null = null;
let activeMcp: HotspotMcpServer | null = null;
let activeKey = "";
let activeDisposables: Disposable[] = [];

function resolveOrcaBin(): string {
  if (process.env.ORCA_CLI_COMMAND && fs.existsSync(process.env.ORCA_CLI_COMMAND)) {
    return process.env.ORCA_CLI_COMMAND;
  }
  const macDefault = "/Applications/Orca.app/Contents/Resources/bin/orca";
  if (fs.existsSync(macDefault)) return macDefault;
  return "orca";
}

async function readSettings(orca: OrcaWorkerApi): Promise<WorkerSettings> {
  let dataHome = "";
  let botName = "热点分析";
  let defaultAgent = "antigravity";
  try {
    const s = (await orca.settings.get()) ?? {};
    if (typeof s.dataHome === "string" && s.dataHome.trim()) dataHome = s.dataHome.trim();
    if (typeof s.botName === "string" && s.botName.trim()) botName = s.botName.trim();
    if (typeof s.defaultAgent === "string" && s.defaultAgent.trim()) defaultAgent = s.defaultAgent.trim();
  } catch {
    // ignore in headless/mock hosts
  }
  return {
    ...(dataHome ? { dataHome } : {}),
    botName,
    defaultAgent,
  };
}

function getRuntime(settings: WorkerSettings): { studio: HotspotStudio; mcp: HotspotMcpServer } {
  const key = settings.dataHome ?? "__default__";
  if (!activeStudio || !activeMcp || activeKey !== key) {
    if (activeStudio) {
      try {
        activeStudio.close();
      } catch {
        // ignore
      }
    }
    activeStudio = new HotspotStudio({
      ...(settings.dataHome ? { dataHome: settings.dataHome } : {}),
    });
    activeMcp = new HotspotMcpServer(activeStudio, "app");
    activeKey = key;
  }
  return { studio: activeStudio, mcp: activeMcp };
}

async function findBotChat(botName: string): Promise<{
  ready: boolean;
  chatId: string | null;
  workspaceId: string | null;
  reason: string | null;
}> {
  try {
    const bin = resolveOrcaBin();
    const { stdout } = await execFileAsync(bin, ["bot", "chats", "--bot", botName, "--json"], {
      timeout: 6000,
    });
    const parsed = JSON.parse(stdout || "{}") as unknown;
    const arr = Array.isArray(parsed)
      ? (parsed as Array<Record<string, unknown>>)
      : Array.isArray((parsed as { chats?: unknown[] })?.chats)
        ? ((parsed as { chats: Array<Record<string, unknown>> }).chats)
        : [];
    const home = arr.find((c) => c.home === true) ?? arr[0];
    if (!home || typeof home.id !== "string") {
      return { ready: false, chatId: null, workspaceId: null, reason: `未找到「${botName}」Bot 的活跃会话` };
    }
    return {
      ready: true,
      chatId: home.id,
      workspaceId: typeof home.workspaceId === "string" ? home.workspaceId : null,
      reason: null,
    };
  } catch (err) {
    return {
      ready: false,
      chatId: null,
      workspaceId: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

async function updateStatusBar(orca: OrcaWorkerApi, studio: HotspotStudio): Promise<void> {
  try {
    const ov = studio.getOverview();
    const c = ov.counts;
    const warn = c.pending_reviews > 0 || c.failed_deliveries > 0;
    await orca.host.call("statusBar.update", {
      id: "hotspot-summary",
      text: `热点: ${c.tasks_total}任务 · ${c.pending_reviews}待审 · ${c.failed_deliveries}失败`,
      tone: warn ? "warning" : "neutral",
      tooltip: `Hotspot Studio：${c.directions}方向 / ${c.skills_enabled}启用源 / ${c.pending_reviews}待审推送 / ${c.failed_deliveries}失败（点击刷新）`,
    });
  } catch {
    // ignore on mock hosts
  }
}

function cronToRRule(cronExpr: string): string {
  // Basic 5-field cron (min hour * * dow) to RFC5545 RRULE for Orca automations
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return "FREQ=DAILY;BYHOUR=8;BYMINUTE=30";
  const [min, hour, , , dow] = parts;
  const m = /^\d+$/.test(min!) ? Number(min) : 30;
  const h = /^\d+$/.test(hour!) ? Number(hour) : 8;
  const dayMap: Record<string, string> = {
    "0": "SU",
    "1": "MO",
    "2": "TU",
    "3": "WE",
    "4": "TH",
    "5": "FR",
    "6": "SA",
    "7": "SU",
  };
  if (dow && dow !== "*" && dayMap[dow]) {
    return `FREQ=WEEKLY;BYDAY=${dayMap[dow]};BYHOUR=${h};BYMINUTE=${m}`;
  }
  return `FREQ=DAILY;BYHOUR=${h};BYMINUTE=${m}`;
}

export default function activate(orca: OrcaWorkerApi): void {
  activeDisposables.push(
    orca.commands.register("hotspotStudio.refresh", async () => {
      const s = await readSettings(orca);
      const { studio } = getRuntime(s);
      await updateStatusBar(orca, studio);
      orca.panels.post("studio.updated", { ts: Date.now() });
      return { ok: true };
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.rpc", async (input) => {
      const s = await readSettings(orca);
      const { studio, mcp } = getRuntime(s);
      const name = String(input?.name ?? "");
      const args = (input?.arguments as Record<string, unknown> | undefined) ?? {};
      try {
        const data = await mcp.dispatchTool(name, args);
        await updateStatusBar(orca, studio);
        return { ok: true, data };
      } catch (err) {
        return formatError(err);
      }
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.botStatus", async () => {
      const s = await readSettings(orca);
      const bot = await findBotChat(s.botName);
      return { ok: true, botName: s.botName, ...bot };
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.dispatchBot", async (input) => {
      const s = await readSettings(orca);
      const action = String(input?.action ?? "compile_run");
      const runId = String(input?.run_id ?? "");
      const taskName = String(input?.task_name ?? "");
      const bot = await findBotChat(s.botName);
      if (!bot.ready || !bot.chatId) {
        return { ok: false, message: bot.reason ?? `「${s.botName}」Bot 未就绪` };
      }
      const prompt =
        action === "compile_run"
          ? `请对 Hotspot Studio 批次 ${runId}（任务：${taskName}）执行零 Key 两段式汇合报告：先调用 prepare_run_context("${runId}") 获取热点簇与 valid_signal_ids 白名单，整理 3 行速览与深度解读后调用 commit_report 落盘；若该任务为审核后推，回复 render_visual_card 等我确认再推送。`
          : String(input?.prompt ?? `查看 Hotspot Studio 总览并汇报最新热点状态。`);

      const bin = resolveOrcaBin();
      await execFileAsync(bin, ["agent", "send", `orca_session_id:${bot.chatId}`, prompt, "--json"], {
        timeout: 20_000,
      });
      return { ok: true, botName: s.botName, chatId: bot.chatId, message: `已派发至「${s.botName}」Bot。` };
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.syncTaskAutomation", async (input) => {
      const taskId = String(input?.task_id ?? "");
      const s = await readSettings(orca);
      const { studio } = getRuntime(s);
      const task = studio.taskRuns.getTask(taskId);
      if (!task) {
        return { ok: false, message: `未找到任务: ${taskId}` };
      }
      const creationKey = `hotspot-studio-task-${task.id}`;
      const schedule = cronToRRule(task.cron_expr || "30 8 * * *");
      const prompt = `执行 Hotspot Studio 定时汇报任务「${task.name}」（task_id=${task.id}）：1) 调用 task_trigger 采集并汇合；2) 若含 agent_skill 上游源则执行只读抓取并调用 ingest_skill_output；3) 调用 prepare_run_context → commit_report 落盘；4) 如 push_mode 为 auto 则调用 delivery_approve_and_send 自动推送，否则调用 render_visual_card 等待主人审核放行。`;

      try {
        const listRes = await orca.host.call("automation.list");
        const automations = Array.isArray(listRes?.automations)
          ? (listRes.automations as Array<Record<string, unknown>>)
          : [];
        const existing = automations.find((a) => a.creationKey === creationKey);
        if (existing && typeof existing.id === "string") {
          await orca.host.call("automation.update", {
            automationId: existing.id,
            enabled: task.enabled && task.schedule_type === "cron",
            schedule,
            prompt,
          });
          studio.db
            .prepare(`UPDATE tasks SET orca_automation_id = ? WHERE id = ?`)
            .run(existing.id, task.id);
          return { ok: true, automationId: existing.id, schedule, message: "已同步更新 Orca 定时任务。" };
        }

        const bot = await findBotChat(s.botName);
        let wsId = bot.workspaceId;
        if (!wsId) {
          const wsRes = await orca.host.call("workspace.readContext");
          wsId =
            typeof (wsRes?.workspace as { id?: string } | undefined)?.id === "string"
              ? (wsRes.workspace as { id: string }).id
              : typeof wsRes?.id === "string"
                ? wsRes.id
                : null;
        }
        if (!wsId) {
          return { ok: false, message: "未找到可用工作区 ID，请先在 Orca 打开一个工作区后再同步定时。" };
        }
        const created = await orca.host.call("automation.create", {
          name: `Hotspot: ${task.name}`,
          prompt,
          agent: s.defaultAgent,
          workspaceId: wsId,
          schedule,
          timezone: "Asia/Shanghai",
          enabled: task.enabled && task.schedule_type === "cron",
          creationKey,
        });
        const autoId = String(created.automationId ?? "");
        if (autoId) {
          studio.db
            .prepare(`UPDATE tasks SET orca_automation_id = ? WHERE id = ?`)
            .run(autoId, task.id);
        }
        return { ok: true, automationId: autoId, schedule, message: `已创建 Orca 定时任务 (${schedule})。` };
      } catch (err) {
        return {
          ok: false,
          message: `同步 Orca 定时任务失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    })
  );

  // Initial status bar sync
  void readSettings(orca).then(async (s) => {
    const { studio } = getRuntime(s);
    await updateStatusBar(orca, studio);
  });
}

export function deactivate(): void {
  for (const d of activeDisposables) {
    try {
      d.dispose();
    } catch {
      // ignore
    }
  }
  activeDisposables = [];
  if (activeStudio) {
    try {
      activeStudio.close();
    } catch {
      // ignore
    }
    activeStudio = null;
    activeMcp = null;
    activeKey = "";
  }
}

export { activate };
export const WORKER_PLUGIN_ROOT = path.resolve(import.meta.dirname, "..", "..");
