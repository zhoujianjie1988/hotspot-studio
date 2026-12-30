import {
  UI_STATE_STORAGE_KEY,
  sanitizePersistedUiState,
  type PersistedUiState,
  type UpdateEventPayload,
} from "./state";

type DisposableLike = { dispose(): void } | (() => void) | void;

export type RuntimeMode = "orca" | "standalone" | "offline";

interface OrcaEditorDocument {
  version: number;
  readOnly: boolean;
  content: { kind: "text"; text: string } | { kind: "bytes"; bytes: ArrayBuffer };
}

interface OrcaFrameApi {
  theme?: string | { colorScheme?: "light" | "dark" };
  on?: (event: string, cb: (payload: unknown) => void) => DisposableLike;
  plugin?: {
    request: (method: string, payload?: Record<string, unknown>) => Promise<unknown>;
    on?: (event: string, cb: (payload: unknown) => void) => DisposableLike;
  };
  storage?: {
    get: (key: string) => Promise<unknown>;
    set: (key: string, value: unknown) => Promise<void>;
    delete?: (key: string) => Promise<void>;
  };
  shell?: {
    openExternal: (url: string) => Promise<{ opened: boolean; reason?: string }>;
  };
  document?: {
    get: () => Promise<OrcaEditorDocument>;
    onDidChange: (cb: (doc: OrcaEditorDocument) => void) => DisposableLike;
  };
}

interface EventSourceLike {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  removeEventListener?(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

type EventSourceCtorLike = new (url: string) => EventSourceLike;

function getOrca(): OrcaFrameApi | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { orca?: OrcaFrameApi }).orca ?? null;
}

function toCleanup(disposable: DisposableLike): () => void {
  if (typeof disposable === "function") {
    return () => {
      try {
        disposable();
      } catch {
        // ignore cleanup error
      }
    };
  }
  if (disposable && typeof disposable === "object" && typeof disposable.dispose === "function") {
    return () => {
      try {
        disposable.dispose();
      } catch {
        // ignore cleanup error
      }
    };
  }
  return () => {};
}

export function isOrcaHost(): boolean {
  return Boolean(getOrca()?.plugin?.request);
}

export function isStandaloneWebHost(): boolean {
  if (isOrcaHost()) return false;
  if (typeof window === "undefined") return false;
  const proto = window.location?.protocol;
  return proto === "http:" || proto === "https:";
}

export function getRuntimeMode(): RuntimeMode {
  if (isOrcaHost()) return "orca";
  if (isStandaloneWebHost()) return "standalone";
  return "offline";
}

export function hasLiveBackend(): boolean {
  return getRuntimeMode() !== "offline";
}

export async function rpc<T = unknown>(
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const orca = getOrca();
  if (orca?.plugin?.request) {
    const res = (await orca.plugin.request("studio.rpc", {
      name,
      arguments: args,
    })) as { ok: boolean; data?: T; error?: { message?: string; fix?: string } };
    if (!res?.ok) {
      throw new Error(
        res?.error?.message
          ? `${res.error.message}${res.error.fix ? `（${res.error.fix}）` : ""}`
          : `调用 ${name} 失败`
      );
    }
    return res.data as T;
  }

  if (isStandaloneWebHost()) {
    const response = await fetch("/api/rpc", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name,
        arguments: args,
      }),
    });

    let res: { ok?: boolean; data?: T; error?: { message?: string; fix?: string } } | null = null;
    try {
      res = (await response.json()) as {
        ok?: boolean;
        data?: T;
        error?: { message?: string; fix?: string };
      };
    } catch {
      res = null;
    }

    if (!response.ok || !res?.ok) {
      throw new Error(
        res?.error?.message
          ? `${res.error.message}${res.error.fix ? `（${res.error.fix}）` : ""}`
          : `本地 Web UI 调用 ${name} 失败 (HTTP ${response.status})`
      );
    }
    return res.data as T;
  }

  throw new Error(
    "当前为离线预览模式，请运行 `hotspot-studio ui` 启动本地 Web UI 或在 Orca 桌面工作台中操作真实数据。"
  );
}

export async function getBotStatus(force = false): Promise<{
  ready: boolean;
  botName: string;
  reason?: string | null;
}> {
  const orca = getOrca();
  if (orca?.plugin?.request) {
    return (await orca.plugin.request("studio.botStatus", force ? { force: true } : {})) as {
      ready: boolean;
      botName: string;
      reason?: string | null;
    };
  }
  if (isStandaloneWebHost()) {
    return {
      ready: false,
      botName: "本地 Web UI",
      reason:
        "当前运行于独立本地浏览器模式，Orca 专属 Bot 派发与自动定时同步已优雅降级；可通过 MCP / CLI 在任意 AI 客户端完成两段式出报。",
    };
  }
  return { ready: false, botName: "热点分析", reason: "非 Orca 宿主环境" };
}

export async function dispatchBot(payload: {
  action: "compile_run" | "custom";
  run_id?: string;
  task_name?: string;
  prompt?: string;
}): Promise<{ ok: boolean; message: string }> {
  const orca = getOrca();
  if (orca?.plugin?.request) {
    return (await orca.plugin.request("studio.dispatchBot", payload)) as {
      ok: boolean;
      message: string;
    };
  }
  if (isStandaloneWebHost()) {
    const runHint = payload.run_id ? `（run_id: ${payload.run_id}）` : "";
    return {
      ok: false,
      message: `当前为独立本地 Web UI 模式，未连接 Orca 专属 Bot${runHint}。请在 Claude Code / Cursor / Codex / Antigravity 中连接 hotspot-studio MCP 执行 prepare_run_context → commit_report 出报。`,
    };
  }
  return { ok: false, message: "请在 Orca 桌面工作台中派发给「热点分析」Bot。" };
}

