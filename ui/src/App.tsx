import React, { useEffect, useState, useCallback } from "react";
import {
  dispatchBot,
  getBotStatus,
  isOrcaHost,
  rpc,
  subscribeUpdates,
  syncTaskAutomation,
} from "./bridge";

type TabId = "reports" | "directions" | "tasks" | "integrations";

interface OverviewData {
  data_home: string;
  counts: {
    directions: number;
    skills_total: number;
    skills_enabled: number;
    channels_total: number;
    tasks_total: number;
    reports_recent: number;
    pending_reviews: number;
    failed_deliveries: number;
  };
  templates: Array<{ id: string; name: string; description: string }>;
}

interface DirectionItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  current_version: number;
  config: {
    domain: string;
    keywords: string[];
    exclude_keywords: string[];
    skill_slugs: string[];
    max_items_per_topic: number;
    default_template: string;
    rss_feeds: Array<{ name: string; url: string }>;
  };
}

interface DirectionVersion {
  version: number;
  change_note: string;
  sha256: string;
  created_at: string;
}

interface SkillItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  adapter_type: string;
  domains: string[];
  auth_mode: string;
  timeout_sec: number;
  enabled: boolean;
  health_status: string;
  last_error: string | null;
}

interface ChannelItem {
  id: string;
  name: string;
  channel_type: string;
  masked_endpoint: string;
  has_signing_secret: boolean;
  required_keyword: string;
  quiet_hours: { start: string; end: string } | null;
  enabled: boolean;
}

interface TaskItem {
  id: string;
  name: string;
  direction_bindings: Array<{
    direction_id: string;
    version_mode: "latest" | "pinned";
    pinned_version?: number;
  }>;
  schedule_type: "cron" | "manual";
  cron_expr: string;
  template_id: string;
  channel_ids: string[];
  push_mode: "auto" | "review_required";
  min_score_threshold: number;
  min_item_count: number;
  enabled: boolean;
  orca_automation_id: string | null;
}

interface ReportItem {
  id: string;
  run_id: string;
  task_id: string;
  template_id: string;
  title: string;
  summary_3lines: string[];
  content_md: string;
  cited_signal_ids: string[];
  top_score: number;
  item_count: number;
  user_notes: string;
  review_status: string;
  created_at: string;
}

interface DeliveryItem {
  id: string;
  report_id: string;
  channel_id: string;
  status: string;
  attempt_count: number;
  http_status: number | null;
  remote_code: string | null;
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
}

interface SignalItem {
  id: string;
  skill_id: string;
  title: string;
  url: string;
  source_ref: string;
  score: number;
  resonance_count: number;
  delta_tag: string;
}

