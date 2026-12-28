export type TabId = "reports" | "directions" | "tasks" | "integrations";

export const VALID_TABS: readonly TabId[] = [
  "reports",
  "directions",
  "tasks",
  "integrations",
] as const;

export const UI_STATE_STORAGE_KEY = "hotspot_studio_ui_state_v1";

export interface DirectionDraft {
  editDirId: string;
  name: string;
  slug: string;
  domain: string;
  keywords: string;
  excludes: string;
  skills: string[];
  rssText: string;
  note: string;
  dirty: boolean;
}

export interface TaskDraft {
  name: string;
  dirId: string;
  verMode: "latest" | "pinned";
  pinnedVer: string;
  schedule: "manual" | "cron";
  cron: string;
  template: string;
  pushMode: "review_required" | "auto";
  channels: string[];
  minScore: string;
  dirty: boolean;
}

export interface SkillDraft {
  slug: string;
  name: string;
  adapter: string;
  binary: string;
  domains: string;
  dirty: boolean;
}

export interface ChannelDraft {
  // Secret fields (webhook URL & signing secret) are intentionally excluded
  // and must never be persisted to browser/plugin storage.
  name: string;
  type: string;
  keyword: string;
  quietStart: string;
  quietEnd: string;
  dirty: boolean;
}

export interface PersistedUiState {
  version: 1;
  tab: TabId;
  selectedReportId: string;
  notesDraftsByReport: Record<string, string>;
  directionDraft?: DirectionDraft;
  taskDraft?: TaskDraft;
  skillDraft?: SkillDraft;
  channelDraft?: ChannelDraft;
  updatedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SyncStorageEnv {
  sessionStorage?: StorageLike | null;
  localStorage?: StorageLike | null;
  hash?: string;
}

export interface UpdateEventPayload {
  ts?: number;
  source?: string;
  tool?: string;
}

export function isValidTabId(value: unknown): value is TabId {
  return typeof value === "string" && (VALID_TABS as readonly string[]).includes(value);
}

export function parseTabFromHash(hash: string | undefined | null): TabId | null {
  if (!hash) return null;
  const cleaned = hash.replace(/^#/, "").trim();
  if (!cleaned) return null;
  if (isValidTabId(cleaned)) return cleaned;
  const match = /(?:^|&)tab=([^&]+)/.exec(cleaned);
  if (match && isValidTabId(match[1])) {
    return match[1];
  }
  return null;
}

export function formatTabHash(tab: TabId): string {
  return `#tab=${tab}`;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter((item): item is string => typeof item === "string");
}

function sanitizeDirectionDraft(raw: unknown): DirectionDraft | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    editDirId: asString(obj.editDirId),
    name: asString(obj.name),
    slug: asString(obj.slug),
    domain: asString(obj.domain, "ai-tech"),
    keywords: asString(obj.keywords),
    excludes: asString(obj.excludes),
    skills: asStringArray(obj.skills, ["builtin-rss-hotlist"]),
    rssText: asString(obj.rssText),
    note: asString(obj.note),
    dirty: Boolean(obj.dirty),
  };
}

function sanitizeTaskDraft(raw: unknown): TaskDraft | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const verMode = obj.verMode === "pinned" ? "pinned" : "latest";
  const schedule = obj.schedule === "manual" ? "manual" : "cron";
  const pushMode = obj.pushMode === "auto" ? "auto" : "review_required";
  return {
    name: asString(obj.name),
    dirId: asString(obj.dirId),
    verMode,
    pinnedVer: asString(obj.pinnedVer, "1"),
    schedule,
    cron: asString(obj.cron, "30 8 * * *"),
    template: asString(obj.template, "brief_3min"),
    pushMode,
    channels: asStringArray(obj.channels),
    minScore: asString(obj.minScore, "0"),
    dirty: Boolean(obj.dirty),
  };
}

function sanitizeSkillDraft(raw: unknown): SkillDraft | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    slug: asString(obj.slug),
    name: asString(obj.name),
    adapter: asString(obj.adapter, "cli"),
    binary: asString(obj.binary),
    domains: asString(obj.domains, "ai-tech"),
    dirty: Boolean(obj.dirty),
  };
}

function sanitizeChannelDraft(raw: unknown): ChannelDraft | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    name: asString(obj.name),
    type: asString(obj.type, "feishu_webhook"),
    keyword: asString(obj.keyword, "热点"),
    quietStart: asString(obj.quietStart, "22:30"),
    quietEnd: asString(obj.quietEnd, "07:30"),
    dirty: Boolean(obj.dirty),
  };
}

