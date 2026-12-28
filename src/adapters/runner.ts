import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DirectionConfig, SignalInput, SkillRecord, SkillRunResult } from "../types.js";

const execFileAsync = promisify(execFile);

export interface AdapterExecutionOutput {
  result: SkillRunResult;
  signals: SignalInput[];
  rawPayload: string;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export type ExecCliLike = (
  binary: string,
  args: string[],
  timeoutMs: number
) => Promise<{ stdout: string; stderr: string }>;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(re);
  return m?.[1] ? decodeXmlEntities(m[1]) : "";
}

function extractAtomLink(block: string): string {
  const m = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  return m?.[1]?.trim() ?? extractTag(block, "link");
}

export function parseRssOrAtomXml(xml: string, feedName: string): SignalInput[] {
  const signals: SignalInput[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  for (const item of itemMatches) {
    const title = extractTag(item, "title");
    if (!title) continue;
    const link = extractTag(item, "link");
    const desc = extractTag(item, "description") || extractTag(item, "content:encoded");
    const pubDate = extractTag(item, "pubDate") || extractTag(item, "dc:date");
    signals.push({
      title,
      summary: desc.slice(0, 400),
      url: link,
      source_ref: feedName,
      published_at: pubDate,
      sample_type: "rss",
    });
  }

  if (signals.length === 0) {
    const entryMatches = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
    for (const entry of entryMatches) {
      const title = extractTag(entry, "title");
      if (!title) continue;
      const link = extractAtomLink(entry);
      const summary = extractTag(entry, "summary") || extractTag(entry, "content");
      const updated = extractTag(entry, "published") || extractTag(entry, "updated");
      signals.push({
        title,
        summary: summary.slice(0, 400),
        url: link,
        source_ref: feedName,
        published_at: updated,
        sample_type: "rss",
      });
    }
  }
  return signals;
}

export function parseDeepxivJsonOutput(raw: string): SignalInput[] {
  const parsed = JSON.parse(raw) as unknown;
  const rows: Array<Record<string, unknown>> = Array.isArray(parsed)
    ? (parsed as Array<Record<string, unknown>>)
    : parsed && typeof parsed === "object"
      ? (((parsed as Record<string, unknown>).results ??
          (parsed as Record<string, unknown>).papers ??
          (parsed as Record<string, unknown>).data ??
          []) as Array<Record<string, unknown>>)
      : [];

  return rows
    .map((item) => {
      const arxivId = String(item.arxiv_id ?? item.id ?? "");
      const title = String(item.title ?? "").trim();
      if (!title) return null;
      const url =
        String(item.url ?? item.pdf_url ?? "") ||
        (arxivId ? `https://arxiv.org/abs/${arxivId}` : "");
      return {
        title,
        summary: String(item.abstract ?? item.tldr ?? item.summary ?? "").slice(0, 400),
        url,
        source_ref: arxivId ? `arXiv:${arxivId}` : "deepxiv",
        published_at: String(item.published_at ?? item.publish_at ?? item.date ?? ""),
        sample_type: "api" as const,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

export function parseDeepxivTextOutput(raw: string): SignalInput[] {
  const blocks = raw.split(/\n(?=\d+\.\s+)/);
  const items: SignalInput[] = [];
  for (const block of blocks) {
    const titleMatch = block.match(/^\d+\.\s+(.+)/);
    if (!titleMatch?.[1]) continue;
    const arxivMatch = block.match(/arXiv:\s*([0-9.v]+)/i);
    const dateMatch = block.match(/Date:\s*([^\s|]+)/i);
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const summary = lines.slice(2).join(" ").slice(0, 400);
    const arxivId = arxivMatch?.[1] ?? "";
    items.push({
      title: titleMatch[1].trim(),
      summary,
      url: arxivId ? `https://arxiv.org/abs/${arxivId}` : "",
      source_ref: arxivId ? `arXiv:${arxivId}` : "deepxiv",
      published_at: dateMatch?.[1] ?? "",
      sample_type: "api",
    });
  }
  return items;
}

export function parseGenericCliOutput(raw: string, skillSlug: string): SignalInput[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr: Array<Record<string, unknown>> = Array.isArray(parsed)
        ? (parsed as Array<Record<string, unknown>>)
        : ((parsed as Record<string, unknown>).items ??
            (parsed as Record<string, unknown>).results ??
            (parsed as Record<string, unknown>).data ??
            []) as Array<Record<string, unknown>>;
      return arr
        .map((row) => {
          const title = String(row.title ?? row.name ?? "").trim();
          if (!title) return null;
          return {
            title,
            summary: String(row.summary ?? row.description ?? row.abstract ?? "").slice(0, 400),
            url: String(row.url ?? row.link ?? ""),
            source_ref: String(row.source_ref ?? row.id ?? skillSlug),
            published_at: String(row.published_at ?? row.date ?? row.time ?? ""),
            sample_type: "api" as const,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
    } catch {
      // fall through to line parser
    }
  }

  return trimmed
    .split("\n")
    .map((line) => line.replace(/^[-*\d.)\s]+/, "").trim())
    .filter((line) => line.length >= 6)
    .slice(0, 20)
    .map((line) => ({
      title: line.slice(0, 140),
      summary: line.length > 140 ? line.slice(0, 400) : "",
      url: "",
      source_ref: skillSlug,
      published_at: "",
      sample_type: "public_search" as const,
    }));
}

async function defaultExecCli(
  binary: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(binary, args, {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: process.env,
  });
}

export async function runSkillAdapter(params: {
  skill: SkillRecord;
  directionConfig: DirectionConfig;
  fetchImpl?: FetchLike;
  execCliImpl?: ExecCliLike;
}): Promise<AdapterExecutionOutput> {
  const { skill, directionConfig } = params;
  const fetchFn: FetchLike = params.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const execCli: ExecCliLike = params.execCliImpl ?? defaultExecCli;
  const started = Date.now();
  const timeoutMs = Math.max(1, skill.timeout_sec) * 1000;

  if (!skill.enabled) {
    return {
      result: {
        skill_id: skill.id,
        skill_slug: skill.slug,
        status: "skipped",
        item_count: 0,
        duration_ms: 0,
      },
      signals: [],
      rawPayload: "",
    };
  }

  if (skill.adapter_type === "agent_skill" || skill.adapter_type === "manual_import" || skill.adapter_type === "mcp") {
    return {
      result: {
        skill_id: skill.id,
        skill_slug: skill.slug,
        status: "pending_agent",
        item_count: 0,
        duration_ms: Date.now() - started,
      },
      signals: [],
      rawPayload: "",
    };
  }

  if (skill.adapter_type === "builtin_rss") {
    const configuredFeeds =
      directionConfig.rss_feeds.length > 0
        ? directionConfig.rss_feeds
        : ((skill.command_spec.default_feeds as Array<{ name: string; url: string }> | undefined) ?? []);

    if (configuredFeeds.length === 0) {
      return {
        result: {
          skill_id: skill.id,
          skill_slug: skill.slug,
          status: "skipped",
          item_count: 0,
          duration_ms: Date.now() - started,
          error: "未配置 RSS/热榜订阅源 URL",
        },
        signals: [],
        rawPayload: "",
      };
    }

    const allSignals: SignalInput[] = [];
    const rawChunks: string[] = [];
    const errors: string[] = [];

    for (const feed of configuredFeeds) {
      try {
        const res = await fetchFn(feed.url, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: { "user-agent": "HotspotStudio/1.0" },
        });
        if (!res.ok) {
          errors.push(`${feed.name}: HTTP ${res.status}`);
          continue;
        }
        const body = await res.text();
        rawChunks.push(`### ${feed.name}\n${body.slice(0, 8000)}`);
        if (body.trim().startsWith("{") || body.trim().startsWith("[")) {
          allSignals.push(...parseGenericCliOutput(body, feed.name).map((s) => ({ ...s, sample_type: "hotlist" as const })));
        } else {
          allSignals.push(...parseRssOrAtomXml(body, feed.name));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${feed.name}: ${msg}`);
      }
    }

    const isTimeout = errors.some((e) => /timeout|abort/i.test(e));
    const status =
      allSignals.length > 0
        ? "ok"
        : isTimeout
          ? "timeout"
          : "error";

    return {
      result: {
        skill_id: skill.id,
        skill_slug: skill.slug,
        status,
        item_count: allSignals.length,
        duration_ms: Date.now() - started,
        ...(errors.length > 0 ? { error: errors.join("; ").slice(0, 300) } : {}),
      },
      signals: allSignals,
      rawPayload: rawChunks.join("\n\n"),
    };
  }

  // CLI adapter
  const binary = String(skill.command_spec.binary ?? "");
  if (!binary) {
    return {
      result: {
        skill_id: skill.id,
        skill_slug: skill.slug,
        status: "error",
        item_count: 0,
        duration_ms: Date.now() - started,
        error: "缺少 command_spec.binary 配置",
      },
      signals: [],
      rawPayload: "",
    };
  }

  const query =
    directionConfig.keywords.slice(0, 3).join(" ").trim() ||
    directionConfig.domain ||
    "AI";
  const parser = String(skill.command_spec.parser ?? "generic");
  const limit = Number(skill.command_spec.limit ?? 8);

  const args: string[] =
    parser === "deepxiv"
      ? ["search", query, "--limit", String(limit), "--format", "json"]
      : Array.isArray(skill.command_spec.args)
        ? (skill.command_spec.args as string[]).map((a) =>
            a.replaceAll("{{query}}", query).replaceAll("{{limit}}", String(limit))
          )
        : [query];

  try {
    const { stdout, stderr } = await execCli(binary, args, timeoutMs);
    const combined = `${stdout}\n${stderr}`;
    if (/auth_required|credentials_missing|not logged in/i.test(combined) && !stdout.trim()) {
      return {
        result: {
          skill_id: skill.id,
          skill_slug: skill.slug,
          status: "auth_required",
          item_count: 0,
          duration_ms: Date.now() - started,
          error: "CLI 需要登录或配置有效 Token",
        },
        signals: [],
        rawPayload: "",
      };
    }

    let signals: SignalInput[];
    if (parser === "deepxiv") {
      try {
        signals = parseDeepxivJsonOutput(stdout);
      } catch {
        signals = parseDeepxivTextOutput(stdout);
      }
    } else {
      signals = parseGenericCliOutput(stdout, skill.slug);
    }

    return {
      result: {
        skill_id: skill.id,
        skill_slug: skill.slug,
        status: "ok",
        item_count: signals.length,
        duration_ms: Date.now() - started,
      },
      signals,
      rawPayload: stdout.slice(0, 32000),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /timed out|ETIMEDOUT|killed|abort/i.test(msg);
    return {
      result: {
        skill_id: skill.id,
        skill_slug: skill.slug,
        status: isTimeout ? "timeout" : "error",
        item_count: 0,
        duration_ms: Date.now() - started,
        error: msg.slice(0, 300),
      },
      signals: [],
      rawPayload: "",
    };
  }
}
