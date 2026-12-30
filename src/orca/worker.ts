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
  "app_template_save",
  "app_template_delete",
  "skill_register",
  "app_skill_toggle",
  "app_skill_health_check",
  "app_task_save",
  "app_task_toggle",
  "app_task_delete",
  "task_trigger",
  "ingest_skill_output",
  "prepare_run_context",
  "commit_report",
  "report_update_notes",
  "report_set_review_status",
  "app_channel_save",
  "app_channel_delete",
  "delivery_approve_and_send",
  "delivery_batch_send",
  "delivery_retry",
]);

const ORCA_PLUGIN_KEY = "local.hotspot-studio";
const BRIDGE_DIR_NAME = ".hotspot-bridge";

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

function isInsideDirectory(candidatePath: string, rootDir: string): boolean {
  try {
    const resolvedRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : path.resolve(rootDir);
    const resolvedCandidate = fs.existsSync(candidatePath)
      ? fs.realpathSync(candidatePath)
      : path.resolve(candidatePath);
    const rel = path.relative(resolvedRoot, resolvedCandidate);
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

async function pickFocusedLocalWorkspace(
  orca: OrcaWorkerApi
): Promise<{ id: string; path: string } | null> {
  try {
    const ctx = await orca.host.call("workspace.readContext");
    const focusedId =
      typeof ctx?.workspaceId === "string"
        ? ctx.workspaceId
        : typeof (ctx?.workspace as { id?: string } | undefined)?.id === "string"
          ? (ctx.workspace as { id: string }).id
          : null;
    const focusedPathDirect =
      typeof (ctx?.workspace as { path?: string } | undefined)?.path === "string"
        ? (ctx.workspace as { path: string }).path
        : null;

    const listRes = await orca.host.call("workspace.list");
    const workspaces = Array.isArray(listRes?.workspaces)
      ? (listRes.workspaces as Array<Record<string, unknown>>)
      : [];
    const localWorkspaces = workspaces.filter(
      (w) =>
        typeof w.id === "string" &&
        typeof w.path === "string" &&
        w.path.trim().length > 0 &&
        (w.hostId === null || w.hostId === "local" || w.hostId === undefined)
    );
    if (focusedId) {
      const focused = localWorkspaces.find((w) => w.id === focusedId);
      if (focused) {
        return { id: String(focused.id), path: String(focused.path) };
      }
    }
    if (focusedId && focusedPathDirect && fs.existsSync(focusedPathDirect)) {
      return { id: focusedId, path: focusedPathDirect };
    }
    return null;
  } catch {
    return null;
  }
}

function ensureGitExcludeSafe(workspacePath: string, pattern = `${BRIDGE_DIR_NAME}/`): void {
  const absRoot = path.resolve(workspacePath);
  const dotGit = path.join(absRoot, ".git");
  if (!fs.existsSync(dotGit)) return;

  let gitDir = "";
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      gitDir = dotGit;
    } else {
      const content = fs.readFileSync(dotGit, "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(content);
      if (!m) return;
      gitDir = path.resolve(absRoot, m[1]!.trim());
    }
  } catch {
    return;
  }

  let excludeBase = gitDir;
  const commonDirFile = path.join(gitDir, "commondir");
  if (fs.existsSync(commonDirFile)) {
    try {
      const commonRel = fs.readFileSync(commonDirFile, "utf8").trim();
      if (commonRel) excludeBase = path.resolve(gitDir, commonRel);
    } catch {
      // fall back to gitDir
    }
  }

  try {
    const infoDir = path.join(excludeBase, "info");
    fs.mkdirSync(infoDir, { recursive: true });
    const excludePath = path.join(infoDir, "exclude");
    const normPattern = pattern.trim();
    const barePattern = normPattern.replace(/\/$/, "");
    let existing = "";
    if (fs.existsSync(excludePath)) {
      existing = fs.readFileSync(excludePath, "utf8");
      const lines = existing.split(/\r?\n/).map((l) => l.trim());
      if (lines.includes(normPattern) || lines.includes(barePattern)) {
        return;
      }
    }
    const sep = existing && !existing.endsWith("\n") ? "\n" : "";
    fs.writeFileSync(excludePath, `${existing}${sep}${normPattern}\n`, "utf8");
  } catch {
    // non-fatal: ignore if git info/exclude is not writable
  }
}

function writeBridgeHsFile(workspacePath: string, reportId: string, content: string): string {
  const realWorkspace = fs.existsSync(workspacePath)
    ? fs.realpathSync(workspacePath)
    : path.resolve(workspacePath);
  ensureGitExcludeSafe(realWorkspace, `${BRIDGE_DIR_NAME}/`);
  const bridgeDir = path.join(realWorkspace, BRIDGE_DIR_NAME);
  fs.mkdirSync(bridgeDir, { recursive: true, mode: 0o700 });
  const safeId = reportId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const bridgePath = path.join(bridgeDir, `${safeId}.hsreport.md`);
  fs.writeFileSync(bridgePath, content, { encoding: "utf8", mode: 0o600 });
  return fs.existsSync(bridgePath) ? fs.realpathSync(bridgePath) : bridgePath;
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
          ? `请对 Hotspot Studio 批次 ${runId}（任务：${taskName}）执行零 Key 两段式汇合报告：先调用 prepare_run_context("${runId}") 获取热点簇、editorial_rules 与 valid_signal_ids 白名单；严格按 editorial_rules 以大白话撰写（3 行速览每句 ≤45 字且禁写源健康日志；一卡一事按「发生了什么 / 有什么影响 / 参考来源收底」排版；正文严禁出现 sig_xxx、slug@vN 或英文标签，证据 ID 全放 cited_signal_ids）后调用 commit_report 落盘；若该任务为审核后推，回复 render_visual_card 等我确认再推送。`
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
    orca.panels.handle("studio.openReportEditor", async (input) => {
      if (!isActive || epoch !== activationEpoch) {
        return toStrictOrcaJson({
          ok: false,
          mode: "none",
          message: "Worker 已停用，请稍后重试。",
        });
      }
      const reportId = String(input?.report_id ?? "").trim();
      if (!reportId) {
        return toStrictOrcaJson({
          ok: false,
          mode: "none",
          message: "缺少 report_id 参数。",
        });
      }
      const s = await readSettings(orca);
      return withRuntime(s, async ({ studio }) => {
        try {
          const exported = studio.taskRuns.exportReportHsFile(reportId);
          let openPath = exported.filePath;
          let bridged = false;
          let targetWorkspace: { id: string; path: string } | null = null;

          // Always stay inside the currently focused local workspace (folder OR git worktree)
          // by bridging .hsreport.md into .hotspot-bridge/ (auto-ignored via .git/info/exclude).
          // If no focused local workspace is available, fall back to in-panel drawer instead of
          // letting `orca plugin open --editor` spawn/switch to an external exports workspace!
          const focusedWorkspace = await pickFocusedLocalWorkspace(orca);
          if (focusedWorkspace) {
            targetWorkspace = focusedWorkspace;
            if (!isInsideDirectory(exported.filePath, focusedWorkspace.path)) {
              try {
                openPath = writeBridgeHsFile(focusedWorkspace.path, reportId, exported.content);
                bridged = true;
              } catch {
                return toStrictOrcaJson({
                  ok: false,
                  mode: "fallback",
                  reportId,
                  filePath: exported.filePath,
                  openPath: exported.filePath,
                  bridged: false,
                  message: "无法在当前工作区创建临时审阅桥接文件，已降级为工作台内阅读（避免切换项目）。",
                });
              }
            }
          } else {
            return toStrictOrcaJson({
              ok: false,
              mode: "fallback",
              reportId,
              filePath: exported.filePath,
              openPath: exported.filePath,
              bridged: false,
              message: "当前未聚焦本机工作区，已降级为工作台内阅读（避免跳转到其他项目）。",
            });
          }

          if (process.env.HOTSPOT_SKIP_EDITOR_OPEN === "1") {
            return toStrictOrcaJson({
              ok: true,
              mode: "skipped",
              reportId,
              filePath: exported.filePath,
              openPath,
              bridged,
              message: `已导出并在测试模式跳过打开《${exported.report.title}》`,
            });
          }

          const bin = resolveOrcaBin();
          try {
            await execFileAsync(
              bin,
              ["plugin", "open", ORCA_PLUGIN_KEY, "--editor", openPath, "--json"],
              { timeout: 12_000 }
            );
            return toStrictOrcaJson({
              ok: true,
              mode: "custom-editor",
              reportId,
              filePath: exported.filePath,
              openPath,
              bridged,
              message: bridged
                ? `已在中间宽屏审阅器打开《${exported.report.title}》（不切走当前对话）`
                : `已在中间宽屏审阅器打开《${exported.report.title}》`,
            });
          } catch {
            // Fallback to native Orca editor.open when inside a known workspace
            if (targetWorkspace && isInsideDirectory(openPath, targetWorkspace.path)) {
              try {
                const rel = path
                  .relative(targetWorkspace.path, openPath)
                  .split(path.sep)
                  .join("/");
                await orca.host.call("editor.open", {
                  workspaceId: targetWorkspace.id,
                  path: rel,
                });
                return toStrictOrcaJson({
                  ok: true,
                  mode: "editor",
                  reportId,
                  filePath: exported.filePath,
                  openPath,
                  bridged,
                  message: `已在 Orca 编辑器打开《${exported.report.title}》`,
                });
              } catch {
                // fall through
              }
            }
          }

          return toStrictOrcaJson({
            ok: false,
            mode: "fallback",
            reportId,
            filePath: exported.filePath,
            openPath,
            bridged,
            message: "无法拉起 Orca 中间审阅器，已降级为工作台内阅读。",
          });
        } catch (err) {
          return toStrictOrcaJson({
            ok: false,
            mode: "none",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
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
