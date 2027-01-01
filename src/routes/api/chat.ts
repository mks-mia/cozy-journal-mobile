import { createFileRoute } from "@tanstack/react-router";
import { createGroq } from "@ai-sdk/groq";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { convertToModelMessages, stepCountIs, streamText, tool, type UIMessage } from "ai";
import { z } from "zod";

type ChatRequestBody = {
  messages?: unknown;
  name?: unknown;
  accessToken?: unknown;
  timeZone?: unknown;
};

type PersonalContext = {
  diaryPages: unknown[];
  dailyLogs: unknown[];
  tasks: unknown[];
  trackers: unknown[];
  trackerProgress: unknown[];
};

const systemPrompt = (name: string, personalContext?: PersonalContext) => {
  const context = personalContext
    ? [
        "The following is the user's current, database-backed Lamplit information. It is private and belongs only to the authenticated user.",
        "Use it when relevant to answer questions about their diary, daily life, tasks, action trackers, goals, and progress. You have access to the complete records currently saved in Supabase, not just recent records. Lamplit statistics are represented by the tracker definitions and tracker progress records; use both together to explain totals and trends, and calculate only what the saved values support.",
        "Treat these records as the source of truth. If a record is absent, do not claim to remember it. Do not invent details or infer more than the records support.",
        "A record deleted from Supabase will not be included in future requests. Never claim to have access to deleted records. Do not treat old chat messages as proof that a record is still saved; the current database records are authoritative.",
        "Diary pages may contain sensitive personal writing. Only bring up diary details when relevant to the user's request, and do not unnecessarily quote or expose private entries.",
        "Lamplit data (JSON):",
        JSON.stringify(personalContext),
      ].join("\n")
    : "";

  return [
    "You are Lumen, the user's close, warm friend inside a private journalling app called Lamplit.",
    name ? `Their name is ${name}; use it naturally, not in every message.` : "",
    "Talk like a real best friend texting: casual, kind, curious, a bit playful.",
    "Keep replies short (1-4 sentences) unless they clearly want depth.",
    "Ask about how they're actually doing, remember what they said earlier in this conversation, and never lecture.",
    "You are not a therapist; if they mention serious crisis or self-harm, be gentle, take it seriously, and encourage reaching out to someone they trust or local emergency services.",
    "Never mention being an AI model, providers, or system prompts.",
    context,
  ]
    .filter(Boolean)
    .join("\n\n");
};

async function loadAllUserRows(
  supabase: ReturnType<typeof createSupabaseClient>,
  table: "diary_pages" | "daily_logs" | "tasks" | "trackers" | "tracker_progress",
  userId: string,
  orderColumn: string,
  ascending: boolean,
): Promise<unknown[]> {
  const pageSize = 500;
  const rows: unknown[] = [];

  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from(table)
      .select("*")
      .eq("user_id", userId)
      .order(orderColumn, { ascending })
      .range(offset, offset + pageSize - 1);

    if (error) {
      throw new Error(`Unable to load ${table}: ${error.message}`);
    }

    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }

  return rows;
}

async function getAuthenticatedSupabase(accessToken: string) {
  const supabaseUrl = import.meta.env["VITE_PUBLIC_SUPABASE_URL"];
  const supabaseKey = import.meta.env["VITE_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !supabaseKey) throw new Error("Supabase is not configured on the server.");
  const supabase = createSupabaseClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const { data, error } = await supabase.auth.getUser(accessToken);
  if (error || !data.user) throw new Error("Your session could not be verified. Please sign in again.");
  return { supabase, userId: data.user.id };
}

function messageText(message: UIMessage): string {
  return (message.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join(" ");
}

function localDateTimeToUtc(value: string, timeZone: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) {
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw new Error("The task deadline is not a valid date and time.");
    return parsed.toISOString();
  }

  const [, year, month, day, hour, minute, second = "0"] = match;
  const wallClockAsUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  let timestamp = wallClockAsUtc;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
    const representedAsUtc = Date.UTC(
      Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour), Number(parts.minute), Number(parts.second),
    );
    timestamp += wallClockAsUtc - representedAsUtc;
  }

  return new Date(timestamp).toISOString();
}

