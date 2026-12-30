import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  dispatchBot,
  hasLiveBackend,
  openExternalUrl,
  rpc,
  subscribeEditorDocument,
  subscribeUpdates,
} from "./bridge";
import { MarkdownView } from "./MarkdownView";
import { PushChannelModal } from "./PushChannelModal";
import {
  formatCreatedAt,
  formatDeliveryStatus,
  formatDeltaTag,
  formatReviewStatus,
  formatSkillRunStatus,
  getErrorMessage,
  parseHsReportFrontmatter,
  splitSummaryLead,
  type ChannelItem,
  type DeliveryItem,
  type ReportItem,
  type RunDetailItem,
  type SignalItem,
  type TaskItem,
} from "./types";

export function ReportEditorApp() {
  const [docRaw, setDocRaw] = useState<string>("");
  const [viewMode, setViewMode] = useState<"read" | "source">("read");
  const [report, setReport] = useState<ReportItem | null>(null);
  const [runDetail, setRunDetail] = useState<RunDetailItem | null>(null);
  const [signals, setSignals] = useState<SignalItem[]>([]);
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [notesDraft, setNotesDraft] = useState<string>("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [pushModalOpen, setPushModalOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string>("");
  const [toast, setToast] = useState<string>("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notesDirtyRef = useRef(false);
  notesDirtyRef.current = notesDirty;

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast((cur) => (cur === msg ? "" : cur));
    }, 4200);
  }, []);

  // Subscribe to Orca custom editor document stream
  useEffect(() => {
    const unsub = subscribeEditorDocument((text) => {
      setDocRaw(text);
    });
    return () => {
      unsub();
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const parsedDoc = useMemo(() => parseHsReportFrontmatter(docRaw), [docRaw]);

  const queryReportId = useMemo(() => {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams(window.location.search);
    return params.get("report_id")?.trim() ?? "";
  }, []);

  const activeReportId = parsedDoc.reportId || queryReportId;

  const loadLiveReportData = useCallback(async () => {
    if (!activeReportId || !hasLiveBackend()) return;
    try {
      const [rpt, chs, tsks, dlvs] = await Promise.all([
        rpc<ReportItem | null>("report_get", { report_id: activeReportId }),
        rpc<ChannelItem[]>("app_channel_list"),
        rpc<TaskItem[]>("task_list"),
        rpc<DeliveryItem[]>("app_delivery_logs", { report_id: activeReportId, limit: 30 }),
      ]);
      if (rpt) {
        setReport(rpt);
        if (!notesDirtyRef.current) {
          setNotesDraft(rpt.user_notes ?? "");
        }
        try {
          const [sigs, runInfo] = await Promise.all([
            rpc<SignalItem[]>("app_run_signals", { run_id: rpt.run_id }),
            rpc<RunDetailItem | null>("app_run_get", { run_id: rpt.run_id }),
          ]);
          setSignals(Array.isArray(sigs) ? sigs : []);
          setRunDetail(runInfo ?? null);
        } catch {
          setSignals([]);
          setRunDetail(null);
        }
      }
      if (Array.isArray(chs)) setChannels(chs);
      if (Array.isArray(tsks)) setTasks(tsks);
      if (Array.isArray(dlvs)) setDeliveries(dlvs);
    } catch (err) {
      notify(`加载实时报告状态失败：${getErrorMessage(err)}`);
    }
  }, [activeReportId, notify]);

  useEffect(() => {
    void loadLiveReportData();
  }, [loadLiveReportData]);

  useEffect(() => {
    const unsub = subscribeUpdates(() => {
      void loadLiveReportData();
    });
    return unsub;
  }, [loadLiveReportData]);

  const channelById = useMemo(
    () => new Map(channels.map((c) => [c.id, c])),
    [channels]
  );

  const taskObj = useMemo(
    () => (report ? tasks.find((t) => t.id === report.task_id) ?? null : null),
    [tasks, report]
  );

  const displayTitle = report?.title || parsedDoc.title || "热点分析报告";
  const displayMd = report?.content_md || parsedDoc.bodyMd || "";
  const reviewInfo = formatReviewStatus(report?.review_status || parsedDoc.reviewStatus || "not_required");

  const skillResults = runDetail?.skill_results ?? [];
  const okSkillCount = skillResults.filter((r) => r.status === "ok").length;
  const failedSkills = skillResults.filter((r) => r.status !== "ok" && r.status !== "skipped");
  const directionLabel = useMemo(() => {
    if (runDetail?.resolved_directions?.length) {
      return runDetail.resolved_directions.map((d) => `${d.name} v${d.version}`).join(" · ");
    }
    return parsedDoc.directions;
  }, [runDetail, parsedDoc.directions]);

  const handleSaveNotes = async () => {
    if (!report) return;
    setSavingNotes(true);
    try {
      const updated = await rpc<ReportItem>("report_update_notes", {
        report_id: report.id,
        notes: notesDraft,
      });
      setReport(updated);
      setNotesDraft(updated.user_notes ?? "");
      setNotesDirty(false);
      notify("人工批注已保存至 SQLite（受只读保护不被 AI 覆盖）");
    } catch (err) {
      notify(`保存批注失败：${getErrorMessage(err)}`);
    } finally {
      setSavingNotes(false);
    }
  };

  const handleExportMd = async () => {
    if (!report) return;
    setBusyAction("export");
    try {
      const res = await rpc<{ filePath: string }>("app_report_export", {
        report_id: report.id,
      });
      notify(`已导出 Markdown: ${res.filePath}`);
    } catch (err) {
      notify(getErrorMessage(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleAskBot = async () => {
    if (!report) return;
    setBusyAction("bot");
    try {
      const res = await dispatchBot({
        action: "custom",
        prompt: `请基于 Hotspot Studio 报告《${report.title}》（report_id=${report.id}）帮我进一步解读核心要点，并等我追问具体热点。先调用 report_get("${report.id}") 读取原文，不要改动报告内容。`,
      });
      notify(res.message);
    } catch (err) {
      notify(getErrorMessage(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleRetryDelivery = async (deliveryId: string) => {
    setBusyAction(`retry-${deliveryId}`);
    try {
      await rpc("delivery_retry", { delivery_id: deliveryId });
      notify("已触发单条补发");
      await loadLiveReportData();
    } catch (err) {
      notify(getErrorMessage(err));
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="editor-shell">
      <header className="editor-topbar">
        <div className="editor-title-block">
          <div className="editor-title">{displayTitle}</div>
          <div className="row" style={{ marginTop: 4 }}>
            <span className={`badge ${reviewInfo.tone}`}>{reviewInfo.label}</span>
            {taskObj && <span className="badge">{taskObj.name}</span>}
            {directionLabel && <span className="badge">{directionLabel}</span>}
            {report && (
              <span className="badge">
                {report.item_count} 条热点 · 最高 {report.top_score} 分
              </span>
            )}
            <span className="muted">
              {formatCreatedAt(report?.created_at || parsedDoc.createdAt)}
            </span>
          </div>
        </div>
        <div className="row editor-actions">
          <div className="segmented">
            <button
              type="button"
              className={`seg-btn ${viewMode === "read" ? "active" : ""}`}
              onClick={() => setViewMode("read")}
            >
              纯净阅读
            </button>
            <button
              type="button"
              className={`seg-btn ${viewMode === "source" ? "active" : ""}`}
              onClick={() => setViewMode("source")}
            >
              源码
            </button>
          </div>
          {report && (
            <>
              <button
                type="button"
                className="btn primary"
                onClick={() => setPushModalOpen(true)}
              >
                {report.review_status === "pending_review"
                  ? "审核放行并推送"
                  : "选择渠道推送"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busyAction === "bot"}
                onClick={() => void handleAskBot()}
              >
                {busyAction === "bot" ? "派发中..." : "发给 Bot 追问"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busyAction === "export"}
                onClick={() => void handleExportMd()}
              >
                导出 MD
              </button>
            </>
          )}
        </div>
      </header>

      <main className="editor-scroll">
        <article className="editor-prose-container">
          {deliveries.length > 0 && (
            <div className="row" style={{ marginBottom: 12 }}>
              <span className="muted" style={{ fontSize: 12 }}>推送记录：</span>
              {deliveries.map((d) => {
                const ch = channelById.get(d.channel_id);
                const st = formatDeliveryStatus(d.status, ch?.channel_type);
                return (
                  <span
                    key={d.id}
                    className={`badge ${st.tone}`}
                    title={d.error_message || undefined}
                  >
                    {ch?.name ?? d.channel_id}：{st.label}
                    {d.status === "failed" && (
                      <button
                        type="button"
                        className="btn"
                        style={{ marginLeft: 6, padding: "1px 6px", fontSize: 11 }}
                        disabled={busyAction === `retry-${d.id}`}
                        onClick={() => void handleRetryDelivery(d.id)}
                      >
                        补发
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}

          {skillResults.length > 0 && (
            <details className={`source-health-bar ${failedSkills.length > 0 ? "warn" : ""}`}>
              <summary className="source-health-summary">
                <span>
                  信源覆盖：{okSkillCount}/{skillResults.length} 个信源正常
                  {failedSkills.length > 0
                    ? ` · ${failedSkills.length} 个信源本次未纳入`
                    : " · 全部正常"}
                </span>
                <span style={{ color: "var(--link)" }}>查看采集详情 ▾</span>
              </summary>
              <div className="source-health-list">
                {skillResults.map((sr, idx) => {
                  const st = formatSkillRunStatus(sr.status);
                  return (
                    <div key={`${sr.skill_slug}-${idx}`} className="source-health-row">
                      <span>
                        <strong>{sr.skill_slug}</strong>
                        {sr.error && (
                          <span className="muted" style={{ marginLeft: 8 }}>
                            {sr.error}
                          </span>
                        )}
                      </span>
                      <span className="row">
                        <span className="muted">{sr.item_count} 条</span>
                        <span className={`badge ${st.tone}`}>{st.label}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </details>
          )}

          {report && (report.summary_3lines ?? []).length > 0 && (
            <section className="editor-summary">
              <div className="editor-summary-title">今日核心速览</div>
              <ol className="editor-summary-list">
                {report.summary_3lines.map((line, i) => {
                  const { lead, rest } = splitSummaryLead(line);
                  return (
                    <li key={i} className="editor-summary-item">
                      <span className="editor-summary-num">0{i + 1}</span>
                      <span className="editor-summary-text">
                        {lead ? (
                          <>
                            <strong>{lead}：</strong>
                            {rest}
                          </>
                        ) : (
                          rest
                        )}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          {viewMode === "read" ? (
            <section className="card editor-body-card">
              {displayMd ? (
                <MarkdownView markdown={displayMd} />
              ) : (
                <div className="muted">正在加载报告内容...</div>
              )}
            </section>
          ) : (
            <pre className="md-view">{displayMd || docRaw}</pre>
          )}

          {signals.length > 0 && (
            <details className="card editor-details" style={{ marginTop: 14 }}>
              <summary className="editor-details-summary">
                核验信号证据（共 {signals.length} 条）
              </summary>
              <div style={{ marginTop: 10 }}>
                {signals.slice(0, 30).map((s) => (
                  <div key={s.id} className="list-item" style={{ cursor: "default" }}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <strong>{s.title}</strong>
                      <div className="row">
                        <span className="badge accent">{formatDeltaTag(s.delta_tag)}</span>
                        <span className="badge">
                          同频 {s.resonance_count} · {s.score} 分
                        </span>
                      </div>
                    </div>
                    <div className="muted" style={{ marginTop: 4, wordBreak: "break-all" }}>
                      {s.id} · {s.source_ref}
                      {s.url && (
                        <>
                          {" · "}
                          <a
                            href={s.url}
                            onClick={(e) => {
                              e.preventDefault();
                              void openExternalUrl(s.url);
                            }}
                          >
                            原文链接
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}

          {report && (
            <section className="card" style={{ marginTop: 14 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>
                  人工批注区（USER_NOTES · 受只读保护不被 AI 覆盖）
                  {notesDirty && <span className="dirty-tag">未保存草稿</span>}
                </label>
                <textarea
                  className="textarea"
                  value={notesDraft}
                  onChange={(e) => {
                    setNotesDraft(e.target.value);
                    setNotesDirty(e.target.value !== (report.user_notes ?? ""));
                  }}
                  placeholder="记录你的研判、跟进事项或复盘笔记..."
                />
                <div className="row" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={savingNotes || !notesDirty}
                    onClick={() => void handleSaveNotes()}
                  >
                    {savingNotes ? "保存中..." : "保存人工批注"}
                  </button>
                </div>
              </div>
            </section>
          )}
        </article>
      </main>

      {report && (
        <PushChannelModal
          open={pushModalOpen}
          reports={[report]}
          channels={channels}
          tasks={tasks}
          deliveries={deliveries}
          onClose={() => setPushModalOpen(false)}
          onSuccess={async (msg) => {
            notify(msg);
            await loadLiveReportData();
          }}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
