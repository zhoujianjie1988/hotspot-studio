import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activate, deactivate, type OrcaWorkerApi } from "../src/orca/worker.js";
import { SecretVault } from "../src/storage/secrets.js";
import {
  LatestRequestGate,
  RefreshCoordinator,
  UI_STATE_STORAGE_KEY,
  formatTabHash,
  parseTabFromHash,
  readSyncUiState,
  reconcileSnapshotSelection,
  sanitizePersistedUiState,
  writeSyncUiState,
  type PersistedUiState,
  type StorageLike,
  type TabId,
} from "../ui/src/state.ts";
import { loadHostUiState, saveHostUiState, subscribeUpdates } from "../ui/src/bridge.ts";
import { App } from "../ui/src/App.tsx";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("Stability-1: active tab and non-secret form drafts persist across reloads without jumping back to reports", () => {
  const sessionStorage = createMemoryStorage();
  const localStorage = createMemoryStorage();

  // Rapidly switch across all 4 tabs and leave user on "tasks" with unsaved drafts
  const sequence: TabId[] = ["reports", "directions", "integrations", "tasks", "directions"];
  for (const t of sequence) {
    writeSyncUiState(
      {
        version: 1,
        tab: t,
        selectedReportId: "rpt_42",
        notesDraftsByReport: { rpt_42: "未保存的人工批注草稿" },
        directionDraft: {
          editDirId: "dir_ai",
          name: "AI 科技追踪（编辑中）",
          slug: "ai-tech",
          domain: "ai-tech",
          keywords: "Agent, LLM",
          excludes: "广告",
          skills: ["builtin-rss-hotlist"],
          rssText: "HN|https://hnrss.org/frontpage",
          note: "新增关键词",
          dirty: true,
        },
        taskDraft: {
          name: "早报草稿",
          dirId: "dir_ai",
          verMode: "latest",
          pinnedVer: "1",
          schedule: "cron",
          cron: "30 8 * * *",
          template: "brief_3min",
          pushMode: "review_required",
          channels: ["ch_1"],
          minScore: "50",
          dirty: true,
        },
        channelDraft: {
          name: "飞书群",
          type: "feishu_webhook",
          keyword: "热点",
          quietStart: "22:30",
          quietEnd: "07:30",
          dirty: true,
        },
        updatedAt: Date.now(),
      },
      { sessionStorage, localStorage }
    );
  }

  // Simulate full panel iframe reload (empty hash) -> must restore "directions", NOT "reports"
  const restored = readSyncUiState({ sessionStorage, localStorage, hash: "" });
  assert.equal(restored.tab, "directions");
  assert.equal(restored.selectedReportId, "rpt_42");
  assert.equal(restored.notesDraftsByReport.rpt_42, "未保存的人工批注草稿");
  assert.equal(restored.directionDraft?.name, "AI 科技追踪（编辑中）");
  assert.equal(restored.directionDraft?.dirty, true);
  assert.equal(restored.taskDraft?.name, "早报草稿");

  // Simulate hash-only fallback when session/local storage are unavailable
  assert.equal(parseTabFromHash(formatTabHash("integrations")), "integrations");
  const fromHash = readSyncUiState({ hash: "#tab=tasks" });
  assert.equal(fromHash.tab, "tasks");

  // Ensure secret fields injected into raw storage payload are strictly stripped
  const sanitized = sanitizePersistedUiState({
    tab: "integrations",
    channelDraft: {
      name: "敏感通道",
      type: "feishu_webhook",
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token",
      signingSecret: "super-secret-key",
      keyword: "热点",
      dirty: true,
    },
  });
  assert.ok(sanitized);
  assert.equal(JSON.stringify(sanitized).includes("secret-token"), false);
  assert.equal(JSON.stringify(sanitized).includes("super-secret-key"), false);
});