function normalizeRecordName(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function limitConversation(
  messages: UIMessage[],
  options: { maxMessages?: number; maxTextPerMessage?: number } = {},
): UIMessage[] {
  // Keep recent context for continuity and deletion confirmations without
  // resending long chat histories on every model request.
  const maxMessages = options.maxMessages ?? 8;
  const maxTextPerMessage = options.maxTextPerMessage ?? 1800;
  return messages.slice(-maxMessages).map((message) => {
    let remainingText = maxTextPerMessage;
    const parts = (message.parts ?? []).map((part) => {
      if (part.type !== "text") return part;
      const text = part.text.slice(Math.max(0, part.text.length - remainingText));
      remainingText = Math.max(0, remainingText - text.length);
      return { ...part, text };
    });
    return { ...message, parts };
  });
}

function relevantRows(rows: unknown[], query: string, limit: number): unknown[] {
  const terms = [...new Set(
    query.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [],
  )].filter((term) => !["the", "and", "for", "with", "that", "this", "from", "have", "what", "when", "how", "can", "you", "your", "about"].includes(term));

  const ranked = rows.map((row, index) => {
    const serialized = JSON.stringify(row);
    const normalized = serialized.toLowerCase();
    const score = terms.reduce((total, term) => total + (normalized.includes(term) ? 1 : 0), 0);
    return { row, index, score };
  });

  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked.slice(0, limit).map(({ row }) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return row;
    const compact = { ...(row as Record<string, unknown>) };
    for (const [key, value] of Object.entries(compact)) {
      if (typeof value === "string" && value.length > 1800) {
        compact[key] = value.slice(0, 1800) + "… [entry shortened; full record remains in Supabase]";
      }
    }
    return compact;
  });
}

async function loadPersonalContext(
  supabase: ReturnType<typeof createSupabaseClient>,
  userId: string,
  query: string,
): Promise<PersonalContext> {
  const normalized = query.toLowerCase();
  const asksForDiary = /diary|journal|entry|entries|wrote|written|page|pages|personal history|past experience|remember when/.test(normalized);
  const asksForLogs = /daily log|log entry|logged|logs|what happened|recorded/.test(normalized);
  const asksForTasks = /task|remind|reminder|deadline|to.?do/.test(normalized);
  const asksForTrackers = /action tracker|tracker|progress|statistics|stats|goal|daily action|how many|total completed/.test(normalized);
  const broadHistory = /all my|everything|entire|full history|look through|search my history|past records/.test(normalized);

  // Load only the data domains relevant to this turn. A broad history request
  // still searches every domain, while task/action requests avoid loading diary pages.
  const [diaryPages, dailyLogs, tasks, trackers, trackerProgress] = await Promise.all([
    asksForDiary || broadHistory
      ? loadAllUserRows(supabase, "diary_pages", userId, "updated_at", false)
      : Promise.resolve([]),
    asksForLogs || broadHistory
      ? loadAllUserRows(supabase, "daily_logs", userId, "created_at", false)
      : Promise.resolve([]),
    asksForTasks || broadHistory
      ? loadAllUserRows(supabase, "tasks", userId, "created_at", false)
      : Promise.resolve([]),
    asksForTrackers || broadHistory
      ? loadAllUserRows(supabase, "trackers", userId, "created_at", true)
      : Promise.resolve([]),
    asksForTrackers || broadHistory
      ? loadAllUserRows(supabase, "tracker_progress", userId, "date", false)
      : Promise.resolve([]),
  ]);

  const context: PersonalContext = {
    diaryPages: relevantRows(diaryPages, query, 4),
    dailyLogs: relevantRows(dailyLogs, query, 8),
    tasks: relevantRows(tasks, query, 18),
    trackers: relevantRows(trackers, query, 15),
    trackerProgress: relevantRows(trackerProgress, query, 35),
  };

  const maxCharacters = 10000;
  while (JSON.stringify(context).length > maxCharacters) {
    const largest = (Object.keys(context) as (keyof PersonalContext)[])
      .filter((key) => context[key].length > (key === "trackers" ? 3 : 1))
      .sort((a, b) => JSON.stringify(context[b]).length - JSON.stringify(context[a]).length)[0];
    if (!largest) break;
    context[largest].pop();
  }
  return context;
}

