import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  dispatchBot,
  getBotStatus,
  getRuntimeMode,
  hasLiveBackend,
  isOrcaHost,
  loadHostUiState,
  openExternalUrl,
  openReportEditor,
  rpc,
  saveHostUiState,
  subscribeUpdates,
  syncTaskAutomation,
} from "./bridge";
import { ErrorBoundary } from "./ErrorBoundary";
import { MarkdownView } from "./MarkdownView";
import { PushChannelModal } from "./PushChannelModal";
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
import {
  DEFAULT_OUTPUT_STYLE,
  OUTPUT_BLOCK_OPTIONS,
  formatChannelType,
  formatCreatedAt,
  formatDeliveryStatus,
  formatDeltaTag,
  formatOutputDensity,
  formatOutputTone,
  formatReviewStatus,
  getErrorMessage,
  isExternalChannel,
  splitSummaryLead,
  type ChannelItem,
  type DeliveryItem,
  type DirectionItem,
  type DirectionVersion,
  type OutputDensity,
  type OutputTone,
  type OverviewData,
  type ReportItem,
  type SignalItem,
  type SkillItem,
  type TaskItem,
  type TemplateItem,
} from "./types";

const TAB_ITEMS: Array<[TabId, string]> = [
  ["reports", "汇报中心"],
  ["directions", "方向与模板"],
  ["tasks", "汇报任务"],
  ["integrations", "进出口与运维"],
];

const TAB_LABELS: Record<TabId, string> = {
  reports: "汇报中心",
  directions: "方向与模板",
  tasks: "汇报任务",
  integrations: "进出口与运维",
};

type ReportFilterMode = "all" | "pending_review" | "unpushed_external" | "failed";
type ReportViewMode = "compact" | "detailed";
type DirectionsSubTab = "directions" | "templates";

const REPORT_VIEW_MODE_KEY = "hotspot_report_view_mode_v1";

