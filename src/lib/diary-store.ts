import { createClient } from "./supabase";

const supabase = createClient();

let activeStorageUserId: string | null = null;
let activeStorageIsGuest = false;

/** Set the account namespace before any local store reads or writes occur. */
export function setActiveStorageUser(userId: string, isGuest: boolean) {
  activeStorageUserId = userId || null;
  activeStorageIsGuest = !userId && isGuest;
}

function isActiveStorageUser(userId: string): boolean {
  return activeStorageUserId === userId;
}

function storageKey(key: string): string {
  if (typeof window === "undefined") return key;
  if (activeStorageUserId) return `${key}.user.${activeStorageUserId}`;
  if (activeStorageIsGuest) return `${key}.guest`;
  return `${key}.anonymous`;
}

export type DiaryEntry = {
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  content: string;
  createdAt: number;
};

export type LogEntry = {
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH : mm
  content: string;
  createdAt: number;
};

const STORAGE_KEY = "lamplit.diary.entries.v1";
const NAME_KEY = "lamplit.diary.userName.v1";
const LOG_KEY = "lamplit.diary.logs.v1";
const LOG_MIGRATION_KEY = "lamplit.diary.logsMigrated.v1";

export function getUserName(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(storageKey(NAME_KEY)) ?? "";
  } catch {
    return "";
  }
}

export function saveUserName(name: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(NAME_KEY), name.trim());
  } catch {
    // ignore
  }
}

function loadEntries(): DiaryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(STORAGE_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveEntries(entries: DiaryEntry[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(STORAGE_KEY), JSON.stringify(entries));
  } catch {
    // storage full or unavailable — ignore silently
  }
}

export function getEntries(): DiaryEntry[] {
  return loadEntries().sort((a, b) => b.date.localeCompare(a.date));
}

export function getEntryForDate(date: string): DiaryEntry | undefined {
  return loadEntries().find((e) => e.date === date);
}

export function upsertEntry(date: string, content: string): DiaryEntry {
  const entries = loadEntries();
  const time = formatNow();
  const existing = entries.find((e) => e.date === date);
  let saved: DiaryEntry;

  if (existing) {
    saved = { ...existing, content, time };
    const idx = entries.findIndex((e) => e.id === existing.id);
    entries[idx] = saved;
  } else {
    saved = {
      id: `${date}-${Date.now()}`,
      date,
      time,
      content,
      createdAt: Date.now(),
    };
    entries.push(saved);
  }

  saveEntries(entries);
  return saved;
}

export function deleteEntry(id: string) {
  const entries = loadEntries().filter((e) => e.id !== id);
  saveEntries(entries);
}

function loadLogs(): LogEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(LOG_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLogs(logs: LogEntry[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(LOG_KEY), JSON.stringify(logs));
  } catch {
    // ignore
  }
}


export function getLogs(): LogEntry[] {
  return loadLogs().sort((a, b) => b.createdAt - a.createdAt);
}

export function addLog(content: string, date = todayKey()): LogEntry {
  const entry: LogEntry = { id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, date, time: formatNow(), content, createdAt: Date.now() };
  saveLogs([entry, ...loadLogs()]);
  return entry;
}

export function deleteLog(id: string) {
  saveLogs(loadLogs().filter((entry) => entry.id !== id));
}

type DailyLogRow = {
  id: string;
  date: string;
  time: string;
  content: string;
  created_at: string;
};

function rowToLog(row: DailyLogRow): LogEntry {
  return {
    id: row.id,
    date: row.date,
    time: row.time,
    content: row.content,
    createdAt: new Date(row.created_at).getTime(),
  };
}

// Load logs from Supabase and migrate existing local logs if needed.
export async function syncLogs(userId: string): Promise<LogEntry[]> {
  const { data: remoteLogs, error } = await supabase
    .from("daily_logs")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to load daily logs:", error);
    return isActiveStorageUser(userId) ? getLogs() : [];
  }

  const logs = (remoteLogs as DailyLogRow[]).map(rowToLog);
  if (isActiveStorageUser(userId)) saveLogs(logs);
  return logs;
}