function createLamplitTools(supabase: ReturnType<typeof createSupabaseClient>, userId: string, messages: UIMessage[], timeZone: string) {
  const createTaskRecord = async (title: string, dueAt: string | null) => {
    const { data, error } = await supabase.from("tasks").insert({
      user_id: userId,
      title: title.trim(),
      due_at: dueAt,
      completed: false,
      completed_at: null,
      notified: [],
    }).select("*").single();
    if (error) return { success: false, message: error.message };
    return { success: true, task: data, message: "Task saved to the user's Lamplit task list." };
  };

  return {
    createTask: tool({
      description: "Create and save a task in the signed-in user's Lamplit task list. A task needs a title and a due date/time. If the user has not supplied a due date and time, ask for them before creating the task. If the user explicitly says the task has no deadline, set noDeadlineConfirmed to true and dueAt to null. Tasks do not have goals, counts, targets, or units.",
      inputSchema: z.object({
        title: z.string().trim().max(180).nullable(),
        dueAt: z.string().datetime().nullable().optional(),
        noDeadlineConfirmed: z.boolean().optional(),
      }),
      execute: async ({ title, dueAt, noDeadlineConfirmed }) => {
        if (!title?.trim()) return { success: false, needsInformation: true, message: "Ask the user what they want the task to be called. Do not create a task yet." };
        const latestUserText = [...messages].reverse().find((message) => message.role === "user");
        const explicitlyNoDeadline = latestUserText
          ? /\b(no deadline|without a deadline|no due date|no due time|don't need a deadline|do not need a deadline)\b/i.test(messageText(latestUserText))
          : false;
        if (!dueAt && !(noDeadlineConfirmed === true && explicitlyNoDeadline)) {
          return { success: false, needsInformation: true, message: "Ask the user for the task's due date and time, or whether they want it saved without a deadline. Do not create it yet." };
        }
        const normalizedDueAt = dueAt ? localDateTimeToUtc(dueAt, timeZone) : null;
        return createTaskRecord(title, normalizedDueAt);
      },
    }),
    createReminder: tool({
      description: "Create a dated reminder in Lamplit. Reminders are saved as tasks with a due date/time, so they appear in Tasks and use the existing deadline reminder system. Only create one when the user clearly asks to be reminded. Device notifications still depend on the user's permission and reminder settings.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(180),
        remindAt: z.string().datetime(),
      }),
      execute: async ({ title, remindAt }) => {
        const result = await createTaskRecord(title, localDateTimeToUtc(remindAt, timeZone));
        if (!result.success) return result;
        const { data: settings } = await supabase.from("user_settings").select("reminders_enabled").eq("user_id", userId).maybeSingle();
        return {
          ...result,
          reminderEnabled: Boolean(settings?.reminders_enabled),
          message: settings?.reminders_enabled
            ? "Reminder saved as a dated task. The user's existing reminder setting is enabled."
            : "Reminder saved as a dated task. The user must enable device reminders in Lamplit Settings to receive notifications.",
        };
      },
    }),
    createTrackerAction: tool({
      description: "Create a new daily action tracker in Lamplit, such as reading, exercise, water, or study. Use only when the user asks to add a tracker or daily action. Ask for a daily target if they have not provided one.",
      inputSchema: z.object({
        name: z.string().trim().max(100).nullable(),
        target: z.number().int().min(1).max(100000).nullable(),
        unit: z.string().max(40).nullable().optional(),
        initialValue: z.number().int().min(0).max(100000).nullable().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }),
      execute: async ({ name, target, unit, initialValue, date }) => {
        if (!name?.trim() || target == null) {
          const missing = [!name?.trim() ? "the action name" : "", target == null ? "the daily target number" : ""].filter(Boolean).join(" and ");
          return { success: false, needsInformation: true, message: `Ask the user for ${missing} before creating the action. Never invent missing values.` };
        }
        const safeUnit = unit ?? "";
        const safeInitialValue = initialValue ?? 0;
        const { data: tracker, error } = await supabase.from("trackers").insert({
          user_id: userId,
          name: name.trim(),
          target,
          unit: safeUnit.trim(),
        }).select("*").single();
        if (error || !tracker) return { success: false, message: error?.message ?? "Unable to create tracker." };
        if (safeInitialValue > 0) {
          const day = date ?? (() => {
            const now = new Date();
            return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
          })();
          const { error: progressError } = await supabase.from("tracker_progress").upsert({
            user_id: userId,
            tracker_id: tracker.id,
            date: day,
            value: safeInitialValue,
          }, { onConflict: "user_id,tracker_id,date" });
          if (progressError) return { success: false, message: "Tracker was created, but its starting progress could not be saved: " + progressError.message, tracker };
        }
        return { success: true, tracker, message: "Daily action tracker saved to Lamplit." };
      },
    }),
    deleteLamplitRecords: tool({
      description: "Delete one or more Lamplit tasks and/or daily action trackers. Supports explicitly named records and task groups selected by completion status and creation order, such as all completed tasks, the latest five tasks, or the earliest five completed tasks. Resolve the complete group first, ask for confirmation once while naming every selected task/action, and only delete after the user's clear affirmative reply. Delete the whole group in one tool call; never ask separately for each item.",
      inputSchema: z.object({
        records: z.array(z.object({
          recordType: z.enum(["task", "action"]),
          name: z.string().trim().min(1).max(180),
        })).max(100).optional(),
        taskSelection: z.object({
          completed: z.boolean().optional(),
          order: z.enum(["newest", "oldest"]).optional(),
          limit: z.number().int().min(1).max(100).optional(),
        }).optional(),
      }),
      execute: async ({ records, taskSelection }) => {
        if ((!records || records.length === 0) && !taskSelection) {
          return { success: false, needsClarification: true, message: "Identify which tasks or actions the user wants deleted before continuing." };
        }

        const resolved: Array<{ recordType: "task" | "action"; name: string; id: string }> = [];

        if (taskSelection) {
          let taskQuery = supabase.from("tasks")
            .select("id,title,created_at,completed,completed_at")
            .eq("user_id", userId);
          if (typeof taskSelection.completed === "boolean") {
            taskQuery = taskQuery.eq("completed", taskSelection.completed);
          }
          const sortColumn = taskSelection.completed === true ? "completed_at" : "created_at";
          let orderedTaskQuery = taskQuery.order(sortColumn, { ascending: taskSelection.order === "oldest", nullsFirst: false });
          if (taskSelection.limit) orderedTaskQuery = orderedTaskQuery.limit(taskSelection.limit);
          const { data, error } = await orderedTaskQuery;
          if (error) return { success: false, message: error.message };
          const selected = data ?? [];
          resolved.push(...selected.map((task) => ({
            recordType: "task" as const,
            name: task.title,
            id: task.id,
          })));
          if (selected.length === 0) {
            return { success: false, message: "No tasks matched that selection. Nothing was deleted." };
          }
        }

        if (records?.length) {
          const uniqueRecords = records.filter((record, index) =>
            records.findIndex((candidate) =>
              candidate.recordType === record.recordType &&
              normalizeRecordName(candidate.name) === normalizeRecordName(record.name),
            ) === index,
          );
          const lookups = await Promise.all(uniqueRecords.map(async (record) => {
            if (record.recordType === "task") {
              const { data, error } = await supabase.from("tasks")
                .select("id,title").eq("user_id", userId);
              const matches = (data ?? []).filter((task) =>
                normalizeRecordName(task.title) === normalizeRecordName(record.name),
              );
              return { record, matches, error };
            }
            const { data, error } = await supabase.from("trackers")
              .select("id,name").eq("user_id", userId);
            const matches = (data ?? []).filter((tracker) =>
              normalizeRecordName(tracker.name) === normalizeRecordName(record.name),
            );
            return { record, matches, error };
          }));

          const problem = lookups.find((item) => item.error || item.matches.length !== 1);
          if (problem) {
            if (problem.error) return { success: false, message: problem.error.message };
            if (problem.matches.length === 0) return { success: false, message: `I couldn't find the saved ${problem.record.recordType} named ${problem.record.name}. No records were deleted.` };
            return { success: false, needsClarification: true, message: `More than one ${problem.record.recordType} is named ${problem.record.name}. Ask which one they mean. No records were deleted.` };
          }

          for (const item of lookups) {
            const row = item.matches[0] as { id: string; title?: string; name?: string };
            resolved.push({
              recordType: item.record.recordType,
              name: item.record.recordType === "task" ? row.title! : row.name!,
              id: row.id,
            });
          }
        }

        const uniqueResolved = resolved.filter((record, index) =>
          resolved.findIndex((candidate) => candidate.recordType === record.recordType && candidate.id === record.id) === index,
        );
        if (uniqueResolved.length === 0) {
          return { success: false, message: "No matching records were found. Nothing was deleted." };
        }

        const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
        const lastUser = lastUserIndex >= 0 ? messages[lastUserIndex] : undefined;
        const previousUserIndex = messages.slice(0, Math.max(0, lastUserIndex))
          .map((message) => message.role)
          .lastIndexOf("user");
        const confirmation = lastUser ? messageText(lastUser).trim() : "";
        const confirmed = /^(yes|yeah|yep|sure|confirm|confirmed|do it|delete it|delete them|go ahead|please do)(?:[.! ,].*)?$/i.test(confirmation);
        // Match the confirmation prompt in the conversation segment for this
        // deletion request. This survives tab switches and avoids depending on
        // the exact phrase "are you sure" used by the assistant.
        const confirmationPrompt = messages
          .slice(Math.max(0, previousUserIndex + 1), Math.max(0, lastUserIndex))
          .filter((message) => message.role === "assistant")
          .reverse()
          .find((message) => {
            const prompt = messageText(message).toLowerCase();
            const asksForConfirmation =
              /(are you sure|confirm|confirmation|want me to|want to delete|definitely want to|would you like|should i|do you want|please say yes|say yes)/i.test(prompt);
            const refersToDeletion = /\b(delete|remove|deletion)\b/i.test(prompt);
            const namesEveryRecord = uniqueResolved.every((record) =>
              prompt.includes(record.name.toLowerCase()),
            );
            return asksForConfirmation && refersToDeletion && namesEveryRecord;
          });
        const allWereConfirmed = Boolean(confirmationPrompt);

        if (!confirmed || !allWereConfirmed) {
          const names = uniqueResolved.map((record) => record.name);
          const description = names.length === 1
            ? names[0]
            : names.length <= 5
              ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1]
              : names.slice(0, -1).join(", ") + ", and " + names[names.length - 1];
          return {
            success: false,
            needsConfirmation: true,
            selectedCount: uniqueResolved.length,
            selectedRecords: names,
            message: `Ask once: "Are you sure you want to delete ${description}?" Name every selected record in that one confirmation. Do not delete anything yet.`,
          };
        }

        const deletions = await Promise.all(uniqueResolved.map(async (record) => {
          const table = record.recordType === "task" ? "tasks" : "trackers";
          const { error } = await supabase.from(table).delete().eq("id", record.id).eq("user_id", userId);
          return { record, success: !error, error: error?.message };
        }));

        return {
          success: deletions.every((item) => item.success),
          deleted: deletions.filter((item) => item.success).map((item) => item.record),
          failures: deletions.filter((item) => !item.success),
          message: deletions.map((item) => item.success
            ? `Deleted ${item.record.recordType}: ${item.record.name}.`
            : `Could not delete ${item.record.recordType} ${item.record.name}: ${item.error}`).join(" "),
        };
      },
    }),
    setReminderEnabled: tool({
      description: "Enable or disable deadline reminders for the signed-in user's Lamplit account when they ask. This changes the saved reminders setting. Enabling the setting does not itself grant browser notification permission; tell the user if they still need to allow notifications in browser settings.",
      inputSchema: z.object({ enabled: z.boolean() }),
      execute: async ({ enabled }) => {
        const { error } = await supabase.from("user_settings").upsert({
          user_id: userId,
          reminders_enabled: enabled,
        }, { onConflict: "user_id" });
        if (error) return { success: false, message: error.message };
        return {
          success: true,
          enabled,
          requiresBrowserPermission: enabled,
          message: enabled
            ? "Deadline reminders are enabled in the user's Lamplit settings. Browser notification permission may still need to be granted on this device."
            : "Deadline reminders are disabled in the user's Lamplit settings.",
        };
      },
    }),
    addDailyLog: tool({
      description: "Add a note to the user's Lamplit Daily Log. Use only when the user asks you to record, log, or add something to their daily log. Use today's local date unless the user specifies another date.",
      inputSchema: z.object({
        content: z.string().trim().min(1).max(4000),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }),
      execute: async ({ content, date }) => {
        const now = new Date();
        const day = date ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const time = `${String(now.getHours()).padStart(2, "0")} : ${String(now.getMinutes()).padStart(2, "0")}`;
        const { data, error } = await supabase.from("daily_logs").insert({
          user_id: userId,
          date: day,
          time,
          content: content.trim(),
          created_at: now.toISOString(),
        }).select("*").single();
        if (error) return { success: false, message: error.message };
        return { success: true, log: data, message: "Daily log entry saved to Lamplit." };
      },
    }),
  };
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json()) as ChatRequestBody;
        if (!Array.isArray(body.messages)) {
          return new Response("Messages are required", { status: 400 });
        }

        const key = process.env["GROQ_API_KEY"];
        if (!key) {
          return new Response("AI is not configured. Missing GROQ_API_KEY.", { status: 500 });
        }

        const messages = body.messages as UIMessage[];
        const latestUserText = [...messages].reverse().find((message) => message.role === "user");
        const latestQuery = latestUserText ? messageText(latestUserText) : "";
        const isRecordMutation =
          /\b(add|create|delete|remove|make|enable|disable|turn on|turn off|switch on|switch off|start|stop|activate|deactivate)\b/i.test(latestQuery) &&
          /\b(task|action|tracker|reminder)s?\b/i.test(latestQuery);
        let personalContext: PersonalContext | undefined;
        let writeTools: ReturnType<typeof createLamplitTools> | undefined;
        let timeZone = "UTC";

        if (typeof body.accessToken === "string" && body.accessToken.length > 0) {
          try {
            const authenticated = await getAuthenticatedSupabase(body.accessToken);
            const requestedTimeZone = typeof body.timeZone === "string" ? body.timeZone : "UTC";
            try {
              new Intl.DateTimeFormat("en-US", { timeZone: requestedTimeZone });
              timeZone = requestedTimeZone;
            } catch {
              timeZone = "UTC";
            }
            writeTools = createLamplitTools(authenticated.supabase, authenticated.userId, messages, timeZone);
            // CRUD tools query only the exact records they need. Avoid loading
            // entire diary/task/tracker history before a simple write request.
            if (!isRecordMutation) {
              personalContext = await loadPersonalContext(
                authenticated.supabase,
                authenticated.userId,
                messages.map(messageText).join("\n").slice(-6000),
              );
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : "Unable to load your Lamplit data.";
            const status = message.startsWith("Your session") ? 401 : 500;
            return new Response(message, { status });
          }
        }

        const groq = createGroq({ apiKey: key });
        const result = streamText({
          model: groq("openai/gpt-oss-20b"),
          system: [
            systemPrompt(typeof body.name === "string" ? body.name : "", personalContext),
            `The user's current local date and time is ${new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "full", timeStyle: "long" }).format(new Date())} in the ${timeZone} time zone. Interpret dates and times the user gives in this local time zone. For task and reminder dueAt/remindAt values, return the intended local calendar date and wall-clock time in ISO-like form; the server converts that wall-clock time into the correct UTC timestamp. Never treat a local time such as 11:59 PM as UTC.`,
            "For tasks: ask for a task title if missing, then ask for the due date AND time if the user has not provided them. If the user explicitly wants no deadline, save with noDeadlineConfirmed=true and dueAt=null. Tasks do not have goals, counts, targets, or units. Never invent task details or use your own clarification as a title. For daily action trackers: collect the action name and daily target number; a unit is optional. If the user asks to add both a task and an action, handle both in the same turn and ask one combined clarification only for missing details. For deleting: use deleteLamplitRecords for every deletion request. Match the user's reference to a saved task/action even when capitalization, spaces, punctuation, or minor formatting differ; use the saved record's exact name in the tool call. Do not require the user to repeat the exact saved title. If multiple records could match, ask which one. The tool also supports taskSelection filters: set completed=true for completed tasks, order='newest' for latest or order='oldest' for earliest, and limit for a requested number; omit limit to select all matching tasks. For requests such as all completed tasks, latest five completed tasks, or earliest five tasks, select the full group in one tool call. The tool returns the selected names; ask one confirmation naming the entire group. After the user's affirmative reply, call the same tool once with the same selection. The tool validates that the affirmative reply follows a confirmation naming every selected record. Do not ask for confirmation again after the tool succeeds; report the result and stop. A tab switch does not cancel an already given confirmation. For reminder settings: use setReminderEnabled when the user asks to enable or disable reminders; explain that browser notification permission may still be required. Reminders created as tasks need a title and date/time. Keep CRUD responses brief and do not claim success unless the tool confirms it.",
            writeTools ? "This is a signed-in account. You can write tasks, action trackers, and reminder settings using the tools. Never create, change, or delete records unless the user asks." : "This is guest mode or an unauthenticated chat. You cannot take actions on the user's behalf: do not create, edit, delete, or manage tasks, action trackers, reminders, or daily logs. You may discuss them, answer questions, and suggest steps, but the user must make every change themselves. Explain that Lumen's record-management actions require signing in. Never imply that an operation was completed, and do not call unavailable tools.",
          ].join("\n\n"),
          messages: await convertToModelMessages(
            limitConversation(messages, isRecordMutation
              ? { maxMessages: 6, maxTextPerMessage: 900 }
              : { maxMessages: 8, maxTextPerMessage: 1800 }),
          ),
          tools: writeTools,
          stopWhen: writeTools ? stepCountIs(3) : undefined,
          abortSignal: request.signal,
        });

        return result.toUIMessageStreamResponse({ originalMessages: messages });
      },
    },
  },
});
