import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { formatError, HotspotError } from "../errors.js";
import { HotspotMcpServer } from "../mcp/server.js";
import { HotspotStudio } from "../studio.js";

export const STANDALONE_MUTATING_TOOLS = new Set<string>([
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
  "switchDataHome",
  "studio_switch_data_home",
]);

const MAX_RPC_BODY_BYTES = 2 * 1024 * 1024;
const SSE_HEARTBEAT_MS = 25_000;
const LOCALHOST_NAMES = new Set(["127.0.0.1", "localhost", "::1"]);

export interface StandaloneUiServerOptions {
  host?: string;
  port?: number;
  dataHome?: string;
  secretsHome?: string;
  uiHtmlPath?: string;
}

export interface StandaloneUiServerHandle {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  getDataHome(): string;
  getStudio(): HotspotStudio;
  broadcast(payload: { ts?: number; source?: string; tool?: string }): void;
  close(): Promise<void>;
}

function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseHostHeader(hostHeader: string | undefined): { hostname: string; port: number | null } | null {
  if (!hostHeader) return null;
  const trimmed = hostHeader.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    if (endBracket === -1) return null;
    const hostname = trimmed.slice(1, endBracket).toLowerCase();
    const rest = trimmed.slice(endBracket + 1);
    if (!rest) return { hostname, port: null };
    if (!rest.startsWith(":")) return null;
    const portNum = Number(rest.slice(1));
    if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return null;
    return { hostname, port: portNum };
  }

  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount > 1) return null;
  if (colonCount === 1) {
    const idx = trimmed.lastIndexOf(":");
    const hostname = trimmed.slice(0, idx).toLowerCase();
    const portNum = Number(trimmed.slice(idx + 1));
    if (!hostname || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return null;
    return { hostname, port: portNum };
  }

  return { hostname: trimmed.toLowerCase(), port: null };
}

function buildAllowedHosts(bindHost: string): Set<string> {
  const allowed = new Set<string>(LOCALHOST_NAMES);
  const normalized = normalizeHostname(bindHost);
  if (normalized && normalized !== "0.0.0.0" && normalized !== "::") {
    allowed.add(normalized);
  }
  return allowed;
}

function validateHostAndOrigin(
  req: http.IncomingMessage,
  allowedHosts: Set<string>,
  boundPort: number,
  requireSamePortOrigin: boolean
): { ok: true } | { ok: false; reason: string } {
  const parsedHost = parseHostHeader(req.headers.host);
  if (!parsedHost) {
    return { ok: false, reason: "Missing or malformed Host header" };
  }
  if (!allowedHosts.has(parsedHost.hostname)) {
    return { ok: false, reason: `Disallowed Host header: ${parsedHost.hostname}` };
  }
  if (parsedHost.port !== null && parsedHost.port !== boundPort) {
    return { ok: false, reason: `Host port mismatch: ${parsedHost.port}` };
  }

  const secFetchSite = req.headers["sec-fetch-site"];
  if (typeof secFetchSite === "string" && secFetchSite.toLowerCase() === "cross-site") {
    return { ok: false, reason: "Cross-site request rejected" };
  }

  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim() !== "") {
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      return { ok: false, reason: "Malformed Origin header" };
    }
    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
      return { ok: false, reason: `Disallowed Origin protocol: ${originUrl.protocol}` };
    }
    const originHost = normalizeHostname(originUrl.hostname);
    if (!allowedHosts.has(originHost)) {
      return { ok: false, reason: `Disallowed Origin host: ${originHost}` };
    }
    if (requireSamePortOrigin) {
      const originPort = originUrl.port
        ? Number(originUrl.port)
        : originUrl.protocol === "https:"
          ? 443
          : 80;
      if (originPort !== boundPort) {
        return { ok: false, reason: `Origin port mismatch: ${originPort}` };
      }
    }
  }

  return { ok: true };
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function redactStoredSecrets(studio: HotspotStudio, payload: unknown): unknown {
  const secrets = studio.secrets.listAllSecretValues();
  if (secrets.length === 0) return payload;
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return payload;
  }
  let changed = false;
  for (const secret of secrets) {
    if (secret.length >= 6 && serialized.includes(secret)) {
      serialized = serialized.split(secret).join("[REDACTED]");
      changed = true;
    }
  }
  return changed ? (JSON.parse(serialized) as unknown) : payload;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_RPC_BODY_BYTES) {
      throw new HotspotError({
        code: "PAYLOAD_TOO_LARGE",
        message: "RPC 请求体超过最大限制（2 MB）。",
        recovery: "user",
        fix: "请缩小单次请求体积后重试。",
      });
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HotspotError({
      code: "INVALID_JSON",
      message: "请求体不是合法的 JSON 对象。",
      recovery: "agent",
      fix: '请发送形如 {"name":"studio_get_overview","arguments":{}} 的 JSON 请求体。',
    });
  }
}