// Create a new log in Supabase.
export async function addLogToSupabase(
  userId: string,
  content: string,
  date?: string,
): Promise<LogEntry | null> {
  const { data, error } = await supabase
    .from("daily_logs")
    .insert({
      user_id: userId,
      date: date ?? todayKey(),
      time: formatNow(),
      content,
      created_at: new Date().toISOString(),
    })
    .select("*")
    .single();

  if (error) {
    console.error("Failed to add daily log:", error);
    return null;
  }

  const entry = rowToLog(data as DailyLogRow);
  if (isActiveStorageUser(userId)) saveLogs([entry, ...loadLogs()]);

  return entry;
}

// Delete a log from Supabase.
export async function deleteLogFromSupabase(
  userId: string,
  id: string,
): Promise<boolean> {
  const { error } = await supabase
    .from("daily_logs")
    .delete()
    .eq("id", id)
    .eq("user_id", userId);

  if (error) {
    console.error("Failed to delete daily log:", error);
    return false;
  }

  if (isActiveStorageUser(userId)) saveLogs(loadLogs().filter((log) => log.id !== id));

  return true;
}


export function todayKey(): string {
  const d = new Date();
  return formatDateKey(d);
}

export function formatDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatNow(): string {
  const d = new Date();
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h} : ${m}`;
}

export function prettyDate(dateKey: string): string {
  const d = new Date(dateKey + "T00:00:00");
  return d.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function shortDate(dateKey: string): string {
  const d = new Date(dateKey + "T00:00:00");
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}
/* ---------------------------------- tasks --------------------------------- */

export type Task = {
  id: string;
  title: string;
  dueAt: number | null;
  completed: boolean;
  completedAt: number | null;
  createdAt: number;
  notified: string[]; // thresholds already fired, e.g. ["soon", "due"]
};

type TaskRow = {
  id: string;
  user_id: string;
  title: string;
  due_at: string | null;
  completed: boolean;
  completed_at: string | null;
  created_at: string;
  notified: string[];
};

function rowToTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    dueAt: row.due_at ? new Date(row.due_at).getTime() : null,
    completed: row.completed,
    completedAt: row.completed_at
      ? new Date(row.completed_at).getTime()
      : null,
    createdAt: new Date(row.created_at).getTime(),
    notified: row.notified ?? [],
  };
}

const TASK_KEY = "lamplit.diary.tasks.v1";
const REMINDER_KEY = "lamplit.diary.reminders.v1";
const TASK_MIGRATION_KEY = "lamplit.diary.tasksMigrated.v1";

function loadTasks(): Task[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(TASK_KEY));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveTasks(tasks: Task[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(TASK_KEY), JSON.stringify(tasks));
  } catch {
    // ignore
  }
}

export function getTasks(): Task[] {
  return loadTasks();
}

export function addTask(title: string, dueAt: number | null): Task {
  const tasks = loadTasks();
  const task: Task = {
    id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim(),
    dueAt,
    completed: false,
    completedAt: null,
    createdAt: Date.now(),
    notified: [],
  };
  tasks.push(task);
  saveTasks(tasks);
  return task;
}

export function updateTask(id: string, patch: Partial<Omit<Task, "id">>) {
  const tasks = loadTasks().map((t) => (t.id === id ? { ...t, ...patch } : t));
  saveTasks(tasks);
}

export function toggleTask(id: string) {
  const tasks = loadTasks().map((t) =>
    t.id === id
      ? {
          ...t,
          completed: !t.completed,
          completedAt: !t.completed ? Date.now() : null,
        }
      : t,
  );
  saveTasks(tasks);
}

export function deleteTask(id: string) {
  saveTasks(loadTasks().filter((t) => t.id !== id));
}

export function markNotified(id: string, threshold: string) {
  const tasks = loadTasks().map((t) =>
    t.id === id && !t.notified.includes(threshold)
      ? { ...t, notified: [...t.notified, threshold] }
      : t,
  );
  saveTasks(tasks);
}

/* -------------------------------- reminders ------------------------------- */

export type ReminderState = { enabled: boolean };

export function getReminderState(): ReminderState {
  if (typeof window === "undefined") return { enabled: false };
  try {
    const raw = window.localStorage.getItem(storageKey(REMINDER_KEY));
    if (!raw) return { enabled: false };
    const parsed = JSON.parse(raw);
    return { enabled: Boolean(parsed?.enabled) };
  } catch {
    return { enabled: false };
  }
}

export function setReminderState(state: ReminderState) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(REMINDER_KEY), JSON.stringify(state));
  } catch {
    // ignore
  }
}
export async function syncReminderState(
  userId: string,
): Promise<ReminderState> {
  const { data, error } = await supabase
    .from("user_settings")
    .select("reminders_enabled")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load reminder settings:", error);
    return isActiveStorageUser(userId) ? getReminderState() : { enabled: false };
  }

  const state = { enabled: Boolean(data?.reminders_enabled) };
  if (isActiveStorageUser(userId)) setReminderState(state);
  return state;
}

export async function setReminderStateInSupabase(
  userId: string,
  state: ReminderState,
): Promise<boolean> {
  const { error } = await supabase
    .from("user_settings")
    .upsert(
      {
        user_id: userId,
        reminders_enabled: state.enabled,
      },
      { onConflict: "user_id" },
    );

  if (error) {
    console.error("Failed to save reminder settings:", error);
    return false;
  }

  if (isActiveStorageUser(userId)) setReminderState(state);

  return true;
}

/* ---------------------------- mindfulness nudge --------------------------- */

const MINDFUL_KEY = "lamplit.diary.mindful.v1";
const TWO_WEEKS = 14 * 24 * 60 * 60 * 1000;

const MINDFUL_PHRASES = [
  "“You do not have to be calm to be kind to yourself.” What's one small thing that steadied you this week?",
  "“Almost everything will work again if you unplug it for a few minutes — including you.” Where could you unplug today?",
  "“Progress is quiet.” What has quietly changed for you lately?",
  "“Feelings are visitors. Let them come and go.” Which one has been visiting most?",
  "“You are allowed to rest without earning it.” When did you last really rest?",
  "“Start where you are, use what you have.” What's the next tiny step you could take?",
  "“Breathe. You've handled harder days than this one.” What's weighing on you right now?",
  "“Comparison is a thief.” What would enough look like for you this fortnight?",
  "“Be gentle with yourself; you're doing the best you can with what you know.” What deserves a bit more kindness?",
  "“Attention is the rarest form of generosity.” What's worth your full attention today?",
];

export function getMindfulPhrase(now = Date.now()): string {
  const index = Math.floor(now / TWO_WEEKS) % MINDFUL_PHRASES.length;
  return MINDFUL_PHRASES[index]!;
}

/** Returns a phrase when at least two weeks have passed since the last nudge. */
export function dueMindfulPhrase(now = Date.now()): string | null {
  if (typeof window === "undefined") return null;
  let last = 0;
  try {
    last = Number(window.localStorage.getItem(storageKey(MINDFUL_KEY)) ?? 0) || 0;
  } catch {
    last = 0;
  }
  if (last === 0) {
    // First ever chat: don't wait two weeks, greet with one right away.
    return getMindfulPhrase(now);
  }
  return now - last >= TWO_WEEKS ? getMindfulPhrase(now) : null;
}

export function markMindfulShown(now = Date.now()) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(MINDFUL_KEY), String(now));
  } catch {
    // ignore
  }
}

const MINDFUL_NOTIFIED_KEY = "lamplit.diary.mindful.notified.v1";

/**
 * Phrase due for a device notification, tracked separately from the chat
 * nudge so each channel keeps its own two-week rhythm.
 */
export function dueMindfulNotification(now = Date.now()): string | null {
  if (typeof window === "undefined") return null;
  let last = 0;
  try {
    last = Number(window.localStorage.getItem(storageKey(MINDFUL_NOTIFIED_KEY)) ?? 0) || 0;
  } catch {
    last = 0;
  }
  if (last === 0) return getMindfulPhrase(now);
  return now - last >= TWO_WEEKS ? getMindfulPhrase(now) : null;
}

export function markMindfulNotified(now = Date.now()) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(MINDFUL_NOTIFIED_KEY), String(now));
  } catch {
    // ignore
  }
}

export async function markMindfulNotifiedInSupabase(
  userId: string,
  now = Date.now(),
): Promise<boolean> {
  const { error } = await supabase
    .from("user_settings")
    .upsert(
      {
        user_id: userId,
        mindful_last_notified: new Date(now).toISOString(),
      },
      { onConflict: "user_id" },
    );

  if (error) {
    console.error("Failed to sync mindful notification:", error);
    return false;
  }

  if (isActiveStorageUser(userId)) markMindfulNotified(now);

  return true;
}

export async function syncMindfulNotified(
  userId: string,
): Promise<void> {
  const { data, error } = await supabase
    .from("user_settings")
    .select("mindful_last_notified")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load mindful notification:", error);
    return;
  }

  if (!data?.mindful_last_notified || !isActiveStorageUser(userId)) return;
  const timestamp = new Date(data.mindful_last_notified).getTime();
  if (Number.isFinite(timestamp)) markMindfulNotified(timestamp);
}

export async function markMindfulShownInSupabase(
  userId: string,
  now = Date.now(),
): Promise<boolean> {
  const { error } = await supabase
    .from("user_settings")
    .upsert(
      {
        user_id: userId,
        mindful_last_shown: new Date(now).toISOString(),
      },
      { onConflict: "user_id" },
    );

  if (error) {
    console.error("Failed to sync mindful chat timestamp:", error);
    return false;
  }

  if (isActiveStorageUser(userId)) markMindfulShown(now);
  return true;
}


export async function syncMindfulShown(userId: string): Promise<void> {
  const { data, error } = await supabase
    .from("user_settings")
    .select("mindful_last_shown")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load mindful chat timestamp:", error);
    return;
  }

  if (!isActiveStorageUser(userId)) return;
  if (data?.mindful_last_shown) {
    const timestamp = new Date(data.mindful_last_shown).getTime();
    if (Number.isFinite(timestamp)) markMindfulShown(timestamp);
  }
}



/* ---------------------------------- data ---------------------------------- */

export function exportData(): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      name: getUserName(),
      pages: loadPages(),
      entries: loadEntries(),
      logs: loadLogs(),
      tasks: loadTasks(),
      trackers: getTrackers(),
      trackerProgress: getProgressMap(),
    },
    null,
    2,
  );
}

export function clearAllData() {
  if (typeof window === "undefined") return;
  for (const key of [
    STORAGE_KEY,
    LOG_KEY,
    TASK_KEY,
    REMINDER_KEY,
    NAME_KEY,
    PAGE_KEY,
    PAGE_MIGRATION_KEY,
    TRACKER_KEY,
    PROGRESS_KEY,
    MINDFUL_KEY,
    MINDFUL_NOTIFIED_KEY,
  ]) {
    try {
      window.localStorage.removeItem(storageKey(key));
    } catch {
      // ignore
    }
  }
}

/* --------------------------------- pages ---------------------------------- */

export type DiaryPage = {
  id: string;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  fontSize?: number;
  fontColor?: string;
};

const PAGE_KEY = "lamplit.diary.pages.v1";
const PAGE_MIGRATION_KEY = "lamplit.diary.pagesMigrated.v1";
const PAGE_CLOUD_MIGRATION_KEY = "lamplit.diary.pagesCloudMigrated.v1";

function loadPages(): DiaryPage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(PAGE_KEY));
    const parsed = raw ? JSON.parse(raw) : [];
    const pages: DiaryPage[] = Array.isArray(parsed) ? parsed : [];
    return migratePages(pages);
  } catch {
    return [];
  }
}

function migratePages(pages: DiaryPage[]): DiaryPage[] {
  try {
    if (window.localStorage.getItem(storageKey(PAGE_MIGRATION_KEY))) return pages;
    const legacy = loadEntries();
    const converted: DiaryPage[] = legacy.map((e) => ({
      id: `page-${e.id}`,
      title: prettyDate(e.date),
      content: e.content,
      createdAt: e.createdAt,
      updatedAt: e.createdAt,
    }));
    const merged = [...pages, ...converted];
    window.localStorage.setItem(storageKey(PAGE_KEY), JSON.stringify(merged));
    window.localStorage.setItem(storageKey(PAGE_MIGRATION_KEY), "1");
    return merged;
  } catch {
    return pages;
  }
}

function savePages(pages: DiaryPage[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(PAGE_KEY), JSON.stringify(pages));
  } catch {
    // ignore
  }
}

export function getPages(): DiaryPage[] {
  return loadPages().sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getPage(id: string): DiaryPage | undefined {
  return loadPages().find((p) => p.id === id);
}

export function createPage(title: string): DiaryPage {
  const pages = loadPages();
  const now = Date.now();
  const page: DiaryPage = {
    id: crypto.randomUUID(),
    title: title.trim() || prettyDate(todayKey()),
    content: "",
    createdAt: now,
    updatedAt: now,
  };
  pages.push(page);
  savePages(pages);
  return page;
}

export function updatePage(id: string, content: string): DiaryPage | undefined {
  let saved: DiaryPage | undefined;
  const pages = loadPages().map((p) => {
    if (p.id !== id) return p;
    saved = { ...p, content, updatedAt: Date.now() };
    return saved;
  });
  savePages(pages);
  return saved;
}

export function setPageFontSize(id: string, fontSize: number): DiaryPage | undefined {
  let saved: DiaryPage | undefined;
  const pages = loadPages().map((p) => {
    if (p.id !== id) return p;
    saved = { ...p, fontSize };
    return saved;
  });
  savePages(pages);
  return saved;
}

export function setPageFontColor(id: string, fontColor: string): DiaryPage | undefined {
  let saved: DiaryPage | undefined;
  const pages = loadPages().map((p) => {
    if (p.id !== id) return p;
    saved = { ...p, fontColor };
    return saved;
  });
  savePages(pages);
  return saved;
}

export function renamePage(id: string, title: string): DiaryPage | undefined {
  const clean = title.trim();
  let saved: DiaryPage | undefined;
  const pages = loadPages().map((p) => {
    if (p.id !== id) return p;
    saved = {
      ...p,
      title: clean || prettyDate(todayKey()),
      updatedAt: Date.now(),
    };
    return saved;
  });
  savePages(pages);
  return saved;
}

export function deletePage(id: string) {
  savePages(loadPages().filter((p) => p.id !== id));
}

function pageToRow(page: DiaryPage, userId: string) {
  return {
    id: page.id,
    user_id: userId,
    title: page.title,
    content: page.content,
    created_at: new Date(page.createdAt).toISOString(),
    updated_at: new Date(page.updatedAt).toISOString(),
    font_size: page.fontSize ?? null,
    font_color: page.fontColor ?? "#514338",
  };
}

function rowToPage(row: {
  id: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
  font_size: number | null;
  font_color?: string | null;
}): DiaryPage {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
    ...(row.font_size !== null ? { fontSize: row.font_size } : {}),
    ...(row.font_color ? { fontColor: row.font_color } : {}),
  };
}


export async function syncPages(userId: string): Promise<void> {
  const { data: remotePages, error } = await supabase
    .from("diary_pages")
    .select("*")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });

  if (error) {
    console.error("Failed to load diary pages:", JSON.stringify(error, null, 2));
    return;
  }

  // Legacy browser caches have no reliable account owner. Supabase is authoritative.
  if (!isActiveStorageUser(userId)) return;
  savePages((remotePages ?? []).map(rowToPage));
}

export async function syncPage(
  userId: string,
  page: DiaryPage,
): Promise<void> {
  const { error } = await supabase
    .from("diary_pages")
    .upsert(pageToRow(page, userId));

  if (error) {
    console.error("Failed to sync diary page:", error);
  }
}

export async function deletePageFromSupabase(
  userId: string,
  id: string,
): Promise<void> {
  const { error } = await supabase
    .from("diary_pages")
    .delete()
    .eq("id", id)
    .eq("user_id", userId);
  if (error) {
    console.error("Failed to delete diary page:", error);
  }
}

export function stamp(ts: number): string {
  const d = new Date(ts);
  const time = `${String(d.getHours()).padStart(2, "0")} : ${String(d.getMinutes()).padStart(
    2,
    "0",
  )}`;
  const key = formatDateKey(d);
  if (key === todayKey()) return `Today, ${time}`;
  return `${shortDate(key)}, ${time}`;
}

/* -------------------------------- trackers -------------------------------- */

export type Tracker = {
  id: string;
  name: string;
  unit: string;
  target: number;
  createdAt: number;
};

export type ProgressMap = Record<string, Record<string, number>>;
type TrackerRow = {
  id: string;
  user_id: string;
  name: string;
  unit: string;
  target: number | null;
  created_at: string;
};

function rowToTracker(row: TrackerRow): Tracker {
  return {
    id: row.id,
    name: row.name,
    unit: row.unit,
    target: row.target ?? 0,
    createdAt: new Date(row.created_at).getTime(),
  };
}

const TRACKER_KEY = "lamplit.diary.trackers.v1";
const PROGRESS_KEY = "lamplit.diary.trackerProgress.v1";
const TRACKER_MIGRATION_KEY = "lamplit.diary.trackersMigrated.v1";
const PROGRESS_MIGRATION_KEY = "lamplit.diary.progressMigrated.v1";

function readJSON<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey(key));
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, value: unknown) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(key), JSON.stringify(value));
  } catch {
    // ignore
  }
}

export function getTrackers(): Tracker[] {
  const list = readJSON<Tracker[]>(TRACKER_KEY, []);
  return Array.isArray(list) ? list : [];
}

export async function syncTrackers(userId: string): Promise<Tracker[]> {
  const { data, error } = await supabase
    .from("trackers")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Failed to load trackers:", error);
    return isActiveStorageUser(userId) ? getTrackers() : [];
  }

  const trackers = (data as TrackerRow[]).map(rowToTracker);
  if (isActiveStorageUser(userId)) writeJSON(TRACKER_KEY, trackers);
  return trackers;
}

export async function syncTasks(userId: string): Promise<Task[]> {
  const { data, error } = await supabase
    .from("tasks")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Failed to load tasks:", error);
    return isActiveStorageUser(userId) ? getTasks() : [];
  }

  const tasks = (data as TaskRow[]).map(rowToTask);
  if (isActiveStorageUser(userId)) saveTasks(tasks);
  return tasks;
}

export async function addTaskToSupabase(
  userId: string,
  title: string,
  dueAt: number | null,
): Promise<Task | null> {
  const { data, error } = await supabase
    .from("tasks")
    .insert({
      user_id: userId,
      title: title.trim(),
      due_at: dueAt ? new Date(dueAt).toISOString() : null,
      completed: false,
      completed_at: null,
      notified: [],
    })
    .select()
    .single();

  if (error) {
    console.error("Failed to add task:", error);
    return null;
  }

  const task = rowToTask(data as TaskRow);

  if (isActiveStorageUser(userId)) saveTasks([...getTasks(), task]);

  return task;
}

export async function updateTaskInSupabase(
  userId: string,
  id: string,
  patch: Partial<Omit<Task, "id">>,
): Promise<boolean> {
  const updates: Record<string, unknown> = {};

  if (patch.title !== undefined) updates["title"] = patch.title;

  if (patch.dueAt !== undefined) {
    updates["due_at"] = patch.dueAt
      ? new Date(patch.dueAt).toISOString()
      : null;
  }

  if (patch.completed !== undefined) {
    updates["completed"] = patch.completed;
  }

  if (patch.completedAt !== undefined) {
    updates["completed_at"] = patch.completedAt
      ? new Date(patch.completedAt).toISOString()
      : null;
  }

  if (patch.notified !== undefined) {
    updates["notified"] = patch.notified;
  }

  const { error } = await supabase
    .from("tasks")
    .update(updates)
    .eq("id", id)
    .eq("user_id", userId);

  if (error) {
    console.error("Failed to update task:", error);
    return false;
  }

  if (isActiveStorageUser(userId)) {
    const tasks = getTasks().map((task) =>
      task.id === id ? { ...task, ...patch } : task,
    );
    saveTasks(tasks);
  }

  return true;
}

export async function deleteTaskFromSupabase(
  userId: string,
  id: string,
): Promise<boolean> {
  const { error } = await supabase
    .from("tasks")
    .delete()
    .eq("id", id)
    .eq("user_id", userId);

  if (error) {
    console.error("Failed to delete task:", error);
    return false;
  }

  if (isActiveStorageUser(userId)) saveTasks(getTasks().filter((task) => task.id !== id));

  return true;
}

export async function migrateTasksToSupabase(
  userId: string,
): Promise<boolean> {
  // Legacy local task data has no reliable account owner. Never upload it
  // automatically to the currently signed-in account. The caller performs
  // the account-scoped Supabase sync immediately after this compatibility step.
  return true;
}

export function addTracker(name: string, target: number, unit: string): Tracker {
  const trackers = getTrackers();
  const tracker: Tracker = {
    id: `trk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim(),
    unit: unit.trim(),
    target: Math.max(1, Math.round(target) || 1),
    createdAt: Date.now(),
  };
  trackers.push(tracker);
  writeJSON(TRACKER_KEY, trackers);
  return tracker;
}

