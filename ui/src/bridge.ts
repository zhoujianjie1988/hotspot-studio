interface OrcaFrameApi {
  theme?: string;
  on?: (event: string, cb: (payload: unknown) => void) => void;
  plugin?: {
    request: (method: string, payload?: Record<string, unknown>) => Promise<unknown>;
    on?: (event: string, cb: (payload: unknown) => void) => void;
  };
}

function getOrca(): OrcaFrameApi | null {
  return (window as unknown as { orca?: OrcaFrameApi }).orca ?? null;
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

export async function getBotStatus(): Promise<{
  ready: boolean;
  botName: string;
  reason?: string | null;
}> {
  const orca = getOrca();
  if (!orca?.plugin?.request) {
    return { ready: false, botName: "热点分析", reason: "非 Orca 宿主环境" };
  }
  return (await orca.plugin.request("studio.botStatus")) as {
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

export function subscribeUpdates(cb: () => void): void {
  getOrca()?.plugin?.on?.("studio.updated", () => cb());
}