test("Stability-2: snapshot reconciliation preserves selected report, unsaved USER_NOTES, and form selections across repeated refreshes", () => {
  // User is editing USER_NOTES on rpt_2 and editing direction dir_2 while background refresh arrives
  const reconciled1 = reconcileSnapshotSelection(
    {
      selectedReportId: "rpt_2",
      notesDraft: "正在编辑的复盘意见...",
      notesDirty: true,
      notesDraftsByReport: { rpt_2: "正在编辑的复盘意见..." },
      taskDirId: "dir_2",
      editDirId: "dir_2",
      dirDirty: true,
    },
    {
      reports: [
        { id: "rpt_1", user_notes: "旧报告批注" },
        { id: "rpt_2", user_notes: "服务端旧版本批注" },
      ],
      directions: [{ id: "dir_1" }, { id: "dir_2" }],
    }
  );

  assert.equal(reconciled1.selectedReportId, "rpt_2");
  assert.equal(reconciled1.notesDraft, "正在编辑的复盘意见...");
  assert.equal(reconciled1.notesDirty, true);
  assert.equal(reconciled1.taskDirId, "dir_2");
  assert.equal(reconciled1.editDirId, "dir_2");

  // If user is NOT dirty, server update syncs cleanly without changing selection
  const reconciled2 = reconcileSnapshotSelection(
    {
      selectedReportId: "rpt_2",
      notesDraft: "旧值",
      notesDirty: false,
      notesDraftsByReport: {},
      taskDirId: "dir_2",
      editDirId: "dir_2",
      dirDirty: false,
    },
    {
      reports: [
        { id: "rpt_1", user_notes: "A" },
        { id: "rpt_2", user_notes: "服务端最新批注" },
      ],
      directions: [{ id: "dir_1" }, { id: "dir_2" }],
    }
  );
  assert.equal(reconciled2.selectedReportId, "rpt_2");
  assert.equal(reconciled2.notesDraft, "服务端最新批注");
  assert.equal(reconciled2.notesDirty, false);

  // If currently selected report/direction was deleted, fall back cleanly
  const reconciled3 = reconcileSnapshotSelection(
    {
      selectedReportId: "rpt_deleted",
      notesDraft: "旧草稿",
      notesDirty: true,
      notesDraftsByReport: {},
      taskDirId: "dir_deleted",
      editDirId: "dir_deleted",
      dirDirty: false,
    },
    {
      reports: [{ id: "rpt_new", user_notes: "新报告" }],
      directions: [{ id: "dir_new" }],
    }
  );
  assert.equal(reconciled3.selectedReportId, "rpt_new");
  assert.equal(reconciled3.notesDraft, "新报告");
  assert.equal(reconciled3.notesDirty, false);
  assert.equal(reconciled3.taskDirId, "dir_new");
  assert.equal(reconciled3.editDirId, "");
});

test("Stability-3: RefreshCoordinator coalesces refresh bursts, skips hidden refreshes, suppresses internal echoes, and rejects stale async responses", async () => {
  let visible = true;
  let nowMs = 10_000;
  let runs = 0;
  const appliedSeqs: number[] = [];

  const coordinator = new RefreshCoordinator({
    isVisible: () => visible,
    debounceMs: 25,
    echoCooldownMs: 800,
    now: () => nowMs,
    execute: async (seq) => {
      runs += 1;
      await delay(15);
      if (coordinator.isLatest(seq)) {
        appliedSeqs.push(seq);
      }
    },
  });

  // 1) Burst of 10 external updates coalesces into 1 execution
  for (let i = 0; i < 10; i++) {
    coordinator.handleExternalUpdate({ ts: nowMs + i, source: "command_refresh" });
  }
  await delay(80);
  assert.equal(runs, 1);
  assert.deepEqual(appliedSeqs, [1]);

  // 2) While hidden, repeated updates do NOT execute; becoming visible triggers 1 coalesced refresh
  visible = false;
  coordinator.handleExternalUpdate({ ts: nowMs + 100, source: "command_refresh" });
  coordinator.handleExternalUpdate({ ts: nowMs + 101, source: "command_refresh" });
  await delay(60);
  assert.equal(runs, 1);

  visible = true;
  coordinator.onVisibilityChange();
  await delay(100);
  assert.equal(runs, 2);

  // 3) Self-echo internal_rpc during mutation or cooldown is suppressed
  coordinator.beginMutation();
  coordinator.handleExternalUpdate({ ts: nowMs + 200, source: "internal_rpc", tool: "direction_save" });
  coordinator.endMutation();
  coordinator.handleExternalUpdate({ ts: nowMs + 300, source: "internal_rpc", tool: "direction_save" });
  await delay(60);
  assert.equal(runs, 2);

  // After cooldown passes, an internal_rpc from another panel IS honored
  nowMs += 1000;
  coordinator.handleExternalUpdate({ ts: nowMs, source: "internal_rpc", tool: "direction_save" });
  await delay(80);
  assert.equal(runs, 3);

  // 4) LatestRequestGate prevents slower out-of-order responses from overwriting newer selections
  const gate = new LatestRequestGate();
  const req1 = gate.next();
  const req2 = gate.next();
  const req3 = gate.next();
  assert.equal(gate.isLatest(req1), false);
  assert.equal(gate.isLatest(req2), false);
  assert.equal(gate.isLatest(req3), true);

  coordinator.dispose();
  assert.equal(coordinator.isLatest(3), false);
});