export async function syncTaskAutomation(
  taskId: string
): Promise<{ ok: boolean; message: string; schedule?: string }> {
  const orca = getOrca();
  if (orca?.plugin?.request) {
    return (await orca.plugin.request("studio.syncTaskAutomation", { task_id: taskId })) as {
      ok: boolean;
      message: string;
      schedule?: string;
    };
  }
  if (isStandaloneWebHost()) {
    return {
      ok: false,
      message:
        "当前为独立本地 Web UI 模式，Orca 定时任务同步仅在 Orca 插件模式可用；可使用系统 cron / launchd 或 GitHub Actions 定时执行 hotspot-studio task trigger。",
    };
  }
  return { ok: false, message: "请在 Orca 桌面工作台中同步定时调度。" };
}

export async function openReportEditor(reportId: string): Promise<{
  ok: boolean;
  mode: "custom-editor" | "editor" | "fallback" | "standalone" | "skipped" | "none";
  message: string;
  filePath?: string;
}> {
  const orca = getOrca();
  if (orca?.plugin?.request) {
    return (await orca.plugin.request("studio.openReportEditor", {
      report_id: reportId,
    })) as {
      ok: boolean;
      mode: "custom-editor" | "editor" | "fallback" | "standalone" | "skipped" | "none";
      message: string;
      filePath?: string;
    };
  }
  return {
    ok: false,
    mode: "standalone",
    message: "使用内置宽屏阅读抽屉打开报告。",
  };
}

export async function openExternalUrl(url: string): Promise<void> {
  const orca = getOrca();
  if (orca?.shell?.openExternal) {
    try {
      await orca.shell.openExternal(url);
      return;
    } catch {
      // fall through
    }
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function subscribeEditorDocument(cb: (text: string) => void): () => void {
  const docApi = getOrca()?.document;
  if (!docApi) return () => {};
  const extract = (doc: OrcaEditorDocument | null | undefined) => {
    if (doc?.content?.kind === "text") {
      cb(doc.content.text);
    }
  };
  let disposed = false;
  void docApi
    .get()
    .then((doc) => {
      if (!disposed) extract(doc);
    })
    .catch(() => {
      // ignore
    });
  const disp = docApi.onDidChange((doc) => {
    if (!disposed) extract(doc);
  });
  const cleanup = toCleanup(disp);
  return () => {
    disposed = true;
    cleanup();
  };
}

function getEventSourceCtor(): EventSourceCtorLike | null {
  if (typeof window !== "undefined") {
    const fromWin = (window as unknown as { EventSource?: EventSourceCtorLike }).EventSource;
    if (typeof fromWin === "function") return fromWin;
  }
  const fromGlobal = (globalThis as unknown as { EventSource?: EventSourceCtorLike }).EventSource;
  if (typeof fromGlobal === "function") return fromGlobal;
  return null;
}

/**
 * Subscribe to `studio.updated` events from either Orca worker or standalone
 * SSE (`/api/events`), returning a strict disposer so React effects /
 * StrictMode double-mounts never leak listeners or open EventSources.
 */
export function subscribeUpdates(cb: (payload?: UpdateEventPayload) => void): () => void {
  const pluginOn = getOrca()?.plugin?.on;
  if (pluginOn) {
    const disp = pluginOn("studio.updated", (payload) => {
      const normalized =
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as UpdateEventPayload)
          : undefined;
      cb(normalized);
    });
    return toCleanup(disp);
  }

  if (isStandaloneWebHost()) {
    const EventSourceCtor = getEventSourceCtor();
    if (!EventSourceCtor) return () => {};
    const es = new EventSourceCtor("/api/events");
    let closed = false;
    const onUpdated = (event: { data?: unknown }) => {
      if (closed) return;
      let normalized: UpdateEventPayload | undefined;
      if (typeof event?.data === "string" && event.data.trim()) {
        try {
          const parsed = JSON.parse(event.data) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            normalized = parsed as UpdateEventPayload;
          }
        } catch {
          normalized = undefined;
        }
      }
      cb(normalized);
    };
    es.addEventListener("studio.updated", onUpdated);
    return () => {
      if (closed) return;
      closed = true;
      try {
        es.removeEventListener?.("studio.updated", onUpdated);
      } catch {
        // ignore cleanup error
      }
      try {
        es.close();
      } catch {
        // ignore cleanup error
      }
    };
  }

  return () => {};
}

export async function loadHostUiState(): Promise<PersistedUiState | null> {
  const storage = getOrca()?.storage;
  if (!storage?.get) return null;
  try {
    const raw = await storage.get(UI_STATE_STORAGE_KEY);
    return sanitizePersistedUiState(raw);
  } catch {
    return null;
  }
}

export async function saveHostUiState(state: PersistedUiState): Promise<void> {
  const storage = getOrca()?.storage;
  if (!storage?.set) return;
  const clean = sanitizePersistedUiState(state);
  if (!clean) return;
  try {
    await storage.set(UI_STATE_STORAGE_KEY, clean);
  } catch {
    // Ignore transient storage errors.
  }
}