export async function addTrackerToSupabase(
  userId: string,
  name: string,
  target: number,
  unit: string,
): Promise<Tracker | null> {
  const { data, error } = await supabase
    .from("trackers")
    .insert({
      user_id: userId,
      name: name.trim(),
      unit: unit.trim(),
      target: Math.max(1, Math.round(target) || 1),
    })
    .select("*")
    .single();

  if (error) {
    console.error("Failed to add tracker:", error);
    return null;
  }

  const tracker = rowToTracker(data as TrackerRow);

  if (isActiveStorageUser(userId)) writeJSON(TRACKER_KEY, [...getTrackers(), tracker]);

  return tracker;
}

export function updateTrackerName(id: string, name: string) {
  const nextName = name.trim();
  if (!nextName) return;
  writeJSON(TRACKER_KEY, getTrackers().map((tracker) => tracker.id === id ? { ...tracker, name: nextName } : tracker));
}

export async function updateTrackerNameInSupabase(userId: string, id: string, name: string): Promise<boolean> {
  const nextName = name.trim();
  if (!nextName) return false;
  const { error } = await supabase
    .from("trackers")
    .update({ name: nextName })
    .eq("id", id)
    .eq("user_id", userId);
  if (error) {
    console.error("Failed to rename tracker:", error);
    return false;
  }
  if (isActiveStorageUser(userId)) updateTrackerName(id, nextName);
  return true;
}

