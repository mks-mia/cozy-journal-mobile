import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { CalendarIcon,BookOpen,
  NotebookPen,
  Search,
  Pencil,
  ListChecks,
  MessageCircleHeart,
  ChartNoAxesColumnIncreasing, } from "lucide-react";
import {
  subscribeToPush,
  unsubscribeFromPush,
} from "@/lib/push-notifications";
import {
  getPages,
  getUserName,
  saveUserName,
  getPage,
  createPage,
  updatePage,
  setPageFontSize,
  setPageFontColor,
  renamePage,
  deletePage,
  syncPages,
  syncPage,
  deletePageFromSupabase,
  stamp,
  todayKey,
  prettyDate,
  shortDate,
  formatDateKey,
  getLogs,
  syncLogs,
  addLogToSupabase,
  addLog,
  deleteLogFromSupabase,
  deleteLog,
  syncTrackers,
  addTrackerToSupabase,
  addTracker,
  updateTrackerDetails,
  updateTrackerDetailsInSupabase,
  deleteTrackerFromSupabase,
  deleteTracker,
  syncTrackerProgress,
  setProgressInSupabase,
  setProgress,
  migrateTrackersToSupabase,
  getTrackers,
  getProgressMap,
  shiftDateKey,
  lastDays,
  getTasks,
  addTask,
  toggleTask,
  deleteTask,
  markNotified,
  syncTasks,
  addTaskToSupabase,
  updateTaskInSupabase,
  updateTask,
  deleteTaskFromSupabase,
  migrateTasksToSupabase,
  getReminderState,
  setReminderState,
  syncReminderState,
  setReminderStateInSupabase,
  syncMindfulNotified,
  dueMindfulNotification,
  markMindfulNotifiedInSupabase,
  markMindfulShownInSupabase,
  syncMindfulShown,
  setActiveStorageUser,
  type DiaryPage,
  type LogEntry,
  type Task,
  type Tracker,
  type ProgressMap,
} from "../lib/diary-store";

import {
  bucketTasks,
  dueNotifications,
  dueTime,
  parseDueInput,
  relativeDue,
  urgency,
} from "../lib/reminders";
import { FriendChat } from "../components/friend-chat";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import Auth from "../components/auth";
import { useAuth, useGuestMode } from "../components/auth";
import { createClient } from "../lib/supabase";

const supabase = createClient();

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Lamplit — Private Diary, Daily Log & Tasks" },

      {
        name: "description",
        content:
          "A calm, private space to write a little each day, log what happened, and keep deadlines in sight.",
      },

      {
        property: "og:title",
        content: "Lamplit — Private Diary, Daily Log & Tasks",
      },

      {
        property: "og:description",
        content:
          "Write your daily page, log the day as it happens, and get reminded before deadlines. A private space for your daily life.",
      },

      { property: "og:type", content: "website" },

      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),

  component: Index,
});

// function Index() {
//   return <DiaryApp />;
// }

function Index() {
  return (
    <Auth>
      <DiaryApp />
    </Auth>
  );
}

type View = "pages" | "page" | "log" | "tasks" | "friend" | "stats" | "settings";