function readReportViewMode(): ReportViewMode {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(REPORT_VIEW_MODE_KEY);
      if (saved === "detailed" || saved === "compact") return saved;
    }
  } catch {
    // ignore storage restrictions
  }
  return "compact";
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
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);

  // Report tab state
  const [selectedReportId, setSelectedReportId] = useState<string>(initialUi.selectedReportId);
  const [reportFilter, setReportFilter] = useState<ReportFilterMode>("all");
  const [reportViewMode, setReportViewMode] = useState<ReportViewMode>(() =>
    readReportViewMode()
  );
  const [reportTaskFilter, setReportTaskFilter] = useState<string>("");
  const [reportSearch, setReportSearch] = useState<string>("");
  const [checkedReportIds, setCheckedReportIds] = useState<string[]>([]);
  const [pushModalReports, setPushModalReports] = useState<ReportItem[]>([]);
  const [readerDrawerReportId, setReaderDrawerReportId] = useState<string>("");
  const [drawerViewMode, setDrawerViewMode] = useState<"read" | "source">("read");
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

  // Direction & Template tab state
  const [dirSubTab, setDirSubTab] = useState<DirectionsSubTab>("directions");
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
  const [dirAnalysisFocus, setDirAnalysisFocus] = useState<string>("");
  const [dirNote, setDirNote] = useState(initDir?.note ?? "");
  const [dirDirty, setDirDirty] = useState(Boolean(initDir?.dirty));
  const [dirVersions, setDirVersions] = useState<DirectionVersion[]>([]);
  const [diffText, setDiffText] = useState<string>("");

  // Template management sub-tab state
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("brief_3min");
  const [editTplId, setEditTplId] = useState<string>("");
  const [tplCreating, setTplCreating] = useState<boolean>(false);
  const [tplName, setTplName] = useState<string>("");
  const [tplDesc, setTplDesc] = useState<string>("");
  const [tplTone, setTplTone] = useState<OutputTone>("plain");
  const [tplDensity, setTplDensity] = useState<OutputDensity>("standard");
  const [tplRequiredBlocks, setTplRequiredBlocks] = useState<string[]>(
    DEFAULT_OUTPUT_STYLE.required_blocks
  );
  const [tplSectionsText, setTplSectionsText] = useState<string>("");
  const [tplGuidance, setTplGuidance] = useState<string>("");
  const [tplSkeleton, setTplSkeleton] = useState<string>("");

  // Task tab state (multi-direction bindings + single template)
  const initTask = initialUi.taskDraft;
  const [editTaskId, setEditTaskId] = useState<string>("");
  const [taskName, setTaskName] = useState(initTask?.name ?? "");
  const [taskDirId, setTaskDirId] = useState(initTask?.dirId ?? "");
  const [taskVerMode, setTaskVerMode] = useState<"latest" | "pinned">(
    initTask?.verMode ?? "latest"
  );
  const [taskPinnedVer, setTaskPinnedVer] = useState(initTask?.pinnedVer ?? "1");
  const [taskBindings, setTaskBindings] = useState<
    Array<{ direction_id: string; version_mode: "latest" | "pinned"; pinned_version?: number }>
  >(() =>
    initTask?.dirId
      ? [
          {
            direction_id: initTask.dirId,
            version_mode: initTask.verMode ?? "latest",
            ...(initTask.verMode === "pinned"
              ? { pinned_version: Number(initTask.pinnedVer) || 1 }
              : {}),
          },
        ]
      : []
  );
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
  const [editChId, setEditChId] = useState<string>("");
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

        if (ovRes.status === "fulfilled") {
          setOverview(ovRes.value);
          if (Array.isArray(ovRes.value?.templates)) {
            setTemplates(ovRes.value.templates);
          }
        } else {
          failedErrors.push(getErrorMessage(ovRes.reason));
        }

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
              if (reconciled.taskDirId && !userTouchedRef.current.task) {
                setTaskBindings((prev) =>
                  prev.length > 0
                    ? prev
                    : [{ direction_id: reconciled.taskDirId, version_mode: "latest" }]
                );
              }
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
    () => reports.find((r) => r.id === (readerDrawerReportId || selectedReportId)) ?? null,
    [reports, readerDrawerReportId, selectedReportId]
  );
  const selectedReportRunId = selectedReport?.run_id ?? "";

  const channelById = useMemo(
    () => new Map(channels.map((c) => [c.id, c])),
    [channels]
  );
  const taskById = useMemo(
    () => new Map(tasks.map((t) => [t.id, t])),
    [tasks]
  );
  const directionById = useMemo(
    () => new Map(directions.map((d) => [d.id, d])),
    [directions]
  );
  const reportById = useMemo(
    () => new Map(reports.map((r) => [r.id, r])),
    [reports]
  );
  const templateById = useMemo(
    () => new Map(templates.map((t) => [t.id, t])),
    [templates]
  );

  const handleSetReportViewMode = useCallback((mode: ReportViewMode) => {
    setReportViewMode(mode);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(REPORT_VIEW_MODE_KEY, mode);
      }
    } catch {
      // ignore storage restrictions
    }
  }, []);

  // Deduplicate latest delivery per (report_id, channel_id)
  const deliveriesByReport = useMemo(() => {
    const map = new Map<string, DeliveryItem[]>();
    for (const d of deliveries) {
      const list = map.get(d.report_id) ?? [];
      list.push(d);
      map.set(d.report_id, list);
    }
    return map;
  }, [deliveries]);

  const hasExternalSent = useCallback(
    (reportId: string): boolean => {
      const list = deliveriesByReport.get(reportId) ?? [];
      return list.some((d) => {
        if (d.status !== "sent") return false;
        const ch = channelById.get(d.channel_id);
        return ch ? isExternalChannel(ch) : false;
      });
    },
    [deliveriesByReport, channelById]
  );

  const hasFailedDelivery = useCallback(
    (reportId: string): boolean => {
      const list = deliveriesByReport.get(reportId) ?? [];
      return list.some((d) => d.status === "failed");
    },
    [deliveriesByReport]
  );

  const filteredReports = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    return reports.filter((r) => {
      if (reportTaskFilter && r.task_id !== reportTaskFilter) return false;
      if (reportFilter === "pending_review" && r.review_status !== "pending_review") {
        return false;
      }
      if (reportFilter === "unpushed_external" && hasExternalSent(r.id)) {
        return false;
      }
      if (reportFilter === "failed" && !hasFailedDelivery(r.id)) {
        return false;
      }
      if (q) {
        const hay = `${r.title} ${(r.summary_3lines ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    reports,
    reportTaskFilter,
    reportFilter,
    reportSearch,
    hasExternalSent,
    hasFailedDelivery,
  ]);

  // Prune checked IDs if reports disappear after refresh
  useEffect(() => {
    const validIds = new Set(reports.map((r) => r.id));
    setCheckedReportIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [reports]);

  const checkedReports = useMemo(
    () =>
      checkedReportIds
        .map((id) => reportById.get(id))
        .filter((r): r is ReportItem => Boolean(r)),
    [checkedReportIds, reportById]
  );

  const allFilteredChecked =
    filteredReports.length > 0 &&
    filteredReports.every((r) => checkedReportIds.includes(r.id));

  const toggleReportCheck = (reportId: string) => {
    setCheckedReportIds((prev) =>
      prev.includes(reportId) ? prev.filter((id) => id !== reportId) : [...prev, reportId]
    );
  };

  const toggleCheckAllFiltered = () => {
    if (allFilteredChecked) {
      const filteredSet = new Set(filteredReports.map((r) => r.id));
      setCheckedReportIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      setCheckedReportIds((prev) => {
        const set = new Set(prev);
        for (const r of filteredReports) set.add(r.id);
        return Array.from(set);
      });
    }
  };

  const handleOpenReport = useCallback(
    async (report: ReportItem) => {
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

      if (isOrcaHost()) {
        try {
          const res = await openReportEditor(report.id);
          if (res.ok) {
            notify(res.message);
            return;
          }
          notify(res.message);
        } catch (err) {
          notify(`拉起中间审阅器失败，已切换内置宽屏阅读：${getErrorMessage(err)}`);
        }
      }
      setDrawerViewMode("read");
      setReaderDrawerReportId(report.id);
    },
    [notify]
  );

  const handleAskBotForReport = useCallback(
    async (report: ReportItem) => {
      await runMutation(`bot-report-${report.id}`, async () => {
        const res = await dispatchBot({
          action: "custom",
          prompt: `请基于 Hotspot Studio 报告《${report.title}》（report_id=${report.id}）帮我梳理最值得关注的重点，并等待我追问具体热点。先调用 report_get("${report.id}") 读取原文，不要改动报告内容。`,
        });
        notify(res.message);
      });
    },
    [notify, runMutation]
  );

  const handleBatchApprove = async () => {
    const pending = checkedReports.filter((r) => r.review_status === "pending_review");
    if (pending.length === 0) {
      notify("已选报告中没有「待审核」状态的条目。");
      return;
    }
    await runMutation("batch-approve", async () => {
      for (const r of pending) {
        await rpc("report_set_review_status", {
          report_id: r.id,
          review_status: "approved",
        });
      }
      notify(`已批量审核放行 ${pending.length} 篇报告`);
      await refreshAll();
    });
  };

  const handleBatchExport = async () => {
    if (checkedReports.length === 0) return;
    await runMutation("batch-export", async () => {
      let exportedCount = 0;
      for (const r of checkedReports) {
        await rpc<{ filePath: string }>("app_report_export", { report_id: r.id });
        exportedCount += 1;
      }
      notify(`已批量导出 ${exportedCount} 篇 Markdown 报告至 exports 目录`);
    });
  };

  // Load signals ONLY when the built-in drawer report changes
  useEffect(() => {
    if (!readerDrawerReportId || !selectedReportRunId || !hasLiveBackend()) {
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
  }, [readerDrawerReportId, selectedReportRunId]);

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
      setDirAnalysisFocus(
        d.config?.analysis_focus?.trim() ||
          d.config?.output_style?.custom_instructions?.trim() ||
          ""
      );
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
    setDirAnalysisFocus("");
    setDirNote("");
    setDirDirty(false);
    setDirVersions([]);
    setDiffText("");
  }, []);

  const startNewTemplate = useCallback((base?: TemplateItem) => {
    setTplCreating(true);
    setEditTplId("");
    setSelectedTemplateId("");
    setTplName(base ? `${base.name}（自定义）` : "");
    setTplDesc(base?.description ?? "");
    setTplTone(base?.tone ?? "plain");
    setTplDensity(base?.density ?? "standard");
    setTplRequiredBlocks(
      Array.isArray(base?.required_blocks) && base.required_blocks.length > 0
        ? base.required_blocks
        : DEFAULT_OUTPUT_STYLE.required_blocks
    );
    setTplSectionsText((base?.sections ?? ["今日 3 句速览", "重点热点拆解", "其他快讯"]).join("\n"));
    setTplGuidance(
      base?.guidance ??
        "一卡一事、大白话呈现，每条含「发生了什么 / 有什么影响 / 参考来源收底」，严禁正文出现 sig_xxx 机器编号。"
    );
    setTplSkeleton(base?.markdown_skeleton ?? "");
  }, []);

  const selectTemplateItem = useCallback((tpl: TemplateItem) => {
    setTplCreating(false);
    setSelectedTemplateId(tpl.id);
    if (!tpl.is_builtin) {
      setEditTplId(tpl.id);
      setTplName(tpl.name);
      setTplDesc(tpl.description);
      setTplTone(tpl.tone ?? "plain");
      setTplDensity(tpl.density ?? "standard");
      setTplRequiredBlocks(
        Array.isArray(tpl.required_blocks) && tpl.required_blocks.length > 0
          ? tpl.required_blocks
          : DEFAULT_OUTPUT_STYLE.required_blocks
      );
      setTplSectionsText((tpl.sections ?? []).join("\n"));
      setTplGuidance(tpl.guidance ?? "");
      setTplSkeleton(tpl.markdown_skeleton ?? "");
    } else {
      setEditTplId("");
    }
  }, []);

  const handleSaveTemplate = async () => {
    if (!tplName.trim()) return notify("请填写模板名称");
    const sections = tplSectionsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    await runMutation("save-template", async () => {
      const res = await rpc<{ template: TemplateItem; created: boolean }>("app_template_save", {
        ...(editTplId ? { id: editTplId } : {}),
        name: tplName.trim(),
        description: tplDesc.trim(),
        tone: tplTone,
        density: tplDensity,
        required_blocks:
          tplRequiredBlocks.length > 0 ? tplRequiredBlocks : DEFAULT_OUTPUT_STYLE.required_blocks,
        sections,
        guidance: tplGuidance.trim(),
        markdown_skeleton: tplSkeleton.trim(),
      });
      notify(`已${res.created ? "创建" : "更新"}自定义模板「${res.template.name}」`);
      setTplCreating(false);
      setSelectedTemplateId(res.template.id);
      setEditTplId(res.template.id);
      await refreshAll();
    });
  };

  const handleDeleteTemplate = async (tpl: TemplateItem) => {
    await runMutation(`del-tpl-${tpl.id}`, async () => {
      await rpc("app_template_delete", { template_id: tpl.id });
      notify(`已删除自定义模板「${tpl.name}」`);
      setSelectedTemplateId("brief_3min");
      setEditTplId("");
      setTplCreating(false);
      await refreshAll();
    });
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
          analysis_focus: dirAnalysisFocus.trim(),
          rss_feeds,
        },
      });
      notify(`已保存方向「${res.direction.name}」至 v${res.direction.current_version}`);
      setDirDirty(false);
      await refreshAll();
      await selectDirection(res.direction);
    });
  };

  const toggleTaskDirectionBinding = (dir: DirectionItem, checked: boolean) => {
    userTouchedRef.current.task = true;
    setTaskBindings((prev) => {
      const next = checked
        ? prev.some((b) => b.direction_id === dir.id)
          ? prev
          : [...prev, { direction_id: dir.id, version_mode: "latest" as const }]
        : prev.filter((b) => b.direction_id !== dir.id);
      setTaskDirId(next[0]?.direction_id ?? "");
      return next;
    });
    setTaskDirty(true);
  };

  const updateTaskBindingVersion = (
    dirId: string,
    versionMode: "latest" | "pinned",
    pinnedVersion?: number
  ) => {
    userTouchedRef.current.task = true;
    setTaskBindings((prev) =>
      prev.map((b) =>
        b.direction_id === dirId
          ? {
              direction_id: dirId,
              version_mode: versionMode,
              ...(versionMode === "pinned"
                ? { pinned_version: Math.max(1, Number(pinnedVersion) || 1) }
                : {}),
            }
          : b
      )
    );
    setTaskDirty(true);
  };

  const handleSaveTask = async () => {
    if (!taskName.trim()) return notify("请填写任务名称");
    const effectiveBindings =
      taskBindings.length > 0
        ? taskBindings
        : taskDirId
          ? [
              {
                direction_id: taskDirId,
                version_mode: taskVerMode,
                ...(taskVerMode === "pinned"
                  ? { pinned_version: Number(taskPinnedVer) || 1 }
                  : {}),
              },
            ]
          : [];
    if (effectiveBindings.length === 0) return notify("请至少勾选 1 个分析方向");

    await runMutation("save-task", async () => {
      await rpc("app_task_save", {
        ...(editTaskId ? { id: editTaskId } : {}),
        name: taskName.trim(),
        direction_bindings: effectiveBindings,
        schedule_type: taskSchedule,
        cron_expr: taskSchedule === "cron" ? taskCron.trim() : "",
        template_id: taskTemplate,
        channel_ids: taskChannels,
        push_mode: taskPushMode,
        min_score_threshold: Number(taskMinScore) || 0,
      });
      notify(`已${editTaskId ? "更新" : "保存"}汇报任务「${taskName.trim()}」`);
      setEditTaskId("");
      setTaskName("");
      setTaskDirty(false);
      await refreshAll();
    });
  };

  const selectTaskForEdit = (t: TaskItem) => {
    userTouchedRef.current.task = true;
    const bindings = Array.isArray(t.direction_bindings) ? t.direction_bindings : [];
    const firstBinding = bindings[0];
    setEditTaskId(t.id);
    setTaskName(t.name);
    setTaskBindings(
      bindings.map((b) => ({
        direction_id: b.direction_id,
        version_mode: b.version_mode === "pinned" ? "pinned" : "latest",
        ...(b.version_mode === "pinned" ? { pinned_version: b.pinned_version ?? 1 } : {}),
      }))
    );
    setTaskDirId(firstBinding?.direction_id ?? "");
    setTaskVerMode(firstBinding?.version_mode === "pinned" ? "pinned" : "latest");
    setTaskPinnedVer(String(firstBinding?.pinned_version ?? 1));
    setTaskSchedule(t.schedule_type);
    setTaskCron(t.cron_expr || "30 8 * * *");
    setTaskTemplate(t.template_id || "brief_3min");
    setTaskPushMode(t.push_mode);
    setTaskChannels(Array.isArray(t.channel_ids) ? t.channel_ids : []);
    setTaskMinScore(String(t.min_score_threshold ?? 0));
    setTaskDirty(false);
  };

  const resetTaskForm = () => {
    userTouchedRef.current.task = true;
    setEditTaskId("");
    setTaskName("");
    const firstDir = directions[0]?.id ?? "";
    setTaskBindings(firstDir ? [{ direction_id: firstDir, version_mode: "latest" }] : []);
    setTaskDirId(firstDir);
    setTaskVerMode("latest");
    setTaskPinnedVer("1");
    setTaskSchedule("cron");
    setTaskCron("30 8 * * *");
    setTaskTemplate("brief_3min");
    setTaskPushMode("review_required");
    setTaskChannels([]);
    setTaskMinScore("0");
    setTaskDirty(false);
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
        ...(editChId ? { id: editChId } : {}),
        name: newChName.trim(),
        channel_type: newChType,
        ...(newChType !== "local_markdown" && newChUrl.trim()
          ? { webhook_url: newChUrl.trim() }
          : {}),
        ...(newChSecret.trim() ? { signing_secret: newChSecret.trim() } : {}),
        required_keyword: newChKeyword.trim(),
        quiet_hours:
          newChQuietStart && newChQuietEnd
            ? { start: newChQuietStart, end: newChQuietEnd }
            : null,
      });
      notify(`已${editChId ? "更新" : "保存"}通道「${newChName.trim()}」（凭据已 0600 隔离存储）`);
      setEditChId("");
      setNewChName("");
      setNewChUrl("");
      setNewChSecret("");
      setChannelDirty(false);
      await refreshAll();
    });
  };

  const selectChannelForEdit = (c: ChannelItem) => {
    userTouchedRef.current.channel = true;
    setEditChId(c.id);
    setNewChName(c.name);
    setNewChType(c.channel_type);
    setNewChUrl("");
    setNewChSecret("");
    setNewChKeyword(c.required_keyword ?? "");
    setNewChQuietStart(c.quiet_hours?.start ?? "");
    setNewChQuietEnd(c.quiet_hours?.end ?? "");
    setChannelDirty(false);
  };

  const resetChannelForm = () => {
    userTouchedRef.current.channel = true;
    setEditChId("");
    setNewChName("");
    setNewChType("feishu_webhook");
    setNewChUrl("");
    setNewChSecret("");
    setNewChKeyword("热点");
    setNewChQuietStart("22:30");
    setNewChQuietEnd("07:30");
    setChannelDirty(false);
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
          {/* TAB 1: REPORTS (CARD-FIRST HUB + CENTER EDITOR LAUNCH + BATCH PUSH) */}
          {tab === "reports" && (
            <>
              <div className="card" style={{ marginBottom: 12 }}>
                <div className="reports-toolbar" style={{ marginBottom: 8 }}>
                  <div className="filter-pills" role="group" aria-label="报告状态筛选">
                    {(
                      [
                        ["all", `全部 (${reports.length})`],
                        [
                          "pending_review",
                          `待审核 (${reports.filter((r) => r.review_status === "pending_review").length})`,
                        ],
                        [
                          "unpushed_external",
                          `未外推 (${reports.filter((r) => !hasExternalSent(r.id)).length})`,
                        ],
                        [
                          "failed",
                          `推送失败 (${reports.filter((r) => hasFailedDelivery(r.id)).length})`,
                        ],
                      ] as Array<[ReportFilterMode, string]>
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={`pill-btn ${reportFilter === mode ? "active" : ""}`}
                        onClick={() => setReportFilter(mode)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="row">
                    <select
                      className="select"
                      style={{ width: "auto", minWidth: 150 }}
                      value={reportTaskFilter}
                      onChange={(e) => setReportTaskFilter(e.target.value)}
                      aria-label="按汇报任务筛选"
                    >
                      <option value="">全部汇报任务</option>
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <input
                      className="input"
                      style={{ width: 180 }}
                      value={reportSearch}
                      onChange={(e) => setReportSearch(e.target.value)}
                      placeholder="搜索报告标题或速览..."
                    />
                    <label className="checkbox-chip">
                      <input
                        type="checkbox"
                        checked={allFilteredChecked}
                        onChange={toggleCheckAllFiltered}
                        disabled={filteredReports.length === 0}
                      />
                      <span>全选</span>
                    </label>
                    <div className="segmented" role="group" aria-label="报告视图模式">
                      <button
                        type="button"
                        className={`seg-btn ${reportViewMode === "compact" ? "active" : ""}`}
                        onClick={() => handleSetReportViewMode("compact")}
                      >
                        精简
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${reportViewMode === "detailed" ? "active" : ""}`}
                        onClick={() => handleSetReportViewMode("detailed")}
                      >
                        详细
                      </button>
                    </div>
                  </div>
                </div>

                <div className="muted" style={{ fontSize: 12 }}>
                  历史热点报告（当前显示 {filteredReports.length} / {reports.length}）· 点击任意卡片将在{" "}
                  {isOrcaHost() ? "Orca 中间宽屏审阅器" : "宽屏 Markdown 阅读抽屉"} 中排版阅读；勾选卡片可批量选渠道推送。
                </div>
              </div>

              {checkedReports.length > 0 && (
                <div className="batch-bar">
                  <strong>已勾选 {checkedReports.length} 篇报告</strong>
                  <div className="row">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => setPushModalReports(checkedReports)}
                    >
                      批量选择渠道推送（{checkedReports.length}）
                    </button>
                    {checkedReports.some((r) => r.review_status === "pending_review") && (
                      <button
                        type="button"
                        className="btn"
                        disabled={isBusy("batch-approve")}
                        onClick={() => void handleBatchApprove()}
                      >
                        {isBusy("batch-approve") ? "审核中..." : "批量审核通过"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      disabled={isBusy("batch-export")}
                      onClick={() => void handleBatchExport()}
                    >
                      {isBusy("batch-export") ? "导出中..." : "批量导出 MD"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setCheckedReportIds([])}
                    >
                      清空勾选
                    </button>
                  </div>
                </div>
              )}

              {filteredReports.length === 0 ? (
                <div className="card">
                  <div className="muted">
                    {reports.length === 0
                      ? "暂无报告。请先到「方向与模板」建方向，再在「汇报任务」触发运行。"
                      : "当前筛选条件下没有匹配的热点报告。"}
                  </div>
                </div>
              ) : reportViewMode === "compact" ? (
                <div className="report-compact-list">
                  {filteredReports.map((r) => {
                    const checked = checkedReportIds.includes(r.id);
                    const reviewInfo = formatReviewStatus(r.review_status);
                    const taskObj = taskById.get(r.task_id);
                    const rDeliveries = deliveriesByReport.get(r.id) ?? [];
                    const latestPerChannel = new Map<string, DeliveryItem>();
                    for (const d of rDeliveries) {
                      if (!latestPerChannel.has(d.channel_id)) {
                        latestPerChannel.set(d.channel_id, d);
                      }
                    }
                    const uniqueDeliveries = Array.from(latestPerChannel.values());

                    return (
                      <article
                        key={r.id}
                        className={`report-compact-row ${checked ? "checked" : ""}`}
                      >
                        <input
                          type="checkbox"
                          className="report-card-check"
                          style={{ marginTop: 0 }}
                          checked={checked}
                          aria-label={`勾选报告 ${r.title}`}
                          onChange={() => toggleReportCheck(r.id)}
                        />
                        <div
                          className="report-compact-main"
                          onClick={() => void handleOpenReport(r)}
                          title="点击在中间宽屏审阅器中阅读全文"
                        >
                          <div className="report-compact-top">
                            <div className="report-compact-title">{r.title}</div>
                            <span className="muted" style={{ fontSize: 11, flexShrink: 0 }}>
                              {formatCreatedAt(r.created_at)}
                            </span>
                          </div>
                          <div className="report-compact-meta">
                            <span className={`badge ${reviewInfo.tone}`}>{reviewInfo.label}</span>
                            <span className="badge">
                              {r.item_count} 条 · {r.top_score} 分
                            </span>
                            {taskObj && <span className="badge">{taskObj.name}</span>}
                            {r.user_notes?.trim() && (
                              <span className="badge accent">批注</span>
                            )}
                            {uniqueDeliveries.length === 0 ? (
                              <span className="muted" style={{ fontSize: 11 }}>
                                未推送
                              </span>
                            ) : (
                              uniqueDeliveries.slice(0, 2).map((d) => {
                                const ch = channelById.get(d.channel_id);
                                const st = formatDeliveryStatus(d.status, ch?.channel_type);
                                return (
                                  <span
                                    key={d.id}
                                    className={`badge ${st.tone}`}
                                    title={d.error_message || undefined}
                                  >
                                    {ch?.name ?? d.channel_id}：{st.label}
                                  </span>
                                );
                              })
                            )}
                            {uniqueDeliveries.length > 2 && (
                              <span className="muted" style={{ fontSize: 11 }}>
                                +{uniqueDeliveries.length - 2} 渠道
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="report-compact-actions">
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => setPushModalReports([r])}
                          >
                            推送
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="report-cards-grid">
                  {filteredReports.map((r) => {
                    const checked = checkedReportIds.includes(r.id);
                    const reviewInfo = formatReviewStatus(r.review_status);
                    const taskObj = taskById.get(r.task_id);
                    const rDeliveries = deliveriesByReport.get(r.id) ?? [];
                    // Keep latest delivery per channel for clean badges
                    const latestPerChannel = new Map<string, DeliveryItem>();
                    for (const d of rDeliveries) {
                      if (!latestPerChannel.has(d.channel_id)) {
                        latestPerChannel.set(d.channel_id, d);
                      }
                    }
                    const uniqueDeliveries = Array.from(latestPerChannel.values());

                    return (
                      <article
                        key={r.id}
                        className={`report-card ${checked ? "checked" : ""}`}
                      >
                        <div className="report-card-header">
                          <input
                            type="checkbox"
                            className="report-card-check"
                            checked={checked}
                            aria-label={`勾选报告 ${r.title}`}
                            onChange={() => toggleReportCheck(r.id)}
                          />
                          <div
                            className="report-card-title-area"
                            onClick={() => void handleOpenReport(r)}
                            title="点击在宽屏 Markdown 审阅器中阅读全文"
                          >
                            <div className="report-card-title">{r.title}</div>
                            <div className="row" style={{ marginTop: 6 }}>
                              <span className={`badge ${reviewInfo.tone}`}>
                                {reviewInfo.label}
                              </span>
                              <span className="badge">
                                {r.item_count} 条热点 · 最高 {r.top_score}
                              </span>
                              {taskObj && <span className="badge">{taskObj.name}</span>}
                              {r.user_notes?.trim() && (
                                <span className="badge accent">含人工批注</span>
                              )}
                              <span className="muted" style={{ fontSize: 11 }}>
                                {formatCreatedAt(r.created_at)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {(r.summary_3lines ?? []).length > 0 && (
                          <div
                            className="report-card-summary"
                            onClick={() => void handleOpenReport(r)}
                          >
                            <strong>今日核心速览</strong>
                            <ul>
                              {r.summary_3lines.map((line, i) => {
                                const { lead, rest } = splitSummaryLead(line);
                                return (
                                  <li key={i}>
                                    {lead ? (
                                      <>
                                        <strong>{lead}：</strong>
                                        {rest}
                                      </>
                                    ) : (
                                      rest
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        )}

                        <div className="row">
                          {uniqueDeliveries.length === 0 ? (
                            <span className="badge">尚未推送到任何渠道</span>
                          ) : (
                            uniqueDeliveries.map((d) => {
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
                                      className="btn sm"
                                      style={{ marginLeft: 6, padding: "1px 6px" }}
                                      disabled={isBusy(`retry-${d.id}`)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void runMutation(`retry-${d.id}`, async () => {
                                          await rpc("delivery_retry", { delivery_id: d.id });
                                          notify("已触发单条补发");
                                          await refreshAll();
                                        });
                                      }}
                                    >
                                      补发
                                    </button>
                                  )}
                                </span>
                              );
                            })
                          )}
                        </div>

                        <div className="report-card-footer">
                          <div className="row">
                            <button
                              type="button"
                              className="btn primary sm"
                              onClick={() => void handleOpenReport(r)}
                            >
                              {isOrcaHost() ? "宽屏阅读" : "阅读全文"}
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => setPushModalReports([r])}
                            >
                              {r.review_status === "pending_review"
                                ? "审核并选渠道推送"
                                : "选择渠道推送"}
                            </button>
                          </div>
                          <div className="row">
                            <button
                              type="button"
                              className="btn sm"
                              disabled={isBusy(`bot-report-${r.id}`)}
                              onClick={() => void handleAskBotForReport(r)}
                            >
                              发给 Bot
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              disabled={isBusy(`export-${r.id}`)}
                              onClick={() =>
                                void runMutation(`export-${r.id}`, async () => {
                                  const res = await rpc<{ filePath: string }>(
                                    "app_report_export",
                                    { report_id: r.id }
                                  );
                                  notify(`已导出 Markdown: ${res.filePath}`);
                                })
                              }
                            >
                              导出 MD
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* TAB 2: DIRECTIONS & TEMPLATES */}
          {tab === "directions" && (
            <>
              <div className="subtabs-bar">
                <div className="segmented" role="tablist" aria-label="方向与模板子视图">
                  <button
                    type="button"
                    className={`seg-btn ${dirSubTab === "directions" ? "active" : ""}`}
                    onClick={() => setDirSubTab("directions")}
                  >
                    分析方向（管看什么 · {directions.length}）
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${dirSubTab === "templates" ? "active" : ""}`}
                    onClick={() => setDirSubTab("templates")}
                  >
                    输出模板（管怎么写 · {templates.length}）
                  </button>
                </div>
                <span className="muted" style={{ fontSize: 12 }}>
                  方向管「主题/信源/分析口径」，模板管「风格/结构/排版」，在「汇报任务」里自由组合。
                </span>
              </div>

              {dirSubTab === "directions" ? (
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
                        <div className="muted" style={{ marginTop: 4 }}>
                          {d.config?.domain ?? "general"} · {(d.config?.keywords ?? []).length} 个关键词 ·{" "}
                          {(d.config?.skill_slugs ?? []).length} 个信源
                        </div>
                        {(d.config?.analysis_focus || d.config?.output_style?.custom_instructions) && (
                          <div className="muted" style={{ marginTop: 3, fontSize: 11 }}>
                            口径：{d.config?.analysis_focus || d.config?.output_style?.custom_instructions}
                          </div>
                        )}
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
                        <label>本方向领域分析口径（选填 · 随方向版本记录）</label>
                        <textarea
                          className="textarea"
                          style={{ minHeight: 64 }}
                          value={dirAnalysisFocus}
                          onChange={(e) => {
                            userTouchedRef.current.direction = true;
                            setDirAnalysisFocus(e.target.value);
                            setDirDirty(true);
                          }}
                          placeholder="例如：股市方向须分开看美股与 A 股盘面，直接标出利好/利空板块（具体排版与语气由任务所选「输出模板」统一决定）。"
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
              ) : (
                (() => {
                  const activeTpl =
                    !tplCreating && selectedTemplateId
                      ? templateById.get(selectedTemplateId) ?? templates[0] ?? null
                      : null;
                  const editingCustom = tplCreating || Boolean(activeTpl && !activeTpl.is_builtin);
                  return (
                    <div className="grid-2">
                      <div className="card">
                        <div className="card-title">
                          <span>输出模板（{templates.length}）</span>
                          <button
                            type="button"
                            className="btn primary"
                            onClick={() => startNewTemplate()}
                          >
                            + 新建自定义模板
                          </button>
                        </div>
                        {templates.map((tpl) => (
                          <div
                            key={tpl.id}
                            className={`list-item ${!tplCreating && activeTpl?.id === tpl.id ? "selected" : ""}`}
                            onClick={() => selectTemplateItem(tpl)}
                          >
                            <div className="row" style={{ justifyContent: "space-between" }}>
                              <strong>{tpl.name}</strong>
                              <span className={`badge ${tpl.is_builtin ? "" : "accent"}`}>
                                {tpl.is_builtin ? "内置" : "自定义"}
                              </span>
                            </div>
                            <div className="muted" style={{ marginTop: 4 }}>
                              {formatOutputTone(tpl.tone)} · {formatOutputDensity(tpl.density)} ·{" "}
                              {tpl.description || "无说明"}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="card">
                        {editingCustom ? (
                          <>
                            <div className="card-title">
                              <span>{editTplId ? "编辑自定义模板" : "新建自定义输出模板"}</span>
                              {activeTpl && !activeTpl.is_builtin && (
                                <button
                                  type="button"
                                  className="btn danger sm"
                                  disabled={isBusy(`del-tpl-${activeTpl.id}`)}
                                  onClick={() => void handleDeleteTemplate(activeTpl)}
                                >
                                  删除模板
                                </button>
                              )}
                            </div>
                            <div className="field">
                              <label>模板名称</label>
                              <input
                                className="input"
                                value={tplName}
                                onChange={(e) => setTplName(e.target.value)}
                                placeholder="例如：股市盘前 3 分钟极简卡片"
                              />
                            </div>
                            <div className="field">
                              <label>适用场景说明</label>
                              <input
                                className="input"
                                value={tplDesc}
                                onChange={(e) => setTplDesc(e.target.value)}
                                placeholder="一句话说明这个模板适合什么时候用"
                              />
                            </div>
                            <div className="output-style-box">
                              <div className="output-style-header">输出形式与风格规范</div>
                              <div className="grid-equal">
                                <div className="field">
                                  <label>语言风格</label>
                                  <select
                                    className="select"
                                    value={tplTone}
                                    onChange={(e) => setTplTone(e.target.value as OutputTone)}
                                  >
                                    <option value="plain">大白话直给（推荐）</option>
                                    <option value="executive">专业简报（客观克制）</option>
                                    <option value="spoken">口语播报（适合分享口播）</option>
                                  </select>
                                </div>
                                <div className="field">
                                  <label>篇幅与密度</label>
                                  <select
                                    className="select"
                                    value={tplDensity}
                                    onChange={(e) => setTplDensity(e.target.value as OutputDensity)}
                                  >
                                    <option value="compact">精简（每方向 Top 3）</option>
                                    <option value="standard">标准（每方向 Top 5）</option>
                                    <option value="deep">深度拆解（含正反观点）</option>
                                  </select>
                                </div>
                              </div>
                              <div className="field" style={{ marginBottom: 0 }}>
                                <label>每条热点必含结构块</label>
                                <div className="row">
                                  {OUTPUT_BLOCK_OPTIONS.map((blk) => {
                                    const checked = tplRequiredBlocks.includes(blk);
                                    return (
                                      <label key={blk} className="checkbox-chip">
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={(e) =>
                                            setTplRequiredBlocks((prev) =>
                                              e.target.checked
                                                ? prev.includes(blk)
                                                  ? prev
                                                  : [...prev, blk]
                                                : prev.filter((x) => x !== blk)
                                            )
                                          }
                                        />
                                        <span>{blk}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>
                            <div className="field">
                              <label>章节结构（每行一个章节）</label>
                              <textarea
                                className="textarea"
                                style={{ minHeight: 76 }}
                                value={tplSectionsText}
                                onChange={(e) => setTplSectionsText(e.target.value)}
                                placeholder={"今日 3 句速览\n重点热点拆解\n利好与风险清单"}
                              />
                            </div>
                            <div className="field">
                              <label>写作要求补充说明</label>
                              <textarea
                                className="textarea"
                                style={{ minHeight: 76 }}
                                value={tplGuidance}
                                onChange={(e) => setTplGuidance(e.target.value)}
                                placeholder="例如：一卡一事、直给结论与板块影响，不要写机器编号。"
                              />
                            </div>
                            <div className="field">
                              <label>Markdown 排版骨架（Bot 将照此排版）</label>
                              <textarea
                                className="textarea"
                                style={{ minHeight: 130, fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 }}
                                value={tplSkeleton}
                                onChange={(e) => setTplSkeleton(e.target.value)}
                                placeholder={"## 核心热点\n\n### 1. 一句话标题\n\n- **发生了什么**：...\n- **有什么影响**：...\n- **参考来源**：[平台名](https://example.com)"}
                              />
                            </div>
                            <div className="row">
                              <button
                                type="button"
                                className="btn primary"
                                disabled={isBusy("save-template")}
                                onClick={() => void handleSaveTemplate()}
                              >
                                {isBusy("save-template") ? "保存中..." : "保存自定义模板"}
                              </button>
                              {tplCreating && templates[0] && (
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => selectTemplateItem(templates[0]!)}
                                >
                                  取消
                                </button>
                              )}
                            </div>
                          </>
                        ) : activeTpl ? (
                          <>
                            <div className="card-title">
                              <span>
                                {activeTpl.name} <span className="badge">内置模板（只读）</span>
                              </span>
                              <button
                                type="button"
                                className="btn primary sm"
                                onClick={() => startNewTemplate(activeTpl)}
                              >
                                复制为自定义模板
                              </button>
                            </div>
                            <p className="muted" style={{ marginTop: 0 }}>
                              {activeTpl.description}
                            </p>
                            <div className="row" style={{ marginBottom: 12 }}>
                              <span className="badge accent">
                                风格：{formatOutputTone(activeTpl.tone)}
                              </span>
                              <span className="badge">
                                密度：{formatOutputDensity(activeTpl.density)}
                              </span>
                              {(activeTpl.required_blocks ?? []).map((blk) => (
                                <span key={blk} className="badge">
                                  {blk}
                                </span>
                              ))}
                            </div>
                            <div className="field">
                              <label>章节结构</label>
                              <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
                                {(activeTpl.sections ?? []).map((sec, i) => (
                                  <li key={i}>{sec}</li>
                                ))}
                              </ul>
                            </div>
                            <div className="field">
                              <label>写作与形式规范</label>
                              <div className="summary-box" style={{ marginBottom: 0 }}>
                                {activeTpl.guidance}
                              </div>
                            </div>
                            {activeTpl.markdown_skeleton && (
                              <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
                                <label>Markdown 排版骨架预览</label>
                                <pre className="md-view">{activeTpl.markdown_skeleton}</pre>
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="muted">请从左侧选择一个模板查看，或新建自定义模板。</div>
                        )}
                      </div>
                    </div>
                  );
                })()
              )}
            </>
          )}

          {/* TAB 3: TASKS & SCHEDULES */}
          {tab === "tasks" && (
            <div className="grid-2">
              <div className="card">
                <div className="card-title">
                  <span>
                    {editTaskId ? "编辑汇报任务" : "新建汇报任务"}
                    {taskDirty && <span className="dirty-tag">未保存草稿</span>}
                  </span>
                  {editTaskId && (
                    <button type="button" className="btn sm" onClick={resetTaskForm}>
                      取消编辑
                    </button>
                  )}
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
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <label style={{ marginBottom: 0 }}>
                      ① 绑定分析方向（可多选，支持逐个设置版本策略）
                    </label>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setDirSubTab("directions");
                        setTab("directions");
                      }}
                    >
                      去管理方向 ↗
                    </button>
                  </div>
                  <div className="task-dir-binding-list">
                    {directions.length === 0 ? (
                      <div className="muted">暂无方向，请先到「方向与模板」创建。</div>
                    ) : (
                      directions.map((d) => {
                        const bound = taskBindings.find((b) => b.direction_id === d.id);
                        const checked = Boolean(bound);
                        return (
                          <div
                            key={d.id}
                            className={`task-dir-binding-row ${checked ? "selected" : ""}`}
                          >
                            <label className="task-dir-binding-label">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  toggleTaskDirectionBinding(d, e.target.checked)
                                }
                              />
                              <span>
                                <strong>{d.name}</strong>{" "}
                                <span className="muted">(当前 v{d.current_version})</span>
                              </span>
                            </label>
                            {checked && bound && (
                              <div className="row">
                                <select
                                  className="select"
                                  style={{ width: "auto", padding: "3px 8px", fontSize: 12 }}
                                  value={bound.version_mode}
                                  onChange={(e) =>
                                    updateTaskBindingVersion(
                                      d.id,
                                      e.target.value as "latest" | "pinned",
                                      bound.pinned_version ?? d.current_version
                                    )
                                  }
                                >
                                  <option value="latest">跟随最新</option>
                                  <option value="pinned">锁定版本</option>
                                </select>
                                {bound.version_mode === "pinned" && (
                                  <input
                                    className="input"
                                    style={{ width: 58, padding: "3px 6px", fontSize: 12 }}
                                    value={String(bound.pinned_version ?? d.current_version)}
                                    onChange={(e) =>
                                      updateTaskBindingVersion(
                                        d.id,
                                        "pinned",
                                        Number(e.target.value) || 1
                                      )
                                    }
                                    aria-label={`${d.name} 锁定版本号`}
                                  />
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="field">
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <label style={{ marginBottom: 0 }}>② 选择输出模板（决定报告排版与风格）</label>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setDirSubTab("templates");
                        setSelectedTemplateId(taskTemplate);
                        setTplCreating(false);
                        setTab("directions");
                      }}
                    >
                      去定制模板 ↗
                    </button>
                  </div>
                  <select
                    className="select"
                    value={taskTemplate}
                    onChange={(e) => {
                      userTouchedRef.current.task = true;
                      setTaskTemplate(e.target.value);
                      setTaskDirty(true);
                    }}
                  >
                    {(templates.length > 0
                      ? templates
                      : [
                          { id: "brief_3min", name: "3 分钟速览早报", is_builtin: true },
                          { id: "deep_weekly", name: "跨赛道深度周报", is_builtin: true },
                          { id: "hotspot_script", name: "72h 爆款选题与口播", is_builtin: true },
                          { id: "comparison_matrix", name: "横向对比矩阵", is_builtin: true },
                        ]
                    ).map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                        {tpl.is_builtin === false ? "（自定义）" : ""}
                      </option>
                    ))}
                  </select>
                  {(() => {
                    const selTpl = templateById.get(taskTemplate);
                    if (!selTpl) return null;
                    return (
                      <div className="tpl-inline-preview">
                        <div className="row" style={{ marginBottom: 4 }}>
                          <span className="badge accent">{formatOutputTone(selTpl.tone)}</span>
                          <span className="badge">{formatOutputDensity(selTpl.density)}</span>
                          {(selTpl.required_blocks ?? []).slice(0, 4).map((blk) => (
                            <span key={blk} className="badge">
                              {blk}
                            </span>
                          ))}
                        </div>
                        <div className="muted">{selTpl.description}</div>
                      </div>
                    );
                  })()}
                </div>

                <div className="grid-equal">
                  <div className="field">
                    <label>③ 触发模式</label>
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
                      <option value="review_required">人工审核后推（推荐大群）</option>
                      <option value="auto">定时自动直推（免审核 · 推荐个人群）</option>
                    </select>
                  </div>
                </div>

                {taskSchedule === "cron" && (
                  <div className="field">
                    <label>Cron 定时时间点</label>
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
                    <div className="preset-chips">
                      {[
                        { label: "每天 08:30", cron: "30 8 * * *" },
                        { label: "每天 09:15", cron: "15 9 * * *" },
                        { label: "每天 21:00", cron: "0 21 * * *" },
                        { label: "每周五 17:00", cron: "0 17 * * 5" },
                      ].map((p) => (
                        <button
                          key={p.cron}
                          type="button"
                          className={`preset-chip ${taskCron.trim() === p.cron ? "active" : ""}`}
                          onClick={() => {
                            userTouchedRef.current.task = true;
                            setTaskCron(p.cron);
                            setTaskDirty(true);
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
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
                {tasks.map((t) => {
                  const boundChannels = (t.channel_ids ?? [])
                    .map((id) => channelById.get(id))
                    .filter((c): c is ChannelItem => Boolean(c));
                  const hasExternalBound = boundChannels.some(isExternalChannel);
                  return (
                    <div
                      key={t.id}
                      className="list-item"
                      style={{ cursor: "default", opacity: t.enabled ? 1 : 0.65 }}
                    >
                      <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                        <strong>{t.name}</strong>
                        <div className="row">
                          {!t.enabled && <span className="badge err">已停用</span>}
                          <span className="badge">
                            {t.schedule_type === "cron" ? `Cron: ${t.cron_expr}` : "手动"}
                          </span>
                          <span className={`badge ${t.push_mode === "review_required" ? "warn" : "ok"}`}>
                            {t.push_mode === "review_required"
                              ? "人工审核后推"
                              : "自动直推（免审核）"}
                          </span>
                          {t.schedule_type === "cron" && (
                            <span className={`badge ${t.orca_automation_id ? "ok" : "warn"}`}>
                              {t.orca_automation_id ? "已同步 Orca 定时" : "未同步 Orca 定时"}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="row" style={{ marginBottom: 6 }}>
                        <span className="muted" style={{ fontSize: 11 }}>分析方向：</span>
                        {(t.direction_bindings ?? []).map((b, idx) => {
                          const dObj = directionById.get(b.direction_id);
                          const verText =
                            b.version_mode === "pinned"
                              ? `锁 v${b.pinned_version ?? 1}`
                              : "跟随最新";
                          return (
                            <span key={`${b.direction_id}-${idx}`} className="badge accent">
                              {dObj?.name ?? b.direction_id}（{verText}）
                            </span>
                          );
                        })}
                      </div>
                      <div className="muted" style={{ marginBottom: 6 }}>
                        输出模板：{templateById.get(t.template_id)?.name ?? t.template_id} · 静音门槛：
                        {t.min_score_threshold}分
                      </div>
                      <div className="row" style={{ marginBottom: 8 }}>
                        <span className="muted" style={{ fontSize: 11 }}>推送通道：</span>
                        {boundChannels.length === 0 ? (
                          <span className="badge warn">未绑定通道</span>
                        ) : (
                          boundChannels.map((c) => (
                            <span key={c.id} className="badge">
                              {c.name}（{formatChannelType(c.channel_type)}）
                            </span>
                          ))
                        )}
                        {!hasExternalBound && (
                          <span className="badge warn">未绑外部推送渠道</span>
                        )}
                      </div>
                      <div className="row">
                        <button
                          type="button"
                          className="btn primary sm"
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
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => selectTaskForEdit(t)}
                        >
                          编辑
                        </button>
                        {t.schedule_type === "cron" && (
                          <button
                            type="button"
                            className="btn sm"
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
                                ? "更新定时"
                                : "同步定时"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn sm"
                          disabled={isBusy(`toggle-task-${t.id}`)}
                          onClick={() =>
                            void runMutation(`toggle-task-${t.id}`, async () => {
                              await rpc("app_task_toggle", {
                                task_id: t.id,
                                enabled: !t.enabled,
                              });
                              notify(`已${t.enabled ? "停用" : "启用"}任务「${t.name}」`);
                              await refreshAll();
                            })
                          }
                        >
                          {t.enabled ? "停用" : "启用"}
                        </button>
                        <button
                          type="button"
                          className="btn danger sm"
                          disabled={isBusy(`del-task-${t.id}`)}
                          onClick={() =>
                            void runMutation(`del-task-${t.id}`, async () => {
                              await rpc("app_task_delete", { task_id: t.id });
                              if (editTaskId === t.id) resetTaskForm();
                              notify(`已删除任务「${t.name}」`);
                              await refreshAll();
                            })
                          }
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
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
                  <div className="card-title">输出端 · 推送渠道运维（{channels.length}）</div>
                  {channels.map((c) => (
                    <div key={c.id} className="list-item" style={{ cursor: "default" }}>
                      <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                        <strong>{c.name}</strong>
                        <div className="row">
                          <span className={`badge ${isExternalChannel(c) ? "accent" : ""}`}>
                            {formatChannelType(c.channel_type)}
                          </span>
                          <span className={`badge ${c.enabled ? "ok" : "warn"}`}>
                            {c.enabled ? "已启用" : "已停用"}
                          </span>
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
                          onClick={() => selectChannelForEdit(c)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={isBusy(`toggle-ch-${c.id}`)}
                          onClick={() =>
                            void runMutation(`toggle-ch-${c.id}`, async () => {
                              await rpc("app_channel_save", {
                                id: c.id,
                                name: c.name,
                                channel_type: c.channel_type,
                                required_keyword: c.required_keyword,
                                quiet_hours: c.quiet_hours,
                                enabled: !c.enabled,
                              });
                              notify(`通道「${c.name}」已${c.enabled ? "停用" : "启用"}`);
                              await refreshAll();
                            })
                          }
                        >
                          {c.enabled ? "停用" : "启用"}
                        </button>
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
                              if (editChId === c.id) resetChannelForm();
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
                        {editChId
                          ? "编辑推送通道（留空 URL/Secret 则保留原隔离密钥）"
                          : "+ 新增推送通道（密钥自动 0600 隔离）"}
                        {channelDirty && <span className="dirty-tag">未保存草稿</span>}
                      </span>
                      {editChId && (
                        <button type="button" className="btn sm" onClick={resetChannelForm}>
                          取消编辑
                        </button>
                      )}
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
                {deliveries.map((d) => {
                  const ch = channelById.get(d.channel_id);
                  const rpt = reportById.get(d.report_id);
                  const st = formatDeliveryStatus(d.status, ch?.channel_type);
                  return (
                    <div key={d.id} className="list-item" style={{ cursor: "default" }}>
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <span>
                          <strong>{rpt?.title ?? d.report_id}</strong> →{" "}
                          <span className="badge">{ch?.name ?? d.channel_id}</span>
                        </span>
                        <div className="row">
                          <span className={`badge ${st.tone}`}>{st.label}</span>
                          <span className="muted" style={{ fontSize: 11 }}>
                            {formatCreatedAt(d.sent_at || d.created_at)}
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
                  );
                })}
              </div>
            </>
          )}
        </ErrorBoundary>
      </main>

      {/* Fallback / Standalone Wide Markdown Reader Drawer */}
      {readerDrawerReportId && selectedReport && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="热点报告全文阅读"
          onClick={(e) => {
            if (e.target === e.currentTarget) setReaderDrawerReportId("");
          }}
        >
          <div className="drawer-card">
            <div className="card-title">
              <span>{selectedReport.title}</span>
              <div className="row">
                <div className="segmented">
                  <button
                    type="button"
                    className={`seg-btn ${drawerViewMode === "read" ? "active" : ""}`}
                    onClick={() => setDrawerViewMode("read")}
                  >
                    纯净阅读
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${drawerViewMode === "source" ? "active" : ""}`}
                    onClick={() => setDrawerViewMode("source")}
                  >
                    源码
                  </button>
                </div>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => setPushModalReports([selectedReport])}
                >
                  选择渠道推送
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setReaderDrawerReportId("")}
                >
                  关闭
                </button>
              </div>
            </div>

            {(selectedReport.summary_3lines ?? []).length > 0 && (
              <div className="editor-summary">
                <div className="editor-summary-title">今日核心速览</div>
                <ol className="editor-summary-list">
                  {selectedReport.summary_3lines.map((line, i) => {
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
              </div>
            )}

            {drawerViewMode === "read" ? (
              <div className="card editor-body-card">
                <MarkdownView markdown={selectedReport.content_md} />
              </div>
            ) : (
              <pre className="md-view">{selectedReport.content_md}</pre>
            )}

            {reportSignals.length > 0 && (
              <details className="card" style={{ marginTop: 12 }}>
                <summary className="editor-details-summary">
                  核验信号证据（{reportSignals.length}）
                </summary>
                <div style={{ marginTop: 10 }}>
                  {reportSignals.slice(0, 20).map((s) => (
                    <div key={s.id} className="list-item" style={{ cursor: "default" }}>
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <strong>{s.title}</strong>
                        <div className="row">
                          <span className="badge accent">{formatDeltaTag(s.delta_tag)}</span>
                          <span className="badge">
                            同频 {s.resonance_count} · {s.score}分
                          </span>
                        </div>
                      </div>
                      <div className="muted" style={{ wordBreak: "break-all" }}>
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

            <div className="card" style={{ marginTop: 12 }}>
              <div className="field" style={{ marginBottom: 0 }}>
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
                  className="btn primary"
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
            </div>
          </div>
        </div>
      )}

      {/* Unified Channel Selector Push Modal (Single & Batch) */}
      <PushChannelModal
        open={pushModalReports.length > 0}
        reports={pushModalReports}
        channels={channels}
        tasks={tasks}
        deliveries={deliveries}
        onClose={() => setPushModalReports([])}
        onNavigateToChannels={() => setTab("integrations")}
        onSuccess={async (msg) => {
          notify(msg);
          setCheckedReportIds([]);
          await refreshAll();
        }}
      />

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