export function sanitizePersistedUiState(raw: unknown): PersistedUiState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const tab: TabId = isValidTabId(obj.tab) ? obj.tab : "reports";
  const selectedReportId = asString(obj.selectedReportId);

  const rawNotes = obj.notesDraftsByReport;
  const notesDraftsByReport: Record<string, string> = {};
  if (rawNotes && typeof rawNotes === "object" && !Array.isArray(rawNotes)) {
    const entries = Object.entries(rawNotes as Record<string, unknown>).slice(-20);
    for (const [key, val] of entries) {
      if (typeof key === "string" && key.trim() && typeof val === "string") {
        notesDraftsByReport[key] = val;
      }
    }
  }

  const directionDraft = sanitizeDirectionDraft(obj.directionDraft);
  const taskDraft = sanitizeTaskDraft(obj.taskDraft);
  const skillDraft = sanitizeSkillDraft(obj.skillDraft);
  const channelDraft = sanitizeChannelDraft(obj.channelDraft);

  return {
    version: 1,
    tab,
    selectedReportId,
    notesDraftsByReport,
    ...(directionDraft ? { directionDraft } : {}),
    ...(taskDraft ? { taskDraft } : {}),
    ...(skillDraft ? { skillDraft } : {}),
    ...(channelDraft ? { channelDraft } : {}),
    updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
      ? obj.updatedAt
      : Date.now(),
  };
}

function getDefaultSyncEnv(): SyncStorageEnv {
  if (typeof window === "undefined") return {};
  let session: StorageLike | null = null;
  let local: StorageLike | null = null;
  let hash = "";
  try {
    session = window.sessionStorage;
  } catch {
    session = null;
  }
  try {
    local = window.localStorage;
  } catch {
    local = null;
  }
  try {
    hash = window.location?.hash ?? "";
  } catch {
    hash = "";
  }
  return { sessionStorage: session, localStorage: local, hash };
}

