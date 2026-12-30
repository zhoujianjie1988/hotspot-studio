import React, { useEffect, useMemo, useState } from "react";
import { rpc } from "./bridge";
import {
  formatChannelType,
  formatDeliveryStatus,
  getErrorMessage,
  isExternalChannel,
  type ChannelItem,
  type DeliveryItem,
  type ReportItem,
  type TaskItem,
} from "./types";

interface PushChannelModalProps {
  open: boolean;
  reports: ReportItem[];
  channels: ChannelItem[];
  tasks: TaskItem[];
  deliveries: DeliveryItem[];
  onClose: () => void;
  onSuccess: (summaryMessage: string) => Promise<void> | void;
  onNavigateToChannels?: () => void;
}

interface BatchDeliveryResult {
  total_reports: number;
  sent_count: number;
  skipped_count: number;
  failed_count: number;
  results: Array<{
    report_id: string;
    blocked_by_review: boolean;
    deliveries: DeliveryItem[];
    error?: string;
  }>;
}

export function PushChannelModal({
  open,
  reports,
  channels,
  tasks,
  deliveries,
  onClose,
  onSuccess,
  onNavigateToChannels,
}: PushChannelModalProps) {
  const isBatch = reports.length > 1;
  const singleReport = reports.length === 1 ? reports[0]! : null;

  const enabledChannels = useMemo(
    () => channels.filter((c) => c.enabled),
    [channels]
  );
  const externalEnabledChannels = useMemo(
    () => enabledChannels.filter(isExternalChannel),
    [enabledChannels]
  );
  const localEnabledChannels = useMemo(
    () => enabledChannels.filter((c) => !isExternalChannel(c)),
    [enabledChannels]
  );

  // Map latest delivery status per channel for single-report mode
  const singleHistoryByChannel = useMemo(() => {
    const map = new Map<string, DeliveryItem>();
    if (!singleReport) return map;
    for (const d of deliveries) {
      if (d.report_id !== singleReport.id) continue;
      if (!map.has(d.channel_id)) {
        map.set(d.channel_id, d);
      }
    }
    return map;
  }, [deliveries, singleReport]);

  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
  const [forceResend, setForceResend] = useState(false);
  const [ignoreGuards, setIgnoreGuards] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [resultRows, setResultRows] = useState<
    Array<{ label: string; tone: "ok" | "warn" | "err"; detail: string }>
  >([]);

  const reportIdsKey = reports.map((r) => r.id).join(",");

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    setResultRows([]);
    setIgnoreGuards(true);

    const enabledIds = new Set(enabledChannels.map((c) => c.id));
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const candidateIds = new Set<string>();

    // Prefer task-bound external channels first, then any enabled external channels, then task-bound local
    for (const r of reports) {
      const t = taskMap.get(r.task_id);
      for (const chId of t?.channel_ids ?? []) {
        if (enabledIds.has(chId)) candidateIds.add(chId);
      }
    }

    const externalSelected = Array.from(candidateIds).filter((id) => {
      const ch = enabledChannels.find((c) => c.id === id);
      return ch && isExternalChannel(ch);
    });

    let initialSelected: string[] = [];
    if (externalSelected.length > 0) {
      initialSelected = externalSelected;
    } else if (externalEnabledChannels.length > 0) {
      initialSelected = externalEnabledChannels.map((c) => c.id);
    } else if (candidateIds.size > 0) {
      initialSelected = Array.from(candidateIds);
    } else if (enabledChannels.length > 0) {
      initialSelected = [enabledChannels[0]!.id];
    }

    setSelectedChannelIds(initialSelected);

    // Auto-enable forceResend if any pre-selected channel already sent this single report
    const hasAlreadySent =
      singleReport !== null &&
      initialSelected.some((id) => singleHistoryByChannel.get(id)?.status === "sent");
    setForceResend(hasAlreadySent);
  }, [open, reportIdsKey, enabledChannels, externalEnabledChannels, tasks, singleReport, singleHistoryByChannel, reports]);

  if (!open || reports.length === 0) return null;

  const toggleChannel = (chId: string) => {
    setSelectedChannelIds((prev) => {
      const next = prev.includes(chId)
        ? prev.filter((id) => id !== chId)
        : [...prev, chId];
      if (singleReport && !prev.includes(chId) && singleHistoryByChannel.get(chId)?.status === "sent") {
        setForceResend(true);
      }
      return next;
    });
  };

  const totalDispatchCount = reports.length * selectedChannelIds.length;
  const channelNameById = new Map(channels.map((c) => [c.id, c]));

  const handleConfirmPush = async () => {
    if (selectedChannelIds.length === 0) {
      setErrorMsg("请至少勾选 1 个目标推送渠道。");
      return;
    }
    setSubmitting(true);
    setErrorMsg("");
    setResultRows([]);
    try {
      if (singleReport) {
        const res = await rpc<{
          blocked_by_review: boolean;
          deliveries: DeliveryItem[];
        }>("delivery_approve_and_send", {
          report_id: singleReport.id,
          channel_ids: selectedChannelIds,
          approve: true,
          force_resend: forceResend,
          ignore_quiet_and_threshold: ignoreGuards,
        });

        const rows = res.deliveries.map((d) => {
          const ch = channelNameById.get(d.channel_id);
          const st = formatDeliveryStatus(d.status, ch?.channel_type);
          return {
            label: `${ch?.name ?? d.channel_id} · ${st.label}`,
            tone: st.tone,
            detail: d.error_message || (d.http_status ? `HTTP ${d.http_status}` : "完成"),
          };
        });
        setResultRows(rows);

        const okCount = res.deliveries.filter((d) => d.status === "sent").length;
        const failCount = res.deliveries.filter((d) => d.status === "failed").length;
        const skipCount = res.deliveries.length - okCount - failCount;
        const summary = `推送完成：成功 ${okCount}，跳过 ${skipCount}，失败 ${failCount}`;
        await onSuccess(summary);
        if (failCount === 0 && skipCount === 0) {
          onClose();
        }
      } else {
        const res = await rpc<BatchDeliveryResult>("delivery_batch_send", {
          report_ids: reports.map((r) => r.id),
          channel_ids: selectedChannelIds,
          approve: true,
          force_resend: forceResend,
          ignore_quiet_and_threshold: ignoreGuards,
        });

        const rows: Array<{ label: string; tone: "ok" | "warn" | "err"; detail: string }> = [];
        for (const item of res.results) {
          const rptTitle =
            reports.find((r) => r.id === item.report_id)?.title ?? item.report_id;
          if (item.error) {
            rows.push({ label: rptTitle, tone: "err", detail: item.error });
            continue;
          }
          for (const d of item.deliveries) {
            const ch = channelNameById.get(d.channel_id);
            const st = formatDeliveryStatus(d.status, ch?.channel_type);
            rows.push({
              label: `${rptTitle.slice(0, 22)} → ${ch?.name ?? d.channel_id}`,
              tone: st.tone,
              detail: d.error_message || st.label,
            });
          }
        }
        setResultRows(rows);
        const summary = `批量推送完成（${res.total_reports} 篇）：成功 ${res.sent_count}，跳过 ${res.skipped_count}，失败 ${res.failed_count}`;
        await onSuccess(summary);
        if (res.failed_count === 0 && res.skipped_count === 0) {
          onClose();
        }
      }
    } catch (err) {
      setErrorMsg(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const renderChannelRow = (ch: ChannelItem) => {
    const checked = selectedChannelIds.includes(ch.id);
    const hist = singleHistoryByChannel.get(ch.id);
    const histStatus = hist ? formatDeliveryStatus(hist.status, ch.channel_type) : null;
    return (
      <label
        key={ch.id}
        className={`channel-pick-item ${checked ? "checked" : ""}`}
      >
        <input
          type="checkbox"
          checked={checked}
          onChange={() => toggleChannel(ch.id)}
          disabled={submitting}
        />
        <div className="channel-pick-body">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <strong>{ch.name}</strong>
            <div className="row">
              <span className="badge">{formatChannelType(ch.channel_type)}</span>
              {histStatus && (
                <span className={`badge ${histStatus.tone}`}>
                  {hist?.status === "sent"
                    ? `${histStatus.label}（勾选即重发）`
                    : histStatus.label}
                </span>
              )}
            </div>
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            {ch.masked_endpoint}
            {ch.quiet_hours ? ` · 静默 ${ch.quiet_hours.start}-${ch.quiet_hours.end}` : ""}
            {ch.required_keyword ? ` · 必含词「${ch.required_keyword}」` : ""}
          </div>
        </div>
      </label>
    );
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={isBatch ? "批量选择渠道推送" : "选择推送渠道"}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="modal-card">
        <div className="card-title">
          <span>
            {isBatch
              ? `批量推送（已选 ${reports.length} 篇报告）`
              : singleReport?.review_status === "pending_review"
                ? "审核放行并选择推送渠道"
                : "选择推送渠道"}
          </span>
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={submitting}
          >
            关闭
          </button>
        </div>

        {singleReport ? (
          <div className="summary-box" style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 700 }}>{singleReport.title}</div>
            <div className="muted" style={{ marginTop: 2 }}>
              {singleReport.item_count} 条热点 · 最高 {singleReport.top_score} 分
            </div>
          </div>
        ) : (
          <div className="summary-box" style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              将按序推送以下 {reports.length} 篇报告：
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
              {reports.slice(0, 6).map((r) => (
                <li key={r.id}>{r.title}</li>
              ))}
              {reports.length > 6 && (
                <li className="muted">... 另有 {reports.length - 6} 篇</li>
              )}
            </ul>
          </div>
        )}

        {externalEnabledChannels.length === 0 && (
          <div className="card warning-banner" style={{ marginBottom: 12, padding: "10px 12px" }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span style={{ fontSize: 12 }}>
                尚未配置外部消息推送渠道（如飞书 Webhook），当前仅有本地归档通道。
              </span>
              {onNavigateToChannels && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    onClose();
                    onNavigateToChannels();
                  }}
                >
                  去配置推送渠道
                </button>
              )}
            </div>
          </div>
        )}

        {enabledChannels.length === 0 ? (
          <div className="muted" style={{ marginBottom: 12 }}>
            当前没有任何已启用的推送渠道，请先在「进出口与运维 → 输出端」新增或启用渠道。
          </div>
        ) : (
          <div className="channel-pick-list">
            {externalEnabledChannels.length > 0 && (
              <>
                <div className="channel-group-label">外部消息推送渠道（来自渠道运维）</div>
                {externalEnabledChannels.map(renderChannelRow)}
              </>
            )}
            {localEnabledChannels.length > 0 && (
              <>
                <div className="channel-group-label">本地文件归档</div>
                {localEnabledChannels.map(renderChannelRow)}
              </>
            )}
          </div>
        )}

        <div className="modal-options">
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={forceResend}
              onChange={(e) => setForceResend(e.target.checked)}
              disabled={submitting}
            />
            <span>允许对已推送过的渠道强制重发（覆盖幂等锁）</span>
          </label>
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={ignoreGuards}
              onChange={(e) => setIgnoreGuards(e.target.checked)}
              disabled={submitting}
            />
            <span>手动推送忽略静默时段与静音分数门槛</span>
          </label>
        </div>

        {errorMsg && (
          <div className="card error-boundary-card" style={{ padding: "8px 12px", marginTop: 10 }}>
            {errorMsg}
          </div>
        )}

        {resultRows.length > 0 && (
          <div className="push-result-list">
            {resultRows.map((r, idx) => (
              <div key={idx} className="row" style={{ justifyContent: "space-between", fontSize: 12 }}>
                <span className={`badge ${r.tone}`}>{r.label}</span>
                <span className="muted">{r.detail}</span>
              </div>
            ))}
          </div>
        )}

        <div className="modal-footer">
          <span className="muted" style={{ fontSize: 12 }}>
            预计执行：{reports.length} 篇 × {selectedChannelIds.length} 渠道 = {totalDispatchCount} 次推送
          </span>
          <div className="row">
            {onNavigateToChannels && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onClose();
                  onNavigateToChannels();
                }}
                disabled={submitting}
              >
                管理渠道
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={onClose}
              disabled={submitting}
            >
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={submitting || selectedChannelIds.length === 0}
              onClick={() => void handleConfirmPush()}
            >
              {submitting
                ? "推送中..."
                : isBatch
                  ? `确认批量推送（${totalDispatchCount}）`
                  : "确认推送"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