function DiaryApp() {
  const user = useAuth();
  const isGuest = useGuestMode();
  const userId = user?.id ?? "";
  // Establish the account-specific storage namespace before any store reads.
  setActiveStorageUser(userId, isGuest);
  const name = user ? (user.user_metadata?.["name"] ?? user.email ?? "") : getUserName();
  const [view, setView] = useState<View>("pages");
  const [friendMounted, setFriendMounted] = useState(false);
  const [viewRestored, setViewRestored] = useState(false);
  const [mindfulSynced, setMindfulSynced] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideStep, setGuideStep] = useState(0);
  const [navScrolled, setNavScrolled] = useState(false);
  useEffect(() => {
    const handleScroll = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target && "scrollTop" in target) setNavScrolled(target.scrollTop > 0);
    };
    document.addEventListener("scroll", handleScroll, true);
    return () => document.removeEventListener("scroll", handleScroll, true);
  }, []);

  useEffect(() => {
    if (!userId && !isGuest) return;
    const guideKey = `lamplit.guide.seen.${userId || "guest"}`;
    if (localStorage.getItem(guideKey) !== "1") setGuideOpen(true);
  }, [userId, isGuest]);

  useEffect(() => {
    const savedTheme = localStorage.getItem("lamplit.theme");

    document.documentElement.classList.toggle(
      "dark",
      savedTheme === "dark",
    );
  }, []);
  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;

    if (!userId) {
      setReminderState({ enabled: false });
      setRemindersEnabled(false);
      return () => { cancelled = true; };
    }

    const loadReminderSetting = async () => {
      const state = await syncReminderState(userId);
      if (cancelled) return;
      setReminderState(state);
      setRemindersEnabled(state.enabled);
    };
    void loadReminderSetting();

    channel = supabase
      .channel(`user-settings-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_settings",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as { reminders_enabled?: boolean };
          if (typeof row.reminders_enabled !== "boolean") return;
          const state = { enabled: row.reminders_enabled };
          setReminderState(state);
          setRemindersEnabled(state.enabled);
          if (state.enabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
            void subscribeToPush(userId).catch((error) => {
              console.error("Push subscription could not be enabled:", error);
            });
          } else if (!state.enabled) {
            void unsubscribeFromPush(userId).catch((error) => {
              console.error("Push subscription could not be removed:", error);
            });
          }
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    setMindfulSynced(false);

    const loadMindfulNotification = async () => {
      if (userId) await syncMindfulNotified(userId);
      if (!cancelled) setMindfulSynced(true);
    };

    void loadMindfulNotification();

    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    const savedView = sessionStorage.getItem("lamplit.activeView");

    if (
      savedView === "pages" ||
      savedView === "log" ||
      savedView === "tasks" ||
      savedView === "friend" ||
      savedView === "stats" ||
      savedView === "settings"
    ) {
      setView(savedView);
      if (savedView === "friend") setFriendMounted(true);
    }

    setViewRestored(true);
  }, []);

  useEffect(() => {
    if (!viewRestored) return;

    sessionStorage.setItem("lamplit.activeView", view);
  }, [view, viewRestored]);

  const [openId, setOpenId] = useState<string | null>(null);
  const [, forceTick] = useState(0);
  const refresh = () => {
    forceTick((n) => n + 1);
    setAllTasks(getTasks());
  };
  
  const [hydrated, setHydrated] = useState(false);
  const [hydratedUserId, setHydratedUserId] = useState(userId);
  //const [name, setName] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [remindersEnabled, setRemindersEnabled] = useState(
    () => getReminderState().enabled,
  );
  const [allTasks, setAllTasks] = useState<Task[]>(() => getTasks());

  useEffect(() => {
    setRemindersEnabled(getReminderState().enabled);
    setAllTasks(getTasks());
    setHydratedUserId("");
    setHydrated(false);
  }, [userId, isGuest]);

  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;

    setAllTasks(userId ? [] : getTasks());
    if (!userId) return () => { cancelled = true; };

    const loadTasks = async () => {
      const migrated = await migrateTasksToSupabase(userId);

      if (!migrated || cancelled) return;

      const syncedTasks = await syncTasks(userId);

      if (cancelled) return;

      setAllTasks(syncedTasks);

      channel = supabase
        .channel(`tasks-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "tasks",
          },
          () => {
            void refreshTasks();
          },
        )
        .subscribe((status, error) => {
          console.log("Tasks realtime status:", status);
          if (error) {
            console.error("Tasks realtime error:", error);
          }
        });
    };

    const refreshTasks = async () => {
      const syncedTasks = await syncTasks(userId);

      if (cancelled) return;

      setAllTasks(syncedTasks);
    };

    void loadTasks();

    return () => {
      cancelled = true;

      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId]);
  //waits for the user's Supabase diary pages to load before displaying the diary.
  
  useEffect(() => {
    if (!userId) {
      setHydratedUserId(userId);
      setHydrated(true);
      return;
    }

    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;

    const refreshPages = async () => {
      if (userId) await syncPages(userId);

      if (!cancelled) {
        refresh();
      }
    };

    const loadPagesAndSubscribe = async () => {
      setHydrated(false);

      await syncPages(userId);

      if (cancelled) return;

      setHydratedUserId(userId);
      setHydrated(true);

      channel = supabase
        .channel(`diary-pages-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "diary_pages",
            filter: `user_id=eq.${userId}`,
          },
          () => {
            void refreshPages();
          },
        )
        .subscribe();
    };

    void loadPagesAndSubscribe();

    return () => {
      cancelled = true;

      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId]);
  if (!user && !isGuest) return null;


  // Read fresh every render — small data set, always in sync with storage.
  const pages = hydrated ? getPages() : [];
  const tasks = hydrated ? allTasks : [];
  const buckets = bucketTasks(tasks, now);
  const dueSoonCount = buckets.overdue.length + buckets.today.length;

  // Tick every minute so relative labels and reminders stay current.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Device notifications (opt-in) for tasks crossing a reminder threshold.
  useEffect(() => {
    if (!userId) return;
    if (typeof window === "undefined" || typeof Notification === "undefined") {
      return;
    }
    if (!getReminderState().enabled || Notification.permission !== "granted") {
      return;
    }
    const pending = dueNotifications(getTasks(), now);
    for (const { task, threshold } of pending) {
      try {
        new Notification(threshold === "due" ? "Deadline reached" : "Deadline coming up", {
          body:
            threshold === "due"
              ? `${task.title} — due now`
              : `${task.title} — ${relativeDue(task.dueAt!, now)}`,
          tag: `${task.id}-${threshold}`,
        });
      } catch {
        // notification blocked — in-app banner still covers it
      }
      markNotified(task.id, threshold);
      if (userId) void updateTaskInSupabase(userId, task.id, {
        notified: [...task.notified, threshold],
      });
    }

    // Fortnightly mindfulness nudge, on its own schedule from the chat one.
    if (mindfulSynced) {
      const phrase = dueMindfulNotification(now);
      if (phrase) {
        try {
          new Notification("A moment of mindfulness", {
            body: phrase,
            tag: "lamplit-mindful",
          });
        } catch {
          // notification blocked — the Friend chat still shows it
        }
        if (userId) void markMindfulNotifiedInSupabase(userId, now);
      }
    }
    if (pending.length > 0) refresh();
  }, [now,userId, mindfulSynced]);

  const openPage = (id: string) => {
    setOpenId(id);
    setView("page");
  };

  const go = (next: View) => {
    setOpenId(null);
    setView(next);
  };

  const finishGuide = () => {
    const guideKey = `lamplit.guide.seen.${userId || "guest"}`;
    localStorage.setItem(guideKey, "1");
    setGuideOpen(false);
    setGuideStep(0);
  };

  const nextGuideStep = () => {
    if (guideStep === 4) {
      finishGuide();
    } else {
      setGuideStep((step) => step + 1);
    }
  };

  const previousGuideStep = () => {
    setGuideStep((step) => Math.max(0, step - 1));
  };

  if (!hydrated || hydratedUserId !== userId) {
    return <div className="min-h-dvh bg-vellum" />;
  }

  const tab: "diary" | "log" | "tasks" | "friend" | "stats" =
    view === "log"
      ? "log"
      : view === "tasks"
        ? "tasks"
        : view === "friend"
          ? "friend"
          : view === "stats"
            ? "stats"
            : "diary";

  const open = openId ? getPage(openId) : undefined;

  return (
    <div className="relative min-h-dvh overflow-hidden bg-vellum text-ink font-sans">
      <div className="lamp" />
      <div className="absolute -left-24 -top-24 size-72 rounded-full bg-lamplight/15 blur-3xl animate-sheen" />
      <div
        className="absolute -right-16 top-40 size-64 rounded-full bg-vellum-deep/40 blur-3xl animate-sheen"
        style={{ animationDelay: "3s" }}
      />

      <div className={`relative z-10 mx-auto flex w-full max-w-[1600px] flex-col px-5 pb-28 pt-5 sm:px-6 lg:px-10 xl:px-12 2xl:px-16 ${view === "friend"
                                                                        ? "h-dvh min-h-0 overflow-hidden"
                                                                        : "min-h-dvh"
                                                                    }`}
      >
        <Header name={name} isGuest={isGuest} onHome={() => go("pages")} onSettings={() => go("settings")} />

        {remindersEnabled && !bannerDismissed && dueSoonCount > 0 && view !== "tasks" && (
          <DueBanner
            overdue={buckets.overdue.length}
            today={buckets.today.length}
            onOpen={() => go("tasks")}
            onDismiss={() => setBannerDismissed(true)}
          />
        )}

        {view === "log" ? (
          <LogView userId={userId} onChanged={refresh} />
        ) : view === "tasks" ? (
          <TasksView userId={userId} now={now} buckets={buckets} onChanged={refresh} />
        ) : view === "friend" ? (
          null
        ) : view === "stats" ? (
          <StatsView />
        ) : view === "settings" ? (
          <SettingsView
          name={name}
          remindersEnabled={remindersEnabled}
          onReminderChange={(enabled) => {
            setRemindersEnabled(enabled);
          }}
          onRename={async (value) => {
            if (isGuest) { saveUserName(value); refresh(); return; }
            const { error } = await supabase.auth.updateUser({ data: { name: value } });
            if (error) { console.error("Failed to update name:", error); return; }
            refresh();
          }}
          onLogout={async () => {
            if (isGuest) { localStorage.removeItem("lamplit.guestMode"); window.location.reload(); return; }
            const { error } = await supabase.auth.signOut();
            if (error) console.error("Failed to log out:", error);
          }}
          onBack={() => go("pages")}
        />
        ) : view === "page" && open ? (
          <PageView
            page={open}
            userId={userId}
            onBack={() => go("pages")}
            onChanged={refresh}
            onDeleted={() => go("pages")}
          />
        ) : (
          <PagesList
            pages={pages}
            onOpen={openPage}
            onCreate={(title) => {
              const created = createPage(title);
              openPage(created.id);
              if (userId) void syncPage(userId, created);
            }}
          />
        )}

        {friendMounted && (
          <div className={view === "friend" ? "relative flex min-h-0 flex-1 flex-col" : "hidden"}>
            <FriendChat key={userId || "guest"} name={name} />
          </div>
        )}

        <BottomNav
          tab={tab}
          isScrolled={navScrolled}
          taskBadge={remindersEnabled ? dueSoonCount : 0}
          guideStep={guideOpen ? guideStep : null}
          onDiary={() => go("pages")}
          onLog={() => go("log")}
          onTasks={() => go("tasks")}
          onFriend={() => {
            setFriendMounted(true);
            go("friend");
          }}
          onStats={() => go("stats")}
        />
        {guideOpen && (
          <GuidePopup
            isGuest={isGuest}
            step={guideStep}
            onNext={nextGuideStep}
            onBack={previousGuideStep}
            onSkip={finishGuide}
          />
        )}
      </div>
    </div>
  );
}

function Header({
  name,
  isGuest,
  onHome,
  onSettings,
}: {
  name: string;
  isGuest: boolean;
  onHome: () => void;
  onSettings: () => void;
}) {
  const initial = name.trim().charAt(0).toUpperCase() || "U";

  return (
    <header className="flex items-center justify-between">
      <button
        onClick={onHome}
        className="flex items-center gap-2.5 text-left"
        aria-label="Lamplit home"
      >
        <span className="grid size-9 place-items-center rounded-[12px] bg-ink text-vellum font-serif text-lg">
          L
        </span>

        <span className="leading-tight">
          <span className="block font-serif text-[19px] font-semibold tracking-tight">
            Lamplit
          </span>

          <span className="block max-w-[150px] truncate font-mono text-[9px] uppercase tracking-[0.22em] text-ink-soft">
            {name}&apos;s diary
          </span>
        </span>
      </button>

      <div className="flex items-center gap-2">
        {!isGuest && (
          <div className="grid size-9 place-items-center rounded-full bg-ink text-vellum font-serif text-sm font-semibold" aria-label={`Logged in as ${name}`} title={name}>
            {initial}
          </div>
        )}

        <button
          onClick={onSettings}
          className="grid size-10 place-items-center rounded-full bg-white/55 text-ink ring-1 ring-ink/10 backdrop-blur-md transition-colors hover:bg-white/85"
          aria-label="Settings"
        >
          <span className="grid gap-[3px]">
            <span className="block h-[2px] w-4 rounded-full bg-current" />
            <span className="block h-[2px] w-4 rounded-full bg-current opacity-60" />
            <span className="block h-[2px] w-4 rounded-full bg-current" />
          </span>
        </button>
      </div>
    </header>
  );
}

function DueBanner({
  overdue,
  today,
  onOpen,
  onDismiss,
}: {
  overdue: number;
  today: number;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const parts: string[] = [];
  if (overdue > 0) parts.push(`${overdue} overdue`);
  if (today > 0) parts.push(`${today} due today`);

  return (
    <div className="glass mt-3 flex items-center gap-3 rounded-[14px] px-4 py-3 ring-1 ring-lamplight/40">
      <span className="block size-2 shrink-0 rounded-full bg-lamplight" />
      <button onClick={onOpen} className="flex-1 text-left">
        <p className="font-sans text-[13px] font-medium text-ink">{parts.join(" · ")}</p>
        <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-ink-soft">
          tap to open tasks
        </p>
      </button>
      <button
        onClick={onDismiss}
        className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft"
        aria-label="Dismiss reminder"
      >
        Hide
      </button>
    </div>
  );
}

function PageTitle({ eyebrow, title, meta }: { eyebrow: string; title: string; meta?: string }) {
  return (
    <section className="mt-5 animate-fade-up">
      <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-lamplight">{eyebrow}</p>
      <div className="mt-1.5 flex flex-wrap items-end justify-between gap-2">
        <h1 className="font-serif text-[32px] font-semibold leading-none tracking-tight text-balance">
          {title}
        </h1>
        {meta && <p className="font-mono text-[11px] text-ink-soft">{meta}</p>}
      </div>
    </section>
  );
}

// function LogView({ onChanged }: { onChanged: () => void }) {
function LogView({userId,onChanged,}: {userId: string;onChanged: () => void;}) {
  const [text, setText] = useState("");
  const [date, setDate] = useState(() => todayKey());
  const [addingTracker, setAddingTracker] = useState(false);
  const [tName, setTName] = useState("");
  const [tTarget, setTTarget] = useState("");
  const [tUnit, setTUnit] = useState("");
  const [editingTrackerId, setEditingTrackerId] = useState<string | null>(null);
  const [editingTrackerName, setEditingTrackerName] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [trackerSearchOpen, setTrackerSearchOpen] = useState(false);
  const [trackerSearchQuery, setTrackerSearchQuery] = useState("");
  const [editingTrackerTarget, setEditingTrackerTarget] = useState("1");
  const [editingTrackerUnit, setEditingTrackerUnit] = useState("");

  const today = todayKey();
  const [allLogs, setAllLogs] = useState<LogEntry[]>(() => getLogs());
  const logs = allLogs.filter((l) => l.date === date);
  const visibleLogs = searchQuery.trim()
    ? allLogs.filter((l) => `${l.content} ${l.date}`.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : logs;
  const [allTrackers, setAllTrackers] = useState<Tracker[]>(() => getTrackers());
  const [allProgress, setAllProgress] = useState<ProgressMap>(() => getProgressMap());

  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    setAllLogs(userId ? [] : getLogs());

    const loadLogs = async () => {
      const syncedLogs = userId ? await syncLogs(userId) : getLogs();

      if (cancelled) return;

      setAllLogs(syncedLogs);

      if (!userId) return;
      channel = supabase
        .channel(`daily-logs-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "daily_logs",
          },
          () => {
            void syncLogs(userId).then((updatedLogs) => {
              if (!cancelled) {
                setAllLogs(updatedLogs);
              }
            });
          },
        )
        .subscribe((status, error) => {
          console.log("Daily logs realtime status:", status);
          if (error) {
            console.error("Daily logs realtime error:", error);
          }
        });
    };

    void loadLogs();

    return () => {
      cancelled = true;

      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId]);


  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | undefined;
    setAllTrackers(userId ? [] : getTrackers());
    setAllProgress(userId ? {} : getProgressMap());

    if (!userId) return () => { cancelled = true; };

    const loadTrackers = async () => {
      const migrated = await migrateTrackersToSupabase(userId);

      if (!migrated || cancelled) return;

      const [syncedTrackers, syncedProgress] = await Promise.all([
        syncTrackers(userId),
        syncTrackerProgress(userId),
      ]);

      if (cancelled) return;

      setAllTrackers(syncedTrackers);
      setAllProgress(syncedProgress);

      channel = supabase
        .channel(`trackers-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "trackers",
          },
          () => {
            void refreshTrackers();
          },
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "tracker_progress",
          },
          () => {
            void refreshTrackers();
          },
        )
        .subscribe((status, error) => {
          console.log("Trackers realtime status:", status);
          if (error) {
            console.error("Trackers realtime error:", error);
          }
        });
    };

    const refreshTrackers = async () => {
      const [syncedTrackers, syncedProgress] = await Promise.all([
        syncTrackers(userId),
        syncTrackerProgress(userId),
      ]);

      if (cancelled) return;

      setAllTrackers(syncedTrackers);
      setAllProgress(syncedProgress);
    };

    void loadTrackers();

    return () => {
      cancelled = true;

      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId]);

  const trackers = allTrackers;
  const filteredTrackers = trackers.filter((tracker) =>
    tracker.name.toLowerCase().includes(trackerSearchQuery.trim().toLowerCase()),
  );
  const progress = allProgress[date] ?? {};
  const week = lastDays(date, 7);
  const progressMap = allProgress;
  const canAdd = text.trim().length > 0;

  const submit = async () => {
    if (!canAdd) return;

    const entry = userId ? await addLogToSupabase(userId, text.trim(), date) : addLog(text.trim(), date);

    if (!entry) return;

    setAllLogs((current) => [entry, ...current]);
    setText("");
    onChanged();
  };

  const saveTrackerDetails = async (tracker: Tracker) => {
    const nextName = editingTrackerName.trim();
    const nextTarget = Math.max(1, Math.round(Number(editingTrackerTarget) || 1));
    const nextUnit = editingTrackerUnit.trim();
    if (!nextName) return;
    const saved = userId
      ? await updateTrackerDetailsInSupabase(userId, tracker.id, nextName, nextTarget, nextUnit)
      : (updateTrackerDetails(tracker.id, nextName, nextTarget, nextUnit), true);
    if (saved) {
      setAllTrackers((current) => current.map((item) =>
        item.id === tracker.id ? { ...item, name: nextName, target: nextTarget, unit: nextUnit } : item,
      ));
      setEditingTrackerId(null);
      setEditingTrackerName("");
      setEditingTrackerTarget("1");
      setEditingTrackerUnit("");
      onChanged();
    }
  };

  const submitTracker = async () => {
    if (!tName.trim()) return;

    const tracker = userId ? await addTrackerToSupabase(
      userId,
      tName.trim(),
      Number(tTarget) || 1,
      tUnit.trim(),
    ) : addTracker(tName.trim(), Number(tTarget) || 1, tUnit.trim());

    if (!tracker) return;

    setAllTrackers((current) => [...current, tracker]);

    setTName("");
    setTTarget("");
    setTUnit("");
    setAddingTracker(false);
    onChanged();
  };

  const done = trackers.filter((t) => (progress[t.id] ?? 0) >= t.target).length;

  return (
    <>
      <PageTitle
        eyebrow="Daily log"
        title={date === today ? "Today" : shortDate(date)}
        meta={`${done}/${trackers.length} done`}
      />

      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          onClick={() => setDate(shiftDateKey(date, -1))}
          aria-label="Previous day"
          className="glass rounded-full px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-ink-soft ring-1 ring-white/70"
        >
          &larr; Prev
        </button>

        <Popover>
          <PopoverTrigger asChild>
            <button
              aria-label="Pick a date"
              className="glass flex items-center gap-2 rounded-full px-4 py-2 ring-1 ring-white/70"
            >
              <CalendarIcon className="size-4 text-ink-soft" />
              <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-soft">
                {date === today ? "Today" : shortDate(date)}
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="center">
            <Calendar
              mode="single"
              selected={new Date(date + "T00:00:00")}
              onSelect={(d) => {
                if (d) setDate(formatDateKey(d));
              }}
              disabled={(d) => d > new Date(today + "T00:00:00")}
              initialFocus
              className={cn("p-3 pointer-events-auto")}
            />
          </PopoverContent>
        </Popover>

        <button
          onClick={() => setDate(shiftDateKey(date, 1))}
          disabled={date >= today}
          aria-label="Next day"
          className="glass rounded-full px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-ink-soft ring-1 ring-white/70 disabled:opacity-30"
        >
          Next &rarr;
        </button>
      </div>

      {date !== today && (
        <button
          onClick={() => setDate(today)}
          className="mx-auto mt-2 block font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight"
        >
          Jump to today
        </button>
      )}

      <section className="mt-4 flex-1 min-h-0 overflow-y-auto pb-2">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight">Tracked actions</p>
          <button type="button" onClick={() => { setTrackerSearchOpen((open) => !open); setTrackerSearchQuery(""); }}
            aria-label={trackerSearchOpen ? "Close action search" : "Search action titles"}
            className="grid size-8 place-items-center rounded-full bg-white/60 text-ink-soft ring-1 ring-ink/10 hover:text-ink">
            <Search className="size-4" />
          </button>
        </div>
        {trackerSearchOpen && (
          <input autoFocus value={trackerSearchQuery} onChange={(event) => setTrackerSearchQuery(event.target.value)}
            placeholder="Search action titles…" aria-label="Search action titles"
            className="mt-2 w-full rounded-xl bg-white/70 px-4 py-2.5 font-sans text-[13px] text-ink ring-1 ring-ink/10 placeholder:text-ink-soft/60 focus:outline-none focus:ring-2 focus:ring-lamplight/40" />
        )}

        <div className="mt-3">
          {addingTracker ? (
            <form
              className="glass rounded-[14px] p-3 ring-1 ring-white/70"
              onSubmit={(e) => {
                e.preventDefault();
                submitTracker();
              }}
            >
              <input
                value={tName}
                onChange={(e) => setTName(e.target.value)}
                placeholder="Action — e.g. Drink water"
                aria-label="Action name"
                className="w-full bg-transparent px-1 font-serif text-[16px] font-medium text-ink placeholder:text-ink-soft/50 focus:outline-none"
              />
              <div className="mt-2.5 flex items-center gap-2 border-t border-line pt-2.5">
                <input
                  value={tTarget}
                  onChange={(e) => setTTarget(e.target.value)}
                  inputMode="numeric"
                  placeholder="8"
                  aria-label="Daily target"
                  className="w-14 bg-transparent px-1 font-mono text-[12px] text-ink placeholder:text-ink-soft/50 focus:outline-none"
                />
                <input
                  value={tUnit}
                  onChange={(e) => setTUnit(e.target.value)}
                  placeholder="glasses"
                  aria-label="Unit (optional)"
                  className="min-w-0 flex-1 bg-transparent px-1 font-mono text-[12px] text-ink placeholder:text-ink-soft/50 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-full bg-ink px-4 py-2 font-sans text-[13px] font-medium text-vellum"
                >
                  Save
                </button>
              </div>
            </form>
          ) : (
            <button
              onClick={() => setAddingTracker(true)}
              className="glass w-full rounded-[14px] px-4 py-3 text-left font-mono text-[11px] uppercase tracking-[0.16em] text-ink-soft ring-1 ring-white/70"
            >
              + Track a daily action
            </button>
          )}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 xl:grid-cols-2">
          {trackers.length === 0 && !addingTracker && (
            <p className="font-sans text-[13px] leading-relaxed text-ink-soft">
              Add something you want to keep up daily — water glasses, pages read, minutes walked —
              and count it off each day.
            </p>
          )}

          {filteredTrackers.length === 0 && trackers.length > 0 && (
            <p className="font-sans text-[13px] text-ink-soft">No action titles match your search.</p>
          )}
          {filteredTrackers.map((t) => {
            const value = progress[t.id] ?? 0;
            const pct = Math.min(100, Math.round((value / t.target) * 100));
            return (
              <div key={t.id} className="glass rounded-[14px] px-4 py-3 ring-1 ring-white/70">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    {editingTrackerId === t.id ? (
                      <form onSubmit={(event) => { event.preventDefault(); void saveTrackerDetails(t); }} className="space-y-2">
                        <input autoFocus value={editingTrackerName} onChange={(event) => setEditingTrackerName(event.target.value)}
                          aria-label={`Action title for ${t.name}`}
                          className="w-full rounded-lg bg-white/70 px-2 py-1.5 font-sans text-[16px] font-extrabold tracking-tight text-ink ring-1 ring-ink/15 focus:outline-none" />
                        <div className="flex items-center gap-2">
                          <label className="font-mono text-[9px] uppercase text-ink-soft">Goal</label>
                          <input type="number" min="1" step="1" value={editingTrackerTarget}
                            onChange={(event) => setEditingTrackerTarget(event.target.value)}
                            aria-label={`Goal for ${t.name}`}
                            className="w-20 rounded-lg bg-white/70 px-2 py-1.5 font-mono text-[12px] text-ink ring-1 ring-ink/15 focus:outline-none" />
                          <input value={editingTrackerUnit} onChange={(event) => setEditingTrackerUnit(event.target.value)}
                            aria-label={`Goal unit for ${t.name}`} placeholder="unit"
                            className="min-w-0 flex-1 rounded-lg bg-white/70 px-2 py-1.5 font-mono text-[12px] text-ink ring-1 ring-ink/15 focus:outline-none" />
                        </div>
                        <div className="flex items-center gap-3">
                          <button type="submit" disabled={!editingTrackerName.trim()} className="rounded-full bg-ink px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-vellum disabled:opacity-40">Save changes</button>
                          <button type="button" onClick={() => { setEditingTrackerId(null); setEditingTrackerName(""); }}
                            className="font-mono text-[10px] uppercase text-ink-soft">Cancel</button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex items-center gap-2">
                        <p className="truncate font-sans text-[18px] font-extrabold tracking-tight text-ink">{t.name}</p>
                        <button type="button" onClick={() => {
                          setEditingTrackerId(t.id);
                          setEditingTrackerName(t.name);
                          setEditingTrackerTarget(String(t.target));
                          setEditingTrackerUnit(t.unit);
                        }} aria-label={`Edit action ${t.name} and its goal`} className="shrink-0 text-ink-soft hover:text-ink">
                          <Pencil className="size-3.5" />
                        </button>
                      </div>
                    )}
                    <p className="font-mono text-[10px] text-ink-soft">
                      {value} / {t.target}
                      {t.unit ? ` ${t.unit}` : ""} · {pct}%
                    </p>
                  </div>
                  <button
                    onClick={async () => {
                      const current = progress[t.id] ?? 0;
                      const next = Math.max(0, current - 1);
                      const saved = userId ? await setProgressInSupabase(
                        userId,
                        date,
                        t.id,
                        next,
                      ) : (setProgress(date, t.id, next), true);
                      if (saved) {
                        setAllProgress((currentMap) => ({
                          ...currentMap,
                          [date]: {
                            ...(currentMap[date] ?? {}),
                            ...(next === 0 ? {} : { [t.id]: next }),
                          },
                        }));
                        onChanged();
                      }
                    }}
                    aria-label={`Remove one from ${t.name}`}
                    title={`Decrease ${t.name} by one`}
                    className="grid size-8 place-items-center rounded-full bg-white/70 font-sans text-[16px] text-ink ring-1 ring-ink/10 transition-colors hover:bg-[#F2D9D5] hover:text-[#8C3D36] active:bg-[#DCA9A2] active:text-[#64251F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A85D54]/50"
                  >
                    &minus;
                  </button>
                  <button
                    onClick={async () => {
                      const current = progress[t.id] ?? 0;
                      const next = current + 1;

                      const saved = userId ? await setProgressInSupabase(
                        userId,
                        date,
                        t.id,
                        next,
                      ) : (setProgress(date, t.id, next), true);
                      if (saved) {
                        setAllProgress((currentMap) => ({
                          ...currentMap,
                          [date]: {
                            ...(currentMap[date] ?? {}),
                            [t.id]: next,
                          },
                        }));
                        onChanged();
                      }
                    }}
                    aria-label={`Add one to ${t.name}`}
                    title={`Increase ${t.name} by one`}
                    className="grid size-8 place-items-center rounded-full bg-ink font-sans text-[16px] text-vellum transition-colors hover:bg-[#5D3D72] active:bg-[#3F2850] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#76518D]/60"
                  >
                    +
                  </button>
                </div>

                <div className="mt-2.5 h-[6px] overflow-hidden rounded-full bg-ink/10">
                  <div
                    className="h-full rounded-full bg-lamplight transition-[width] duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="mt-2.5 flex items-end justify-between gap-1">
                  {week.map((d) => {
                    const v = progressMap[d]?.[t.id] ?? 0;
                    const h = Math.max(3, Math.min(24, Math.round((v / t.target) * 24)));
                    return (
                      <span key={d} className="flex flex-1 flex-col items-center gap-1">
                        <span
                          className={`block w-full rounded-[3px] ${
                            v >= t.target ? "bg-lamplight" : "bg-ink/20"
                          }`}
                          style={{ height: `${h}px` }}
                          title={`${shortDate(d)}: ${v}`}
                        />
                        <span className="font-mono text-[8px] text-ink-soft">
                          {shortDate(d).slice(0, 2)}
                        </span>
                      </span>
                    );
                  })}
                </div>

                <button
                  onClick={async () => {
                    const deleted = userId ? await deleteTrackerFromSupabase(userId, t.id) : (deleteTracker(t.id), true);

                    if (deleted) {
                      setAllTrackers((current) =>
                        current.filter((tracker) => tracker.id !== t.id)
                      );

                      setAllProgress((currentMap) => {
                        const updated = { ...currentMap };

                        for (const day of Object.keys(updated)) {
                          if (updated[day]) {
                            const updatedDay = { ...updated[day] };
                            delete updatedDay[t.id];
                            updated[day] = updatedDay;
                          }
                        }

                        return updated;
                      });

                      onChanged();
                    }
                  }}
                  className="mt-2 font-mono text-[9px] uppercase tracking-[0.16em] text-ink-soft"
                  aria-label={`Delete tracker ${t.name}`}
                >
                  Remove action
                </button>
              </div>
            );
          })}


        </div>

        <div className="mt-5 flex items-center justify-between gap-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight">Notes</p>
          <button type="button" onClick={() => { setSearchOpen((open) => !open); setSearchQuery(""); }} aria-label={searchOpen ? "Close log search" : "Search action log"} className="grid size-9 place-items-center rounded-full bg-white/60 text-ink-soft ring-1 ring-ink/10 hover:text-ink"><Search className="size-4" /></button>
        </div>
        {searchOpen && (
          <input autoFocus value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search all action notes…" aria-label="Search action log" className="mt-2 w-full rounded-xl bg-white/70 px-4 py-3 font-sans text-[14px] text-ink ring-1 ring-ink/10 placeholder:text-ink-soft/60 focus:outline-none focus:ring-2 focus:ring-lamplight/40" />
        )}

        <form
          className="mt-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="glass flex items-center gap-2 rounded-[16px] p-2 pl-4 ring-1 ring-white/70">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Anything at all…"
              aria-label="New log item"
              className="min-w-0 flex-1 bg-transparent font-serif text-[17px] font-medium text-ink placeholder:text-ink-soft/50 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!canAdd}
              className="rounded-full bg-ink px-4 py-2.5 font-sans text-[13px] font-medium text-vellum transition-opacity disabled:opacity-30"
            >
              Add
            </button>
          </div>
        </form>

        <div className="mt-3 space-y-2">
          {visibleLogs.length === 0 ? (
            <p className="font-sans text-[13px] leading-relaxed text-ink-soft">
              {searchQuery.trim() ? "No matching action notes found." : "Nothing logged on this day yet."}
            </p>
          ) : (
            visibleLogs.map((l) => (
              <div
                key={l.id}
                className="glass flex items-start gap-3 rounded-[14px] px-4 py-3 ring-1 ring-white/70"
              >
                <div className="mt-[3px] shrink-0 text-left">
                  <p className="font-mono text-[10px] text-ink-soft">{l.time}</p>
                  {searchQuery.trim() && <p className="mt-1 font-mono text-[9px] text-ink-soft/70">{shortDate(l.date)}</p>}
                </div>
                <p className="flex-1 whitespace-pre-wrap font-serif text-[16px] font-medium leading-snug text-ink">
                  {l.content}
                </p>
                <button
                  onClick={async () => {
                    const deleted = userId ? await deleteLogFromSupabase(userId, l.id) : (deleteLog(l.id), true);
                    if (deleted) {
                      setAllLogs((current) =>
                        current.filter((log) => log.id !== l.id)
                      );
                      onChanged();
                    }
                  }}
                  className="shrink-0 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft"
                  aria-label={`Delete log ${l.content}`}
                >
                  Del
                </button>
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}

function TasksView({
  userId,
  now,
  buckets,
  onChanged,
}: {
  userId: string;
  now: number;
  buckets: ReturnType<typeof bucketTasks>;
  onChanged: () => void;
}) {
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const due = dueDate? `${dueDate}T${dueTime || "23:59"}`: "";
  const [showDone, setShowDone] = useState(false);
  const [taskLayout, setTaskLayout] = useState<"solid" | "floating">(() => {
    try { return localStorage.getItem("lamplit.tasks.layout") === "floating" ? "floating" : "solid"; }
    catch { return "solid"; }
  });
  const canAdd = title.trim().length > 0;
  const openTasks = [...buckets.overdue, ...buckets.today, ...buckets.upcoming, ...buckets.someday];

  const submit = async () => {
    if (!canAdd) return;

    const task = userId ? await addTaskToSupabase(
      userId,
      title.trim(),
      parseDueInput(due),
    ) : addTask(title.trim(), parseDueInput(due));

    if (!task) return;

    setTitle("");
    setDueDate("");
    setDueTime("");
    onChanged();
  };

  const open =
    buckets.overdue.length +
    buckets.today.length +
    buckets.upcoming.length +
    buckets.someday.length;

  return (
    <>
      <PageTitle eyebrow="To do" title="Tasks" meta={`${open} open`} />

      <form
        className="mt-4 w-full xl:mx-auto xl:w-[70%]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="glass rounded-[16px] p-3 ring-1 ring-white/70">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What needs doing?"
            aria-label="New task"
            className="w-full bg-transparent px-1 font-serif text-[17px] font-medium text-ink placeholder:text-ink-soft/50 focus:outline-none"
          />
          <div className="mt-2.5 flex items-center gap-2 border-t border-line pt-2.5">
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              aria-label="Deadline date (optional)"
              className="min-w-0 flex-1 w-full rounded-[10px] bg-white/50 px-2.5 py-2 font-mono text-[11px] text-ink ring-1 ring-ink/10 focus:outline-none focus:ring-2 focus:ring-lamplight/50"
            />

            <input
              type="time"
              value={dueTime}
              onChange={(e) => setDueTime(e.target.value)}
              aria-label="Deadline time (optional)"
              className="min-w-0 flex-1 w-full rounded-[10px] bg-white/50 px-2.5 py-2 font-mono text-[11px] text-ink ring-1 ring-ink/10 focus:outline-none focus:ring-2 focus:ring-lamplight/50"
            />
            <button
              type="submit"
              disabled={!canAdd}
              className="rounded-full bg-ink px-4 py-2.5 font-sans text-[13px] font-medium text-vellum transition-opacity disabled:opacity-30"
            >
              Add
            </button>
          </div>
        </div>
      </form>

      <div className="mt-4 flex items-center justify-between gap-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">Task display</p>
        <div className="inline-flex rounded-full bg-white/45 p-1 ring-1 ring-ink/10">
          {(["solid", "floating"] as const).map((mode) => (
            <button key={mode} type="button" onClick={() => { setTaskLayout(mode); try { localStorage.setItem("lamplit.tasks.layout", mode); } catch {} }}
              aria-pressed={taskLayout === mode}
              className={`rounded-full px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] transition-colors ${taskLayout === mode ? "bg-ink text-vellum shadow-sm" : "text-ink-soft hover:text-ink"}`}>
              {mode}
            </button>
          ))}
        </div>
      </div>
      <section className={`mt-3 flex-1 min-h-0 overflow-y-auto pb-2 ${taskLayout === "floating" ? "xl:overflow-hidden" : ""}`}>
        {open === 0 && buckets.done.length === 0 ? (
          <EmptyCard
            title="Nothing on the list"
            body="Add a task above. Give it a deadline and Lamplit will nudge you as it draws closer."
          />
        ) : (
          <>
            {taskLayout === "floating" ? (
              <>
                <div className="hidden space-y-4">
                  <TaskGroup label="Overdue" tasks={buckets.overdue} now={now} userId={userId} onChanged={onChanged} />
                  <TaskGroup label="Today" tasks={buckets.today} now={now} userId={userId} onChanged={onChanged} />
                  <TaskGroup label="Upcoming" tasks={buckets.upcoming} now={now} userId={userId} onChanged={onChanged} />
                  <TaskGroup label="No deadline" tasks={buckets.someday} now={now} userId={userId} onChanged={onChanged} />
                </div>
                <div className="block h-full">
                  <FloatingTasks tasks={openTasks} now={now} userId={userId} onChanged={onChanged} />
                </div>
              </>
            ) : (
              <div className="space-y-4">
                <TaskGroup label="Overdue" tasks={buckets.overdue} now={now} userId={userId} onChanged={onChanged} />
                <TaskGroup label="Today" tasks={buckets.today} now={now} userId={userId} onChanged={onChanged} />
                <TaskGroup label="Upcoming" tasks={buckets.upcoming} now={now} userId={userId} onChanged={onChanged} />
                <TaskGroup label="No deadline" tasks={buckets.someday} now={now} userId={userId} onChanged={onChanged} />
              </div>
            )}
            {buckets.done.length > 0 && (
              <div className="mt-4">
                <button
                  onClick={() => setShowDone((v) => !v)}
                  className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft"
                >
                  Completed ({buckets.done.length}) {showDone ? "−" : "+"}
                </button>
                {showDone && (
                  <div className="mt-2 space-y-2">
                    {buckets.done.map((t) => (
                      <TaskRow key={t.id} task={t} now={now} userId={userId} onChanged={onChanged} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

function FloatingTasks({ tasks, now, userId, onChanged }: { tasks: Task[]; now: number; userId: string; onChanged: () => void }) {
  const arenaRef = useRef<HTMLDivElement | null>(null);
  const [burst, setBurst] = useState<{ id: number; x: number; y: number } | null>(null);
  const [poppedTaskId, setPoppedTaskId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burstTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const arena = arenaRef.current;
    if (!arena || !tasks.length) return;
    let frame = 0;
    let previous = 0;
    let width = arena.clientWidth;
    let height = arena.clientHeight;
    const nodes = new Map<string, HTMLElement>();
    const mobileMotionBoost = window.matchMedia("(pointer: coarse)").matches ? 1.5 : 1;
    const bodies = tasks.map((task, i) => {
      const node = arena.querySelector<HTMLElement>(`[data-floating-task="${task.id}"]`);
      if (node) nodes.set(task.id, node);
      const size = node ? Math.max(node.offsetWidth, node.offsetHeight) : 136;
      return {
        id: task.id,
        x: Math.random() * Math.max(1, width - size),
        y: Math.random() * Math.max(1, height - size),
        vx: (i % 2 ? -1 : 1) * (0.55 + Math.random() * 0.55) * mobileMotionBoost,
        vy: (i % 3 ? 1 : -1) * (0.5 + Math.random() * 0.55) * mobileMotionBoost,
        size,
        dragging: false,
      };
    });
    const dragCleanups: Array<() => void> = [];
    for (const body of bodies) {
      const node = nodes.get(body.id);
      if (!node) continue;
      node.style.touchAction = "none";
      node.style.cursor = "grab";
      const onPointerDown = (event: PointerEvent) => {
        if (event.target instanceof Element && event.target.closest("button")) return;
        event.preventDefault();
        body.dragging = true;
        body.vx = 0;
        body.vy = 0;
        node.style.cursor = "grabbing";
        node.setPointerCapture(event.pointerId);
      };
      const onPointerMove = (event: PointerEvent) => {
        if (!body.dragging) return;
        const rect = arena.getBoundingClientRect();
        body.x = Math.max(0, Math.min(width - body.size, event.clientX - rect.left - body.size / 2));
        body.y = Math.max(0, Math.min(height - body.size, event.clientY - rect.top - body.size / 2));
        node.style.transform = `translate3d(${body.x}px, ${body.y}px, 0)`;
      };
      const onPointerUp = () => {
        if (!body.dragging) return;
        body.dragging = false;
        node.style.cursor = "grab";
        body.vx = (Math.random() < 0.5 ? -1 : 1) * 0.55;
        body.vy = (Math.random() < 0.5 ? -1 : 1) * 0.5;
      };
      node.addEventListener("pointerdown", onPointerDown);
      node.addEventListener("pointermove", onPointerMove);
      node.addEventListener("pointerup", onPointerUp);
      node.addEventListener("pointercancel", onPointerUp);
      dragCleanups.push(() => {
        node.removeEventListener("pointerdown", onPointerDown);
        node.removeEventListener("pointermove", onPointerMove);
        node.removeEventListener("pointerup", onPointerUp);
        node.removeEventListener("pointercancel", onPointerUp);
      });
    }
    const resizeArena = () => {
      width = arena.clientWidth;
      height = arena.clientHeight;
      for (const body of bodies) {
        body.x = Math.max(0, Math.min(Math.max(0, width - body.size), body.x));
        body.y = Math.max(0, Math.min(Math.max(0, height - body.size), body.y));
      }
    };
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resizeArena) : null;
    resizeObserver?.observe(arena);
    window.addEventListener("resize", resizeArena);
    const tick = (time: number) => {
      if (document.hidden) {
        previous = time;
        frame = requestAnimationFrame(tick);
        return;
      }
      const delta = previous ? Math.min(2, (time - previous) / 16.67) : 1;
      previous = time;
      if (arena.clientWidth !== width || arena.clientHeight !== height) {
        width = arena.clientWidth;
        height = arena.clientHeight;
      }
      for (const body of bodies) {
        const node = nodes.get(body.id);
        if (!node) continue;
        body.size = Math.max(node.offsetWidth, node.offsetHeight);
        if (body.dragging) continue;
        body.x += body.vx * delta;
        body.y += body.vy * delta;
        if (body.x <= 0 || body.x + body.size >= width) {
          body.vx *= -1;
          body.x = Math.max(0, Math.min(width - body.size, body.x));
        }
        if (body.y <= 0 || body.y + body.size >= height) {
          body.vy *= -1;
          body.y = Math.max(0, Math.min(height - body.size, body.y));
        }
      }
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const a = bodies[i]!;
          const b = bodies[j]!;
          if (a.dragging || b.dragging) continue;
          const dx = b.x + b.size / 2 - (a.x + a.size / 2);
          const dy = b.y + b.size / 2 - (a.y + a.size / 2);
          const distance = Math.hypot(dx, dy);
          const minimum = (a.size + b.size) / 2;
          if (distance > 0 && distance < minimum) {
            const nx = dx / distance;
            const ny = dy / distance;
            const overlap = (minimum - distance) / 2;
            a.x -= nx * overlap;
            a.y -= ny * overlap;
            b.x += nx * overlap;
            b.y += ny * overlap;
            const av = a.vx * nx + a.vy * ny;
            const bv = b.vx * nx + b.vy * ny;
            a.vx += (bv - av) * nx;
            a.vy += (bv - av) * ny;
            b.vx += (av - bv) * nx;
            b.vy += (av - bv) * ny;
          }
        }
      }
      for (const body of bodies) {
        const node = nodes.get(body.id);
        if (node) node.style.transform = `translate3d(${body.x}px, ${body.y}px, 0)`;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", resizeArena);
      dragCleanups.forEach((cleanup) => cleanup());
    };
  }, [tasks.map((task) => task.id).join("|")]);

  const showNotice = (label: string) => {
    setNotice(label);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(""), 1250);
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (burstTimer.current) clearTimeout(burstTimer.current);
  }, []);

  const popTask = async (task: Task, action: "complete" | "delete", button: HTMLButtonElement) => {
    const arena = arenaRef.current;
    const bubble = button.closest<HTMLElement>("[data-floating-task]");
    if (!arena || !bubble) return;
    const bubbleRect = bubble.getBoundingClientRect();
    const arenaRect = arena.getBoundingClientRect();
    setPoppedTaskId(task.id);
    setBurst({
      id: Date.now(),
      x: bubbleRect.left - arenaRect.left + bubbleRect.width / 2,
      y: bubbleRect.top - arenaRect.top + bubbleRect.height / 2,
    });

    const success = action === "complete"
      ? (userId
        ? await updateTaskInSupabase(userId, task.id, { completed: true, completedAt: Date.now() })
        : (toggleTask(task.id), true))
      : (userId
        ? await deleteTaskFromSupabase(userId, task.id)
        : (deleteTask(task.id), true));

    if (!success) {
      setBurst(null);
      setPoppedTaskId(null);
      showNotice("Could not save");
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    setNotice("");
    if (burstTimer.current) clearTimeout(burstTimer.current);
    burstTimer.current = setTimeout(() => {
      setBurst(null);
      setPoppedTaskId(null);
      showNotice(action === "complete" ? "Done 🥳" : "Deleted 🐶");
      onChanged();
    }, 3000);
  };

  const crowded = tasks.length > 10;
  const shards = Array.from({ length: 18 }, (_, index) => {
    const angle = (Math.PI * 2 * index) / 18 + (index % 2) * 0.12;
    const distance = 78 + (index % 4) * 24;
    return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, delay: (index % 4) * 35, rotation: 180 + index * 31 };
  });

  return (
    <div ref={arenaRef} className="relative h-[min(58dvh,560px)] min-h-[320px] w-full overflow-hidden rounded-[24px] border border-white/55 bg-white/15 sm:min-h-[390px]">
      <style>{`\n        @keyframes lamplit-balloon-shard {\n          0% { opacity: 1; transform: translate(-50%, -50%) rotate(0deg) scale(1); }\n          12% { opacity: 1; }\n          48% { opacity: .82; transform: translate(calc(-50% + var(--shard-mid-x)), calc(-50% + var(--shard-mid-y))) rotate(var(--shard-rotation)) scale(.82); }\n          100% { opacity: 0; transform: translate(calc(-50% + var(--shard-x)), calc(-50% + var(--shard-y) + 34px)) rotate(calc(var(--shard-rotation) * 1.35)) scale(.12); }\n        }\n        @keyframes lamplit-balloon-ring {\n          0% { opacity: .9; transform: translate(-50%, -50%) scale(.12); }\n          18% { opacity: .55; }\n          100% { opacity: 0; transform: translate(-50%, -50%) scale(2.6); }\n        }\n        .task-balloon-shard { position: absolute; width: 5px; height: 13px; border-radius: 999px; background: linear-gradient(180deg, #fff, #d9b9d0 55%, #b78eaa); box-shadow: 0 1px 4px rgba(70,45,65,.16); animation: lamplit-balloon-shard 3s cubic-bezier(.12,.62,.28,1) both; }\n        .task-balloon-ring { position: absolute; left: 50%; top: 50%; width: 54px; height: 54px; border: 2px solid rgba(255,255,255,.9); border-radius: 50%; box-shadow: 0 0 18px rgba(255,255,255,.7); animation: lamplit-balloon-ring 3s ease-out both; }\n      `}</style>
      {tasks.map((task, index) => poppedTaskId === task.id ? null : (
        <div
          key={task.id}
          data-floating-task={task.id}
          className={`task-floating-bubble absolute left-0 top-0 flex aspect-square ${crowded ? "min-h-[88px] w-[clamp(88px,20vw,112px)] px-2 py-2 sm:min-h-[100px] sm:w-[clamp(100px,12vw,124px)] xl:w-[clamp(104px,9vw,132px)]" : "min-h-[126px] w-[clamp(126px,32vw,164px)] px-3 py-3 sm:min-h-[142px] sm:w-[clamp(142px,18vw,180px)] xl:w-[clamp(150px,14vw,190px)]"} flex-col items-center justify-center rounded-full border border-white/70 bg-[linear-gradient(145deg,rgb(255_255_255_/_82%),rgb(245_232_216_/_72%))] text-center shadow-[0_12px_28px_rgba(70,55,65,0.13),inset_0_2px_8px_rgba(255,255,255,0.9)] backdrop-blur-xl ring-1 ring-ink/10 ${urgency(task, now) === "overdue" ? "outline outline-1 outline-alert/40" : ""}`}
          style={{ zIndex: index + 1, willChange: "transform" }}
        >
          <p className={`task-floating-title line-clamp-3 w-full break-words font-serif font-semibold leading-tight ${crowded ? "text-[10px] sm:text-[11px]" : "text-[13px] sm:text-[15px]"}`}>{task.title}</p>
          {task.dueAt !== null && <p className={`task-floating-due mt-1 max-w-full truncate font-mono ${crowded ? "text-[7px]" : "text-[8px] sm:text-[9px]"}`}>{dueTime(task.dueAt)}</p>}
          <div className={`mt-2 flex items-center ${crowded ? "gap-1" : "gap-1.5"}`}>
            <button type="button" onClick={(event) => void popTask(task, "complete", event.currentTarget)} aria-label={`Complete ${task.title}`} className={`rounded-full bg-ink font-mono uppercase tracking-wider text-vellum ${crowded ? "px-1.5 py-1 text-[7px]" : "px-2.5 py-1.5 text-[8px] sm:px-3 sm:text-[9px]"}`}>Done</button>
            <button type="button" onClick={(event) => void popTask(task, "delete", event.currentTarget)} aria-label={`Delete ${task.title}`} className={`rounded-full bg-alert/10 font-mono uppercase tracking-wider text-alert ${crowded ? "px-1.5 py-1 text-[7px]" : "px-2.5 py-1.5 text-[8px] sm:px-3 sm:text-[9px]"}`}>Del</button>
          </div>
        </div>
      ))}
      {burst && (
        <div key={burst.id} className="pointer-events-none absolute z-[90]" style={{ left: burst.x, top: burst.y }}>
          <span className="task-balloon-ring" />
          {shards.map((shard, index) => (
            <span key={index} className="task-balloon-shard" style={{ left: "50%", top: "50%", animationDelay: `${shard.delay}ms`, "--shard-x": `${shard.x}px`, "--shard-y": `${shard.y}px`, "--shard-mid-x": `${shard.x * 0.72}px`, "--shard-mid-y": `${shard.y * 0.72}px`, "--shard-rotation": `${shard.rotation}deg` } as CSSProperties} />
          ))}
        </div>
      )}
      {notice && <div className="pointer-events-none absolute inset-0 z-[100] grid place-items-center"><span key={notice} className="task-pop-message rounded-full bg-ink px-6 py-3 font-serif text-[22px] text-vellum shadow-xl">{notice}</span></div>}
    </div>
  );
}

function TaskGroup({
  label,
  tasks,
  now,
  userId,
  onChanged,
}: {
  label: string;
  tasks: Task[];
  now: number;
  userId: string;
  onChanged: () => void;
}) {
  if (tasks.length === 0) return null;
  return (
    <div>
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">{label}</p>
      <div className="mt-2 space-y-2">
        {tasks.map((t) => (
          <TaskRow key={t.id} task={t} now={now} userId={userId} onChanged={onChanged} />
        ))}
      </div>
    </div>
  );
}

function formatTaskDateInput(timestamp: number | null): string {
  if (timestamp === null) return "";
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function TaskRow({ task, now, userId, onChanged }: { task: Task; now: number;userId: string; onChanged: () => void }) {
  const level = urgency(task, now);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(task.title);
  const [draftDate, setDraftDate] = useState(() => formatTaskDateInput(task.dueAt));
  const [draftTime, setDraftTime] = useState(() =>
    task.dueAt === null
      ? ""
      : `${String(new Date(task.dueAt).getHours()).padStart(2, "0")}:${String(new Date(task.dueAt).getMinutes()).padStart(2, "0")}`,
  );
  const [saving, setSaving] = useState(false);
  const ring =
    level === "overdue"
      ? "ring-1 ring-alert/50"
      : level === "soon"
        ? "ring-1 ring-lamplight/50"
        : "ring-1 ring-white/70";
  const dueColor =
    level === "overdue" ? "text-alert" : level === "soon" ? "text-lamplight" : "text-ink-soft";

  const beginEditing = () => {
    setDraftTitle(task.title);
    setDraftDate(formatTaskDateInput(task.dueAt));
    setDraftTime(
      task.dueAt === null
        ? ""
        : `${String(new Date(task.dueAt).getHours()).padStart(2, "0")}:${String(new Date(task.dueAt).getMinutes()).padStart(2, "0")}`,
    );
    setEditing(true);
  };

  const saveTask = async () => {
    const cleanTitle = draftTitle.trim();
    if (!cleanTitle || saving) return;
    setSaving(true);
    const nextDueAt = draftDate
      ? parseDueInput(`${draftDate}T${draftTime || "23:59"}`)
      : null;
    const patch = {
      title: cleanTitle,
      dueAt: nextDueAt,
      notified: [] as string[],
    };
    const success = userId
      ? await updateTaskInSupabase(userId, task.id, patch)
      : (updateTask(task.id, patch), true);
    setSaving(false);
    if (success) {
      setEditing(false);
      onChanged();
    }
  };

  return (
    <div className={`glass rounded-[14px] px-4 py-3 ${ring}`}>
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void saveTask();
          }}
        >
          <input
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            aria-label="Edit task title"
            className="w-full rounded-lg bg-white/70 px-3 py-2 font-serif text-[16px] text-ink ring-1 ring-ink/15 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={draftDate}
              onChange={(event) => setDraftDate(event.target.value)}
              aria-label="Edit deadline date"
              className="min-w-0 flex-1 rounded-[10px] bg-white/60 px-2 py-2 font-mono text-[11px] text-ink ring-1 ring-ink/10 focus:outline-none"
            />
            <input
              type="time"
              value={draftTime}
              onChange={(event) => setDraftTime(event.target.value)}
              aria-label="Edit deadline time"
              className="min-w-0 flex-1 rounded-[10px] bg-white/60 px-2 py-2 font-mono text-[11px] text-ink ring-1 ring-ink/10 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={!draftTitle.trim() || saving}
              className="rounded-full bg-ink px-4 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-vellum disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              disabled={saving}
              className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-soft"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="flex items-start gap-3">
          <button
            onClick={async () => {
              const completed = !task.completed;
              const success = userId ? await updateTaskInSupabase(userId, task.id, {
                completed,
                completedAt: completed ? Date.now() : null,
              }) : (toggleTask(task.id), true);
              if (success) onChanged();
            }}
            aria-label={task.completed ? `Reopen ${task.title}` : `Complete ${task.title}`}
            className={`mt-[2px] grid size-5 shrink-0 place-items-center rounded-full ring-1 transition-colors ${
              task.completed
                ? "bg-ink text-vellum ring-ink"
                : "bg-muted text-transparent ring-ink/20"
            }`}
          >
            <span className="block h-[6px] w-[10px] -translate-y-[1px] rotate-[-45deg] border-b-2 border-l-2 border-current" />
          </button>

          <div className="min-w-0 flex-1">
            <p
              className={`font-serif text-[16px] font-medium leading-snug ${
                task.completed ? "text-ink-soft line-through" : "text-ink"
              }`}
            >
              {task.title}
            </p>
            {task.dueAt !== null && (
              <p className={`mt-0.5 font-mono text-[10px] ${dueColor}`}>
                {dueTime(task.dueAt)}
                {!task.completed && ` · ${relativeDue(task.dueAt, now)}`}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={beginEditing}
            className="shrink-0 text-ink-soft hover:text-ink"
            aria-label={`Edit task ${task.title}`}
            title="Edit task"
          >
            <Pencil className="size-3.5" />
          </button>
          <button
            onClick={async () => {
              const success = userId ? await deleteTaskFromSupabase(userId, task.id) : (deleteTask(task.id), true);
              if (success) onChanged();
            }}
            className="shrink-0 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft"
            aria-label={`Delete task ${task.title}`}
          >
            Del
          </button>
        </div>
      )}
    </div>
  );
}