export function updateTrackerDetails(id: string, name: string, target: number, unit: string) {
  const nextName = name.trim();
  if (!nextName) return;
  writeJSON(TRACKER_KEY, getTrackers().map((tracker) =>
    tracker.id === id
      ? { ...tracker, name: nextName, target: Math.max(1, Math.round(target) || 1), unit: unit.trim() }
      : tracker,
  ));
}

export async function updateTrackerDetailsInSupabase(
  userId: string, id: string, name: string, target: number, unit: string,
): Promise<boolean> {
  const nextName = name.trim();
  if (!nextName) return false;
  const updates = { name: nextName, target: Math.max(1, Math.round(target) || 1), unit: unit.trim() };
  const { error } = await supabase.from("trackers").update(updates).eq("id", id).eq("user_id", userId);
  if (error) {
    console.error("Failed to update tracker details:", error);
    return false;
  }
  if (isActiveStorageUser(userId)) updateTrackerDetails(id, updates.name, updates.target, updates.unit);
  return true;
}

export function deleteTracker(id: string) {
  writeJSON(
    TRACKER_KEY,
    getTrackers().filter((t) => t.id !== id),
  );
  const progress = getProgressMap();
  for (const date of Object.keys(progress)) {
    if (progress[date] && id in progress[date]) delete progress[date][id];
  }
  writeJSON(PROGRESS_KEY, progress);
}