export function App() {
  const [tab, setTab] = useState<TabId>("reports");
  const [toast, setToast] = useState<string>("");
  const [loading, setLoading] = useState(false);

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [botStatus, setBotStatus] = useState<{ ready: boolean; botName: string } | null>(null);
  const [directions, setDirections] = useState<DirectionItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);

  // Report tab state
  const [selectedReportId, setSelectedReportId] = useState<string>("");
  const [reportSignals, setReportSignals] = useState<SignalItem[]>([]);
  const [notesDraft, setNotesDraft] = useState<string>("");

  // Direction tab state
  const [editDirId, setEditDirId] = useState<string>("");
  const [dirName, setDirName] = useState("");
  const [dirSlug, setDirSlug] = useState("");
  const [dirDomain, setDirDomain] = useState("ai-tech");
  const [dirKeywords, setDirKeywords] = useState("");
  const [dirExcludes, setDirExcludes] = useState("");
  const [dirSkills, setDirSkills] = useState<string[]>(["builtin-rss-hotlist"]);
  const [dirRssText, setDirRssText] = useState("");
  const [dirNote, setDirNote] = useState("");
  const [dirVersions, setDirVersions] = useState<DirectionVersion[]>([]);
  const [diffText, setDiffText] = useState<string>("");

  // Task tab state
  const [taskName, setTaskName] = useState("");
  const [taskDirId, setTaskDirId] = useState("");
  const [taskVerMode, setTaskVerMode] = useState<"latest" | "pinned">("latest");
  const [taskPinnedVer, setTaskPinnedVer] = useState("1");
  const [taskSchedule, setTaskSchedule] = useState<"manual" | "cron">("cron");
  const [taskCron, setTaskCron] = useState("30 8 * * *");
  const [taskTemplate, setTaskTemplate] = useState("brief_3min");
  const [taskPushMode, setTaskPushMode] = useState<"review_required" | "auto">("review_required");
  const [taskChannels, setTaskChannels] = useState<string[]>([]);
  const [taskMinScore, setTaskMinScore] = useState("0");
  const [lastTriggeredRun, setLastTriggeredRun] = useState<{ runId: string; taskName: string } | null>(null);

  // Skill form state
  const [newSkillSlug, setNewSkillSlug] = useState("");
  const [newSkillName, setNewSkillName] = useState("");
  const [newSkillAdapter, setNewSkillAdapter] = useState("cli");
  const [newSkillBinary, setNewSkillBinary] = useState("");
  const [newSkillDomains, setNewSkillDomains] = useState("ai-tech");

  // Channel form state
  const [newChName, setNewChName] = useState("");
  const [newChType, setNewChType] = useState("feishu_webhook");
  const [newChUrl, setNewChUrl] = useState("");
  const [newChSecret, setNewChSecret] = useState("");
  const [newChKeyword, setNewChKeyword] = useState("热点");
  const [newChQuietStart, setNewChQuietStart] = useState("22:30");
  const [newChQuietEnd, setNewChQuietEnd] = useState("07:30");

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 4200);
  };

  const refreshAll = useCallback(async () => {
    if (!isOrcaHost()) return;
    setLoading(true);
    try {
      const [ov, dirs, skls, chs, tsks, rpts, dlvs, bot] = await Promise.all([
        rpc<OverviewData>("studio_get_overview"),
        rpc<DirectionItem[]>("direction_list"),
        rpc<SkillItem[]>("skill_list"),
        rpc<ChannelItem[]>("app_channel_list"),
        rpc<TaskItem[]>("task_list"),
        rpc<ReportItem[]>("report_get"),
        rpc<DeliveryItem[]>("app_delivery_logs", { limit: 40 }),
        getBotStatus(),
      ]);
      setOverview(ov);
      setDirections(dirs);
      setSkills(skls);
      setChannels(chs);
      setTasks(tsks);
      setReports(Array.isArray(rpts) ? rpts : []);
      setDeliveries(dlvs);
      setBotStatus(bot);
      if (dirs.length > 0 && !taskDirId) setTaskDirId(dirs[0]!.id);
      if (Array.isArray(rpts) && rpts.length > 0 && !selectedReportId) {
        setSelectedReportId(rpts[0]!.id);
        setNotesDraft(rpts[0]!.user_notes);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [selectedReportId, taskDirId]);

  useEffect(() => {
    void refreshAll();
    subscribeUpdates(() => void refreshAll());
  }, [refreshAll]);

  const selectedReport = reports.find((r) => r.id === selectedReportId) ?? null;

  useEffect(() => {
    if (!selectedReport || !isOrcaHost()) {
      setReportSignals([]);
      return;
    }
    setNotesDraft(selectedReport.user_notes);
    void rpc<SignalItem[]>("app_run_signals", { run_id: selectedReport.run_id })
      .then(setReportSignals)
      .catch(() => setReportSignals([]));
  }, [selectedReport]);

  const selectDirection = async (d: DirectionItem) => {
    setEditDirId(d.id);
    setDirName(d.name);
    setDirSlug(d.slug);
    setDirDomain(d.config.domain);
    setDirKeywords(d.config.keywords.join(", "));
    setDirExcludes(d.config.exclude_keywords.join(", "));
    setDirSkills(d.config.skill_slugs);
    setDirRssText(d.config.rss_feeds.map((f) => `${f.name}|${f.url}`).join("\n"));
    setDirNote("");
    setDiffText("");
    try {
      const vers = await rpc<DirectionVersion[]>("app_direction_versions", { direction_id: d.id });
      setDirVersions(vers);
    } catch {
      setDirVersions([]);
    }
  };

  const resetDirectionForm = () => {
    setEditDirId("");
    setDirName("");
    setDirSlug("");
    setDirDomain("ai-tech");
    setDirKeywords("");
    setDirExcludes("");
    setDirSkills(["builtin-rss-hotlist"]);
    setDirRssText("");
    setDirNote("");
    setDirVersions([]);
    setDiffText("");
  };

  const handleSaveDirection = async () => {
    if (!dirName.trim()) return notify("请填写分析方向名称");
    const rss_feeds = dirRssText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [n, u] = line.split("|").map((s) => s.trim());
        return u ? { name: n || "RSS", url: u } : null;
      })
      .filter((x): x is { name: string; url: string } => x !== null);
    try {
      const res = await rpc<{ direction: DirectionItem }>("direction_save", {
        ...(editDirId ? { id: editDirId } : {}),
        ...(dirSlug.trim() ? { slug: dirSlug.trim() } : {}),
        name: dirName.trim(),
        change_note: dirNote.trim() || undefined,
        config: {
          domain: dirDomain.trim() || "general",
          keywords: dirKeywords.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          exclude_keywords: dirExcludes.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          skill_slugs: dirSkills.length > 0 ? dirSkills : ["builtin-rss-hotlist"],
          rss_feeds,
        },
      });
      notify(`已保存方向「${res.direction.name}」至 v${res.direction.current_version}`);
      await refreshAll();
      await selectDirection(res.direction);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveTask = async () => {
    if (!taskName.trim() || !taskDirId) return notify("请填写任务名称并选择分析方向");
    try {
      await rpc("app_task_save", {
        name: taskName.trim(),
        direction_bindings: [
          {
            direction_id: taskDirId,
            version_mode: taskVerMode,
            ...(taskVerMode === "pinned" ? { pinned_version: Number(taskPinnedVer) || 1 } : {}),
          },
        ],
        schedule_type: taskSchedule,
        cron_expr: taskSchedule === "cron" ? taskCron.trim() : "",
        template_id: taskTemplate,
        channel_ids: taskChannels,
        push_mode: taskPushMode,
        min_score_threshold: Number(taskMinScore) || 0,
      });
      notify(`已保存汇报任务「${taskName.trim()}」`);
      setTaskName("");
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRegisterSkill = async () => {
    if (!newSkillSlug.trim() || !newSkillName.trim()) return notify("请填写 Skill slug 与名称");
    try {
      await rpc("skill_register", {
        slug: newSkillSlug.trim(),
        name: newSkillName.trim(),
        adapter_type: newSkillAdapter,
        domains: newSkillDomains.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        command_spec: newSkillBinary.trim() ? { binary: newSkillBinary.trim() } : {},
      });
      notify(`已登记上游 Skill「${newSkillName.trim()}」`);
      setNewSkillSlug("");
      setNewSkillName("");
      setNewSkillBinary("");
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveChannel = async () => {
    if (!newChName.trim()) return notify("请填写推送通道名称");
    try {
      await rpc("app_channel_save", {
        name: newChName.trim(),
        channel_type: newChType,
        ...(newChType !== "local_markdown" ? { webhook_url: newChUrl.trim() } : {}),
        ...(newChSecret.trim() ? { signing_secret: newChSecret.trim() } : {}),
        required_keyword: newChKeyword.trim(),
        quiet_hours:
          newChQuietStart && newChQuietEnd
            ? { start: newChQuietStart, end: newChQuietEnd }
            : null,
      });
      notify(`已保存通道「${newChName.trim()}」（凭据已 0600 隔离存储）`);
      setNewChName("");
      setNewChUrl("");
      setNewChSecret("");
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>🔥 Hotspot Studio</span>
          <span className={`badge ${botStatus?.ready ? "ok" : "warn"}`}>
            {botStatus?.ready ? `Bot「${botStatus.botName}」在线` : "独立工作台"}
          </span>
        </div>
        <nav className="tabs">
          {([
            ["reports", "汇报中心"],
            ["directions", "方向与版本"],
            ["tasks", "汇报任务"],
            ["integrations", "进出口与运维"],
          ] as Array<[TabId, string]>).map(([id, label]) => (
            <button
              key={id}
              className={`tab-btn ${tab === id ? "active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <button className="btn" onClick={() => void refreshAll()} disabled={loading}>
          {loading ? "刷新中..." : "刷新"}
        </button>
      </header>

      <main className="main-area">
        {!isOrcaHost() && (
          <div className="card">
            <div className="card-title">离线静态预览模式</div>
            <div className="muted">
              当前未挂载 Orca 桌面 Worker 桥接；在 Orca 中打开「热点工作台」面板即可连接本地 SQLite WAL 数据盘与「热点分析」Bot。
            </div>
          </div>
        )}

        {overview && (
          <div className="kpi-bar">
            <div className="kpi"><div className="kpi-val">{overview.counts.directions}</div><div className="kpi-lbl">分析方向</div></div>
            <div className="kpi"><div className="kpi-val">{overview.counts.skills_enabled}/{overview.counts.skills_total}</div><div className="kpi-lbl">启用上游 Skill</div></div>
            <div className="kpi"><div className="kpi-val">{overview.counts.tasks_total}</div><div className="kpi-lbl">汇报任务</div></div>
            <div className="kpi"><div className="kpi-val">{overview.counts.channels_total}</div><div className="kpi-lbl">推送通道</div></div>
            <div className="kpi"><div className="kpi-val" style={{ color: overview.counts.pending_reviews > 0 ? "var(--warn)" : undefined }}>{overview.counts.pending_reviews}</div><div className="kpi-lbl">待审核推送</div></div>
            <div className="kpi"><div className="kpi-val" style={{ color: overview.counts.failed_deliveries > 0 ? "var(--err)" : undefined }}>{overview.counts.failed_deliveries}</div><div className="kpi-lbl">推送失败待补发</div></div>
          </div>
        )}

        {/* TAB 1: REPORTS */}
        {tab === "reports" && (
          <div className="grid-2">
            <div className="card">
              <div className="card-title">历史热点报告（{reports.length}）</div>
              {reports.length === 0 && <div className="muted">暂无报告。请先到「方向与版本」建方向，再在「汇报任务」触发运行。</div>}
              {reports.map((r) => (
                <div
                  key={r.id}
                  className={`list-item ${r.id === selectedReportId ? "selected" : ""}`}
                  onClick={() => setSelectedReportId(r.id)}
                >
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>{r.title}</div>
                  <div className="row">
                    <span className={`badge ${r.review_status === "pending_review" ? "warn" : "ok"}`}>
                      {r.review_status === "pending_review" ? "⏸ 待审核推送" : r.review_status}
                    </span>
                    <span className="badge">{r.item_count} 条热点 · 最高 {r.top_score}</span>
                  </div>
                  <div className="muted" style={{ marginTop: 4 }}>{r.created_at.slice(0, 16).replace("T", " ")}</div>
                </div>
              ))}
            </div>

            <div className="card">
              {!selectedReport ? (
                <div className="muted">选择左侧任意一期报告查看详情、证据溯源与推送状态。</div>
              ) : (
                <>
                  <div className="card-title">
                    <span>{selectedReport.title}</span>
                    <div className="row">
                      <button
                        className="btn primary"
                        onClick={async () => {
                          try {
                            const res = await rpc<{ deliveries: DeliveryItem[] }>("delivery_approve_and_send", {
                              report_id: selectedReport.id,
                              approve: true,
                            });
                            notify(`推送完成：${res.deliveries.length} 条记录`);
                            await refreshAll();
                          } catch (e) {
                            notify(e instanceof Error ? e.message : String(e));
                          }
                        }}
                      >
                        {selectedReport.review_status === "pending_review" ? "审核放行并推送" : "立即推送"}
                      </button>
                      <button
                        className="btn"
                        onClick={async () => {
                          try {
                            const res = await rpc<{ filePath: string }>("app_report_export", { report_id: selectedReport.id });
                            notify(`已导出 Markdown: ${res.filePath}`);
                          } catch (e) {
                            notify(e instanceof Error ? e.message : String(e));
                          }
                        }}
                      >
                        导出 Markdown
                      </button>
                    </div>
                  </div>

                  <div className="row" style={{ marginBottom: 10 }}>
                    {deliveries
                      .filter((d) => d.report_id === selectedReport.id)
                      .map((d) => (
                        <span key={d.id} className={`badge ${d.status === "sent" ? "ok" : d.status === "failed" ? "err" : "warn"}`}>
                          {d.channel_id}: {d.status}
                          {d.status === "failed" && (
                            <button
                              className="btn"
                              style={{ marginLeft: 6, padding: "1px 6px" }}
                              onClick={async () => {
                                await rpc("delivery_retry", { delivery_id: d.id });
                                notify("已触发单条补发");
                                await refreshAll();
                              }}
                            >
                              补发
                            </button>
                          )}
                        </span>
                      ))}
                  </div>

                  <div className="summary-box">
                    <strong>3 行核心速览</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {selectedReport.summary_3lines.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>

                  <pre className="md-view">{selectedReport.content_md}</pre>

                  <div style={{ marginTop: 14 }}>
                    <div className="card-title">核验信号证据（{reportSignals.length}）</div>
                    {reportSignals.slice(0, 12).map((s) => (
                      <div key={s.id} className="list-item" style={{ cursor: "default" }}>
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <strong>{s.title}</strong>
                          <div className="row">
                            <span className="badge accent">{s.delta_tag}</span>
                            <span className="badge">同频 {s.resonance_count} · {s.score}分</span>
                          </div>
                        </div>
                        <div className="muted">{s.id} · {s.source_ref} {s.url ? `· ${s.url}` : ""}</div>
                      </div>
                    ))}
                  </div>

                  <div className="field" style={{ marginTop: 14 }}>
                    <label>人工批注区（USER_NOTES · 受只读保护不被 AI 覆盖）</label>
                    <textarea
                      className="textarea"
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder="记录你的判断、复盘或跟进动作..."
                    />
                    <button
                      className="btn"
                      style={{ marginTop: 6 }}
                      onClick={async () => {
                        await rpc("report_update_notes", { report_id: selectedReport.id, notes: notesDraft });
                        notify("已保存人工批注");
                        await refreshAll();
                      }}
                    >
                      保存批注
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: DIRECTIONS & VERSIONS */}
        {tab === "directions" && (
          <div className="grid-2">
            <div className="card">
              <div className="card-title">
                <span>分析方向（{directions.length}）</span>
                <button className="btn primary" onClick={resetDirectionForm}>+ 新建方向</button>
              </div>
              {directions.map((d) => (
                <div
                  key={d.id}
                  className={`list-item ${d.id === editDirId ? "selected" : ""}`}
                  onClick={() => void selectDirection(d)}
                >
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{d.name}</strong>
                    <span className="badge accent">v{d.current_version}</span>
                  </div>
                  <div className="muted">{d.slug} · {d.config.domain} · {d.config.skill_slugs.length} 个 Skill</div>
                </div>
              ))}
            </div>

            <div>
              <div className="card">
                <div className="card-title">
                  <span>{editDirId ? `编辑方向（保存将自动升版）` : "创建新分析方向"}</span>
                  {editDirId && (
                    <button
                      className="btn"
                      onClick={async () => {
                        const cloned = await rpc<DirectionItem>("app_direction_clone", {
                          direction_id: editDirId,
                          new_name: `${dirName} (副本)`,
                        });
                        notify(`已克隆方向「${cloned.name}」`);
                        await refreshAll();
                      }}
                    >
                      克隆方向
                    </button>
                  )}
                </div>

                <div className="grid-equal">
                  <div className="field"><label>方向名称</label><input className="input" value={dirName} onChange={(e) => setDirName(e.target.value)} placeholder="例如：AI 科技与智能体" /></div>
                  <div className="field"><label>Slug（唯一标识）</label><input className="input" value={dirSlug} onChange={(e) => setDirSlug(e.target.value)} placeholder="ai-tech" disabled={Boolean(editDirId)} /></div>
                </div>
                <div className="grid-equal">
                  <div className="field"><label>所属领域</label><input className="input" value={dirDomain} onChange={(e) => setDirDomain(e.target.value)} placeholder="ai-tech / macro-finance / consumer" /></div>
                  <div className="field"><label>本次版本变更说明</label><input className="input" value={dirNote} onChange={(e) => setDirNote(e.target.value)} placeholder="例如：新增具身智能关键词" /></div>
                </div>
                <div className="field"><label>关注关键词（逗号分隔）</label><input className="input" value={dirKeywords} onChange={(e) => setDirKeywords(e.target.value)} placeholder="Agent, LLM, 具身智能, 算力" /></div>
                <div className="field"><label>排除词（逗号分隔，防噪音）</label><input className="input" value={dirExcludes} onChange={(e) => setDirExcludes(e.target.value)} placeholder="八卦, 广告" /></div>

                <div className="field">
                  <label>绑定上游 Skill（勾选即参与采集与汇合）</label>
                  <div className="row">
                    {skills.map((s) => {
                      const checked = dirSkills.includes(s.slug);
                      return (
                        <label key={s.id} className="checkbox-chip">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setDirSkills((prev) =>
                                e.target.checked ? [...prev, s.slug] : prev.filter((x) => x !== s.slug)
                              )
                            }
                          />
                          <span>{s.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="field">
                  <label>自定义免登录 RSS / 热榜源（每行一条：名称|URL）</label>
                  <textarea className="textarea" value={dirRssText} onChange={(e) => setDirRssText(e.target.value)} placeholder={"Hacker News|https://hnrss.org/frontpage\n36氪|https://36kr.com/feed"} />
                </div>

                <button className="btn primary" onClick={() => void handleSaveDirection()}>
                  {editDirId ? "保存并生成新版本" : "创建方向 (v1)"}
                </button>
              </div>

              {dirVersions.length > 0 && (
                <div className="card">
                  <div className="card-title">版本历史与回滚（共 {dirVersions.length} 版）</div>
                  {dirVersions.map((v) => (
                    <div key={v.version} className="list-item" style={{ cursor: "default" }}>
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <span><strong>v{v.version}</strong> · {v.change_note} <span className="muted">({v.sha256.slice(0, 8)})</span></span>
                        <div className="row">
                          {v.version > 1 && (
                            <button
                              className="btn"
                              onClick={async () => {
                                const diff = await rpc<{ changes: Array<{ field: string; before: unknown; after: unknown }> }>(
                                  "app_direction_diff",
                                  { direction_id: editDirId, from_version: v.version - 1, to_version: v.version }
                                );
                                setDiffText(JSON.stringify(diff.changes, null, 2));
                              }}
                            >
                              对比 v{v.version - 1}
                            </button>
                          )}
                          <button
                            className="btn"
                            onClick={async () => {
                              const r = await rpc<{ direction: DirectionItem }>("app_direction_rollback", {
                                direction_id: editDirId,
                                target_version: v.version,
                              });
                              notify(`已基于 v${v.version} 回滚生成 v${r.direction.current_version}`);
                              await refreshAll();
                              await selectDirection(r.direction);
                            }}
                          >
                            回滚此版
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {diffText && <pre className="md-view" style={{ marginTop: 8 }}>{diffText}</pre>}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: TASKS & SCHEDULES */}
        {tab === "tasks" && (
          <div className="grid-2">
            <div className="card">
              <div className="card-title">新建 / 更新汇报任务</div>
              <div className="field"><label>任务名称</label><input className="input" value={taskName} onChange={(e) => setTaskName(e.target.value)} placeholder="每日 08:30 AI 科技早报" /></div>
              <div className="field">
                <label>绑定分析方向</label>
                <select className="select" value={taskDirId} onChange={(e) => setTaskDirId(e.target.value)}>
                  <option value="">-- 选择方向 --</option>
                  {directions.map((d) => <option key={d.id} value={d.id}>{d.name} (当前 v{d.current_version})</option>)}
                </select>
              </div>
              <div className="grid-equal">
                <div className="field">
                  <label>方向版本策略</label>
                  <select className="select" value={taskVerMode} onChange={(e) => setTaskVerMode(e.target.value as "latest" | "pinned")}>
                    <option value="latest">跟随最新版本</option>
                    <option value="pinned">锁定指定版本</option>
                  </select>
                </div>
                {taskVerMode === "pinned" && (
                  <div className="field"><label>锁定版本号</label><input className="input" value={taskPinnedVer} onChange={(e) => setTaskPinnedVer(e.target.value)} /></div>
                )}
              </div>
              <div className="grid-equal">
                <div className="field">
                  <label>触发模式</label>
                  <select className="select" value={taskSchedule} onChange={(e) => setTaskSchedule(e.target.value as "cron" | "manual")}>
                    <option value="cron">定时调度 (Cron)</option>
                    <option value="manual">手动按需</option>
                  </select>
                </div>
                <div className="field"><label>Cron 时间点</label><input className="input" value={taskCron} onChange={(e) => setTaskCron(e.target.value)} placeholder="30 8 * * *" /></div>
              </div>
              <div className="grid-equal">
                <div className="field">
                  <label>输出模板</label>
                  <select className="select" value={taskTemplate} onChange={(e) => setTaskTemplate(e.target.value)}>
                    <option value="brief_3min">3 分钟速览早报</option>
                    <option value="deep_weekly">跨赛道深度周报</option>
                    <option value="hotspot_script">72h 爆款选题与口播</option>
                    <option value="comparison_matrix">横向对比矩阵</option>
                  </select>
                </div>
                <div className="field">
                  <label>推送门禁</label>
                  <select className="select" value={taskPushMode} onChange={(e) => setTaskPushMode(e.target.value as "auto" | "review_required")}>
                    <option value="review_required">审核后推（推荐大群）</option>
                    <option value="auto">自动直推（推荐个人群）</option>
                  </select>
                </div>
              </div>
              <div className="field"><label>静音最低分门槛（0 表示不限制）</label><input className="input" value={taskMinScore} onChange={(e) => setTaskMinScore(e.target.value)} /></div>
              <div className="field">
                <label>目标推送通道（可多选）</label>
                <div className="row">
                  {channels.map((c) => {
                    const checked = taskChannels.includes(c.id);
                    return (
                      <label key={c.id} className="checkbox-chip">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setTaskChannels((prev) =>
                              e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)
                            )
                          }
                        />
                        <span>{c.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <button className="btn primary" onClick={() => void handleSaveTask()}>保存汇报任务</button>
            </div>

            <div className="card">
              <div className="card-title">多入口汇报任务清单（{tasks.length}）</div>
              {lastTriggeredRun && (
                <div className="summary-box row" style={{ justifyContent: "space-between" }}>
                  <span>新采集批次 <code>{lastTriggeredRun.runId}</code> 已就绪</span>
                  <button
                    className="btn primary"
                    onClick={async () => {
                      const res = await dispatchBot({
                        action: "compile_run",
                        run_id: lastTriggeredRun.runId,
                        task_name: lastTriggeredRun.taskName,
                      });
                      notify(res.message);
                    }}
                  >
                    派发「热点分析」Bot 零 Key 出报
                  </button>
                </div>
              )}
              {tasks.map((t) => (
                <div key={t.id} className="list-item" style={{ cursor: "default" }}>
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <strong>{t.name}</strong>
                    <div className="row">
                      <span className="badge">{t.schedule_type === "cron" ? `Cron: ${t.cron_expr}` : "手动"}</span>
                      <span className={`badge ${t.push_mode === "review_required" ? "warn" : "ok"}`}>
                        {t.push_mode === "review_required" ? "审核后推" : "自动直推"}
                      </span>
                    </div>
                  </div>
                  <div className="muted" style={{ marginBottom: 8 }}>
                    模板: {t.template_id} · 通道数: {t.channel_ids.length} · 静音门槛: {t.min_score_threshold}分
                  </div>
                  <div className="row">
                    <button
                      className="btn primary"
                      onClick={async () => {
                        try {
                          const res = await rpc<{ run: { id: string } }>("task_trigger", { task_id: t.id });
                          setLastTriggeredRun({ runId: res.run.id, taskName: t.name });
                          notify(`采集汇合完成: ${res.run.id}`);
                        } catch (e) {
                          notify(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      立即采集运行
                    </button>
                    {t.schedule_type === "cron" && (
                      <button
                        className="btn"
                        onClick={async () => {
                          const res = await syncTaskAutomation(t.id);
                          notify(res.message);
                          await refreshAll();
                        }}
                      >
                        {t.orca_automation_id ? "更新 Orca 定时" : "同步到 Orca 定时"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: INTEGRATIONS (SKILLS + WEBHOOKS) & OPS */}
        {tab === "integrations" && (
          <>
            <div className="grid-equal">
              {/* INPUT: SKILL REGISTRY */}
              <div className="card">
                <div className="card-title">输入端 · 上游 Skill 管理（{skills.length}）</div>
                {skills.map((s) => (
                  <div key={s.id} className="list-item" style={{ cursor: "default" }}>
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                      <strong>{s.name}</strong>
                      <div className="row">
                        <span className="badge">{s.adapter_type}</span>
                        <span className={`badge ${s.health_status === "healthy" ? "ok" : s.health_status === "error" ? "err" : "warn"}`}>
                          {s.health_status}
                        </span>
                      </div>
                    </div>
                    <div className="muted" style={{ marginBottom: 6 }}>{s.slug} · {s.description}</div>
                    <div className="row">
                      <button
                        className="btn"
                        onClick={async () => {
                          const res = await rpc<SkillItem>("app_skill_health_check", { slug: s.slug });
                          notify(`${s.slug} 健康状态: ${res.health_status}`);
                          await refreshAll();
                        }}
                      >
                        健康检测
                      </button>
                      <button
                        className="btn"
                        onClick={async () => {
                          await rpc("app_skill_toggle", { slug: s.slug, enabled: !s.enabled });
                          notify(`${s.slug} 已${s.enabled ? "停用" : "启用"}`);
                          await refreshAll();
                        }}
                      >
                        {s.enabled ? "停用" : "启用"}
                      </button>
                    </div>
                  </div>
                ))}

                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 12 }}>
                  <div className="card-title">+ 热插拔新增上游 Skill</div>
                  <div className="grid-equal">
                    <div className="field"><label>Slug</label><input className="input" value={newSkillSlug} onChange={(e) => setNewSkillSlug(e.target.value)} placeholder="horizon-radar" /></div>
                    <div className="field"><label>名称</label><input className="input" value={newSkillName} onChange={(e) => setNewSkillName(e.target.value)} placeholder="Horizon 海外雷达" /></div>
                  </div>
                  <div className="grid-equal">
                    <div className="field">
                      <label>适配类型</label>
                      <select className="select" value={newSkillAdapter} onChange={(e) => setNewSkillAdapter(e.target.value)}>
                        <option value="cli">CLI 工具</option>
                        <option value="mcp">MCP 服务</option>
                        <option value="agent_skill">Agent Skill</option>
                        <option value="builtin_rss">内置 RSS/热榜</option>
                        <option value="manual_import">手动导入</option>
                      </select>
                    </div>
                    <div className="field"><label>领域标签</label><input className="input" value={newSkillDomains} onChange={(e) => setNewSkillDomains(e.target.value)} /></div>
                  </div>
                  <div className="field"><label>CLI 可执行路径（CLI 类型选填）</label><input className="input" value={newSkillBinary} onChange={(e) => setNewSkillBinary(e.target.value)} placeholder="/Users/.../.local/bin/..." /></div>
                  <button className="btn primary" onClick={() => void handleRegisterSkill()}>登记 Skill</button>
                </div>
              </div>

              {/* OUTPUT: WEBHOOK CHANNELS */}
              <div className="card">
                <div className="card-title">输出端 · Webhook 推送通道管理（{channels.length}）</div>
                {channels.map((c) => (
                  <div key={c.id} className="list-item" style={{ cursor: "default" }}>
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                      <strong>{c.name}</strong>
                      <div className="row">
                        <span className="badge">{c.channel_type}</span>
                        {c.has_signing_secret && <span className="badge ok">已加签</span>}
                      </div>
                    </div>
                    <div className="muted" style={{ marginBottom: 6 }}>
                      脱敏地址: {c.masked_endpoint}
                      {c.required_keyword ? ` · 必含词: ${c.required_keyword}` : ""}
                      {c.quiet_hours ? ` · 静默: ${c.quiet_hours.start}-${c.quiet_hours.end}` : ""}
                    </div>
                    <div className="row">
                      <button
                        className="btn"
                        onClick={async () => {
                          try {
                            const res = await rpc<{ ok: boolean; http_status: number; error_message: string | null }>(
                              "app_channel_test_send",
                              { channel_id: c.id }
                            );
                            notify(res.ok ? `测试卡片发送成功 (HTTP ${res.http_status})` : `发送失败: ${res.error_message}`);
                          } catch (e) {
                            notify(e instanceof Error ? e.message : String(e));
                          }
                        }}
                      >
                        发送测试卡片
                      </button>
                      <button
                        className="btn danger"
                        onClick={async () => {
                          await rpc("app_channel_delete", { channel_id: c.id });
                          notify(`已删除通道「${c.name}」及隔离密钥`);
                          await refreshAll();
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}

                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 12 }}>
                  <div className="card-title">+ 新增推送通道（密钥自动 0600 隔离）</div>
                  <div className="grid-equal">
                    <div className="field"><label>通道名称</label><input className="input" value={newChName} onChange={(e) => setNewChName(e.target.value)} placeholder="飞书-个人AI早报群" /></div>
                    <div className="field">
                      <label>通道类型</label>
                      <select className="select" value={newChType} onChange={(e) => setNewChType(e.target.value)}>
                        <option value="feishu_webhook">飞书自定义机器人 Webhook</option>
                        <option value="generic_webhook">通用 JSON Webhook</option>
                        <option value="local_markdown">本地 Markdown 归档</option>
                      </select>
                    </div>
                  </div>
                  {newChType !== "local_markdown" && (
                    <>
                      <div className="field"><label>Webhook URL（保存后仅脱敏显示）</label><input className="input" type="password" value={newChUrl} onChange={(e) => setNewChUrl(e.target.value)} placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." /></div>
                      <div className="grid-equal">
                        <div className="field"><label>飞书加签 Secret（选填）</label><input className="input" type="password" value={newChSecret} onChange={(e) => setNewChSecret(e.target.value)} placeholder="若群机器人开启签名校验则填写" /></div>
                        <div className="field"><label>必填关键词（选填）</label><input className="input" value={newChKeyword} onChange={(e) => setNewChKeyword(e.target.value)} placeholder="热点" /></div>
                      </div>
                    </>
                  )}
                  <div className="grid-equal">
                    <div className="field"><label>静默开始</label><input className="input" value={newChQuietStart} onChange={(e) => setNewChQuietStart(e.target.value)} placeholder="22:30" /></div>
                    <div className="field"><label>静默结束</label><input className="input" value={newChQuietEnd} onChange={(e) => setNewChQuietEnd(e.target.value)} placeholder="07:30" /></div>
                  </div>
                  <button className="btn primary" onClick={() => void handleSaveChannel()}>保存通道</button>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-title">推送审计流水（最近 {deliveries.length} 条）</div>
              {deliveries.length === 0 && <div className="muted">暂无推送记录。</div>}
              {deliveries.map((d) => (
                <div key={d.id} className="list-item" style={{ cursor: "default" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span><code>{d.report_id}</code> → <strong>{d.channel_id}</strong></span>
                    <div className="row">
                      <span className={`badge ${d.status === "sent" ? "ok" : d.status === "failed" ? "err" : "warn"}`}>{d.status}</span>
                      {d.status === "failed" && (
                        <button
                          className="btn"
                          onClick={async () => {
                            await rpc("delivery_retry", { delivery_id: d.id });
                            notify("已补发");
                            await refreshAll();
                          }}
                        >
                          一键补发
                        </button>
                      )}
                    </div>
                  </div>
                  {d.error_message && <div className="muted">{d.error_message}</div>}
                </div>
              ))}
            </div>
          </>
        )}
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