function SettingsView({
  name,
  onRename,
  onLogout,
  onBack,
  remindersEnabled,
  onReminderChange,
}: {
  name: string;
  remindersEnabled: boolean;
  onRename: (value: string) => void;
  onLogout: () => void | Promise<void>;
  onBack: () => void;
  onReminderChange: (enabled: boolean) => void;
}) {
  const user = useAuth();
  const isGuest = useGuestMode();
  const [draft, setDraft] = useState(name);
  const [saved, setSaved] = useState(false);
  const [permission, setPermission] = useState<string>(() =>
    typeof window !== "undefined" && typeof Notification !== "undefined"
      ? Notification.permission
      : "unsupported",
  );
  const [darkMode, setDarkMode] = useState(
    () =>
      typeof window !== "undefined" &&
      localStorage.getItem("lamplit.theme") === "dark",
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("lamplit.theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  const enableReminders = async () => {
    if (typeof Notification === "undefined") return;

    const result = await Notification.requestPermission();
    setPermission(result);

    const on = result === "granted";

    if (on && user?.id) {
      try {
        await subscribeToPush(user.id);
        console.log("Lamplit push subscription saved.");
      } catch (error) {
        console.error("Push subscription failed:", error);
      }
    }

    // Save the preference locally and to the signed-in account.
    const state = { enabled: on };
    setReminderState(state);
    onReminderChange(on);
    if (user?.id) {
      const saved = await setReminderStateInSupabase(user.id, state);
      if (!saved) console.error("Could not save the reminder setting to the account.");
    }
  };

  const disableReminders = async () => {
    // Disable reminders immediately and persist the account preference.
    const state = { enabled: false };
    setReminderState(state);
    onReminderChange(false);

    if (user?.id) {
      const saved = await setReminderStateInSupabase(user.id, state);
      if (!saved) console.error("Could not save the reminder setting to the account.");
      try {
        await unsubscribeFromPush(user.id);
        console.log("Lamplit push subscription removed.");
      } catch (error) {
        console.error("Push unsubscribe failed:", error);
      }
    }
  };

  return (
    <>
      <PageTitle eyebrow="Settings" title="Your setup" />

      <section className="mt-4 flex-1 min-h-0 space-y-3 overflow-y-auto pb-2">
        <div className="glass rounded-[16px] p-4 ring-1 ring-white/70">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight">
            Appearance
          </p>

          <div className="mt-3 flex items-center justify-between gap-3">
            <div>
              <p className="font-sans text-[14px] font-medium text-ink">
                Dark mode
              </p>
              <p className="mt-1 font-sans text-[12px] text-ink-soft">
                Switch between light and dark themes
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={darkMode}
              onClick={() => setDarkMode((current) => !current)}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                darkMode ? "bg-primary" : "bg-ink/20"
              }`}
            >
              <span
                className={`absolute left-1 top-1 size-5 rounded-full bg-white shadow-sm transition-transform ${
                  darkMode ? "translate-x-6" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        </div>
        <div className="glass rounded-[16px] p-4 ring-1 ring-white/70">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight">
            Your name
          </p>
          <form
            className="mt-2 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              onRename(draft);
              setSaved(true);
            }}
          >
            <input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setSaved(false);
              }}
              aria-label="Your name"
              className="min-w-0 flex-1 rounded-[12px] bg-white/60 px-3 py-2.5 font-serif text-[17px] font-medium text-ink ring-1 ring-ink/10 focus:outline-none focus:ring-2 focus:ring-lamplight/50"
            />
            <button
              type="submit"
              className="lamplit-button lamplit-button:hover lamplit-button:active rounded-full bg-ink px-4 py-2.5 font-sans text-[13px] font-medium text-vellum"
            >
              Save
            </button>
          </form>
          {saved && (
            <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">
              Name updated
            </p>
          )}
        </div>
        {!isGuest && (
        <div className="glass rounded-[16px] p-4 ring-1 ring-white/70">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight">
            Account
          </p>

          <div className="mt-3 flex items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-full bg-ink font-serif text-sm font-semibold text-vellum">
              {name.trim().charAt(0).toUpperCase() || "U"}
            </div>

            <div className="min-w-0">
              <p className="truncate font-sans text-[14px] font-medium text-ink">
                {name}
              </p>

              <p className="truncate font-sans text-[12px] text-ink-soft">
                {user?.email}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="lamplit-button lamplit-button:hover lamplit-button:active mt-4 rounded-full bg-white/60 px-4 py-2.5 font-sans text-[13px] font-medium text-ink ring-1 ring-ink/10 transition-colors hover:bg-white/85"
          >
            Log out
          </button>
        </div>

        )}        {!isGuest && (
        <div className="glass rounded-[16px] p-4 ring-1 ring-white/70">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-lamplight">
            Deadline reminders
          </p>
          <p className="mt-2 font-sans text-[13px] leading-relaxed text-ink-soft">
            In-app reminders always work: due and overdue tasks show a banner and a badge whenever
            you open Lamplit. You can also allow device notifications for a nudge an hour before
            each deadline.
          </p>
          {enableReminders ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {permission !== "granted" && (
                  <button
                    onClick={enableReminders}
                    className="lamplit-button lamplit-button:hover lamplit-button:active rounded-full bg-ink px-4 py-2.5 font-sans text-[13px] font-medium text-vellum"
                  >
                    Allow notifications
                  </button>
                )}
                <button
                  onClick={disableReminders}
                  className="lamplit-button lamplit-button:hover lamplit-button:active rounded-full bg-white/60 px-4 py-2.5 font-sans text-[13px] font-medium text-ink ring-1 ring-ink/10"
                >
                  Disable reminders
                </button>
              </div>
            ) : permission === "denied" ? (
              <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">
                Blocked in browser settings
              </p>
            ) : permission === "unsupported" ? (
              <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">
                Not supported on this device
              </p>
            ) : (
              <button
                onClick={enableReminders}
                className="lamplit-button lamplit-button:hover lamplit-button:active mt-3 rounded-full bg-ink px-4 py-2.5 font-sans text-[13px] font-medium text-vellum"
              >
                Enable reminders
              </button>
            )}
          <p className="mt-3 font-sans text-[12px] leading-relaxed text-ink-soft">
            Notifications are handled on your device. They work best while Lamplit is open or recently used, iPhone home-screen apps in particular may not wake in the background. The in-app banner is the reliable layer.
          </p>
        </div>


        )}
      </section>

      <div className="mt-3 flex justify-center gap-2">
        <button
          onClick={onBack}
          className="lamplit-button lamplit-button:hover lamplit-button:active rounded-full bg-white/55 px-5 py-2.5 text-[13px] font-medium text-ink ring-1 ring-ink/10 backdrop-blur-md transition-colors hover:bg-white/85"
        >
          Back to diary
        </button>
        {isGuest ? (
          <button type="button" onClick={onLogout} className="lamplit-button rounded-full bg-white/55 px-5 py-2.5 text-[13px] font-medium text-ink ring-1 ring-ink/10">Exit Guest Mode</button>
        ) : (
          <button type="button" onClick={onLogout} className="lamplit-button rounded-full bg-white/55 px-5 py-2.5 text-[13px] font-medium text-ink ring-1 ring-ink/10">Log out</button>
        )}
      </div>
    </>
  );
}