export async function deleteTrackerFromSupabase(
  userId: string,
  id: string,
): Promise<boolean> {
  const { error } = await supabase
    .from("trackers")
    .delete()
    .eq("id", id)
    .eq("user_id", userId);

  if (error) {
    console.error("Failed to delete tracker:", error);
    return false;
  }

  if (!isActiveStorageUser(userId)) return true;

  writeJSON(
    TRACKER_KEY,
    getTrackers().filter((tracker) => tracker.id !== id),
  );

  const progress = getProgressMap();

  for (const date of Object.keys(progress)) {
    if (progress[date]) {
      delete progress[date][id];
    }
  }

  writeJSON(PROGRESS_KEY, progress);

  return true;
}

export function getProgressMap(): ProgressMap {
  const map = readJSON<ProgressMap>(PROGRESS_KEY, {});
  return map && typeof map === "object" ? map : {};
}

type TrackerProgressRow = {
  id: string;
  user_id: string;
  tracker_id: string;
  date: string;
  value: number;
};

export async function syncTrackerProgress(
  userId: string,
): Promise<ProgressMap> {
  const { data, error } = await supabase
    .from("tracker_progress")
    .select("*")
    .eq("user_id", userId);

  if (error) {
    console.error("Failed to load tracker progress:", error);
    return isActiveStorageUser(userId) ? getProgressMap() : {};
  }

  const progress: ProgressMap = {};
  for (const row of data as TrackerProgressRow[]) {
    const day = progress[row.date] ?? {};
    day[row.tracker_id] = Number(row.value);
    progress[row.date] = day;
  }

  if (isActiveStorageUser(userId)) writeJSON(PROGRESS_KEY, progress);
  return progress;
}

