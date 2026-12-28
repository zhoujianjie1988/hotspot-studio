import {
  UI_STATE_STORAGE_KEY,
  sanitizePersistedUiState,
  type PersistedUiState,
  type UpdateEventPayload,
} from "./state";

type DisposableLike = { dispose(): void } | (() => void) | void;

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
}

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

export async function rpc<T = unknown>(
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const orca = getOrca();
  if (!orca?.plugin?.request) {
    throw new Error("当前为离线预览模式，请在 Orca 桌面工作台中操作真实数据。");
  }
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

export async function getBotStatus(force = false): Promise<{
  ready: boolean;
  botName: string;
  reason?: string | null;
}> {
  const orca = getOrca();
  if (!orca?.plugin?.request) {
    return { ready: false, botName: "热点分析", reason: "非 Orca 宿主环境" };
  }
  return (await orca.plugin.request("studio.botStatus", force ? { force: true } : {})) as {
    ready: boolean;
    botName: string;
    reason?: string | null;
  };
}

export async function dispatchBot(payload: {
  action: "compile_run" | "custom";
  run_id?: string;
  task_name?: string;
  prompt?: string;
}): Promise<{ ok: boolean; message: string }> {
  const orca = getOrca();
  if (!orca?.plugin?.request) {
    return { ok: false, message: "请在 Orca 桌面工作台中派发给「热点分析」Bot。" };
  }
  return (await orca.plugin.request("studio.dispatchBot", payload)) as {
    ok: boolean;
    message: string;
  };
}

export async function syncTaskAutomation(
  taskId: string
): Promise<{ ok: boolean; message: string; schedule?: string }> {
  const orca = getOrca();
  if (!orca?.plugin?.request) {
    return { ok: false, message: "请在 Orca 桌面工作台中同步定时调度。" };
  }
  return (await orca.plugin.request("studio.syncTaskAutomation", { task_id: taskId })) as {
    ok: boolean;
    message: string;
    schedule?: string;
  };
}

/**
 * Subscribe to worker `studio.updated` events and return a real disposer so
 * React effects / StrictMode double-mounts never leak duplicate listeners.
 */
export function subscribeUpdates(cb: (payload?: UpdateEventPayload) => void): () => void {
  const pluginOn = getOrca()?.plugin?.on;
  if (!pluginOn) return () => {};
  const disp = pluginOn("studio.updated", (payload) => {
    const normalized =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as UpdateEventPayload)
        : undefined;
    cb(normalized);
  });
  return toCleanup(disp);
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
