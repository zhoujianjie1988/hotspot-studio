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

interface BotChatResult {
  ready: boolean;
  chatId: string | null;
  workspaceId: string | null;
  reason: string | null;
}

interface ManagedRuntime {
  key: string;
  studio: HotspotStudio;
  mcp: HotspotMcpServer;
  activeUsers: number;
  retired: boolean;
}

const MUTATING_TOOLS = new Set<string>([
  "direction_save",
  "app_direction_rollback",
  "app_direction_clone",
  "skill_register",
  "app_skill_toggle",
  "app_skill_health_check",
  "app_task_save",
  "task_trigger",
  "ingest_skill_output",
  "prepare_run_context",
  "commit_report",
  "report_update_notes",
  "app_channel_save",
  "app_channel_delete",
  "delivery_approve_and_send",
  "delivery_retry",
]);

const BOT_STATUS_CACHE_TTL_MS = 15_000;

let isActive = false;
let activationEpoch = 0;
let activeRuntime: ManagedRuntime | null = null;
let activeDisposables: Disposable[] = [];
let lastStatusBarSignature = "";
const botStatusCache = new Map<string, { value: BotChatResult; expiresAt: number }>();
const inFlightBotChecks = new Map<string, Promise<BotChatResult>>();

function toStrictOrcaJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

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

function maybeCloseRetiredRuntime(rt: ManagedRuntime): void {
  if (rt.retired && rt.activeUsers <= 0) {
    try {
      rt.studio.close();
    } catch {
      // ignore
    }
  }
}

function acquireRuntime(settings: WorkerSettings): ManagedRuntime {
  const key = settings.dataHome ?? "__default__";
  if (!activeRuntime || activeRuntime.key !== key) {
    if (activeRuntime) {
      const prev = activeRuntime;
      prev.retired = true;
      maybeCloseRetiredRuntime(prev);
    }
    const studio = new HotspotStudio({
      ...(settings.dataHome ? { dataHome: settings.dataHome } : {}),
    });
    const mcp = new HotspotMcpServer(studio, "app");
    activeRuntime = {
      key,
      studio,
      mcp,
      activeUsers: 0,
      retired: false,
    };
  }
  activeRuntime.activeUsers += 1;
  return activeRuntime;
}

function releaseRuntime(rt: ManagedRuntime): void {
  rt.activeUsers = Math.max(0, rt.activeUsers - 1);
  maybeCloseRetiredRuntime(rt);
}

async function withRuntime<T>(
  settings: WorkerSettings,
  fn: (rt: { studio: HotspotStudio; mcp: HotspotMcpServer }) => Promise<T> | T
): Promise<T> {
  const rt = acquireRuntime(settings);
  try {
    return await fn(rt);
  } finally {
    releaseRuntime(rt);
  }
}