export async function migrateTrackersToSupabase(
  userId: string,
): Promise<boolean> {
  // Legacy tracker caches are not account-attributed. Never import them.
  // The caller loads this user's tracker and progress rows immediately after.
  return true;
}

export function getProgressFor(date: string): Record<string, number> {
  return getProgressMap()[date] ?? {};
}

export function setProgress(date: string, trackerId: string, value: number) {
  const map = getProgressMap();
  const day = { ...(map[date] ?? {}) };
  const next = Math.max(0, Math.round(value));
  if (next === 0) delete day[trackerId];
  else day[trackerId] = next;
  map[date] = day;
  writeJSON(PROGRESS_KEY, map);
}

export async function setProgressInSupabase(
  userId: string,
  date: string,
  trackerId: string,
  value: number,
): Promise<boolean> {
  const next = Math.max(0, Math.round(value));

  if (next === 0) {
    const { error } = await supabase
      .from("tracker_progress")
      .delete()
      .eq("user_id", userId)
      .eq("tracker_id", trackerId)
      .eq("date", date);

    if (error) {
      console.error("Failed to delete tracker progress:", error);
      return false;
    }
  } else {
    const { error } = await supabase
      .from("tracker_progress")
      .upsert(
        {
          user_id: userId,
          tracker_id: trackerId,
          date,
          value: next,
        },
        {
          onConflict: "user_id,tracker_id,date",
        },
      );

    if (error) {
      console.error("Failed to save tracker progress:", error);
      return false;
    }
  }

  if (isActiveStorageUser(userId)) setProgress(date, trackerId, next);
  return true;
}

export function bumpProgress(date: string, trackerId: string, delta: number) {
  const current = getProgressFor(date)[trackerId] ?? 0;
  setProgress(date, trackerId, current + delta);
}

export function shiftDateKey(dateKey: string, days: number): string {
  const d = new Date(dateKey + "T00:00:00");
  d.setDate(d.getDate() + days);
  return formatDateKey(d);
}

export function lastDays(dateKey: string, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(shiftDateKey(dateKey, -i));
  return out;
}
