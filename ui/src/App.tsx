import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  dispatchBot,
  getBotStatus,
  getRuntimeMode,
  hasLiveBackend,
  isOrcaHost,
  loadHostUiState,
  rpc,
  saveHostUiState,
  subscribeUpdates,
  syncTaskAutomation,
} from "./bridge";
import { ErrorBoundary } from "./ErrorBoundary";
import {
  LatestRequestGate,
  RefreshCoordinator,
  formatTabHash,
  readSyncUiState,
  reconcileSnapshotSelection,
  writeSyncUiState,
  type PersistedUiState,
  type TabId,
} from "./state";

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

const TAB_ITEMS: Array<[TabId, string]> = [
  ["reports", "汇报中心"],
  ["directions", "方向与版本"],
  ["tasks", "汇报任务"],
  ["integrations", "进出口与运维"],
];

const TAB_LABELS: Record<TabId, string> = {
  reports: "汇报中心",
  directions: "方向与版本",
  tasks: "汇报任务",
  integrations: "进出口与运维",
};

function formatCreatedAt(raw: string | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  return raw.slice(0, 16).replace("T", " ");
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function App() {
  // Synchronously restore persisted tab & drafts before first paint so panel
  // reloads never flash or reset back to "reports".
  const initialUiRef = useRef<PersistedUiState | null>(null);
  if (initialUiRef.current === null) {
    initialUiRef.current = readSyncUiState();
  }
  const initialUi = initialUiRef.current;

  const [tab, setTabState] = useState<TabId>(initialUi.tab);
  const [toast, setToast] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [loadWarning, setLoadWarning] = useState<string>("");
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [botStatus, setBotStatus] = useState<{
    ready: boolean;
    botName: string;
    reason?: string | null;
  } | null>(null);
  const [directions, setDirections] = useState<DirectionItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);

  // Report tab state
  const [selectedReportId, setSelectedReportId] = useState<string>(initialUi.selectedReportId);
  const [reportSignals, setReportSignals] = useState<SignalItem[]>([]);
  const [notesDraftsByReport, setNotesDraftsByReport] = useState<Record<string, string>>(
    initialUi.notesDraftsByReport
  );
  const [notesDraft, setNotesDraft] = useState<string>(
    initialUi.selectedReportId
      ? initialUi.notesDraftsByReport[initialUi.selectedReportId] ?? ""
      : ""
  );
  const [notesDirty, setNotesDirty] = useState<boolean>(
    Boolean(
      initialUi.selectedReportId &&
        Object.prototype.hasOwnProperty.call(
          initialUi.notesDraftsByReport,
          initialUi.selectedReportId
        )
    )
  );

  // Direction tab state
  const initDir = initialUi.directionDraft;
  const [editDirId, setEditDirId] = useState<string>(initDir?.editDirId ?? "");
  const [dirName, setDirName] = useState(initDir?.name ?? "");
  const [dirSlug, setDirSlug] = useState(initDir?.slug ?? "");
  const [dirDomain, setDirDomain] = useState(initDir?.domain ?? "ai-tech");
  const [dirKeywords, setDirKeywords] = useState(initDir?.keywords ?? "");
  const [dirExcludes, setDirExcludes] = useState(initDir?.excludes ?? "");
  const [dirSkills, setDirSkills] = useState<string[]>(
    initDir?.skills?.length ? initDir.skills : ["builtin-rss-hotlist"]
  );
  const [dirRssText, setDirRssText] = useState(initDir?.rssText ?? "");
  const [dirNote, setDirNote] = useState(initDir?.note ?? "");
  const [dirDirty, setDirDirty] = useState(Boolean(initDir?.dirty));
  const [dirVersions, setDirVersions] = useState<DirectionVersion[]>([]);
  const [diffText, setDiffText] = useState<string>("");

  // Task tab state
  const initTask = initialUi.taskDraft;
  const [taskName, setTaskName] = useState(initTask?.name ?? "");
  const [taskDirId, setTaskDirId] = useState(initTask?.dirId ?? "");
  const [taskVerMode, setTaskVerMode] = useState<"latest" | "pinned">(
    initTask?.verMode ?? "latest"
  );
  const [taskPinnedVer, setTaskPinnedVer] = useState(initTask?.pinnedVer ?? "1");
  const [taskSchedule, setTaskSchedule] = useState<"manual" | "cron">(
    initTask?.schedule ?? "cron"
  );
  const [taskCron, setTaskCron] = useState(initTask?.cron ?? "30 8 * * *");
  const [taskTemplate, setTaskTemplate] = useState(initTask?.template ?? "brief_3min");
  const [taskPushMode, setTaskPushMode] = useState<"review_required" | "auto">(
    initTask?.pushMode ?? "review_required"
  );
  const [taskChannels, setTaskChannels] = useState<string[]>(initTask?.channels ?? []);
  const [taskMinScore, setTaskMinScore] = useState(initTask?.minScore ?? "0");
  const [taskDirty, setTaskDirty] = useState(Boolean(initTask?.dirty));
  const [lastTriggeredRun, setLastTriggeredRun] = useState<{
    runId: string;
    taskName: string;
  } | null>(null);

  // Skill form state
  const initSkill = initialUi.skillDraft;
  const [newSkillSlug, setNewSkillSlug] = useState(initSkill?.slug ?? "");
  const [newSkillName, setNewSkillName] = useState(initSkill?.name ?? "");
  const [newSkillAdapter, setNewSkillAdapter] = useState(initSkill?.adapter ?? "cli");
  const [newSkillBinary, setNewSkillBinary] = useState(initSkill?.binary ?? "");
  const [newSkillDomains, setNewSkillDomains] = useState(initSkill?.domains ?? "ai-tech");
  const [skillDirty, setSkillDirty] = useState(Boolean(initSkill?.dirty));

  // Channel form state (secrets are NEVER persisted)
  const initCh = initialUi.channelDraft;
  const [newChName, setNewChName] = useState(initCh?.name ?? "");
  const [newChType, setNewChType] = useState(initCh?.type ?? "feishu_webhook");
  const [newChUrl, setNewChUrl] = useState("");
  const [newChSecret, setNewChSecret] = useState("");
  const [newChKeyword, setNewChKeyword] = useState(initCh?.keyword ?? "热点");
  const [newChQuietStart, setNewChQuietStart] = useState(initCh?.quietStart ?? "22:30");
  const [newChQuietEnd, setNewChQuietEnd] = useState(initCh?.quietEnd ?? "07:30");
  const [channelDirty, setChannelDirty] = useState(Boolean(initCh?.dirty));

  // Refs for stable callbacks & race protection (zero effect re-subscription!)
  const userTouchedRef = useRef({
    tab: false,
    report: false,
    direction: false,
    task: false,
    skill: false,
    channel: false,
  });
  const selectedReportIdRef = useRef(selectedReportId);
  const notesDraftRef = useRef(notesDraft);
  const notesDirtyRef = useRef(notesDirty);
  const notesDraftsByReportRef = useRef(notesDraftsByReport);
  const taskDirIdRef = useRef(taskDirId);
  const editDirIdRef = useRef(editDirId);
  const dirDirtyRef = useRef(dirDirty);

  selectedReportIdRef.current = selectedReportId;
  notesDraftRef.current = notesDraft;
  notesDirtyRef.current = notesDirty;
  notesDraftsByReportRef.current = notesDraftsByReport;
  taskDirIdRef.current = taskDirId;
  editDirIdRef.current = editDirId;
  dirDirtyRef.current = dirDirty;

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hostSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hostHydratedRef = useRef<boolean>(!isOrcaHost());
  const busyActionsRef = useRef<Set<string>>(new Set());
  const signalsGateRef = useRef(new LatestRequestGate());
  const versionsGateRef = useRef(new LatestRequestGate());
  const diffGateRef = useRef(new LatestRequestGate());
  const botGateRef = useRef(new LatestRequestGate());
  const coordinatorRef = useRef<RefreshCoordinator | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast((cur) => (cur === msg ? "" : cur));
    }, 4200);
  }, []);

  const setTab = useCallback((next: TabId) => {
    userTouchedRef.current.tab = true;
    setTabState(next);
    try {
      window.history.replaceState(null, "", formatTabHash(next));
    } catch {
      // Ignore History API errors inside sandboxed/srcdoc frames.
    }
  }, []);

  const persistedSnapshot = useMemo<PersistedUiState>(
    () => ({
      version: 1,
      tab,
      selectedReportId,
      notesDraftsByReport,
      directionDraft: {
        editDirId,
        name: dirName,
        slug: dirSlug,
        domain: dirDomain,
        keywords: dirKeywords,
        excludes: dirExcludes,
        skills: dirSkills,
        rssText: dirRssText,
        note: dirNote,
        dirty: dirDirty,
      },
      taskDraft: {
        name: taskName,
        dirId: taskDirId,
        verMode: taskVerMode,
        pinnedVer: taskPinnedVer,
        schedule: taskSchedule,
        cron: taskCron,
        template: taskTemplate,
        pushMode: taskPushMode,
        channels: taskChannels,
        minScore: taskMinScore,
        dirty: taskDirty,
      },
      skillDraft: {
        slug: newSkillSlug,
        name: newSkillName,
        adapter: newSkillAdapter,
        binary: newSkillBinary,
        domains: newSkillDomains,
        dirty: skillDirty,
      },
      channelDraft: {
        name: newChName,
        type: newChType,
        keyword: newChKeyword,
        quietStart: newChQuietStart,
        quietEnd: newChQuietEnd,
        dirty: channelDirty,
      },
      updatedAt: Date.now(),
    }),
    [
      tab,
      selectedReportId,
      notesDraftsByReport,
      editDirId,
      dirName,
      dirSlug,
      dirDomain,
      dirKeywords,
      dirExcludes,
      dirSkills,
      dirRssText,
      dirNote,
      dirDirty,
      taskName,
      taskDirId,
      taskVerMode,
      taskPinnedVer,
      taskSchedule,
      taskCron,
      taskTemplate,
      taskPushMode,
      taskChannels,
      taskMinScore,
      taskDirty,
      newSkillSlug,
      newSkillName,
      newSkillAdapter,
      newSkillBinary,
      newSkillDomains,
      skillDirty,
      newChName,
      newChType,
      newChKeyword,
      newChQuietStart,
      newChQuietEnd,
      channelDirty,
    ]
  );

  // Sync persist on every state change + debounced Orca host storage persist.
  // Never write default initial state to Orca host storage before initial hydration completes
  // (unless the user already interacted), so a freshly recreated iframe never overwrites saved tab/drafts.
  useEffect(() => {
    const touched = userTouchedRef.current;
    const anyUserTouched =
      touched.tab ||
      touched.report ||
      touched.direction ||
      touched.task ||
      touched.skill ||
      touched.channel;

    if (hostHydratedRef.current || anyUserTouched) {
      writeSyncUiState(persistedSnapshot);
    }
    if (!isOrcaHost()) return;
    if (!hostHydratedRef.current && !anyUserTouched) return;
    if (hostSaveTimerRef.current !== null) {
      clearTimeout(hostSaveTimerRef.current);
    }
    hostSaveTimerRef.current = setTimeout(() => {
      hostSaveTimerRef.current = null;
      void saveHostUiState(persistedSnapshot);
    }, 180);
  }, [persistedSnapshot]);

  // Flush explicit user tab switches immediately to Orca host storage
  useEffect(() => {
    if (!isOrcaHost() || !userTouchedRef.current.tab) return;
    void saveHostUiState(persistedSnapshot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const refreshBotStatus = useCallback(async (force = false) => {
    if (!hasLiveBackend()) return;
    const token = botGateRef.current.next();
    try {
      const bot = await getBotStatus(force);
      if (botGateRef.current.isLatest(token)) {
        setBotStatus(bot);
      }
    } catch {
      // Keep previous bot status on transient check failure
    }
  }, []);

  const executeSnapshotRefresh = useCallback(
    async (seq: number) => {
      if (!hasLiveBackend()) return;
      setLoading(true);
      try {
        const results = await Promise.allSettled([
          rpc<OverviewData>("studio_get_overview"),
          rpc<DirectionItem[]>("direction_list"),
          rpc<SkillItem[]>("skill_list"),
          rpc<ChannelItem[]>("app_channel_list"),
          rpc<TaskItem[]>("task_list"),
          rpc<ReportItem[]>("report_get"),
          rpc<DeliveryItem[]>("app_delivery_logs", { limit: 40 }),
        ]);

        const coordinator = coordinatorRef.current;
        if (coordinator && !coordinator.isLatest(seq)) {
          return;
        }

        const [ovRes, dirsRes, sklsRes, chsRes, tsksRes, rptsRes, dlvsRes] = results;
        const failedErrors: string[] = [];

        if (ovRes.status === "fulfilled") setOverview(ovRes.value);
        else failedErrors.push(getErrorMessage(ovRes.reason));

        let nextDirs: DirectionItem[] | null = null;
        if (dirsRes.status === "fulfilled" && Array.isArray(dirsRes.value)) {
          nextDirs = dirsRes.value;
          setDirections(nextDirs);
        } else if (dirsRes.status === "rejected") {
          failedErrors.push(getErrorMessage(dirsRes.reason));
        }

        if (sklsRes.status === "fulfilled" && Array.isArray(sklsRes.value)) {
          setSkills(sklsRes.value);
        } else if (sklsRes.status === "rejected") {
          failedErrors.push(getErrorMessage(sklsRes.reason));
        }

        if (chsRes.status === "fulfilled" && Array.isArray(chsRes.value)) {
          setChannels(chsRes.value);
        } else if (chsRes.status === "rejected") {
          failedErrors.push(getErrorMessage(chsRes.reason));
        }

        if (tsksRes.status === "fulfilled" && Array.isArray(tsksRes.value)) {
          setTasks(tsksRes.value);
        } else if (tsksRes.status === "rejected") {
          failedErrors.push(getErrorMessage(tsksRes.reason));
        }

        let nextReports: ReportItem[] | null = null;
        if (rptsRes.status === "fulfilled") {
          nextReports = Array.isArray(rptsRes.value) ? rptsRes.value : [];
          setReports(nextReports);
        } else {
          failedErrors.push(getErrorMessage(rptsRes.reason));
        }

        if (dlvsRes.status === "fulfilled" && Array.isArray(dlvsRes.value)) {
          setDeliveries(dlvsRes.value);
        } else if (dlvsRes.status === "rejected") {
          failedErrors.push(getErrorMessage(dlvsRes.reason));
        }

        // Reconcile selected items WITHOUT changing active tab or clobbering unsaved drafts
        if (nextReports !== null || nextDirs !== null) {
          const reconciled = reconcileSnapshotSelection(
            {
              selectedReportId: selectedReportIdRef.current,
              notesDraft: notesDraftRef.current,
              notesDirty: notesDirtyRef.current,
              notesDraftsByReport: notesDraftsByReportRef.current,
              taskDirId: taskDirIdRef.current,
              editDirId: editDirIdRef.current,
              dirDirty: dirDirtyRef.current,
            },
            {
              reports: nextReports ?? [],
              directions: nextDirs ?? [],
            }
          );

          if (nextReports !== null) {
            if (reconciled.selectedReportId !== selectedReportIdRef.current) {
              setSelectedReportId(reconciled.selectedReportId);
            }
            if (reconciled.notesDraft !== notesDraftRef.current) {
              setNotesDraft(reconciled.notesDraft);
            }
            if (reconciled.notesDirty !== notesDirtyRef.current) {
              setNotesDirty(reconciled.notesDirty);
            }
          }

          if (nextDirs !== null) {
            if (reconciled.taskDirId !== taskDirIdRef.current) {
              setTaskDirId(reconciled.taskDirId);
            }
            if (reconciled.editDirId !== editDirIdRef.current) {
              setEditDirId(reconciled.editDirId);
            }
          }
        }

        if (failedErrors.length > 0) {
          setLoadWarning(`部分数据刷新失败：${failedErrors[0]}`);
        } else {
          setLoadWarning("");
        }
      } catch (err) {
        const coordinator = coordinatorRef.current;
        if (!coordinator || coordinator.isLatest(seq)) {
          const msg = getErrorMessage(err);
          setLoadWarning(msg);
          notify(msg);
        }
      } finally {
        const coordinator = coordinatorRef.current;
        if (!coordinator || coordinator.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [notify]
  );

  // Single mount lifecycle: zero duplicate subscriptions, clean teardown on unmount/StrictMode
  useEffect(() => {
    let alive = true;
    const coordinator = new RefreshCoordinator({
      execute: executeSnapshotRefresh,
      isVisible: () =>
        typeof document === "undefined" || document.visibilityState !== "hidden",
      debounceMs: 220,
      echoCooldownMs: 900,
    });
    coordinatorRef.current = coordinator;

    // Async hydrate from Orca storage:own if user hasn't interacted yet
    if (isOrcaHost()) {
      void loadHostUiState()
        .then((hostState) => {
          if (!alive) return;
          hostHydratedRef.current = true;
          if (!hostState) return;
          const touched = userTouchedRef.current;
          if (!touched.tab && hostState.tab) {
            setTabState(hostState.tab);
            try {
              window.history.replaceState(null, "", formatTabHash(hostState.tab));
            } catch {
              // ignore
            }
          }
          if (!touched.report && hostState.selectedReportId && !selectedReportIdRef.current) {
            setSelectedReportId(hostState.selectedReportId);
          }
          if (
            !touched.report &&
            Object.keys(hostState.notesDraftsByReport).length > 0 &&
            Object.keys(notesDraftsByReportRef.current).length === 0
          ) {
            setNotesDraftsByReport(hostState.notesDraftsByReport);
            const activeRptId = selectedReportIdRef.current || hostState.selectedReportId;
            if (activeRptId && hostState.notesDraftsByReport[activeRptId] !== undefined) {
              setNotesDraft(hostState.notesDraftsByReport[activeRptId]!);
              setNotesDirty(true);
            }
          }
          if (!touched.direction && hostState.directionDraft?.dirty && !dirDirtyRef.current) {
            const d = hostState.directionDraft;
            setEditDirId(d.editDirId);
            setDirName(d.name);
            setDirSlug(d.slug);
            setDirDomain(d.domain);
            setDirKeywords(d.keywords);
            setDirExcludes(d.excludes);
            setDirSkills(d.skills.length ? d.skills : ["builtin-rss-hotlist"]);
            setDirRssText(d.rssText);
            setDirNote(d.note);
            setDirDirty(true);
          }
          if (!touched.task && hostState.taskDraft?.dirty) {
            const t = hostState.taskDraft;
            setTaskName(t.name);
            if (t.dirId) setTaskDirId(t.dirId);
            setTaskVerMode(t.verMode);
            setTaskPinnedVer(t.pinnedVer);
            setTaskSchedule(t.schedule);
            setTaskCron(t.cron);
            setTaskTemplate(t.template);
            setTaskPushMode(t.pushMode);
            setTaskChannels(t.channels);
            setTaskMinScore(t.minScore);
            setTaskDirty(true);
          }
          if (!touched.skill && hostState.skillDraft?.dirty) {
            const s = hostState.skillDraft;
            setNewSkillSlug(s.slug);
            setNewSkillName(s.name);
            setNewSkillAdapter(s.adapter);
            setNewSkillBinary(s.binary);
            setNewSkillDomains(s.domains);
            setSkillDirty(true);
          }
          if (!touched.channel && hostState.channelDraft?.dirty) {
            const c = hostState.channelDraft;
            setNewChName(c.name);
            setNewChType(c.type);
            setNewChKeyword(c.keyword);
            setNewChQuietStart(c.quietStart);
            setNewChQuietEnd(c.quietEnd);
            setChannelDirty(true);
          }
          writeSyncUiState(hostState);
        })
        .catch(() => {
          hostHydratedRef.current = true;
        });
    }

    void coordinator.triggerNow({ force: true });
    void refreshBotStatus(false);

    const unsubscribeUpdates = subscribeUpdates((payload) => {
      coordinator.handleExternalUpdate(payload);
    });

    const handleVisibility = () => {
      coordinator.onVisibilityChange();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      alive = false;
      unsubscribeUpdates();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
      coordinator.dispose();
      coordinatorRef.current = null;
      signalsGateRef.current.invalidate();
      versionsGateRef.current.invalidate();
      diffGateRef.current.invalidate();
      botGateRef.current.invalidate();
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (hostSaveTimerRef.current !== null) {
        clearTimeout(hostSaveTimerRef.current);
        hostSaveTimerRef.current = null;
      }
    };
  }, [executeSnapshotRefresh, refreshBotStatus]);

  const refreshAll = useCallback(async (opts?: { includeBot?: boolean }) => {
    const coordinator = coordinatorRef.current;
    if (coordinator) {
      await coordinator.triggerNow({ force: true });
    }
    if (opts?.includeBot) {
      await refreshBotStatus(true);
    }
  }, [refreshBotStatus]);

  const runMutation = useCallback(
    async (actionKey: string, taskFn: () => Promise<void>) => {
      if (busyActionsRef.current.has(actionKey)) return;
      busyActionsRef.current.add(actionKey);
      setBusyActions((prev) => ({ ...prev, [actionKey]: true }));
      coordinatorRef.current?.beginMutation();
      try {
        await taskFn();
      } catch (err) {
        notify(getErrorMessage(err));
      } finally {
        busyActionsRef.current.delete(actionKey);
        coordinatorRef.current?.endMutation();
        setBusyActions((prev) => {
          const next = { ...prev };
          delete next[actionKey];
          return next;
        });
      }
    },
    [notify]
  );

  const selectedReport = useMemo(
    () => reports.find((r) => r.id === selectedReportId) ?? null,
    [reports, selectedReportId]
  );
  const selectedReportRunId = selectedReport?.run_id ?? "";

  // Load signals ONLY when selected report ID / run_id changes — NOT on every refreshAll!
  useEffect(() => {
    if (!selectedReportRunId || !hasLiveBackend()) {
      signalsGateRef.current.invalidate();
      setReportSignals([]);
      return;
    }
    const token = signalsGateRef.current.next();
    void rpc<SignalItem[]>("app_run_signals", { run_id: selectedReportRunId })
      .then((sigs) => {
        if (signalsGateRef.current.isLatest(token)) {
          setReportSignals(Array.isArray(sigs) ? sigs : []);
        }
      })
      .catch(() => {
        if (signalsGateRef.current.isLatest(token)) {
          setReportSignals([]);
        }
      });
  }, [selectedReportId, selectedReportRunId]);

  const handleSelectReport = useCallback(
    (report: ReportItem) => {
      userTouchedRef.current.report = true;
      setSelectedReportId(report.id);
      const cached = notesDraftsByReportRef.current[report.id];
      if (cached !== undefined && cached !== report.user_notes) {
        setNotesDraft(cached);
        setNotesDirty(true);
      } else {
        setNotesDraft(report.user_notes ?? "");
        setNotesDirty(false);
      }
    },
    []
  );

  const handleNotesChange = useCallback(
    (value: string) => {
      userTouchedRef.current.report = true;
      setNotesDraft(value);
      const currentReport = reports.find((r) => r.id === selectedReportIdRef.current);
      const isDirty = currentReport ? value !== (currentReport.user_notes ?? "") : Boolean(value);
      setNotesDirty(isDirty);
      if (selectedReportIdRef.current) {
        setNotesDraftsByReport((prev) => {
          const next = { ...prev };
          if (isDirty) {
            next[selectedReportIdRef.current] = value;
          } else {
            delete next[selectedReportIdRef.current];
          }
          return next;
        });
      }
    },
    [reports]
  );

  const loadDirectionVersions = useCallback(async (directionId: string) => {
    if (!directionId || !hasLiveBackend()) {
      versionsGateRef.current.invalidate();
      setDirVersions([]);
      return;
    }
    const token = versionsGateRef.current.next();
    try {
      const vers = await rpc<DirectionVersion[]>("app_direction_versions", {
        direction_id: directionId,
      });
      if (versionsGateRef.current.isLatest(token)) {
        setDirVersions(Array.isArray(vers) ? vers : []);
      }
    } catch {
      if (versionsGateRef.current.isLatest(token)) {
        setDirVersions([]);
      }
    }
  }, []);

  // Re-load version history if editDirId was restored from persistence on Tab 2
  useEffect(() => {
    if (tab === "directions" && editDirId && dirVersions.length === 0 && hasLiveBackend()) {
      void loadDirectionVersions(editDirId);
    }
  }, [tab, editDirId, dirVersions.length, loadDirectionVersions]);

  const selectDirection = useCallback(
    async (d: DirectionItem) => {
      userTouchedRef.current.direction = true;
      setEditDirId(d.id);
      setDirName(d.name);
      setDirSlug(d.slug);
      setDirDomain(d.config?.domain ?? "ai-tech");
      setDirKeywords((d.config?.keywords ?? []).join(", "));
      setDirExcludes((d.config?.exclude_keywords ?? []).join(", "));
      setDirSkills(d.config?.skill_slugs?.length ? d.config.skill_slugs : ["builtin-rss-hotlist"]);
      setDirRssText((d.config?.rss_feeds ?? []).map((f) => `${f.name}|${f.url}`).join("\n"));
      setDirNote("");
      setDirDirty(false);
      diffGateRef.current.invalidate();
      setDiffText("");
      await loadDirectionVersions(d.id);
    },
    [loadDirectionVersions]
  );

  const resetDirectionForm = useCallback(() => {
    userTouchedRef.current.direction = true;
    versionsGateRef.current.invalidate();
    diffGateRef.current.invalidate();
    setEditDirId("");
    setDirName("");
    setDirSlug("");
    setDirDomain("ai-tech");
    setDirKeywords("");
    setDirExcludes("");
    setDirSkills(["builtin-rss-hotlist"]);
    setDirRssText("");
    setDirNote("");
    setDirDirty(false);
    setDirVersions([]);
    setDiffText("");
  }, []);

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

    await runMutation("save-direction", async () => {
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
      setDirDirty(false);
      await refreshAll();
      await selectDirection(res.direction);
    });
  };

  const handleSaveTask = async () => {
    if (!taskName.trim() || !taskDirId) return notify("请填写任务名称并选择分析方向");
    await runMutation("save-task", async () => {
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
      setTaskDirty(false);
      await refreshAll();
    });
  };

  const handleRegisterSkill = async () => {
    if (!newSkillSlug.trim() || !newSkillName.trim()) return notify("请填写 Skill slug 与名称");
    await runMutation("register-skill", async () => {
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
      setSkillDirty(false);
      await refreshAll();
    });
  };

  const handleSaveChannel = async () => {
    if (!newChName.trim()) return notify("请填写推送通道名称");
    await runMutation("save-channel", async () => {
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
      setChannelDirty(false);
      await refreshAll();
    });
  };

  const isBusy = (key: string) => Boolean(busyActions[key]);
  const runtimeMode = getRuntimeMode();

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>🔥 Hotspot Studio</span>
          <span
            className={`badge ${botStatus?.ready || runtimeMode === "standalone" ? "ok" : "warn"}`}
            title={botStatus?.reason ?? undefined}
          >
            {botStatus?.ready
              ? `Bot「${botStatus.botName}」在线`
              : runtimeMode === "standalone"
                ? "本地 Web UI"
                : "独立工作台"}
          </span>
        </div>
        <nav className="tabs" role="tablist" aria-label="热点工作台导航">
          {TAB_ITEMS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`tab-btn ${tab === id ? "active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="btn"
          onClick={() => void refreshAll({ includeBot: true })}
          disabled={loading}
        >
          {loading ? "刷新中..." : "刷新"}
        </button>
      </header>

      <main className="main-area">
        {runtimeMode === "offline" && (
          <div className="card">
            <div className="card-title">离线静态预览模式</div>
            <div className="muted">
              当前未连接后端服务；运行 <code>hotspot-studio ui</code> 启动独立本地 Web UI，或在 Orca 中打开「热点工作台」面板连接本地 SQLite WAL 数据盘。
            </div>
          </div>
        )}

        {loadWarning && (
          <div className="card warning-banner" role="status">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>⚠️ {loadWarning}</span>
              <button
                type="button"
                className="btn"
                onClick={() => void refreshAll()}
                disabled={loading}
              >
                重试同步
              </button>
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

        <ErrorBoundary scopeLabel={TAB_LABELS[tab]} resetKey={tab}>
          {/* TAB 1: REPORTS */}
          {tab === "reports" && (
            <div className="grid-2">
              <div className="card">
                <div className="card-title">历史热点报告（{reports.length}）</div>
                {reports.length === 0 && (
                  <div className="muted">
                    暂无报告。请先到「方向与版本」建方向，再在「汇报任务」触发运行。
                  </div>
                )}
                {reports.map((r) => (
                  <div
                    key={r.id}
                    className={`list-item ${r.id === selectedReportId ? "selected" : ""}`}
                    onClick={() => handleSelectReport(r)}
                  >
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>{r.title}</div>
                    <div className="row">
                      <span className={`badge ${r.review_status === "pending_review" ? "warn" : "ok"}`}>
                        {r.review_status === "pending_review" ? "⏸ 待审核推送" : r.review_status}
                      </span>
                      <span className="badge">{r.item_count} 条热点 · 最高 {r.top_score}</span>
                    </div>
                    <div className="muted" style={{ marginTop: 4 }}>{formatCreatedAt(r.created_at)}</div>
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
                          type="button"
                          className="btn primary"
                          disabled={isBusy(`approve-${selectedReport.id}`)}
                          onClick={() =>
                            void runMutation(`approve-${selectedReport.id}`, async () => {
                              const res = await rpc<{ deliveries: DeliveryItem[] }>(
                                "delivery_approve_and_send",
                                {
                                  report_id: selectedReport.id,
                                  approve: true,
                                }
                              );
                              notify(`推送完成：${res.deliveries.length} 条记录`);
                              await refreshAll();
                            })
                          }
                        >
                          {isBusy(`approve-${selectedReport.id}`)
                            ? "推送中..."
                            : selectedReport.review_status === "pending_review"
                              ? "审核放行并推送"
                              : "立即推送"}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={isBusy(`export-${selectedReport.id}`)}
                          onClick={() =>
                            void runMutation(`export-${selectedReport.id}`, async () => {
                              const res = await rpc<{ filePath: string }>("app_report_export", {
                                report_id: selectedReport.id,
                              });
                              notify(`已导出 Markdown: ${res.filePath}`);
                            })
                          }
                        >
                          导出 Markdown
                        </button>
                      </div>
                    </div>

                    <div className="row" style={{ marginBottom: 10 }}>
                      {deliveries
                        .filter((d) => d.report_id === selectedReport.id)
                        .map((d) => (
                          <span
                            key={d.id}
                            className={`badge ${d.status === "sent" ? "ok" : d.status === "failed" ? "err" : "warn"}`}
                          >
                            {d.channel_id}: {d.status}
                            {d.status === "failed" && (
                              <button
                                type="button"
                                className="btn"
                                style={{ marginLeft: 6, padding: "1px 6px" }}
                                disabled={isBusy(`retry-${d.id}`)}
                                onClick={() =>
                                  void runMutation(`retry-${d.id}`, async () => {
                                    await rpc("delivery_retry", { delivery_id: d.id });
                                    notify("已触发单条补发");
                                    await refreshAll();
                                  })
                                }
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
                        {(selectedReport.summary_3lines ?? []).map((line, i) => (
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
                          <div className="muted">
                            {s.id} · {s.source_ref} {s.url ? `· ${s.url}` : ""}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="field" style={{ marginTop: 14 }}>
                      <label>
                        人工批注区（USER_NOTES · 受只读保护不被 AI 覆盖）
                        {notesDirty && <span className="dirty-tag">未保存草稿</span>}
                      </label>
                      <textarea
                        className="textarea"
                        value={notesDraft}
                        onChange={(e) => handleNotesChange(e.target.value)}
                        placeholder="记录你的判断、复盘或跟进动作..."
                      />
                      <button
                        type="button"
                        className="btn"
                        style={{ marginTop: 6 }}
                        disabled={isBusy(`save-notes-${selectedReport.id}`)}
                        onClick={() =>
                          void runMutation(`save-notes-${selectedReport.id}`, async () => {
                            await rpc("report_update_notes", {
                              report_id: selectedReport.id,
                              notes: notesDraft,
                            });
                            setNotesDirty(false);
                            setNotesDraftsByReport((prev) => {
                              const next = { ...prev };
                              delete next[selectedReport.id];
                              return next;
                            });
                            notify("已保存人工批注");
                            await refreshAll();
                          })
                        }
                      >
                        {isBusy(`save-notes-${selectedReport.id}`) ? "保存中..." : "保存批注"}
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
                  <button type="button" className="btn primary" onClick={resetDirectionForm}>
                    + 新建方向
                  </button>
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
                    <div className="muted">
                      {d.slug} · {d.config?.domain ?? "general"} · {(d.config?.skill_slugs ?? []).length} 个 Skill
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <div className="card">
                  <div className="card-title">
                    <span>
                      {editDirId ? "编辑方向（保存将自动升版）" : "创建新分析方向"}
                      {dirDirty && <span className="dirty-tag">编辑中</span>}
                    </span>
                    {editDirId && (
                      <button
                        type="button"
                        className="btn"
                        disabled={isBusy(`clone-dir-${editDirId}`)}
                        onClick={() =>
                          void runMutation(`clone-dir-${editDirId}`, async () => {
                            const cloned = await rpc<DirectionItem>("app_direction_clone", {
                              direction_id: editDirId,
                              new_name: `${dirName} (副本)`,
                            });
                            notify(`已克隆方向「${cloned.name}」`);
                            await refreshAll();
                          })
                        }
                      >
                        克隆方向
                      </button>
                    )}
                  </div>

                  <div className="grid-equal">
                    <div className="field">
                      <label>方向名称</label>
                      <input
                        className="input"
                        value={dirName}
                        onChange={(e) => {
                          userTouchedRef.current.direction = true;
                          setDirName(e.target.value);
                          setDirDirty(true);
                        }}
                        placeholder="例如：AI 科技与智能体"
                      />
                    </div>
                    <div className="field">
                      <label>Slug（唯一标识）</label>
                      <input
                        className="input"
                        value={dirSlug}
                        onChange={(e) => {
                          userTouchedRef.current.direction = true;
                          setDirSlug(e.target.value);
                          setDirDirty(true);
                        }}
                        placeholder="ai-tech"
                        disabled={Boolean(editDirId)}
                      />
                    </div>
                  </div>
                  <div className="grid-equal">
                    <div className="field">
                      <label>所属领域</label>
                      <input
                        className="input"
                        value={dirDomain}
                        onChange={(e) => {
                          userTouchedRef.current.direction = true;
                          setDirDomain(e.target.value);
                          setDirDirty(true);
                        }}
                        placeholder="ai-tech / macro-finance / consumer"
                      />
                    </div>
                    <div className="field">
                      <label>本次版本变更说明</label>
                      <input
                        className="input"
                        value={dirNote}
                        onChange={(e) => {
                          userTouchedRef.current.direction = true;
                          setDirNote(e.target.value);
                          setDirDirty(true);
                        }}
                        placeholder="例如：新增具身智能关键词"
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label>关注关键词（逗号分隔）</label>
                    <input
                      className="input"
                      value={dirKeywords}
                      onChange={(e) => {
                        userTouchedRef.current.direction = true;
                        setDirKeywords(e.target.value);
                        setDirDirty(true);
                      }}
                      placeholder="Agent, LLM, 具身智能, 算力"
                    />
                  </div>
                  <div className="field">
                    <label>排除词（逗号分隔，防噪音）</label>
                    <input
                      className="input"
                      value={dirExcludes}
                      onChange={(e) => {
                        userTouchedRef.current.direction = true;
                        setDirExcludes(e.target.value);
                        setDirDirty(true);
                      }}
                      placeholder="八卦, 广告"
                    />
                  </div>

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
                              onChange={(e) => {
                                userTouchedRef.current.direction = true;
                                setDirSkills((prev) =>
                                  e.target.checked
                                    ? prev.includes(s.slug)
                                      ? prev
                                      : [...prev, s.slug]
                                    : prev.filter((x) => x !== s.slug)
                                );
                                setDirDirty(true);
                              }}
                            />
                            <span>{s.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="field">
                    <label>自定义免登录 RSS / 热榜源（每行一条：名称|URL）</label>
                    <textarea
                      className="textarea"
                      value={dirRssText}
                      onChange={(e) => {
                        userTouchedRef.current.direction = true;
                        setDirRssText(e.target.value);
                        setDirDirty(true);
                      }}
                      placeholder={"Hacker News|https://hnrss.org/frontpage\n36氪|https://36kr.com/feed"}
                    />
                  </div>

                  <button
                    type="button"
                    className="btn primary"
                    disabled={isBusy("save-direction")}
                    onClick={() => void handleSaveDirection()}
                  >
                    {isBusy("save-direction")
                      ? "保存中..."
                      : editDirId
                        ? "保存并生成新版本"
                        : "创建方向 (v1)"}
                  </button>
                </div>

                {dirVersions.length > 0 && (
                  <div className="card">
                    <div className="card-title">版本历史与回滚（共 {dirVersions.length} 版）</div>
                    {dirVersions.map((v) => (
                      <div key={v.version} className="list-item" style={{ cursor: "default" }}>
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <span>
                            <strong>v{v.version}</strong> · {v.change_note}{" "}
                            <span className="muted">({v.sha256.slice(0, 8)})</span>
                          </span>
                          <div className="row">
                            {v.version > 1 && (
                              <button
                                type="button"
                                className="btn"
                                disabled={isBusy(`diff-${editDirId}-${v.version}`)}
                                onClick={() =>
                                  void runMutation(`diff-${editDirId}-${v.version}`, async () => {
                                    const token = diffGateRef.current.next();
                                    const diff = await rpc<{
                                      changes: Array<{ field: string; before: unknown; after: unknown }>;
                                    }>("app_direction_diff", {
                                      direction_id: editDirId,
                                      from_version: v.version - 1,
                                      to_version: v.version,
                                    });
                                    if (diffGateRef.current.isLatest(token)) {
                                      setDiffText(JSON.stringify(diff.changes, null, 2));
                                    }
                                  })
                                }
                              >
                                对比 v{v.version - 1}
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn"
                              disabled={isBusy(`rollback-${editDirId}-${v.version}`)}
                              onClick={() =>
                                void runMutation(`rollback-${editDirId}-${v.version}`, async () => {
                                  const r = await rpc<{ direction: DirectionItem }>(
                                    "app_direction_rollback",
                                    {
                                      direction_id: editDirId,
                                      target_version: v.version,
                                    }
                                  );
                                  notify(`已基于 v${v.version} 回滚生成 v${r.direction.current_version}`);
                                  await refreshAll();
                                  await selectDirection(r.direction);
                                })
                              }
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
                <div className="card-title">
                  <span>
                    新建 / 更新汇报任务
                    {taskDirty && <span className="dirty-tag">未保存草稿</span>}
                  </span>
                </div>
                <div className="field">
                  <label>任务名称</label>
                  <input
                    className="input"
                    value={taskName}
                    onChange={(e) => {
                      userTouchedRef.current.task = true;
                      setTaskName(e.target.value);
                      setTaskDirty(true);
                    }}
                    placeholder="每日 08:30 AI 科技早报"
                  />
                </div>
                <div className="field">
                  <label>绑定分析方向</label>
                  <select
                    className="select"
                    value={taskDirId}
                    onChange={(e) => {
                      userTouchedRef.current.task = true;
                      setTaskDirId(e.target.value);
                      setTaskDirty(true);
                    }}
                  >
                    <option value="">-- 选择方向 --</option>
                    {directions.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} (当前 v{d.current_version})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid-equal">
                  <div className="field">
                    <label>方向版本策略</label>
                    <select
                      className="select"
                      value={taskVerMode}
                      onChange={(e) => {
                        userTouchedRef.current.task = true;
                        setTaskVerMode(e.target.value as "latest" | "pinned");
                        setTaskDirty(true);
                      }}
                    >
                      <option value="latest">跟随最新版本</option>
                      <option value="pinned">锁定指定版本</option>
                    </select>
                  </div>
                  {taskVerMode === "pinned" && (
                    <div className="field">
                      <label>锁定版本号</label>
                      <input
                        className="input"
                        value={taskPinnedVer}
                        onChange={(e) => {
                          userTouchedRef.current.task = true;
                          setTaskPinnedVer(e.target.value);
                          setTaskDirty(true);
                        }}
                      />
                    </div>
                  )}
                </div>
                <div className="grid-equal">
                  <div className="field">
                    <label>触发模式</label>
                    <select
                      className="select"
                      value={taskSchedule}
                      onChange={(e) => {
                        userTouchedRef.current.task = true;
                        setTaskSchedule(e.target.value as "cron" | "manual");
                        setTaskDirty(true);
                      }}
                    >
                      <option value="cron">定时调度 (Cron)</option>
                      <option value="manual">手动按需</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Cron 时间点</label>
                    <input
                      className="input"
                      value={taskCron}
                      onChange={(e) => {
                        userTouchedRef.current.task = true;
                        setTaskCron(e.target.value);
                        setTaskDirty(true);
                      }}
                      placeholder="30 8 * * *"
                    />
                  </div>
                </div>
                <div className="grid-equal">
                  <div className="field">
                    <label>输出模板</label>
                    <select
                      className="select"
                      value={taskTemplate}
                      onChange={(e) => {
                        userTouchedRef.current.task = true;
                        setTaskTemplate(e.target.value);
                        setTaskDirty(true);
                      }}
                    >
                      <option value="brief_3min">3 分钟速览早报</option>
                      <option value="deep_weekly">跨赛道深度周报</option>
                      <option value="hotspot_script">72h 爆款选题与口播</option>
                      <option value="comparison_matrix">横向对比矩阵</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>推送门禁</label>
                    <select
                      className="select"
                      value={taskPushMode}
                      onChange={(e) => {
                        userTouchedRef.current.task = true;
                        setTaskPushMode(e.target.value as "auto" | "review_required");
                        setTaskDirty(true);
                      }}
                    >
                      <option value="review_required">审核后推（推荐大群）</option>
                      <option value="auto">自动直推（推荐个人群）</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>静音最低分门槛（0 表示不限制）</label>
                  <input
                    className="input"
                    value={taskMinScore}
                    onChange={(e) => {
                      userTouchedRef.current.task = true;
                      setTaskMinScore(e.target.value);
                      setTaskDirty(true);
                    }}
                  />
                </div>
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
                            onChange={(e) => {
                              userTouchedRef.current.task = true;
                              setTaskChannels((prev) =>
                                e.target.checked
                                  ? prev.includes(c.id)
                                    ? prev
                                    : [...prev, c.id]
                                  : prev.filter((x) => x !== c.id)
                              );
                              setTaskDirty(true);
                            }}
                          />
                          <span>{c.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn primary"
                  disabled={isBusy("save-task")}
                  onClick={() => void handleSaveTask()}
                >
                  {isBusy("save-task") ? "保存中..." : "保存汇报任务"}
                </button>
              </div>

              <div className="card">
                <div className="card-title">多入口汇报任务清单（{tasks.length}）</div>
                {lastTriggeredRun && (
                  <div className="summary-box row" style={{ justifyContent: "space-between" }}>
                    <span>
                      新采集批次 <code>{lastTriggeredRun.runId}</code> 已就绪
                    </span>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={isBusy(`dispatch-${lastTriggeredRun.runId}`)}
                      onClick={() =>
                        void runMutation(`dispatch-${lastTriggeredRun.runId}`, async () => {
                          const res = await dispatchBot({
                            action: "compile_run",
                            run_id: lastTriggeredRun.runId,
                            task_name: lastTriggeredRun.taskName,
                          });
                          notify(res.message);
                        })
                      }
                    >
                      {isBusy(`dispatch-${lastTriggeredRun.runId}`)
                        ? "派发中..."
                        : "派发「热点分析」Bot 零 Key 出报"}
                    </button>
                  </div>
                )}
                {tasks.map((t) => (
                  <div key={t.id} className="list-item" style={{ cursor: "default" }}>
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                      <strong>{t.name}</strong>
                      <div className="row">
                        <span className="badge">
                          {t.schedule_type === "cron" ? `Cron: ${t.cron_expr}` : "手动"}
                        </span>
                        <span className={`badge ${t.push_mode === "review_required" ? "warn" : "ok"}`}>
                          {t.push_mode === "review_required" ? "审核后推" : "自动直推"}
                        </span>
                      </div>
                    </div>
                    <div className="muted" style={{ marginBottom: 8 }}>
                      模板: {t.template_id} · 通道数: {(t.channel_ids ?? []).length} · 静音门槛: {t.min_score_threshold}分
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={isBusy(`trigger-${t.id}`)}
                        onClick={() =>
                          void runMutation(`trigger-${t.id}`, async () => {
                            const res = await rpc<{ run: { id: string } }>("task_trigger", {
                              task_id: t.id,
                            });
                            setLastTriggeredRun({ runId: res.run.id, taskName: t.name });
                            notify(`采集汇合完成: ${res.run.id}`);
                            await refreshAll();
                          })
                        }
                      >
                        {isBusy(`trigger-${t.id}`) ? "采集中..." : "立即采集运行"}
                      </button>
                      {t.schedule_type === "cron" && (
                        <button
                          type="button"
                          className="btn"
                          disabled={isBusy(`sync-auto-${t.id}`)}
                          onClick={() =>
                            void runMutation(`sync-auto-${t.id}`, async () => {
                              const res = await syncTaskAutomation(t.id);
                              notify(res.message);
                              await refreshAll();
                            })
                          }
                        >
                          {isBusy(`sync-auto-${t.id}`)
                            ? "同步中..."
                            : t.orca_automation_id
                              ? "更新 Orca 定时"
                              : "同步到 Orca 定时"}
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
                          <span
                            className={`badge ${s.health_status === "healthy" ? "ok" : s.health_status === "error" ? "err" : "warn"}`}
                          >
                            {s.health_status}
                          </span>
                        </div>
                      </div>
                      <div className="muted" style={{ marginBottom: 6 }}>
                        {s.slug} · {s.description}
                      </div>
                      <div className="row">
                        <button
                          type="button"
                          className="btn"
                          disabled={isBusy(`health-${s.slug}`)}
                          onClick={() =>
                            void runMutation(`health-${s.slug}`, async () => {
                              const res = await rpc<SkillItem>("app_skill_health_check", {
                                slug: s.slug,
                              });
                              notify(`${s.slug} 健康状态: ${res.health_status}`);
                              await refreshAll();
                            })
                          }
                        >
                          {isBusy(`health-${s.slug}`) ? "检测中..." : "健康检测"}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={isBusy(`toggle-${s.slug}`)}
                          onClick={() =>
                            void runMutation(`toggle-${s.slug}`, async () => {
                              await rpc("app_skill_toggle", {
                                slug: s.slug,
                                enabled: !s.enabled,
                              });
                              notify(`${s.slug} 已${s.enabled ? "停用" : "启用"}`);
                              await refreshAll();
                            })
                          }
                        >
                          {s.enabled ? "停用" : "启用"}
                        </button>
                      </div>
                    </div>
                  ))}

                  <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 12 }}>
                    <div className="card-title">
                      <span>
                        + 热插拔新增上游 Skill
                        {skillDirty && <span className="dirty-tag">未保存草稿</span>}
                      </span>
                    </div>
                    <div className="grid-equal">
                      <div className="field">
                        <label>Slug</label>
                        <input
                          className="input"
                          value={newSkillSlug}
                          onChange={(e) => {
                            userTouchedRef.current.skill = true;
                            setNewSkillSlug(e.target.value);
                            setSkillDirty(true);
                          }}
                          placeholder="horizon-radar"
                        />
                      </div>
                      <div className="field">
                        <label>名称</label>
                        <input
                          className="input"
                          value={newSkillName}
                          onChange={(e) => {
                            userTouchedRef.current.skill = true;
                            setNewSkillName(e.target.value);
                            setSkillDirty(true);
                          }}
                          placeholder="Horizon 海外雷达"
                        />
                      </div>
                    </div>
                    <div className="grid-equal">
                      <div className="field">
                        <label>适配类型</label>
                        <select
                          className="select"
                          value={newSkillAdapter}
                          onChange={(e) => {
                            userTouchedRef.current.skill = true;
                            setNewSkillAdapter(e.target.value);
                            setSkillDirty(true);
                          }}
                        >
                          <option value="cli">CLI 工具</option>
                          <option value="mcp">MCP 服务</option>
                          <option value="agent_skill">Agent Skill</option>
                          <option value="builtin_rss">内置 RSS/热榜</option>
                          <option value="manual_import">手动导入</option>
                        </select>
                      </div>
                      <div className="field">
                        <label>领域标签</label>
                        <input
                          className="input"
                          value={newSkillDomains}
                          onChange={(e) => {
                            userTouchedRef.current.skill = true;
                            setNewSkillDomains(e.target.value);
                            setSkillDirty(true);
                          }}
                        />
                      </div>
                    </div>
                    <div className="field">
                      <label>CLI 可执行路径（CLI 类型选填）</label>
                      <input
                        className="input"
                        value={newSkillBinary}
                        onChange={(e) => {
                          userTouchedRef.current.skill = true;
                          setNewSkillBinary(e.target.value);
                          setSkillDirty(true);
                        }}
                        placeholder="~/.local/bin/..."
                      />
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={isBusy("register-skill")}
                      onClick={() => void handleRegisterSkill()}
                    >
                      {isBusy("register-skill") ? "登记中..." : "登记 Skill"}
                    </button>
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
                          type="button"
                          className="btn"
                          disabled={isBusy(`test-ch-${c.id}`)}
                          onClick={() =>
                            void runMutation(`test-ch-${c.id}`, async () => {
                              const res = await rpc<{
                                ok: boolean;
                                http_status: number;
                                error_message: string | null;
                              }>("app_channel_test_send", { channel_id: c.id });
                              notify(
                                res.ok
                                  ? `测试卡片发送成功 (HTTP ${res.http_status})`
                                  : `发送失败: ${res.error_message}`
                              );
                            })
                          }
                        >
                          {isBusy(`test-ch-${c.id}`) ? "发送中..." : "发送测试卡片"}
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          disabled={isBusy(`del-ch-${c.id}`)}
                          onClick={() =>
                            void runMutation(`del-ch-${c.id}`, async () => {
                              await rpc("app_channel_delete", { channel_id: c.id });
                              notify(`已删除通道「${c.name}」及隔离密钥`);
                              await refreshAll();
                            })
                          }
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}

                  <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 12 }}>
                    <div className="card-title">
                      <span>
                        + 新增推送通道（密钥自动 0600 隔离）
                        {channelDirty && <span className="dirty-tag">未保存草稿</span>}
                      </span>
                    </div>
                    <div className="grid-equal">
                      <div className="field">
                        <label>通道名称</label>
                        <input
                          className="input"
                          value={newChName}
                          onChange={(e) => {
                            userTouchedRef.current.channel = true;
                            setNewChName(e.target.value);
                            setChannelDirty(true);
                          }}
                          placeholder="飞书-个人AI早报群"
                        />
                      </div>
                      <div className="field">
                        <label>通道类型</label>
                        <select
                          className="select"
                          value={newChType}
                          onChange={(e) => {
                            userTouchedRef.current.channel = true;
                            setNewChType(e.target.value);
                            setChannelDirty(true);
                          }}
                        >
                          <option value="feishu_webhook">飞书自定义机器人 Webhook</option>
                          <option value="generic_webhook">通用 JSON Webhook</option>
                          <option value="local_markdown">本地 Markdown 归档</option>
                        </select>
                      </div>
                    </div>
                    {newChType !== "local_markdown" && (
                      <>
                        <div className="field">
                          <label>Webhook URL（保存后仅脱敏显示）</label>
                          <input
                            className="input"
                            type="password"
                            value={newChUrl}
                            onChange={(e) => setNewChUrl(e.target.value)}
                            placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                          />
                        </div>
                        <div className="grid-equal">
                          <div className="field">
                            <label>飞书加签 Secret（选填）</label>
                            <input
                              className="input"
                              type="password"
                              value={newChSecret}
                              onChange={(e) => setNewChSecret(e.target.value)}
                              placeholder="若群机器人开启签名校验则填写"
                            />
                          </div>
                          <div className="field">
                            <label>必填关键词（选填）</label>
                            <input
                              className="input"
                              value={newChKeyword}
                              onChange={(e) => {
                                userTouchedRef.current.channel = true;
                                setNewChKeyword(e.target.value);
                                setChannelDirty(true);
                              }}
                              placeholder="热点"
                            />
                          </div>
                        </div>
                      </>
                    )}
                    <div className="grid-equal">
                      <div className="field">
                        <label>静默开始</label>
                        <input
                          className="input"
                          value={newChQuietStart}
                          onChange={(e) => {
                            userTouchedRef.current.channel = true;
                            setNewChQuietStart(e.target.value);
                            setChannelDirty(true);
                          }}
                          placeholder="22:30"
                        />
                      </div>
                      <div className="field">
                        <label>静默结束</label>
                        <input
                          className="input"
                          value={newChQuietEnd}
                          onChange={(e) => {
                            userTouchedRef.current.channel = true;
                            setNewChQuietEnd(e.target.value);
                            setChannelDirty(true);
                          }}
                          placeholder="07:30"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={isBusy("save-channel")}
                      onClick={() => void handleSaveChannel()}
                    >
                      {isBusy("save-channel") ? "保存中..." : "保存通道"}
                    </button>
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-title">推送审计流水（最近 {deliveries.length} 条）</div>
                {deliveries.length === 0 && <div className="muted">暂无推送记录。</div>}
                {deliveries.map((d) => (
                  <div key={d.id} className="list-item" style={{ cursor: "default" }}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <span>
                        <code>{d.report_id}</code> → <strong>{d.channel_id}</strong>
                      </span>
                      <div className="row">
                        <span
                          className={`badge ${d.status === "sent" ? "ok" : d.status === "failed" ? "err" : "warn"}`}
                        >
                          {d.status}
                        </span>
                        {d.status === "failed" && (
                          <button
                            type="button"
                            className="btn"
                            disabled={isBusy(`retry-log-${d.id}`)}
                            onClick={() =>
                              void runMutation(`retry-log-${d.id}`, async () => {
                                await rpc("delivery_retry", { delivery_id: d.id });
                                notify("已补发");
                                await refreshAll();
                              })
                            }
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
        </ErrorBoundary>
      </main>

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
