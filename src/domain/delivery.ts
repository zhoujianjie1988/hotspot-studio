import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HotspotError } from "../errors.js";
import { maskEndpoint, type SecretVault } from "../storage/secrets.js";
import {
  ChannelTypeSchema,
  QuietHoursSchema,
  type ChannelRecord,
  type ChannelType,
  type DeliveryRecord,
  type QuietHours,
  type ReportRecord,
} from "../types.js";
import type { TaskRunService } from "./tasks-runs.js";

export type WebhookFetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const MAX_FEISHU_PAYLOAD_BYTES = 24 * 1024;

export function computeFeishuSign(timestampSec: number, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac("sha256", stringToSign).update("").digest("base64");
}

export function isInQuietHours(quietHours: QuietHours, now: Date): boolean {
  if (!quietHours) return false;
  const parseMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const start = parseMinutes(quietHours.start);
  const end = parseMinutes(quietHours.end);
  const current = now.getHours() * 60 + now.getMinutes();
  if (start === end) return false;
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight range, e.g. 22:30 -> 07:30
  return current >= start || current < end;
}

export function buildFeishuInteractiveCard(params: {
  title: string;
  subtitle: string;
  summary3Lines: string[];
  bodyMarkdown: string;
  requiredKeyword?: string;
  headerTemplate?: string;
}): { card: Record<string, unknown>; truncated: boolean; byteSize: number } {
  const keyword = params.requiredKeyword?.trim() ?? "";
  let finalTitle = params.title.trim();
  if (keyword && !finalTitle.includes(keyword) && !params.bodyMarkdown.includes(keyword)) {
    finalTitle = `[${keyword}] ${finalTitle}`;
  }

  const makeCard = (bodyMd: string, noteExtra?: string) => ({
    config: { wide_screen_mode: true },
    header: {
      template: params.headerTemplate ?? "blue",
      title: { tag: "plain_text", content: finalTitle },
    },
    elements: [
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: params.subtitle }],
      },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            "**3 行核心速览**\n" +
            params.summary3Lines.map((l) => `• ${l}`).join("\n"),
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: { tag: "lark_md", content: bodyMd },
      },
      ...(noteExtra
        ? [
            {
              tag: "note",
              elements: [{ tag: "plain_text", content: noteExtra }],
            },
          ]
        : []),
    ],
  });

  let card = makeCard(params.bodyMarkdown);
  let bytes = Buffer.byteLength(JSON.stringify(card), "utf8");
  let truncated = false;

  if (bytes > MAX_FEISHU_PAYLOAD_BYTES) {
    truncated = true;
    const lines = params.bodyMarkdown.split("\n");
    let kept = "";
    let droppedCount = 0;
    for (let i = 0; i < lines.length; i++) {
      const candidate = kept ? `${kept}\n${lines[i]}` : lines[i]!;
      const testCard = makeCard(
        candidate,
        `其余内容已优雅截断，完整证据与批注请查看 Hotspot Studio 工作台。`
      );
      if (Buffer.byteLength(JSON.stringify(testCard), "utf8") <= MAX_FEISHU_PAYLOAD_BYTES) {
        kept = candidate;
      } else {
        droppedCount = lines.length - i;
        break;
      }
    }
    if (!kept) {
      kept = params.bodyMarkdown.slice(0, 1500) + "...";
    }
    card = makeCard(
      kept,
      `已触发 24KB 体积护栏（折叠 ${droppedCount} 行），完整证据请查看 Hotspot Studio 工作台。`
    );
    bytes = Buffer.byteLength(JSON.stringify(card), "utf8");
  }

  return { card, truncated, byteSize: bytes };
}

