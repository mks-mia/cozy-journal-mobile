import { createFileRoute } from "@tanstack/react-router";
import { createGroq } from "@ai-sdk/groq";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { convertToModelMessages, stepCountIs, streamText, tool, type UIMessage } from "ai";
import { z } from "zod";

type ChatRequestBody = {
  messages?: unknown;
  name?: unknown;
  accessToken?: unknown;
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

function limitConversation(messages: UIMessage[]): UIMessage[] {
  // Recent turns retain conversational continuity without resending the entire chat.
  return messages.slice(-8).map((message) => {
    let remainingText = 1800;
    const parts = (message.parts ?? []).map((part) => {
      if (part.type !== "text") return part;
      const text = part.text.slice(0, remainingText);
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

async function loadPersonalContext(accessToken: string, query: string): Promise<PersonalContext> {
  const { supabase, userId } = await getAuthenticatedSupabase(accessToken);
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

function createLamplitTools(supabase: ReturnType<typeof createSupabaseClient>, userId: string, messages: UIMessage[]) {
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
      description: "Create and save a task in the signed-in user's Lamplit task list. Use only when the user clearly asks you to add or create a task. Include a due date/time only when the user specifies one; otherwise use null.",
      inputSchema: z.object({
        title: z.string().trim().max(180).nullable(),
        dueAt: z.string().datetime().nullable().optional(),
      }),
      execute: async ({ title, dueAt }) => {
        if (!title?.trim()) return { success: false, needsInformation: true, message: "Ask the user what they want the task to be called. Do not create a task yet." };
        return createTaskRecord(title, dueAt ?? null);
      },
    }),
    createReminder: tool({
      description: "Create a dated reminder in Lamplit. Reminders are saved as tasks with a due date/time, so they appear in Tasks and use the existing deadline reminder system. Only create one when the user clearly asks to be reminded. Device notifications still depend on the user's permission and reminder settings.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(180),
        remindAt: z.string().datetime(),
      }),
      execute: async ({ title, remindAt }) => {
        const result = await createTaskRecord(title, remindAt);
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
    deleteLamplitRecord: tool({
      description: "Delete a task or daily action tracker only after the user has confirmed the exact record name. First ask: Are you sure you wanna delete {name}? Only proceed after a clear yes in the user's latest message.",
      inputSchema: z.object({
        recordType: z.enum(["task", "action"]),
        name: z.string().trim().min(1).max(180),
      }),
      execute: async ({ recordType, name }) => {
        const recent = messages.slice(-4);
        const lastUser = [...recent].reverse().find((message) => message.role === "user");
        const priorAssistant = [...recent].reverse().find((message) => message.role === "assistant");
        const confirmation = lastUser ? messageText(lastUser).trim().toLowerCase() : "";
        const confirmed = /^(yes|yes please|confirm|confirmed|do it|delete it|go ahead|yep|yeah|sure)[.! ]*$/.test(confirmation);
        const asked = priorAssistant ? messageText(priorAssistant).toLowerCase() : "";
        if (!confirmed || !asked.includes("sure") || !asked.includes(name.toLowerCase())) {
          return { success: false, needsConfirmation: true, message: `Ask the user: "Are you sure you wanna delete ${name}?" Do not delete yet.` };
        }

        if (recordType === "task") {
          const { data: matches, error } = await supabase.from("tasks").select("id,title").eq("user_id", userId).ilike("title", name);
          if (error) return { success: false, message: error.message };
          if (!matches?.length) return { success: false, message: `I couldn't find a saved task named ${name}.` };
          if (matches.length > 1) return { success: false, needsConfirmation: true, message: "More than one task has that name. Ask which one they mean before deleting." };
          const { error: deleteError } = await supabase.from("tasks").delete().eq("id", matches[0]!.id).eq("user_id", userId);
          return deleteError ? { success: false, message: deleteError.message } : { success: true, message: `Deleted task: ${name}.` };
        }

        const { data: matches, error } = await supabase.from("trackers").select("id,name").eq("user_id", userId).ilike("name", name);
        if (error) return { success: false, message: error.message };
        if (!matches?.length) return { success: false, message: `I couldn't find a saved action named ${name}.` };
        if (matches.length > 1) return { success: false, needsConfirmation: true, message: "More than one action has that name. Ask which one they mean before deleting." };
        const { error: deleteError } = await supabase.from("trackers").delete().eq("id", matches[0]!.id).eq("user_id", userId);
        return deleteError ? { success: false, message: deleteError.message } : { success: true, message: `Deleted action: ${name}.` };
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
        let personalContext: PersonalContext | undefined;
        let writeTools: ReturnType<typeof createLamplitTools> | undefined;

        if (typeof body.accessToken === "string" && body.accessToken.length > 0) {
          try {
            const authenticated = await getAuthenticatedSupabase(body.accessToken);
            writeTools = createLamplitTools(authenticated.supabase, authenticated.userId, messages);
            personalContext = await loadPersonalContext(body.accessToken, messages.map(messageText).join("\n").slice(-6000));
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
            "When the signed-in user asks to create a task but has not supplied a task name, ask what the task should be called. Never use your own clarification question as the task title, and never invent a title. If the task name is provided, create it immediately; a due date is optional. For a new action tracker, collect both the action name and daily target number before creating it; if either is missing, ask only for the missing detail and do not create anything. A unit is optional. For delete requests, identify the exact task/action and ask 'Are you sure you wanna delete {name}?' first. Delete only after the user clearly confirms in their next message. Use the delete tool and do not claim success unless it confirms deletion. For reminders, ask for missing title or date/time; reminders are saved as dated tasks. Device notifications depend on the user's existing settings. Keep task/action operations brief and avoid unnecessary tool calls.",
            writeTools ? "You can create records in the authenticated user's Lamplit account using the available tools. Never create records without the user's request." : "This is a guest or unauthenticated chat. You cannot write to saved Lamplit data. Do not claim to have added or saved tasks, reminders, trackers, or logs.",
          ].join("\n\n"),
          messages: await convertToModelMessages(limitConversation(messages)),
          tools: writeTools,
          stopWhen: writeTools ? stepCountIs(5) : undefined,
          abortSignal: request.signal,
        });

        return result.toUIMessageStreamResponse({ originalMessages: messages });
      },
    },
  },
});