async function findBotChat(botName: string, force = false): Promise<BotChatResult> {
  const now = Date.now();
  if (!force) {
    const cached = botStatusCache.get(botName);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const existing = inFlightBotChecks.get(botName);
  if (existing) {
    return existing;
  }

  const checkPromise = (async (): Promise<BotChatResult> => {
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
        return {
          ready: false,
          chatId: null,
          workspaceId: null,
          reason: `未找到「${botName}」Bot 的活跃会话`,
        };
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
  })();

  inFlightBotChecks.set(botName, checkPromise);
  try {
    const result = await checkPromise;
    botStatusCache.set(botName, {
      value: result,
      expiresAt: Date.now() + BOT_STATUS_CACHE_TTL_MS,
    });
    return result;
  } finally {
    if (inFlightBotChecks.get(botName) === checkPromise) {
      inFlightBotChecks.delete(botName);
    }
  }
}

async function updateStatusBar(
  orca: OrcaWorkerApi,
  studio: HotspotStudio,
  force = false
): Promise<void> {
  if (!isActive) return;
  try {
    const ov = studio.getOverview();
    const c = ov.counts;
    const warn = c.pending_reviews > 0 || c.failed_deliveries > 0;
    const payload = {
      id: "hotspot-summary",
      text: `热点: ${c.tasks_total}任务 · ${c.pending_reviews}待审 · ${c.failed_deliveries}失败`,
      tone: warn ? "warning" : "neutral",
      tooltip: `Hotspot Studio：${c.directions}方向 / ${c.skills_enabled}启用源 / ${c.pending_reviews}待审推送 / ${c.failed_deliveries}失败（点击刷新）`,
    };
    const sig = JSON.stringify(payload);
    if (!force && sig === lastStatusBarSignature) {
      return;
    }
    lastStatusBarSignature = sig;
    await orca.host.call("statusBar.update", payload);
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
  // Ensure clean re-activation with zero leaked handlers or DB handles.
  deactivate();
  isActive = true;
  const epoch = ++activationEpoch;

  activeDisposables.push(
    orca.commands.register("hotspotStudio.refresh", async () => {
      if (!isActive || epoch !== activationEpoch) return { ok: false, reason: "deactivated" };
      const s = await readSettings(orca);
      if (!isActive || epoch !== activationEpoch) return { ok: false, reason: "deactivated" };
      await withRuntime(s, async ({ studio }) => {
        await updateStatusBar(orca, studio, true);
      });
      if (isActive && epoch === activationEpoch) {
        orca.panels.post("studio.updated", { ts: Date.now(), source: "command_refresh" });
      }
      return { ok: true };
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.rpc", async (input) => {
      if (!isActive || epoch !== activationEpoch) {
        return toStrictOrcaJson({
          ok: false,
          error: {
            code: "WORKER_DEACTIVATED",
            message: "Hotspot Studio Worker 已停用，请稍后重试。",
            recovery: "user",
            fix: "重新打开热点工作台或重载插件。",
          },
        });
      }
      const s = await readSettings(orca);
      const name = String(input?.name ?? "");
      const args = (input?.arguments as Record<string, unknown> | undefined) ?? {};
      try {
        const data = await withRuntime(s, async ({ studio, mcp }) => {
          const result = await mcp.dispatchTool(name, args);
          if (MUTATING_TOOLS.has(name) && isActive && epoch === activationEpoch) {
            await updateStatusBar(orca, studio);
          }
          return result;
        });
        if (MUTATING_TOOLS.has(name) && isActive && epoch === activationEpoch) {
          orca.panels.post("studio.updated", {
            ts: Date.now(),
            source: "internal_rpc",
            tool: name,
          });
        }
        return toStrictOrcaJson({ ok: true, data });
      } catch (err) {
        return toStrictOrcaJson(formatError(err));
      }
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.botStatus", async (input) => {
      if (!isActive || epoch !== activationEpoch) {
        return { ok: false, botName: "热点分析", ready: false, reason: "Worker 已停用" };
      }
      const s = await readSettings(orca);
      const force = Boolean(input?.force);
      const bot = await findBotChat(s.botName, force);
      return toStrictOrcaJson({ ok: true, botName: s.botName, ...bot });
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.dispatchBot", async (input) => {
      if (!isActive || epoch !== activationEpoch) {
        return { ok: false, message: "Worker 已停用，请稍后重试。" };
      }
      const s = await readSettings(orca);
      const action = String(input?.action ?? "compile_run");
      const runId = String(input?.run_id ?? "");
      const taskName = String(input?.task_name ?? "");
      const bot = await findBotChat(s.botName);
      if (!bot.ready || !bot.chatId) {
        return toStrictOrcaJson({ ok: false, message: bot.reason ?? `「${s.botName}」Bot 未就绪` });
      }
      const prompt =
        action === "compile_run"
          ? `请对 Hotspot Studio 批次 ${runId}（任务：${taskName}）执行零 Key 两段式汇合报告：先调用 prepare_run_context("${runId}") 获取热点簇与 valid_signal_ids 白名单，整理 3 行速览与深度解读后调用 commit_report 落盘；若该任务为审核后推，回复 render_visual_card 等我确认再推送。`
          : String(input?.prompt ?? `查看 Hotspot Studio 总览并汇报最新热点状态。`);

      try {
        const bin = resolveOrcaBin();
        await execFileAsync(bin, ["agent", "send", `orca_session_id:${bot.chatId}`, prompt, "--json"], {
          timeout: 20_000,
        });
        return toStrictOrcaJson({
          ok: true,
          botName: s.botName,
          chatId: bot.chatId,
          message: `已派发至「${s.botName}」Bot。`,
        });
      } catch (err) {
        return toStrictOrcaJson({
          ok: false,
          message: `派发「${s.botName}」Bot 失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    })
  );

  activeDisposables.push(
    orca.panels.handle("studio.syncTaskAutomation", async (input) => {
      if (!isActive || epoch !== activationEpoch) {
        return { ok: false, message: "Worker 已停用，请稍后重试。" };
      }
      const taskId = String(input?.task_id ?? "");
      const s = await readSettings(orca);
      return withRuntime(s, async ({ studio }) => {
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
            return toStrictOrcaJson({
              ok: true,
              automationId: existing.id,
              schedule,
              message: "已同步更新 Orca 定时任务。",
            });
          }

          const bot = await findBotChat(s.botName);
          let wsId = bot.workspaceId;
          if (!wsId) {
            const wsRes = await orca.host.call("workspace.readContext");
            wsId =
              typeof (wsRes?.workspace as { id?: string } | undefined)?.id === "string"
                ? (wsRes.workspace as { id: string }).id
                : typeof wsRes?.workspaceId === "string"
                  ? wsRes.workspaceId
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
          return toStrictOrcaJson({
            ok: true,
            automationId: autoId,
            schedule,
            message: `已创建 Orca 定时任务 (${schedule})。`,
          });
        } catch (err) {
          return toStrictOrcaJson({
            ok: false,
            message: `同步 Orca 定时任务失败：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });
    })
  );

  // Initial status bar sync (guarded by activation epoch so deactivation cancels it cleanly)
  void readSettings(orca)
    .then(async (s) => {
      if (!isActive || epoch !== activationEpoch) return;
      await withRuntime(s, async ({ studio }) => {
        if (!isActive || epoch !== activationEpoch) return;
        await updateStatusBar(orca, studio, true);
      });
    })
    .catch(() => {
      // ignore initial sync errors in mock/offline hosts
    });
}

export function deactivate(): void {
  isActive = false;
  activationEpoch += 1;
  lastStatusBarSignature = "";
  botStatusCache.clear();
  inFlightBotChecks.clear();

  for (const d of activeDisposables) {
    try {
      d.dispose();
    } catch {
      // ignore
    }
  }
  activeDisposables = [];

  if (activeRuntime) {
    const rt = activeRuntime;
    activeRuntime = null;
    rt.retired = true;
    maybeCloseRetiredRuntime(rt);
  }
}

export { activate };
export const WORKER_PLUGIN_ROOT = path.resolve(import.meta.dirname, "..", "..");