function resolveDefaultUiHtmlPath(): string {
  const candidates = [
    path.resolve(import.meta.dirname, "..", "..", "ui", "dist", "index.html"),
    path.resolve(process.cwd(), "ui", "dist", "index.html"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(import.meta.dirname, "..", "..", "package.json");
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return typeof raw.version === "string" ? raw.version : "1.0.0";
  } catch {
    return "1.0.0";
  }
}

export function openInBrowser(url: string): void {
  const platform = process.platform;
  try {
    if (platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    } else if (platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      child.unref();
    }
  } catch {
    // Non-fatal in headless environments
  }
}

export async function startStandaloneUiServer(
  options: StandaloneUiServerOptions = {}
): Promise<StandaloneUiServerHandle> {
  const bindHost = options.host?.trim() || "127.0.0.1";
  const requestedPort = options.port ?? 4321;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new HotspotError({
      code: "INVALID_PORT",
      message: `非法端口号: ${requestedPort}`,
      recovery: "user",
      fix: "请传入 0–65535 之间的合法端口（默认 4321）。",
    });
  }

  let studio = new HotspotStudio({
    dataHome: options.dataHome,
    secretsHome: options.secretsHome,
  });
  let mcp = new HotspotMcpServer(studio, "app");

  const uiHtmlPath = options.uiHtmlPath ? path.resolve(options.uiHtmlPath) : resolveDefaultUiHtmlPath();
  const allowedHosts = buildAllowedHosts(bindHost);
  const version = readPackageVersion();
  const startedAt = Date.now();
  const sseClients = new Set<http.ServerResponse>();
  let closed = false;
  let boundPort = requestedPort;

  const broadcast = (payload: { ts?: number; source?: string; tool?: string }): void => {
    if (closed || sseClients.size === 0) return;
    const data = JSON.stringify({
      ts: payload.ts ?? Date.now(),
      source: payload.source ?? "internal_rpc",
      ...(payload.tool ? { tool: payload.tool } : {}),
    });
    const frame = `event: studio.updated\ndata: ${data}\n\n`;
    for (const client of Array.from(sseClients)) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const heartbeat = setInterval(() => {
    if (closed || sseClients.size === 0) return;
    for (const client of Array.from(sseClients)) {
      try {
        client.write(": ping\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref();

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const urlPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    const guard = validateHostAndOrigin(
      req,
      allowedHosts,
      boundPort,
      urlPath.startsWith("/api/")
    );
    if (!guard.ok) {
      sendJson(res, 403, {
        ok: false,
        error: {
          code: "FORBIDDEN_ORIGIN_OR_HOST",
          message: guard.reason,
          recovery: "user",
          fix: "仅允许从本机回环地址访问 Hotspot Studio 本地 Web UI。",
        },
      });
      return;
    }

    if (method === "GET" && (urlPath === "/" || urlPath === "/index.html")) {
      if (!fs.existsSync(uiHtmlPath)) {
        res.writeHead(503, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end("Hotspot Studio UI bundle not found. Please run `npm run build:ui` first.\n");
        return;
      }
      try {
        const html = fs.readFileSync(uiHtmlPath, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "SAMEORIGIN",
        });
        res.end(html);
      } catch (err) {
        sendJson(res, 500, formatError(err));
      }
      return;
    }

    if (method === "GET" && urlPath === "/api/health") {
      try {
        const ov = studio.getOverview();
        sendJson(res, 200, {
          ok: true,
          service: "hotspot-studio",
          mode: "standalone",
          version,
          status: "healthy",
          uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
          counts: ov.counts,
        });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          service: "hotspot-studio",
          mode: "standalone",
          status: "error",
          error: formatError(err).error.code,
        });
      }
      return;
    }

    if (method === "GET" && urlPath === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ts: Date.now(), mode: "standalone" })}\n\n`);
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    if (method === "POST" && urlPath === "/api/rpc") {
      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      if (contentType && !contentType.includes("application/json")) {
        sendJson(res, 415, {
          ok: false,
          error: {
            code: "UNSUPPORTED_MEDIA_TYPE",
            message: "POST /api/rpc 仅接受 application/json。",
            recovery: "agent",
            fix: "请设置请求头 Content-Type: application/json。",
          },
        });
        return;
      }

      try {
        const body = await readJsonBody(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const args =
          body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
            ? (body.arguments as Record<string, unknown>)
            : {};

        if (!name) {
          sendJson(res, 400, {
            ok: false,
            error: {
              code: "MISSING_RPC_NAME",
              message: "缺少 RPC 工具名 name。",
              recovery: "agent",
              fix: '示例: {"name":"studio_get_overview","arguments":{}}',
            },
          });
          return;
        }

        let data: unknown;
        if (name === "switchDataHome" || name === "studio_switch_data_home") {
          const nextDataHome =
            typeof args.dataHome === "string"
              ? args.dataHome
              : typeof args.data_home === "string"
                ? args.data_home
                : undefined;
          const nextSecretsHome =
            typeof args.secretsHome === "string"
              ? args.secretsHome
              : typeof args.secrets_home === "string"
                ? args.secrets_home
                : undefined;
          const nextStudio = new HotspotStudio({
            dataHome: nextDataHome,
            secretsHome: nextSecretsHome,
          });
          const nextMcp = new HotspotMcpServer(nextStudio, "app");
          const prevStudio = studio;
          studio = nextStudio;
          mcp = nextMcp;
          try {
            prevStudio.close();
          } catch {
            // ignore close error on previous DB handle
          }
          data = studio.getOverview();
        } else {
          data = await mcp.dispatchTool(name, args);
        }

        if (STANDALONE_MUTATING_TOOLS.has(name)) {
          broadcast({ ts: Date.now(), source: "internal_rpc", tool: name });
        }

        const safeData = redactStoredSecrets(studio, data);
        sendJson(res, 200, { ok: true, data: safeData });
      } catch (err) {
        const formatted = formatError(err);
        const status =
          formatted.error.code === "INVALID_JSON"
            ? 400
            : formatted.error.code === "PAYLOAD_TOO_LARGE"
              ? 413
              : 200;
        sendJson(res, status, formatted);
      }
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error: {
        code: "NOT_FOUND",
        message: `未找到路由: ${method} ${urlPath}`,
        recovery: "agent",
        fix: "可用路由：GET /、GET /api/health、POST /api/rpc、GET /api/events。",
      },
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      if (addr && typeof addr === "object") {
        boundPort = addr.port;
      }
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, bindHost);
  });

  const displayHost = bindHost.includes(":") && !bindHost.startsWith("[") ? `[${bindHost}]` : bindHost;
  const url = `http://${displayHost}:${boundPort}`;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);

    for (const client of Array.from(sseClients)) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    });

    try {
      studio.close();
    } catch {
      // ignore
    }
  };

  return {
    server,
    host: bindHost,
    port: boundPort,
    url,
    getDataHome: () => studio.homes.dataHome,
    getStudio: () => studio,
    broadcast,
    close,
  };
}