function EmptyCard({ title, body }: { title: string; body: string }) {
  return (
    <div className="glass mt-2 rounded-[16px] p-6 text-center ring-1 ring-white/70">
      <p className="font-serif text-[20px] font-semibold text-ink">{title}</p>
      <p className="mt-2 font-sans text-[13px] leading-relaxed text-ink-soft">{body}</p>
    </div>
  );
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Legacy pages were stored as plain text; convert them for the rich editor. */
function toHtml(content: string) {
  if (/<[a-z][\s\S]*>/i.test(content)) return content;
  return escapeHtml(content).replace(/\n/g, "<br>");
}

function toPlain(content: string) {
  return content
    .replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function ToolButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="grid size-8 place-items-center rounded-full bg-white/55 text-ink ring-1 ring-ink/10 transition-colors hover:bg-white/90 active:bg-ink/10"
    >
      {children}
    </button>
  );
}

function PageView({
  page,
  userId,
  onBack,
  onChanged,
  onDeleted,
}: {
  page: DiaryPage;
  userId: string;
  onBack: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [title, setTitle] = useState(page.title);
  const [updatedAt, setUpdatedAt] = useState(page.updatedAt);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [fontSize, setFontSize] = useState(page.fontSize ?? 20);
  const [fontColor, setFontColor] = useState(page.fontColor ?? "#514338");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTitle(page.title);
    setUpdatedAt(page.updatedAt);
    setFontSize(page.fontSize ?? 20);
    setFontColor(page.fontColor ?? "#514338");
    if (editorRef.current) editorRef.current.innerHTML = toHtml(page.content);
  }, [page.id]);

  const handleChange = (value: string) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const saved = updatePage(page.id, value);
      if (saved) {
        setUpdatedAt(saved.updatedAt);
        if (userId) void syncPage(userId, saved);
      }
      onChanged();
    }, 600);
  };

  const format = (command: string) => {
    editorRef.current?.focus();
    document.execCommand(command, false);
    if (editorRef.current) handleChange(editorRef.current.innerHTML);
  };

  const changeSize = (next: number) => {
    const clamped = Math.min(34, Math.max(14, next));
    setFontSize(clamped);
    const saved = setPageFontSize(page.id, clamped);
    if (saved) {
      if (userId) void syncPage(userId, saved);
    }
    onChanged();
  };
  const changeFontColor = (nextColor: string) => {
    setFontColor(nextColor);
    const saved = setPageFontColor(page.id, nextColor);
    if (saved && userId) void syncPage(userId, saved);
    onChanged();
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();

    const text = e.clipboardData.getData("text/plain");

    document.execCommand("insertText", false, text);

    if (editorRef.current) {
      handleChange(editorRef.current.innerHTML);
    }
  };

  const commitTitle = () => {
    const clean = title.trim();
    if (clean === page.title) return;
    const saved = renamePage(page.id, clean);
    if (saved) {
      setTitle(saved.title);
      if (userId) void syncPage(userId, saved);
    }
    onChanged();
  };

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  return (
    <>
      <section className="mt-5 animate-fade-up">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-lamplight">
          Diary page
        </p>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          aria-label="Page title"
          placeholder="Untitled page"
          className="mt-1.5 w-full bg-transparent font-serif text-[30px] font-semibold leading-tight tracking-tight text-ink placeholder:text-ink-soft/40 focus:outline-none"
        />
        <p className="mt-1 font-mono text-[10px] text-ink-soft">
          Updated {stamp(updatedAt)} · Started {stamp(page.createdAt)}
        </p>
      </section>

      <section className="mt-3 flex min-h-0 flex-1 flex-col">
        <div className="glass flex min-h-[38vh] w-full flex-1 flex-col overflow-hidden rounded-[20px] p-5 ring-1 ring-white/70">
          <div className="flex flex-wrap items-center gap-1.5 border-b border-line pb-2.5">
            <ToolButton label="Bold" onClick={() => format("bold")}>
              <span className="font-serif text-[15px] font-bold">B</span>
            </ToolButton>
            <ToolButton label="Italic" onClick={() => format("italic")}>
              <span className="font-serif text-[15px] italic">I</span>
            </ToolButton>
            <ToolButton label="Underline" onClick={() => format("underline")}>
              <span className="font-serif text-[15px] underline">U</span>
            </ToolButton>
            <ToolButton label="Bullet list" onClick={() => format("insertUnorderedList")}>
              <span className="font-sans text-[13px]">•—</span>
            </ToolButton>
            <ToolButton label="Numbered list" onClick={() => format("insertOrderedList")}>
              <span className="font-sans text-[12px]">1.</span>
            </ToolButton>
            <div className="flex items-center gap-1.5 border-l border-line pl-2">
              <span className="font-mono text-[9px] uppercase tracking-wide text-ink-soft">Color</span>
              {["#514338", "#8C4A3C", "#9A5B70", "#526B83", "#795A8A"].map((color) => (
                <button key={color} type="button" onClick={() => changeFontColor(color)}
                  aria-label={`Set diary text color to ${color}`} aria-pressed={fontColor === color}
                  className={`size-5 rounded-full border-2 ${fontColor === color ? "border-ink ring-1 ring-ink/30" : "border-white/80"}`}
                  style={{ backgroundColor: color }} />
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1.5">
              <ToolButton label="Smaller text" onClick={() => changeSize(fontSize - 2)}>
                <span className="font-serif text-[12px]">A</span>
              </ToolButton>
              <span className="font-mono text-[10px] text-ink-soft">{fontSize}</span>
              <ToolButton label="Larger text" onClick={() => changeSize(fontSize + 2)}>
                <span className="font-serif text-[17px]">A</span>
              </ToolButton>
            </div>
          </div>
          <div className="ruled mt-1 flex min-h-0 flex-1 flex-col">
            <div
              ref={editorRef}
              contentEditable
              onPaste={handlePaste}
              suppressContentEditableWarning
              role="textbox"
              aria-multiline="true"
              onInput={(e) => handleChange(e.currentTarget.innerHTML)}
              data-placeholder="What stayed with you?"
              aria-label="Page content"
              style={{ fontSize: `${fontSize}px`, color: fontColor }}
              className="diary-editor min-h-0 w-full flex-1 overflow-y-auto bg-transparent font-serif font-medium leading-[46px] focus:outline-none"
            />
          </div>
        </div>
      </section>

      <div className="mt-3 flex items-center gap-2">
        <button
          onClick={onBack}
          className="grid size-11 place-items-center rounded-full bg-white/55 text-ink ring-1 ring-ink/10 backdrop-blur-md transition-colors hover:bg-white/85"
          aria-label="Back to pages"
        >
          <span className="mt-0.5 block h-2.5 w-2.5 rotate-45 border-b border-r border-current" />
        </button>
        <button
          onClick={() => {
            if (!confirmDelete) {
              setConfirmDelete(true);
              return;
            }
            deletePage(page.id);
            if (userId) void deletePageFromSupabase(userId, page.id);
            onDeleted();
          }}
          className="ml-auto rounded-full bg-white/40 px-4 py-2 text-[12px] font-medium text-ink-soft ring-1 ring-ink/10 backdrop-blur-md transition-colors hover:bg-ink/10"
        >
          {confirmDelete ? "Tap again to delete" : "Delete page"}
        </button>
      </div>
    </>
  );
}

function PagesList({
  pages,
  onOpen,
  onCreate,
}: {
  pages: DiaryPage[];
  onOpen: (id: string) => void;
  onCreate: (title: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  return (
    <>
      <PageTitle eyebrow="Diary" title="Your pages" meta={`${pages.length}`} />

      {adding ? (
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            onCreate(title);
            setTitle("");
            setAdding(false);
          }}
        >
          <div className="glass flex items-center gap-2 rounded-[16px] p-2 pl-4 ring-1 ring-white/70">
            <input
              ref={inputRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`Page title — e.g. ${prettyDate(todayKey())}`}
              aria-label="New page title"
              className="min-w-0 flex-1 bg-transparent font-serif text-[17px] font-medium text-ink placeholder:text-ink-soft/50 focus:outline-none"
            />
            <button
              type="submit"
              className="lamplit-button lamplit-button:hover lamplit-button:active rounded-full bg-ink px-4 py-2.5 font-sans text-[13px] font-medium text-vellum"
            >
              Create
            </button>
          </div>
        </form>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="lamplit-button lamplit-button:hover lamplit-button:active mt-4 w-full rounded-[16px] bg-ink py-3.5 font-sans text-[14px] font-medium text-vellum transition-opacity active:opacity-80"
        >
          + New page
        </button>
      )}

      <section className="mt-4 flex-1 min-h-0 overflow-y-auto pb-2">
        {pages.length === 0 ? (
          <EmptyCard
            title="No pages yet"
            body="Make a page for anything — work, travel, a quiet thought. Each one keeps its own title and dates."
          />
        ) : (
          <div className="space-y-2.5">
            {pages.map((p) => (
              <button
                key={p.id}
                onClick={() => onOpen(p.id)}
                className="glass w-full rounded-[16px] p-4 text-left ring-1 ring-white/70 transition-transform active:scale-[0.99]"
              >
                <p className="font-serif text-[18px] font-semibold leading-snug text-ink line-clamp-1">
                  {p.title}
                </p>
                <p className="mt-1 font-sans text-[13px] leading-relaxed text-ink-soft line-clamp-2">
                  {toPlain(p.content) || "Empty page"}
                </p>
                <p className="mt-2 font-mono text-[9px] uppercase tracking-[0.16em] text-ink-soft">
                  Updated {stamp(p.updatedAt)} · Started {stamp(p.createdAt)}
                </p>
              </button>
            ))}
          </div>
        )}
      </section>
    </>
  );
}


function BottomNav({
  tab,
  isScrolled,
  taskBadge,
  guideStep,
  onDiary,
  onLog,
  onTasks,
  onFriend,
  onStats,
}: {
  tab: "diary" | "log" | "tasks" | "friend" | "stats";
  isScrolled: boolean;
  taskBadge: number;
  guideStep: number | null;
  onDiary: () => void;
  onLog: () => void;
  onTasks: () => void;
  onFriend: () => void;
  onStats: () => void;
}) {
  const item = (active: boolean, highlighted: boolean) =>
  `relative flex flex-1 flex-col items-center justify-center gap-1 rounded-2xl py-2 transition-all duration-200 ${
    active
      ? "bg-[#A58AB9]/20 text-[#806493] dark:bg-[#A58AB9]/25 dark:text-[#D8C3E8]"
      : "text-ink-soft hover:bg-white/40 dark:hover:bg-white/10"
  } ${
    highlighted
      ? "z-10 scale-110 bg-[#E9DDF2] text-[#674681] ring-[3px] ring-[#A58AB9] shadow-[0_0_0_5px_rgba(165,138,185,0.25),0_0_18px_rgba(165,138,185,0.65)] dark:bg-[#49365A] dark:text-white dark:ring-[#D8B9F0]"
    : ""
  }`;

  return (
    <nav style={isScrolled ? { background: "var(--vellum)", borderColor: "var(--line)" } : undefined} className="glass fixed inset-x-5 bottom-0 z-40 flex items-center gap-1 rounded-[24px] p-2 pb-[calc(env(safe-area-inset-bottom)+12px)] ring-1 ring-white/70 transition-colors duration-200">
      <button onClick={onDiary} className={item(tab === "diary", guideStep === 0)}>
        <BookOpen size={21} strokeWidth={1.8} />
        <span className="text-[10px] font-medium">Diary</span>
      </button>

      <button onClick={onLog} className={item(tab === "log", guideStep === 1)}>
        <NotebookPen size={21} strokeWidth={1.8} />
        <span className="text-[10px] font-medium">Log</span>
      </button>

      <button onClick={onTasks} className={item(tab === "tasks", guideStep === 2)}>
        <span className="relative">
          <ListChecks size={21} strokeWidth={1.8} />
          {taskBadge > 0 && (
            <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-lamplight px-1 font-mono text-[9px] text-ink">
              {taskBadge}
            </span>
          )}
        </span>
        <span className="text-[10px] font-medium">Tasks</span>
      </button>

      <button onClick={onFriend} className={item(tab === "friend", guideStep === 3)}>
        <MessageCircleHeart size={21} strokeWidth={1.8} />
        <span className="text-[10px] font-medium">Friend</span>
      </button>

      <button onClick={onStats} className={item(tab === "stats", guideStep === 4)}>
        <ChartNoAxesColumnIncreasing size={21} strokeWidth={1.8} />
        <span className="text-[10px] font-medium">Stats</span>
      </button>
    </nav>
  );
}

function GuidePopup({
  isGuest,
  step,
  onNext,
  onBack,
  onSkip,
}: {
  isGuest: boolean;
  step: number;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  const steps = [
    {
      icon: "book-open",
      title: "A page that's yours",
      section: "01 · DIARY",
      description:
        "Give your thoughts a place to land. Use your diary for the things that deserve more than a quick checkmark: what happened today, what stayed on your mind, a small win, or something you are still figuring out.",
      detail:
        "Start a page whenever you want to write. Come back to your pages when you need to remember how a day felt, not just what you got done.",
      tip: "A few honest lines are enough. Your diary does not need to sound polished or complete.",
    },
    {
      icon: "notebook-pen",
      title: "The little things add up",
      section: "02 · DAILY LOG",
      description:
        "The Daily Log is for the small, repeatable actions that make up your routine. Add things like reading, walking, drinking water, or studying, then record your progress as you go.",
      detail:
        "Each action can have its own daily target and unit. You can move between dates to add or review progress for another day, and rename an action or adjust its target when your routine changes.",
      tip: "Choose actions you can actually measure. The goal is to notice your patterns, not to make every day perfect.",
    },
    {
      icon: "list-checks",
      title: "Make room for what matters",
      section: "03 · TASKS",
      description:
        "Keep one-time responsibilities out of your head and in one place. Add a task with a due date and time, so you can see what is coming up instead of trying to remember every deadline.",
      detail:
        "Mark tasks complete when they are done, edit details when plans change, and use the task list to see what is overdue or approaching. If you do not need a deadline, you can save a task without one.",
      tip: "Use Tasks for something you need to finish. Use Daily Log for something you want to keep doing.",
    },
    {
      icon: "message-circle-heart",
      title: "A friend in your corner",
      section: "04 · FRIEND CHAT WITH LUMEN",
      description:
        "Lumen is here for the in-between moments: when you want to talk something through, untangle a thought, reflect on your day, or turn an intention into a practical next step.",
      detail: isGuest
        ? "In guest mode, Lumen can talk things through, answer questions, and suggest ways to organize your day. It cannot take actions on your behalf or access and manage saved Lamplit records."
        : "You can ask Lumen about your saved Lamplit tasks and daily actions, and ask it to create or manage supported records and reminder preferences. For changes to saved information, Lumen should explain what it plans to do first and ask for confirmation when a change is destructive.",
      tip: isGuest
        ? "You stay in control of every change in guest mode: add, edit, and delete your tasks and daily actions yourself. Sign in to use Lumen's record-management tools."
        : "Lumen can manage supported records in your account when you ask. It should identify the change first and confirm before deleting saved information.",
    },
    {
      icon: "chart-no-axes-column-increasing",
      title: "Notice your own patterns",
      section: "05 · STATS",
      description:
        "Stats turns the progress you record in Daily Log into a bigger picture. See how you are doing today and across the week, follow your recent daily counts, and check the lifetime total for each action.",
      detail:
        "Each action has its own progress view, including a 14-day bar chart, today and 7-day and 30-day averages, and a streak. The chart reflects the amounts you actually logged, not just the target you set.",
      tip: "Use the numbers as information, not a score. A missed day is a pause in the pattern—not a reason to give up.",
    },
  ];

  const current = steps[step] ?? steps[0]!;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25 px-5 backdrop-blur-sm">
      <div className="glass max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-[28px] p-6 shadow-xl">
        <div className="mb-5 flex items-center justify-between">
          <span className="text-xs font-medium text-ink-soft">
            GETTING STARTED
          </span>
          <button
            onClick={onSkip}
            className="text-xs text-ink-soft hover:text-ink"
          >
            Skip
          </button>
        </div>

        <div className="mb-5 flex justify-center">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-[#5D3D72] text-white shadow-sm">
            {step === 0 && <BookOpen size={30} />}
            {step === 1 && <NotebookPen size={30} />}
            {step === 2 && <ListChecks size={30} />}
            {step === 3 && <MessageCircleHeart size={30} />}
            {step === 4 && <ChartNoAxesColumnIncreasing size={30} />}
          </div>
        </div>

        <div className="text-center">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#57346D]">
            {current.section}
          </p>
          <h2 className="mt-2 font-serif text-[26px] leading-tight text-ink">
            {current.title}
          </h2>
          <p className="mt-3 text-[13px] leading-[1.75] text-ink-soft">
            {current.description}
          </p>
          <div className="mt-4 rounded-2xl bg-white/35 p-4 text-left ring-1 ring-white/60">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">
              How to use this space
            </p>
            <p className="mt-2 text-[13px] leading-[1.7] text-ink">
              {current.detail}
            </p>
          </div>
          <div className="mt-3 rounded-2xl bg-[#A58AB9]/10 p-3.5 text-left">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[#57346D]">
              A Lamplit tip
            </p>
            <p className="mt-1.5 text-[12px] leading-[1.65] text-ink">
              {current.tip}
            </p>
          </div>
        </div>

        <div className="mt-6 flex justify-center gap-2">
          {steps.map((_, index) => (
            <span
              key={index}
              className={`h-1.5 rounded-full transition-all ${
                index === step
                  ? "w-6 bg-[#5D3D72]"
                  : "w-1.5 bg-[#5D3D72]/30"
              }`}
            />
          ))}
        </div>

        <div className="mt-6 flex items-center gap-3">
          {step > 0 && (
            <button
              onClick={onBack}
              className="flex-1 rounded-full border border-white/60 py-3 text-sm text-ink-soft"
            >
              Back
            </button>
          )}

          <button
            onClick={onNext}
            className="flex-1 rounded-full bg-ink py-3 text-sm font-medium text-vellum transition-opacity hover:opacity-90"
          >
            {step === steps.length - 1 ? "Get Started" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}


/* ------------------------------- stats view ------------------------------- */

function dayPct(value: number | undefined, target: number): number {
  if (!value || target <= 0) return 0;
  return Math.min(1, value / target);
}

function StatsView() {
  const trackers = getTrackers();
  const progress = getProgressMap();
  const today = todayKey();
  const days14 = lastDays(today, 14);
  const days7 = lastDays(today, 7);
  const days30 = lastDays(today, 30);

  const averageOver = (trackerId: string, target: number, keys: string[]) => {
    if (keys.length === 0) return 0;
    const sum = keys.reduce((acc, k) => acc + dayPct(progress[k]?.[trackerId], target), 0);
    return sum / keys.length;
  };

  const streakFor = (trackerId: string, target: number): number => {
    let streak = 0;
    // Today counts only if already met; otherwise start from yesterday.
    let offset = dayPct(progress[today]?.[trackerId], target) >= 1 ? 0 : 1;
    for (let i = 0; i < 365; i++) {
      const key = shiftDateKey(today, -(offset + i));
      if (dayPct(progress[key]?.[trackerId], target) >= 1) streak += 1;
      else break;
    }
    return streak;
  };

  const overallToday =
    trackers.length === 0
      ? 0
      : trackers.reduce((acc, t) => acc + dayPct(progress[today]?.[t.id], t.target), 0) /
        trackers.length;

  const overallWeek =
    trackers.length === 0
      ? 0
      : trackers.reduce((acc, t) => acc + averageOver(t.id, t.target, days7), 0) / trackers.length;

  return (
    <>
      <PageTitle
        eyebrow="Progress"
        title="How it's going"
        {...(trackers.length > 0 ? { meta: `${trackers.length} actions` } : {})}
      />

      {trackers.length === 0 ? (
        <section className="glass mt-6 rounded-[20px] p-5 text-center ring-1 ring-white/70">
          <p className="font-serif text-[17px] text-ink">Nothing to measure yet</p>
          <p className="mt-1.5 font-sans text-[13px] leading-relaxed text-ink-soft">
            Add a daily action from the Log tab — your progress across every day will gather here.
          </p>
        </section>
      ) : (
        <>
          <section className="glass mt-4 flex gap-3 rounded-[20px] p-4 ring-1 ring-white/70">
            <div className="flex-1 rounded-[14px] bg-primary/15 backdrop-blur-md ring-1 ring-primary/10 p-3 text-center">
              <p className="font-serif text-[26px] font-semibold leading-none text-ink">
                {Math.round(overallToday * 100)}%
              </p>
              <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">
                Today
              </p>
            </div>
            <div className="flex-1 rounded-[14px] bg-primary/15 backdrop-blur-md ring-1 ring-primary/10 p-3 text-center">
              <p className="font-serif text-[26px] font-semibold leading-none text-ink">
                {Math.round(overallWeek * 100)}%
              </p>
              <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">
                This week
              </p>
            </div>
          </section>

          <section className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
            {trackers.map((t) => {
              const todayPct = dayPct(progress[today]?.[t.id], t.target);
              const week = averageOver(t.id, t.target, days7);
              const month = averageOver(t.id, t.target, days30);
              const streak = streakFor(t.id, t.target);
              const allTimeTotal = Object.values(progress).reduce((sum, day) => sum + (day[t.id] ?? 0), 0);
              return (
                <article key={t.id} className="glass rounded-[20px] p-4 ring-1 ring-white/70">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <h3 className="font-serif text-[18px] font-semibold text-ink">{t.name}</h3>
                      <span className="shrink-0 font-mono text-[10px] text-ink-soft">{allTimeTotal} total</span>
                    </div>
                    <div className="text-right">
                      <p className="font-mono text-[11px] text-ink-soft">
                        {progress[today]?.[t.id] ?? 0} / {t.target} {t.unit}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2.5 flex h-[58px] items-end gap-[3px]">
                    {days14.map((d) => {
                      const actual = progress[d]?.[t.id] ?? 0;
                      const p = dayPct(actual, t.target);
                      return (
                        <div key={d} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${shortDate(d)} — ${actual} / ${t.target} ${t.unit}`}>
                          
                          {actual > 0 && (
                            <span className="font-mono text-[8px] leading-none tabular-nums text-ink-soft">{actual}</span>
                          )}
                          <div className={`w-full rounded-sm transition-colors ${actual > 0 ? "bg-lamplight" : "bg-[#A58AB9]/25"}`} style={{ height: `${Math.max(3, p * 28)}px` }} />
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-1 text-right font-mono text-[9px] uppercase tracking-[0.14em] text-ink-soft/70">
                    Last 14 days
                  </p>

                  <div className="mt-2 flex gap-2 font-mono text-[11px] text-ink-soft">
                    <span className="flex-1 rounded-full bg-primary/15 ring-1 ring-primary/10 px-2.5 py-1 text-center">
                      Today {Math.round(todayPct * 100)}%
                    </span>
                    <span className="flex-1 rounded-full bg-primary/15 ring-1 ring-primary/10 px-2.5 py-1 text-center">
                      7d {Math.round(week * 100)}%
                    </span>
                    <span className="flex-1 rounded-full bg-primary/15 ring-1 ring-primary/10 px-2.5 py-1 text-center">
                      30d {Math.round(month * 100)}%
                    </span>
                    <span className="flex-1 rounded-full bg-[#DDA9B5]/25 px-2.5 py-1 text-center text-[#A66F83] dark:text-[#E5B5C3] ring-1 ring-[#DDA9B5]/30">
                      {streak}d streak
                    </span>
                  </div>
                </article>
              );
            })}
          </section>
        </>
      )}
    </>
  );
}

function formatClock(): string {
  const d = new Date();
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h} : ${m}`;
}

function readingTime(content: string): number {
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}