export class DeliveryService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly secrets: SecretVault,
    private readonly taskRuns: TaskRunService
  ) {}

  private mapChannel(row: Record<string, unknown>): ChannelRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      channel_type: row.channel_type as ChannelType,
      secret_ref: row.secret_ref ? String(row.secret_ref) : null,
      masked_endpoint: String(row.masked_endpoint ?? ""),
      has_signing_secret: Number(row.has_signing_secret) === 1,
      required_keyword: String(row.required_keyword ?? ""),
      quiet_hours: JSON.parse(String(row.quiet_hours_json ?? "null")) as QuietHours,
      extra_config: JSON.parse(String(row.extra_config_json ?? "{}")) as Record<string, unknown>,
      enabled: Number(row.enabled) === 1,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private mapDelivery(row: Record<string, unknown>): DeliveryRecord {
    return {
      id: String(row.id),
      report_id: String(row.report_id),
      channel_id: String(row.channel_id),
      idempotency_key: String(row.idempotency_key),
      attempt_count: Number(row.attempt_count ?? 0),
      status: row.status as DeliveryRecord["status"],
      http_status:
        row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
      remote_code: row.remote_code ? String(row.remote_code) : null,
      error_message: row.error_message ? String(row.error_message) : null,
      sent_at: row.sent_at ? String(row.sent_at) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listChannels(): ChannelRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM channels ORDER BY created_at ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapChannel(r));
  }

  getChannel(idOrName: string): ChannelRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM channels WHERE id = ? OR name = ?`)
      .get(idOrName, idOrName) as Record<string, unknown> | undefined;
    return row ? this.mapChannel(row) : null;
  }

  saveChannel(input: {
    id?: string;
    name: string;
    channel_type: ChannelType;
    webhook_url?: string;
    signing_secret?: string;
    required_keyword?: string;
    quiet_hours?: QuietHours;
    extra_config?: Record<string, unknown>;
    enabled?: boolean;
  }): { channel: ChannelRecord; created: boolean } {
    const channelType = ChannelTypeSchema.parse(input.channel_type);
    const quietHours = QuietHoursSchema.parse(input.quiet_hours ?? null);
    const now = new Date().toISOString();
    const existing = input.id ? this.getChannel(input.id) : this.getChannel(input.name);

    let secretRef: string | null = existing?.secret_ref ?? null;
    let masked = existing?.masked_endpoint ?? "";
    let hasSigning = existing?.has_signing_secret ?? false;

    if (channelType !== "local_markdown") {
      if (!existing && !input.webhook_url?.trim()) {
        throw new HotspotError({
          code: "MISSING_WEBHOOK_URL",
          message: `通道类型 ${channelType} 必须提供 webhook_url。`,
          recovery: "user",
          fix: "请填写有效的飞书或通用 Webhook URL。",
        });
      }
      if (input.webhook_url || input.signing_secret !== undefined) {
        const prevSecret = secretRef ? this.secrets.get(secretRef) : null;
        const nextUrl = input.webhook_url?.trim() || prevSecret?.webhookUrl || "";
        const nextSigning =
          input.signing_secret !== undefined
            ? input.signing_secret.trim()
            : prevSecret?.signingSecret || "";
        secretRef = this.secrets.put(
          {
            webhookUrl: nextUrl,
            ...(nextSigning ? { signingSecret: nextSigning } : {}),
          },
          secretRef ?? undefined
        );
        masked = maskEndpoint(nextUrl);
        hasSigning = Boolean(nextSigning);
      }
    } else {
      masked = "local://exports";
    }

    if (!existing) {
      const id = `chn_${crypto.randomBytes(6).toString("hex")}`;
      this.db
        .prepare(
          `INSERT INTO channels (
            id, name, channel_type, secret_ref, masked_endpoint, has_signing_secret,
            required_keyword, quiet_hours_json, extra_config_json, enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.name.trim(),
          channelType,
          secretRef,
          masked,
          hasSigning ? 1 : 0,
          input.required_keyword?.trim() ?? "",
          JSON.stringify(quietHours),
          JSON.stringify(input.extra_config ?? {}),
          input.enabled === false ? 0 : 1,
          now,
          now
        );
      return { channel: this.getChannel(id)!, created: true };
    }

    this.db
      .prepare(
        `UPDATE channels
         SET name = ?, channel_type = ?, secret_ref = ?, masked_endpoint = ?,
             has_signing_secret = ?, required_keyword = ?, quiet_hours_json = ?,
             extra_config_json = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        input.name.trim(),
        channelType,
        secretRef,
        masked,
        hasSigning ? 1 : 0,
        input.required_keyword === undefined
          ? existing.required_keyword
          : input.required_keyword.trim(),
        JSON.stringify(quietHours),
        JSON.stringify(input.extra_config ?? existing.extra_config),
        input.enabled === undefined ? (existing.enabled ? 1 : 0) : input.enabled ? 1 : 0,
        now,
        existing.id
      );
    return { channel: this.getChannel(existing.id)!, created: false };
  }

  deleteChannel(idOrName: string): boolean {
    const ch = this.getChannel(idOrName);
    if (!ch) return false;
    if (ch.secret_ref) this.secrets.delete(ch.secret_ref);
    this.db.prepare(`DELETE FROM channels WHERE id = ?`).run(ch.id);
    return true;
  }

  listDeliveries(reportId?: string, limit = 50): DeliveryRecord[] {
    const rows = reportId
      ? (this.db
          .prepare(`SELECT * FROM deliveries WHERE report_id = ? ORDER BY created_at DESC LIMIT ?`)
          .all(reportId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM deliveries ORDER BY created_at DESC LIMIT ?`)
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapDelivery(r));
  }

  private async postWithRetry(params: {
    url: string;
    payload: Record<string, unknown>;
    fetchImpl?: WebhookFetchLike;
    maxRetries?: number;
    retryDelayMs?: number;
  }): Promise<{
    ok: boolean;
    httpStatus: number | null;
    remoteCode: string | null;
    errorMessage: string | null;
    attempts: number;
  }> {
    const fetchFn: WebhookFetchLike =
      params.fetchImpl ?? (globalThis.fetch as unknown as WebhookFetchLike);
    const maxRetries = params.maxRetries ?? 2;
    const baseDelay = params.retryDelayMs ?? 100;

    let attempts = 0;
    let lastHttpStatus: number | null = null;
    let lastRemoteCode: string | null = null;
    let lastError: string | null = null;

    while (attempts <= maxRetries) {
      attempts++;
      try {
        const res = await fetchFn(params.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(params.payload),
          signal: AbortSignal.timeout(12_000),
        });
        lastHttpStatus = res.status;
        const text = await res.text();
        let remoteCode: string | null = null;
        let remoteMsg: string | null = null;
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (parsed.code !== undefined) remoteCode = String(parsed.code);
          else if (parsed.StatusCode !== undefined) remoteCode = String(parsed.StatusCode);
          if (parsed.msg !== undefined) remoteMsg = String(parsed.msg);
          else if (parsed.StatusMessage !== undefined) remoteMsg = String(parsed.StatusMessage);
        } catch {
          // non-JSON response
        }
        lastRemoteCode = remoteCode;
        const feishuOk = remoteCode === null || remoteCode === "0";
        if (res.ok && feishuOk) {
          return {
            ok: true,
            httpStatus: res.status,
            remoteCode: remoteCode ?? "0",
            errorMessage: null,
            attempts,
          };
        }
        lastError = remoteMsg || `HTTP ${res.status}: ${text.slice(0, 200)}`;
        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempts > maxRetries) break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempts > maxRetries) break;
      }
      await new Promise((resolve) => setTimeout(resolve, baseDelay * attempts));
    }

    return {
      ok: false,
      httpStatus: lastHttpStatus,
      remoteCode: lastRemoteCode,
      errorMessage: lastError,
      attempts,
    };
  }

  private buildPayloadForChannel(
    channel: ChannelRecord,
    report: ReportRecord,
    subtitle: string
  ): Record<string, unknown> {
    if (channel.channel_type === "feishu_webhook") {
      const secret = channel.secret_ref ? this.secrets.get(channel.secret_ref) : null;
      const built = buildFeishuInteractiveCard({
        title: report.title,
        subtitle,
        summary3Lines: report.summary_3lines,
        bodyMarkdown: report.content_md,
        requiredKeyword: channel.required_keyword,
      });
      const body: Record<string, unknown> = {
        msg_type: "interactive",
        card: built.card,
      };
      if (secret?.signingSecret) {
        const ts = Math.floor(Date.now() / 1000);
        body.timestamp = String(ts);
        body.sign = computeFeishuSign(ts, secret.signingSecret);
      }
      return body;
    }

    return {
      event: "hotspot_report",
      report_id: report.id,
      run_id: report.run_id,
      title: report.title,
      subtitle,
      summary_3lines: report.summary_3lines,
      content_md: report.content_md,
      cited_signal_ids: report.cited_signal_ids,
      created_at: report.created_at,
    };
  }

  async testSendChannel(
    channelIdOrName: string,
    options?: { fetchImpl?: WebhookFetchLike; retryDelayMs?: number }
  ): Promise<{
    ok: boolean;
    channel_id: string;
    masked_endpoint: string;
    http_status: number | null;
    remote_code: string | null;
    error_message: string | null;
  }> {
    const channel = this.getChannel(channelIdOrName);
    if (!channel) {
      throw new HotspotError({
        code: "CHANNEL_NOT_FOUND",
        message: `未找到推送通道: ${channelIdOrName}`,
        recovery: "agent",
        fix: "先列出推送通道确认 ID 或名称。",
      });
    }
    if (channel.channel_type === "local_markdown") {
      return {
        ok: true,
        channel_id: channel.id,
        masked_endpoint: channel.masked_endpoint,
        http_status: 200,
        remote_code: "0",
        error_message: null,
      };
    }

    const secret = channel.secret_ref ? this.secrets.get(channel.secret_ref) : null;
    if (!secret?.webhookUrl) {
      throw new HotspotError({
        code: "MISSING_CHANNEL_SECRET",
        message: `通道 ${channel.name} 缺少隔离密钥库中的 Webhook URL`,
        recovery: "user",
        fix: "请在「进出口与运维」重新保存该通道的 Webhook URL。",
      });
    }

    const dummyReport: ReportRecord = {
      id: "rpt_test",
      run_id: "run_test",
      task_id: "tsk_test",
      template_id: "brief_3min",
      title: "Hotspot Studio 测试推送卡片",
      summary_3lines: [
        "连通性、签名与关键词预检测试消息。",
        `目标通道：${channel.name}（${channel.masked_endpoint}）`,
        "如在群里看到此卡片，说明配置已生效。",
      ],
      content_md: "此消息仅用于测试推送通道配置，未消耗任何外部模型额度。",
      feishu_card: {},
      cited_signal_ids: [],
      top_score: 10,
      item_count: 1,
      user_notes: "",
      review_status: "approved",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const payload = this.buildPayloadForChannel(
      channel,
      dummyReport,
      `测试卡片 · ${new Date().toISOString()}`
    );

    const res = await this.postWithRetry({
      url: secret.webhookUrl,
      payload,
      fetchImpl: options?.fetchImpl,
      maxRetries: 0,
      retryDelayMs: options?.retryDelayMs ?? 10,
    });

    return {
      ok: res.ok,
      channel_id: channel.id,
      masked_endpoint: channel.masked_endpoint,
      http_status: res.httpStatus,
      remote_code: res.remoteCode,
      error_message: res.errorMessage,
    };
  }

  async deliverReport(
    reportId: string,
    options?: {
      channelIds?: string[];
      approved?: boolean;
      now?: Date;
      fetchImpl?: WebhookFetchLike;
      retryDelayMs?: number;
      forceResend?: boolean;
      ignoreQuietAndThreshold?: boolean;
    }
  ): Promise<{ blocked_by_review: boolean; deliveries: DeliveryRecord[] }> {
    const report = this.taskRuns.getReport(reportId);
    if (!report) {
      throw new HotspotError({
        code: "REPORT_NOT_FOUND",
        message: `未找到报告: ${reportId}`,
        recovery: "agent",
        fix: "先核实 report_id。",
      });
    }
    const task = this.taskRuns.getTask(report.task_id)!;
    const run = this.taskRuns.getRun(report.run_id)!;

    if (
      task.push_mode === "review_required" &&
      report.review_status !== "approved" &&
      !options?.approved
    ) {
      return { blocked_by_review: true, deliveries: [] };
    }

    if (options?.approved && report.review_status !== "approved") {
      this.db
        .prepare(`UPDATE reports SET review_status = 'approved', updated_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), report.id);
    }

    const targetChannelIds = options?.channelIds ?? task.channel_ids;
    const now = options?.now ?? new Date();
    const nowIso = now.toISOString();

    const okSkills = run.skill_results.filter((r) => r.status === "ok").length;
    const totalSkills = run.skill_results.length;
    const dirTag = run.resolved_directions.map((d) => `${d.slug}@v${d.version}`).join(", ");
    const subtitle = `${task.name} · ${dirTag} · ${okSkills}/${totalSkills} 源成功`;

    const results: DeliveryRecord[] = [];

    for (const chId of targetChannelIds) {
      const channel = this.getChannel(chId);
      if (!channel || !channel.enabled) continue;

      const idemKey = options?.forceResend
        ? `${report.id}:${channel.id}:force:${crypto.randomBytes(3).toString("hex")}`
        : `${report.id}:${channel.id}`;

      // Idempotency lock: skip if already sent successfully
      if (!options?.forceResend) {
        const alreadySent = this.db
          .prepare(
            `SELECT * FROM deliveries WHERE idempotency_key = ? AND status = 'sent' LIMIT 1`
          )
          .get(idemKey) as Record<string, unknown> | undefined;
        if (alreadySent) {
          results.push(this.mapDelivery(alreadySent));
          continue;
        }
      }

      const deliveryId = `dlv_${crypto.randomBytes(6).toString("hex")}`;

      // Check mute threshold (skipped if manual push explicitly overrides guards)
      if (
        !options?.ignoreQuietAndThreshold &&
        (report.item_count < task.min_item_count ||
          report.top_score < task.min_score_threshold)
      ) {
        this.db
          .prepare(
            `INSERT INTO deliveries (
              id, report_id, channel_id, idempotency_key, attempt_count, status,
              error_message, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 0, 'skipped_threshold', ?, ?, ?)`
          )
          .run(
            deliveryId,
            report.id,
            channel.id,
            idemKey,
            `未达静音门槛（top_score=${report.top_score} < ${task.min_score_threshold} 或 item_count=${report.item_count} < ${task.min_item_count}）`,
            nowIso,
            nowIso
          );
        results.push(this.getDelivery(deliveryId)!);
        continue;
      }

      // Check quiet hours (unless high-score override or manual guard override triggers)
      const quietOverride =
        Boolean(options?.ignoreQuietAndThreshold) ||
        (task.allow_quiet_override_score !== null &&
          report.top_score >= task.allow_quiet_override_score);
      if (isInQuietHours(channel.quiet_hours, now) && !quietOverride) {
        this.db
          .prepare(
            `INSERT INTO deliveries (
              id, report_id, channel_id, idempotency_key, attempt_count, status,
              error_message, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 0, 'skipped_quiet', ?, ?, ?)`
          )
          .run(
            deliveryId,
            report.id,
            channel.id,
            idemKey,
            `处于静默时段 ${channel.quiet_hours?.start}-${channel.quiet_hours?.end}`,
            nowIso,
            nowIso
          );
        results.push(this.getDelivery(deliveryId)!);
        continue;
      }

      if (channel.channel_type === "local_markdown") {
        this.taskRuns.exportReportMarkdown(report.id);
        this.db
          .prepare(
            `INSERT INTO deliveries (
              id, report_id, channel_id, idempotency_key, attempt_count, status,
              http_status, remote_code, sent_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 1, 'sent', 200, '0', ?, ?, ?)`
          )
          .run(deliveryId, report.id, channel.id, idemKey, nowIso, nowIso, nowIso);
        results.push(this.getDelivery(deliveryId)!);
        continue;
      }

      const secret = channel.secret_ref ? this.secrets.get(channel.secret_ref) : null;
      if (!secret?.webhookUrl) {
        this.db
          .prepare(
            `INSERT INTO deliveries (
              id, report_id, channel_id, idempotency_key, attempt_count, status,
              error_message, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 0, 'failed', '密钥库缺失 Webhook URL', ?, ?)`
          )
          .run(deliveryId, report.id, channel.id, idemKey, nowIso, nowIso);
        results.push(this.getDelivery(deliveryId)!);
        continue;
      }

      const payload = this.buildPayloadForChannel(channel, report, subtitle);
      const sent = await this.postWithRetry({
        url: secret.webhookUrl,
        payload,
        fetchImpl: options?.fetchImpl,
        maxRetries: 2,
        retryDelayMs: options?.retryDelayMs ?? 100,
      });

      this.db
        .prepare(
          `INSERT INTO deliveries (
            id, report_id, channel_id, idempotency_key, attempt_count, status,
            http_status, remote_code, error_message, sent_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          deliveryId,
          report.id,
          channel.id,
          idemKey,
          sent.attempts,
          sent.ok ? "sent" : "failed",
          sent.httpStatus,
          sent.remoteCode,
          sent.errorMessage,
          sent.ok ? new Date().toISOString() : null,
          nowIso,
          new Date().toISOString()
        );
      results.push(this.getDelivery(deliveryId)!);
    }

    return { blocked_by_review: false, deliveries: results };
  }

  async batchDeliverReports(input: {
    reportIds: string[];
    channelIds: string[];
    approved?: boolean;
    forceResend?: boolean;
    ignoreQuietAndThreshold?: boolean;
    delayBetweenMs?: number;
    now?: Date;
    fetchImpl?: WebhookFetchLike;
    retryDelayMs?: number;
  }): Promise<{
    total_reports: number;
    sent_count: number;
    skipped_count: number;
    failed_count: number;
    results: Array<{
      report_id: string;
      blocked_by_review: boolean;
      deliveries: DeliveryRecord[];
      error?: string;
    }>;
  }> {
    const uniqueReportIds = Array.from(
      new Set((input.reportIds ?? []).map((id) => id.trim()).filter(Boolean))
    );
    const uniqueChannelIds = Array.from(
      new Set((input.channelIds ?? []).map((id) => id.trim()).filter(Boolean))
    );
    const delayMs = Math.max(0, input.delayBetweenMs ?? 120);

    let sentCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const results: Array<{
      report_id: string;
      blocked_by_review: boolean;
      deliveries: DeliveryRecord[];
      error?: string;
    }> = [];

    for (let i = 0; i < uniqueReportIds.length; i++) {
      const reportId = uniqueReportIds[i]!;
      try {
        const res = await this.deliverReport(reportId, {
          channelIds: uniqueChannelIds,
          approved: input.approved !== false,
          forceResend: Boolean(input.forceResend),
          ignoreQuietAndThreshold: Boolean(input.ignoreQuietAndThreshold),
          now: input.now,
          fetchImpl: input.fetchImpl,
          retryDelayMs: input.retryDelayMs,
        });
        for (const d of res.deliveries) {
          if (d.status === "sent") sentCount += 1;
          else if (d.status === "failed") failedCount += 1;
          else skippedCount += 1;
        }
        results.push({
          report_id: reportId,
          blocked_by_review: res.blocked_by_review,
          deliveries: res.deliveries,
        });
      } catch (err) {
        failedCount += 1;
        results.push({
          report_id: reportId,
          blocked_by_review: false,
          deliveries: [],
          error: err instanceof Error ? err.message : String(err),
        });
      }

      if (delayMs > 0 && i < uniqueReportIds.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    return {
      total_reports: uniqueReportIds.length,
      sent_count: sentCount,
      skipped_count: skippedCount,
      failed_count: failedCount,
      results,
    };
  }

  getDelivery(deliveryId: string): DeliveryRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM deliveries WHERE id = ?`)
      .get(deliveryId) as Record<string, unknown> | undefined;
    return row ? this.mapDelivery(row) : null;
  }

  async retryDelivery(
    deliveryId: string,
    options?: { fetchImpl?: WebhookFetchLike; retryDelayMs?: number }
  ): Promise<DeliveryRecord> {
    const prev = this.getDelivery(deliveryId);
    if (!prev) {
      throw new HotspotError({
        code: "DELIVERY_NOT_FOUND",
        message: `未找到推送记录: ${deliveryId}`,
        recovery: "agent",
        fix: "先查询推送审计流水获取有效 delivery_id。",
      });
    }
    if (prev.status === "sent") {
      return prev;
    }

    const res = await this.deliverReport(prev.report_id, {
      channelIds: [prev.channel_id],
      approved: true,
      fetchImpl: options?.fetchImpl,
      retryDelayMs: options?.retryDelayMs ?? 10,
    });

    const latest = res.deliveries[0];
    if (!latest) {
      throw new HotspotError({
        code: "DELIVERY_RETRY_FAILED",
        message: `通道 ${prev.channel_id} 已被禁用或不存在，无法补发。`,
        recovery: "user",
        fix: "检查通道是否启用后重试。",
      });
    }
    return latest;
  }
}
