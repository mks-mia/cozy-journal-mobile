import { createFileRoute } from "@tanstack/react-router";
import { createGroq } from "@ai-sdk/groq";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { convertToModelMessages, streamText, type UIMessage } from "ai";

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
        "Use it when relevant to answer questions about their diary, daily life, tasks, action trackers, goals, and progress. You have access to the complete records currently saved in Supabase, not just recent records.",
        "Treat these records as the source of truth. If a record is absent, do not claim to remember it. Do not invent details or infer more than the records support.",
        "A record deleted from Supabase will not be included in future requests. Never claim to have access to deleted records.",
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

async function loadPersonalContext(accessToken: string): Promise<PersonalContext> {
  const supabaseUrl = import.meta.env["VITE_PUBLIC_SUPABASE_URL"];
  const supabaseKey = import.meta.env["VITE_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];

  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Supabase is not configured on the server.");
  }

  const supabase = createSupabaseClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });

  const { data: authData, error: authError } = await supabase.auth.getUser(accessToken);
  if (authError || !authData.user) {
    throw new Error("Your session could not be verified. Please sign in again.");
  }

  const userId = authData.user.id;
  const [pages, logs, tasks, trackers, progress] = await Promise.all([
    supabase.from("diary_pages").select("*").eq("user_id", userId).order("updated_at", { ascending: false }),
    supabase.from("daily_logs").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
    supabase.from("tasks").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
    supabase.from("trackers").select("*").eq("user_id", userId).order("created_at", { ascending: true }),
    supabase.from("tracker_progress").select("*").eq("user_id", userId).order("date", { ascending: false }),
  ]);

  const queryErrors = [pages.error, logs.error, tasks.error, trackers.error, progress.error].filter(Boolean);
  if (queryErrors.length > 0) {
    console.error("Failed to load complete Lamplit context:", queryErrors);
    throw new Error("Unable to load your Lamplit data right now. Please try again.");
  }

  return {
    diaryPages: pages.data ?? [],
    dailyLogs: logs.data ?? [],
    tasks: tasks.data ?? [],
    trackers: trackers.data ?? [],
    trackerProgress: progress.data ?? [],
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

        if (typeof body.accessToken === "string" && body.accessToken.length > 0) {
          try {
            personalContext = await loadPersonalContext(body.accessToken);
          } catch (error) {
            const message = error instanceof Error ? error.message : "Unable to load your Lamplit data.";
            const status = message.startsWith("Your session") ? 401 : 500;
            return new Response(message, { status });
          }
        }

        const groq = createGroq({ apiKey: key });
        const result = streamText({
          model: groq("openai/gpt-oss-20b"),
          system: systemPrompt(typeof body.name === "string" ? body.name : "", personalContext),
          messages: await convertToModelMessages(messages),
          abortSignal: request.signal,
        });

        return result.toUIMessageStreamResponse({ originalMessages: messages });
      },
    },
  },
});
