import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startStandaloneUiServer } from "../src/web/server.js";
import {
  dispatchBot,
  getBotStatus,
  getRuntimeMode,
  hasLiveBackend,
  isOrcaHost,
  isStandaloneWebHost,
  rpc,
  subscribeUpdates,
  syncTaskAutomation,
} from "../ui/src/bridge.ts";

function rawHttpRequest(options: {
  port: number;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method ?? "GET",
        path: options.path ?? "/",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test("WebUI-1: standalone HTTP server serves /, /api/health, /api/rpc, SSE /api/events, blocks CSRF/DNS-rebinding, masks secrets, and shuts down cleanly", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-webui-test-"));
  const dataHome1 = path.join(tmpRoot, "data-1");
  const secretsHome1 = path.join(tmpRoot, "secrets-1");
  const dataHome2 = path.join(tmpRoot, "data-2");
  const secretsHome2 = path.join(tmpRoot, "secrets-2");
  const mockUiPath = path.join(tmpRoot, "index.html");
  fs.writeFileSync(mockUiPath, "<!doctype html><html><body>Hotspot UI Mock</body></html>", "utf8");

  const handle = await startStandaloneUiServer({
    host: "127.0.0.1",
    port: 0,
    dataHome: dataHome1,
    secretsHome: secretsHome1,
    uiHtmlPath: mockUiPath,
  });

  try {
    assert.equal(handle.host, "127.0.0.1");
    assert.ok(handle.port > 0);
    assert.equal(handle.url, `http://127.0.0.1:${handle.port}`);

    // 1) GET /
    const rootRes = await rawHttpRequest({
      port: handle.port,
      path: "/",
      headers: { Host: `127.0.0.1:${handle.port}` },
    });
    assert.equal(rootRes.status, 200);
    assert.match(String(rootRes.headers["content-type"]), /text\/html/i);
    assert.equal(rootRes.headers["cache-control"], "no-store");
    assert.ok(rootRes.body.includes("Hotspot UI Mock"));

    // 2) GET /api/health (no sensitive paths or secrets)
    const healthRes = await rawHttpRequest({
      port: handle.port,
      path: "/api/health",
      headers: { Host: `127.0.0.1:${handle.port}` },
    });
    assert.equal(healthRes.status, 200);
    const healthJson = JSON.parse(healthRes.body) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, "hotspot-studio");
    assert.equal(healthJson.mode, "standalone");
    assert.equal(healthRes.body.includes(dataHome1), false);
    assert.equal(healthRes.body.includes(secretsHome1), false);

    // 3) Reject non-local Host (DNS rebinding) & non-local / cross-port Origin (CSRF)
    const badHostRes = await rawHttpRequest({
      port: handle.port,
      path: "/api/health",
      headers: { Host: `evil-rebind.example:${handle.port}` },
    });
    assert.equal(badHostRes.status, 403);
    assert.equal(JSON.parse(badHostRes.body).error.code, "FORBIDDEN_ORIGIN_OR_HOST");

    const badOriginRes = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/rpc",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "studio_get_overview", arguments: {} }),
    });
    assert.equal(badOriginRes.status, 403);
    assert.equal(JSON.parse(badOriginRes.body).error.code, "FORBIDDEN_ORIGIN_OR_HOST");

    const wrongPortOriginRes = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/rpc",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: `http://127.0.0.1:${handle.port === 59999 ? 59998 : 59999}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "studio_get_overview", arguments: {} }),
    });
    assert.equal(wrongPortOriginRes.status, 403);

    // 4) POST /api/rpc channel save + list must mask webhook URL & signing secret
    const secretWebhook = "https://example.invalid/webhook/super-secret-hook-987654321";
    const secretSign = "sign-secret-top-confidential-xyz";
    const saveChRes = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/rpc",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: handle.url,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "app_channel_save",
        arguments: {
          name: "测试保密通道",
          channel_type: "generic_webhook",
          webhook_url: secretWebhook,
          signing_secret: secretSign,
        },
      }),
    });
    assert.equal(saveChRes.status, 200);
    assert.equal(saveChRes.body.includes("super-secret-hook-987654321"), false);
    assert.equal(saveChRes.body.includes(secretSign), false);

    const listChRes = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/rpc",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: handle.url,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "app_channel_list", arguments: {} }),
    });
    assert.equal(listChRes.status, 200);
    assert.equal(listChRes.body.includes("super-secret-hook-987654321"), false);
    assert.equal(listChRes.body.includes(secretSign), false);
    const listChJson = JSON.parse(listChRes.body) as {
      ok: boolean;
      data: Array<{ masked_endpoint: string; has_signing_secret: boolean }>;
    };
    assert.equal(listChJson.ok, true);
    assert.equal(listChJson.data.length, 1);
    assert.equal(listChJson.data[0]?.has_signing_secret, true);
    assert.ok(listChJson.data[0]?.masked_endpoint.includes("/...4321"));

    // 5) SSE /api/events receives ready + studio.updated on mutating RPC
    const sseEvents: string[] = [];
    let resolveSseReady!: () => void;
    const sseReady = new Promise<void>((r) => {
      resolveSseReady = r;
    });
    const sseDone = new Promise<void>((resolve, reject) => {
      const sseReq = http.request(
        {
          host: "127.0.0.1",
          port: handle.port,
          path: "/api/events",
          headers: { Host: `127.0.0.1:${handle.port}`, Accept: "text/event-stream" },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          assert.match(String(res.headers["content-type"]), /text\/event-stream/i);
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            sseEvents.push(chunk);
            const joined = sseEvents.join("");
            if (joined.includes("event: ready")) {
              resolveSseReady();
            }
            if (joined.includes("event: studio.updated") && joined.includes("direction_save")) {
              sseReq.destroy();
              resolve();
            }
          });
        }
      );
      sseReq.on("error", (err) => {
        if ((err as { code?: string }).code !== "ECONNRESET") reject(err);
      });
      sseReq.end();
    });

    await Promise.race([
      sseReady,
      new Promise((_, reject) => setTimeout(() => reject(new Error("SSE ready timeout")), 3000)),
    ]);

    // Trigger mutating RPC to emit SSE studio.updated
    const dirRes = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/rpc",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: handle.url,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "direction_save",
        arguments: {
          slug: "sse-test-dir",
          name: "SSE测试方向",
          config: { keywords: ["AI"] },
        },
      }),
    });
    assert.equal(dirRes.status, 200);
    assert.equal(JSON.parse(dirRes.body).ok, true);
    await Promise.race([
      sseDone,
      new Promise((_, reject) => setTimeout(() => reject(new Error("SSE event timeout")), 3000)),
    ]);

    // 6) switchDataHome RPC switches runtime cleanly
    const switchRes = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/rpc",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: handle.url,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "switchDataHome",
        arguments: { dataHome: dataHome2, secretsHome: secretsHome2 },
      }),
    });
    assert.equal(switchRes.status, 200);
    const switchJson = JSON.parse(switchRes.body) as {
      ok: boolean;
      data: { data_home: string; counts: { directions: number } };
    };
    assert.equal(switchJson.ok, true);
    assert.equal(switchJson.data.data_home, dataHome2);
    assert.equal(switchJson.data.counts.directions, 0);
  } finally {
    await handle.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("WebUI-2: bridge.ts auto-detects standalone browser mode, uses /api/rpc, degrades Orca-only APIs, and strictly closes EventSource on cleanup", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  const prevEventSource = (globalThis as { EventSource?: unknown }).EventSource;

  const createdSources: Array<{
    url: string;
    closed: boolean;
    closeCount: number;
    listeners: Map<string, Set<(ev: { data?: unknown }) => void>>;
  }> = [];

  class MockEventSource {
    public readonly url: string;
    public closed = false;
    public closeCount = 0;
    public readonly listeners = new Map<string, Set<(ev: { data?: unknown }) => void>>();

    constructor(url: string) {
      this.url = url;
      createdSources.push(this);
    }

    addEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }

    removeEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
      this.listeners.get(type)?.delete(fn);
    }

    close() {
      this.closed = true;
      this.closeCount += 1;
    }
  }

  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  (globalThis as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
    fetchCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        data: { counts: { directions: 2 } },
      }),
    };
  };

  (globalThis as { EventSource?: unknown }).EventSource = MockEventSource;
  (globalThis as { window?: unknown }).window = {
    location: { protocol: "http:", host: "127.0.0.1:4321", hash: "" },
    EventSource: MockEventSource,
  };

  try {
    assert.equal(isOrcaHost(), false);
    assert.equal(isStandaloneWebHost(), true);
    assert.equal(getRuntimeMode(), "standalone");
    assert.equal(hasLiveBackend(), true);

    // RPC calls POST /api/rpc
    const ov = await rpc<{ counts: { directions: number } }>("studio_get_overview");
    assert.equal(ov.counts.directions, 2);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0]?.url, "/api/rpc");
    assert.equal(fetchCalls[0]?.init?.method, "POST");
    assert.deepEqual(JSON.parse(String(fetchCalls[0]?.init?.body)), {
      name: "studio_get_overview",
      arguments: {},
    });

    // Orca-only Bot/Automation APIs degrade gracefully without throwing
    const bot = await getBotStatus(true);
    assert.equal(bot.ready, false);
    assert.ok(bot.reason && bot.reason.includes("独立"));

    const dispatchRes = await dispatchBot({ action: "compile_run", run_id: "run_123" });
    assert.equal(dispatchRes.ok, false);
    assert.ok(dispatchRes.message.includes("run_123"));

    const syncRes = await syncTaskAutomation("tsk_123");
    assert.equal(syncRes.ok, false);
    assert.ok(syncRes.message.includes("cron"));

    // subscribeUpdates connects to /api/events and closes cleanly on dispose
    const received: Array<{ source?: string; tool?: string }> = [];
    const unsubscribe = subscribeUpdates((payload) => {
      if (payload) received.push(payload);
    });

    assert.equal(createdSources.length, 1);
    const src = createdSources[0]!;
    assert.equal(src.url, "/api/events");
    assert.equal(src.closed, false);

    // Emit SSE studio.updated
    for (const fn of src.listeners.get("studio.updated") ?? []) {
      fn({ data: JSON.stringify({ ts: 12345, source: "internal_rpc", tool: "direction_save" }) });
    }
    assert.equal(received.length, 1);
    assert.equal(received[0]?.tool, "direction_save");

    // Unsubscribe strictly calls EventSource.close() and is idempotent
    unsubscribe();
    unsubscribe();
    assert.equal(src.closed, true);
    assert.equal(src.closeCount, 1);
    assert.equal(src.listeners.get("studio.updated")?.size ?? 0, 0);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    globalThis.fetch = prevFetch;
    if (prevEventSource === undefined) {
      delete (globalThis as { EventSource?: unknown }).EventSource;
    } else {
      (globalThis as { EventSource?: unknown }).EventSource = prevEventSource;
    }
  }
});