test("Stability-4: bridge subscribeUpdates disposes cleanly (zero leaks) and App renders restored non-reports tab without resetting", async () => {
  const listeners = new Set<(payload: unknown) => void>();
  const hostStore = new Map<string, unknown>();
  const sessionStorage = createMemoryStorage();
  const localStorage = createMemoryStorage();

  const mockWindow = {
    sessionStorage,
    localStorage,
    location: { hash: "" },
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => {
        mockWindow.location.hash = url;
      },
    },
    orca: {
      plugin: {
        request: async () => ({ ok: true, data: [] }),
        on: (_event: string, cb: (payload: unknown) => void) => {
          listeners.add(cb);
          return {
            dispose: () => {
              listeners.delete(cb);
            },
          };
        },
      },
      storage: {
        get: async (key: string) => hostStore.get(key) ?? null,
        set: async (key: string, value: unknown) => {
          hostStore.set(key, value);
        },
      },
    },
  };

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = mockWindow;

  try {
    // Subscribe & unsubscribe repeatedly (simulating React StrictMode & remounts) -> 0 leaked listeners
    let callCount = 0;
    const unsub1 = subscribeUpdates(() => {
      callCount += 1;
    });
    const unsub2 = subscribeUpdates(() => {
      callCount += 1;
    });
    assert.equal(listeners.size, 2);
    unsub1();
    assert.equal(listeners.size, 1);
    for (const fn of listeners) fn({ source: "command_refresh" });
    assert.equal(callCount, 1);
    unsub2();
    assert.equal(listeners.size, 0);

    // Host storage roundtrip survives empty session/local storage
    const savedState: PersistedUiState = {
      version: 1,
      tab: "tasks",
      selectedReportId: "rpt_9",
      notesDraftsByReport: { rpt_9: "保留草稿" },
      updatedAt: Date.now(),
    };
    await saveHostUiState(savedState);
    const loadedFromHost = await loadHostUiState();
    assert.equal(loadedFromHost?.tab, "tasks");
    assert.equal(loadedFromHost?.selectedReportId, "rpt_9");

    // Pre-seed sync storage on "integrations" tab -> SSR render of App must render Tab 4, NOT "reports"
    sessionStorage.setItem(
      UI_STATE_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        tab: "integrations",
        selectedReportId: "",
        notesDraftsByReport: {},
        updatedAt: Date.now(),
      })
    );
    const html = renderToStaticMarkup(React.createElement(App));
    assert.ok(html.includes("输入端 · 上游 Skill 管理"), "App should render restored integrations tab");
    assert.ok(html.includes('aria-selected="true"'), "Active tab button should have aria-selected=true");
    assert.equal(html.includes("历史热点报告"), false, "App must NOT jump back to reports tab");
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test("Stability-5: Orca worker avoids read-only statusBar storms, handles re-activation & concurrent SQLite/secret writes safely in isolated tmpdir", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-stability-worker-"));
  const dataHome = path.join(tmpRoot, "data");
  const secretsHome = path.join(tmpRoot, "secrets");

  const rpcHandlers = new Map<string, (input: Record<string, unknown>) => Promise<unknown> | unknown>();
  const cmdHandlers = new Map<string, () => Promise<unknown> | unknown>();
  const hostCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const postedEvents: Array<{ event: string; payload: unknown }> = [];
  let disposedCount = 0;

  const mockOrca: OrcaWorkerApi = {
    settings: {
      get: async () => ({
        dataHome,
        botName: "热点分析",
        defaultAgent: "antigravity",
      }),
    },
    commands: {
      register: (id, fn) => {
        cmdHandlers.set(id, fn);
        return {
          dispose() {
            disposedCount += 1;
            if (cmdHandlers.get(id) === fn) cmdHandlers.delete(id);
          },
        };
      },
    },
    panels: {
      handle: (name, fn) => {
        rpcHandlers.set(name, fn);
        return {
          dispose() {
            disposedCount += 1;
            if (rpcHandlers.get(name) === fn) rpcHandlers.delete(name);
          },
        };
      },
      post: (event, payload) => {
        postedEvents.push({ event, payload });
      },
    },
    host: {
      call: async (method, params) => {
        hostCalls.push({ method, params });
        return { ok: true };
      },
    },
  };

  try {
    // Calling activate twice must cleanly dispose the first set of handlers (zero leaks)
    activate(mockOrca);
    activate(mockOrca);
    assert.equal(disposedCount, 6, "Re-activation must dispose all 6 previous disposables");

    // Wait for initial status bar sync
    await delay(40);
    const initialStatusBarCalls = hostCalls.filter((c) => c.method === "statusBar.update").length;
    assert.equal(initialStatusBarCalls, 1);

    const rpcHandler = rpcHandlers.get("studio.rpc")!;
    assert.ok(rpcHandler);

    // Fire 14 concurrent read-only RPCs -> must NOT spam statusBar.update or post studio.updated
    const readResults = await Promise.all([
      rpcHandler({ name: "studio_get_overview", arguments: {} }),
      rpcHandler({ name: "direction_list", arguments: {} }),
      rpcHandler({ name: "skill_list", arguments: {} }),
      rpcHandler({ name: "app_channel_list", arguments: {} }),
      rpcHandler({ name: "task_list", arguments: {} }),
      rpcHandler({ name: "report_get", arguments: {} }),
      rpcHandler({ name: "app_delivery_logs", arguments: { limit: 40 } }),
      rpcHandler({ name: "studio_get_overview", arguments: {} }),
      rpcHandler({ name: "direction_list", arguments: {} }),
      rpcHandler({ name: "skill_list", arguments: {} }),
      rpcHandler({ name: "app_channel_list", arguments: {} }),
      rpcHandler({ name: "task_list", arguments: {} }),
      rpcHandler({ name: "report_get", arguments: {} }),
      rpcHandler({ name: "app_delivery_logs", arguments: { limit: 40 } }),
    ]);
    for (const r of readResults) {
      assert.equal((r as { ok: boolean }).ok, true);
    }
    assert.equal(
      hostCalls.filter((c) => c.method === "statusBar.update").length,
      initialStatusBarCalls,
      "Read-only RPC burst must not trigger extra statusBar.update calls"
    );
    assert.equal(postedEvents.length, 0, "Read-only RPCs must not post studio.updated");

    // Fire concurrent mutations + invalid tool call -> errors are isolated and valid writes succeed
    const [m1, m2, m3, badCall] = await Promise.all([
      rpcHandler({
        name: "direction_save",
        arguments: { slug: "concurrent-a", name: "并发方向A", config: { keywords: ["AI"] } },
      }),
      rpcHandler({
        name: "direction_save",
        arguments: { slug: "concurrent-b", name: "并发方向B", config: { keywords: ["芯片"] } },
      }),
      rpcHandler({
        name: "skill_register",
        arguments: { slug: "concurrent-skill", name: "并发Skill", adapter_type: "manual_import" },
      }),
      rpcHandler({ name: "nonexistent_tool", arguments: {} }),
    ]);

    assert.equal((m1 as { ok: boolean }).ok, true);
    assert.equal((m2 as { ok: boolean }).ok, true);
    assert.equal((m3 as { ok: boolean }).ok, true);
    assert.equal((badCall as { ok: boolean }).ok, false);
    assert.ok(
      postedEvents.some(
        (e) =>
          e.event === "studio.updated" &&
          (e.payload as { source?: string }).source === "internal_rpc"
      )
    );

    // Command refresh posts studio.updated with command_refresh source
    const refreshCmd = cmdHandlers.get("hotspotStudio.refresh")!;
    const refreshRes = (await refreshCmd()) as { ok: boolean };
    assert.equal(refreshRes.ok, true);
    assert.ok(
      postedEvents.some(
        (e) =>
          e.event === "studio.updated" &&
          (e.payload as { source?: string }).source === "command_refresh"
      )
    );

    // Rapid same-millisecond SecretVault writes never collide on temp filename
    const vault = new SecretVault(secretsHome);
    const refs = Array.from({ length: 10 }, (_, idx) =>
      vault.put({ webhookUrl: `https://example.test/hook/${idx}` })
    );
    assert.equal(new Set(refs).size, 10);
    for (let i = 0; i < refs.length; i++) {
      assert.equal(vault.get(refs[i]!)?.webhookUrl, `https://example.test/hook/${i}`);
    }

    // After deactivate, invoking stale rpc handler returns structured WORKER_DEACTIVATED error
    deactivate();
    const afterDeactivate = (await rpcHandler({
      name: "studio_get_overview",
      arguments: {},
    })) as { ok: boolean; error?: { code?: string } };
    assert.equal(afterDeactivate.ok, false);
    assert.equal(afterDeactivate.error?.code, "WORKER_DEACTIVATED");
  } finally {
    deactivate();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