function tryReadStorage(storage: StorageLike | null | undefined): PersistedUiState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UI_STATE_STORAGE_KEY);
    if (!raw) return null;
    return sanitizePersistedUiState(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function readSyncUiState(env: SyncStorageEnv = getDefaultSyncEnv()): PersistedUiState {
  const fromSession = tryReadStorage(env.sessionStorage);
  const fromLocal = tryReadStorage(env.localStorage);
  const base = fromSession ?? fromLocal;
  const hashTab = parseTabFromHash(env.hash);

  if (base) {
    return {
      ...base,
      tab: base.tab ?? hashTab ?? "reports",
    };
  }

  return {
    version: 1,
    tab: hashTab ?? "reports",
    selectedReportId: "",
    notesDraftsByReport: {},
    updatedAt: Date.now(),
  };
}

export function writeSyncUiState(
  state: PersistedUiState,
  env: SyncStorageEnv = getDefaultSyncEnv()
): void {
  const clean = sanitizePersistedUiState(state);
  if (!clean) return;
  const serialized = JSON.stringify(clean);
  for (const store of [env.sessionStorage, env.localStorage]) {
    if (!store) continue;
    try {
      store.setItem(UI_STATE_STORAGE_KEY, serialized);
    } catch {
      // Ignore quota / sandboxed iframe storage errors.
    }
  }
}

export interface SnapshotReconcileInput {
  selectedReportId: string;
  notesDraft: string;
  notesDirty: boolean;
  notesDraftsByReport: Record<string, string>;
  taskDirId: string;
  editDirId: string;
  dirDirty: boolean;
}

export interface SnapshotReconcileData {
  reports: Array<{ id: string; user_notes: string }>;
  directions: Array<{ id: string }>;
}

export interface SnapshotReconcileResult {
  selectedReportId: string;
  notesDraft: string;
  notesDirty: boolean;
  taskDirId: string;
  editDirId: string;
}

/**
 * Reconcile refreshed backend data against current interactive UI state.
 * Never resets active tab and never clobbers unsaved notes or direction/task drafts.
 */
export function reconcileSnapshotSelection(
  current: SnapshotReconcileInput,
  snapshot: SnapshotReconcileData
): SnapshotReconcileResult {
  const hasCurrentReport = Boolean(
    current.selectedReportId && snapshot.reports.some((r) => r.id === current.selectedReportId)
  );
  const nextSelectedReportId = hasCurrentReport
    ? current.selectedReportId
    : snapshot.reports[0]?.id ?? "";

  const nextReportObj = snapshot.reports.find((r) => r.id === nextSelectedReportId) ?? null;

  let nextNotesDraft = current.notesDraft;
  let nextNotesDirty = current.notesDirty;

  if (!nextReportObj) {
    nextNotesDraft = "";
    nextNotesDirty = false;
  } else if (nextSelectedReportId === current.selectedReportId && current.notesDirty) {
    // Keep the user's unsaved draft intact across background refreshes.
    nextNotesDraft = current.notesDraft;
    nextNotesDirty = true;
  } else if (
    Object.prototype.hasOwnProperty.call(current.notesDraftsByReport, nextSelectedReportId) &&
    current.notesDraftsByReport[nextSelectedReportId] !== nextReportObj.user_notes
  ) {
    nextNotesDraft = current.notesDraftsByReport[nextSelectedReportId]!;
    nextNotesDirty = true;
  } else {
    nextNotesDraft = nextReportObj.user_notes;
    nextNotesDirty = false;
  }

  const hasCurrentTaskDir = Boolean(
    current.taskDirId && snapshot.directions.some((d) => d.id === current.taskDirId)
  );
  const nextTaskDirId = hasCurrentTaskDir
    ? current.taskDirId
    : snapshot.directions[0]?.id ?? "";

  const hasCurrentEditDir = Boolean(
    current.editDirId && snapshot.directions.some((d) => d.id === current.editDirId)
  );
  const nextEditDirId =
    hasCurrentEditDir || current.dirDirty ? current.editDirId : "";

  return {
    selectedReportId: nextSelectedReportId,
    notesDraft: nextNotesDraft,
    notesDirty: nextNotesDirty,
    taskDirId: nextTaskDirId,
    editDirId: nextEditDirId,
  };
}

/**
 * Monotonic request sequence guard to prevent out-of-order async responses
 * from overwriting newer UI state.
 */
export class LatestRequestGate {
  private seq = 0;

  next(): number {
    this.seq += 1;
    return this.seq;
  }

  isLatest(token: number): boolean {
    return token === this.seq;
  }

  invalidate(): void {
    this.seq += 1;
  }
}

export interface RefreshCoordinatorOptions {
  execute: (seq: number) => Promise<void>;
  isVisible?: () => boolean;
  debounceMs?: number;
  echoCooldownMs?: number;
  now?: () => number;
}

/**
 * Coordinates panel refreshes across manual clicks, worker `studio.updated`
 * pushes, active mutations, and visibility changes:
 * - Drops stale out-of-order responses via monotonic sequence numbers.
 * - Coalesces overlapping triggers into at most one follow-up refresh.
 * - Skips redundant background refreshes while hidden and flushes once visible.
 * - Suppresses self-echo `internal_rpc` notifications during local cooldown.
 */
export class RefreshCoordinator {
  private readonly execute: (seq: number) => Promise<void>;
  private readonly isVisible: () => boolean;
  private readonly debounceMs: number;
  private readonly echoCooldownMs: number;
  private readonly now: () => number;

  private seq = 0;
  private inFlight = false;
  private pending = false;
  private dirtyWhileHidden = false;
  private activeMutations = 0;
  private lastLocalMutationAt = 0;
  private disposed = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private currentPromise: Promise<void> | null = null;

  constructor(options: RefreshCoordinatorOptions) {
    this.execute = options.execute;
    this.isVisible = options.isVisible ?? (() => true);
    this.debounceMs = options.debounceMs ?? 200;
    this.echoCooldownMs = options.echoCooldownMs ?? 800;
    this.now = options.now ?? (() => Date.now());
  }

  isLatest(seq: number): boolean {
    return !this.disposed && seq === this.seq;
  }

  beginMutation(): void {
    this.activeMutations += 1;
    this.lastLocalMutationAt = this.now();
  }

  endMutation(): void {
    this.activeMutations = Math.max(0, this.activeMutations - 1);
    this.lastLocalMutationAt = this.now();
    if (this.activeMutations === 0 && this.pending && !this.disposed) {
      this.schedule(this.debounceMs);
    }
  }

  handleExternalUpdate(payload?: UpdateEventPayload): void {
    if (this.disposed) return;
    if (payload?.source === "internal_rpc") {
      if (this.activeMutations > 0) return;
      if (this.now() - this.lastLocalMutationAt < this.echoCooldownMs) return;
    }
    if (!this.isVisible()) {
      this.dirtyWhileHidden = true;
      return;
    }
    this.schedule(this.debounceMs);
  }

  onVisibilityChange(): void {
    if (this.disposed) return;
    if (this.isVisible() && this.dirtyWhileHidden) {
      this.dirtyWhileHidden = false;
      this.schedule(50);
    }
  }

  schedule(delayMs = this.debounceMs): void {
    if (this.disposed) return;
    if (!this.isVisible()) {
      this.dirtyWhileHidden = true;
      return;
    }
    if (this.inFlight || this.activeMutations > 0) {
      this.pending = true;
      return;
    }
    if (this.debounceTimer !== null) {
      return;
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.triggerNow({ force: false });
    }, Math.max(0, delayMs));
  }

  async triggerNow(opts?: { force?: boolean }): Promise<void> {
    if (this.disposed) return;
    if (!opts?.force && !this.isVisible()) {
      this.dirtyWhileHidden = true;
      return;
    }
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.inFlight) {
      this.pending = true;
      return this.currentPromise ?? Promise.resolve();
    }

    this.inFlight = true;
    this.pending = false;
    this.dirtyWhileHidden = false;
    const token = ++this.seq;

    const runPromise = (async () => {
      try {
        await this.execute(token);
      } finally {
        this.inFlight = false;
        this.currentPromise = null;
        if (this.pending && !this.disposed) {
          this.pending = false;
          if (this.isVisible()) {
            this.schedule(this.debounceMs);
          } else {
            this.dirtyWhileHidden = true;
          }
        }
      }
    })();

    this.currentPromise = runPromise;
    return runPromise;
  }

  dispose(): void {
    this.disposed = true;
    this.seq += 1;
    this.pending = false;
    this.dirtyWhileHidden = false;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}
