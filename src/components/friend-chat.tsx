
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useEffect, useMemo, useRef, useState } from "react";

import { useAuth, useGuestMode } from "../components/auth";
import { createClient } from "../lib/supabase";
import { dueMindfulPhrase,markMindfulShown, markMindfulShownInSupabase, syncMindfulShown, } from "../lib/diary-store";
import { ChevronDown } from "lucide-react";
let mindfulShownThisVisit = false;

type Session = {
  id: string;
  title: string;
  createdAt: number;
};

const newSession = (): Session => ({
  id: crypto.randomUUID(),
  title: "New chat",
  createdAt: Date.now(),
});

export function FriendChat({ name }: { name: string }) {
  const user = useAuth();
  const isGuest = useGuestMode();
  if (isGuest) return <GuestFriendChat name={name} />;
  return <RegisteredFriendChat name={name} />;
}


const GUEST_SESSIONS = "lamplit.chat.sessions.v1.guest";
const guestMessagesKey = (id: string) => "lamplit.chat.messages.v1.guest." + id;
const guestMessageTimesKey = (id: string) => "lamplit.chat.message-times.v1.guest." + id;

function GuestFriendChat({ name }: { name: string }) {
  const [sessions, setSessions] = useState<Session[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(GUEST_SESSIONS) ?? "[]") as Session[];
      return saved.length ? saved : [newSession()];
    } catch { return [newSession()]; }
  });
  const [activeId, setActiveId] = useState(() => sessions[0]?.id ?? "");
  const [listOpen, setListOpen] = useState(false);
  const active = sessions.find((item) => item.id === activeId) ?? sessions[0];

  useEffect(() => { localStorage.setItem(GUEST_SESSIONS, JSON.stringify(sessions)); }, [sessions]);

  const startChat = () => {
    const next = newSession();
    setSessions((old) => [next, ...old]);
    setActiveId(next.id);
    setListOpen(false);
  };
  const titleFor = (id: string, value: string) => {
    setSessions((old) => old.map((item) => item.id === id && item.title === "New chat" ? { ...item, title: value.slice(0, 34) } : item));
  };
  const removeSession = (id: string) => {
    localStorage.removeItem(guestMessagesKey(id));
    localStorage.removeItem(guestMessageTimesKey(id));
    const remaining = sessions.filter((item) => item.id !== id);
    if (remaining.length) {
      setSessions(remaining);
      if (activeId === id) setActiveId(remaining[0]!.id);
    } else {
      const next = newSession();
      setSessions([next]);
      setActiveId(next.id);
    }
  };

  return <section className="relative mt-4 flex h-full min-h-0 flex-1 flex-col">
    <div className="flex items-center justify-between">
      <div><h2 className="font-serif text-[22px] leading-none text-ink">Lumen</h2><p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-ink-soft">a friend to talk to</p></div>
      <div className="flex items-center gap-1.5">
        <button onClick={() => setListOpen((v) => !v)} className="rounded-full bg-white/55 px-3.5 py-2 text-[12px] font-medium text-ink-soft ring-1 ring-ink/10">Chats</button>
        <button onClick={startChat} className="rounded-full bg-ink px-3.5 py-2 text-[12px] font-medium text-vellum">New</button>
      </div>
    </div>
    {listOpen && <ul className="glass mt-3 space-y-1 rounded-2xl p-2 ring-1 ring-white/70">{sessions.map((item) => <li key={item.id} className="flex items-center gap-1">
      <button onClick={() => { setActiveId(item.id); setListOpen(false); }} className={`flex-1 truncate rounded-xl px-3 py-2 text-left text-[13px] ${item.id === active?.id ? "bg-ink text-vellum" : "text-ink-soft hover:bg-white/70"}`}>{item.title}</button>
      <button onClick={() => removeSession(item.id)} aria-label="Delete chat" className="rounded-xl px-2.5 py-2 font-mono text-[11px] text-ink-soft">✕</button>
    </li>)}</ul>}
    {active && <GuestChatWindow key={active.id} sessionId={active.id} name={name} onFirstMessage={(value) => titleFor(active.id, value)} />}
  </section>;
}

function GuestChatWindow({ sessionId, name, onFirstMessage }: { sessionId: string; name: string; onFirstMessage: (value: string) => void }) {
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [messageTimes, setMessageTimes] = useState<Record<string, string>>({});
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const transport = useMemo(() => new DefaultChatTransport({
    api: "/api/chat",
    body: { name, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }), [name]);
  const { messages, setMessages, sendMessage, status } = useChat({
    id: sessionId, transport,
    onError: (chatError) => setError(chatError.message || "Something went wrong."),
  });
  const busy = status === "submitted" || status === "streaming";

  useEffect(() => {
    try {
      const raw = localStorage.getItem(guestMessagesKey(sessionId));
      const savedTimes = localStorage.getItem(guestMessageTimesKey(sessionId));
      setMessageTimes(savedTimes ? JSON.parse(savedTimes) as Record<string, string> : {});
      setMessages(raw ? JSON.parse(raw) as UIMessage[] : []);
    } catch { setMessages([]); }
    setHistoryLoading(false);
    inputRef.current?.focus();
  }, [sessionId, setMessages]);

  useEffect(() => {
    if (!historyLoading && !busy) localStorage.setItem(guestMessagesKey(sessionId), JSON.stringify(messages));
  }, [messages, historyLoading, busy, sessionId]);

  useEffect(() => {
    if (historyLoading || messages.length === 0) return;
    const next = { ...messageTimes };
    let changed = false;
    for (const message of messages) {
      if (!next[message.id]) {
        next[message.id] = new Date().toISOString();
        changed = true;
      }
    }
    if (changed) {
      setMessageTimes(next);
      localStorage.setItem(guestMessageTimesKey(sessionId), JSON.stringify(next));
    }
  }, [messages, historyLoading, sessionId, messageTimes]);

  useEffect(() => {
    boxRef.current?.scrollTo({ top: boxRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, status]);

  const submit = () => {
    const value = input.trim();
    if (!value || busy || historyLoading) return;
    setError(null);
    if (!messages.length) onFirstMessage(value);
    void sendMessage({ text: value });
    setInput("");
    inputRef.current?.focus();
  };

  return <>
    <div ref={boxRef} className="glass mt-3 min-h-[180px] min-w-0 flex-1 space-y-3 overflow-y-auto overscroll-y-contain touch-pan-y rounded-3xl p-4 ring-1 ring-white/70 [ -webkit-overflow-scrolling:touch ]">
      {historyLoading && <p className="mt-6 text-center text-[13px] text-ink-soft">Loading conversation…</p>}
      {!historyLoading && !messages.length && <p className="mt-6 text-center font-serif text-[17px] leading-relaxed text-ink-soft">Hey{name ? " " + name : ""} — how&apos;s your day going?</p>}
      {messages.map((message: UIMessage) => <Bubble key={message.id} role={message.role} text={textOf(message)} timestamp={messageTimes[message.id]} />)}
      {busy && <ThinkingIndicator />}
      {error && <p className="rounded-2xl bg-alert/10 px-3 py-2 text-[12px] text-alert">{error}</p>}
    </div>
    <div className="glass mt-3 flex items-end gap-2 rounded-3xl p-2 ring-1 ring-white/70">
      <textarea ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} rows={1} placeholder="Say something…" disabled={historyLoading} className="max-h-28 flex-1 resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed text-ink outline-none placeholder:text-ink-soft/60" />
      <button onClick={submit} disabled={busy || historyLoading || !input.trim()} className="rounded-full bg-ink px-4 py-2.5 text-[13px] font-medium text-vellum transition-opacity disabled:opacity-40">{busy ? "…" : "Send"}</button>
    </div>
  </>;
}

function RegisteredFriendChat({ name }: { name: string }) {
  const user = useAuth();
  const [mindfulSynced, setMindfulSynced] = useState(false);

  useEffect(() => {
  if (!user?.id) return;

  let cancelled = false;

  const loadMindfulState = async () => {
    await syncMindfulShown(user.id);

    if (!cancelled) {
      setMindfulSynced(true);
    }
  };

  void loadMindfulState();

  return () => {
    cancelled = true;
  };
}, [user?.id]);

  const supabase = useMemo(() => createClient(), []);
  const [listOpen, setListOpen] = useState(false);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<string>("");

  useEffect(() => {
    let cancelled = false;

    async function loadSessions() {
      if (!user) {
        setSessions([]);
        setActiveId("");
        setSessionsLoading(false);
        return;
      }

      setSessionsLoading(true);

      const { data, error } = await supabase
        .from("chat_sessions")
        .select("id, title, created_at")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        console.error("Failed to load chat sessions:", error.message);
        setSessionsLoading(false);
        return;
      }

      const loadedSessions: Session[] = (data ?? []).map((row) => ({
        id: row.id,
        title: row.title,
        createdAt: new Date(row.created_at).getTime(),
      }));

      if (loadedSessions.length === 0) {
        const firstSession = newSession();

        const { error: insertError } = await supabase
          .from("chat_sessions")
          .insert({
            id: firstSession.id,
            user_id: user.id,
            title: firstSession.title,
          });

        if (cancelled) return;

        if (insertError) {
          console.error("Failed to create first chat:", insertError.message);
          setSessionsLoading(false);
          return;
        }

        setSessions([firstSession]);
        setActiveId(firstSession.id);
      } else {
        setSessions(loadedSessions);

        setActiveId((currentId) =>
          loadedSessions.some((session) => session.id === currentId)
            ? currentId
            : loadedSessions[0]!.id,
        );
      }

      setSessionsLoading(false);
    }

    void loadSessions();

    return () => {
      cancelled = true;
    };
  }, [user, supabase]);

  // Listen for chat session changes from other devices.
  useEffect(() => {
    if (!user) return;

    async function refreshSessions() {
      const { data, error } = await supabase
        .from("chat_sessions")
        .select("id, title, created_at")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false });

      if (error) {
        console.error("Failed to sync chat sessions:", error.message);
        return;
      }

      const updatedSessions: Session[] = (data ?? []).map((row) => ({
        id: row.id,
        title: row.title,
        createdAt: new Date(row.created_at).getTime(),
      }));

      setSessions(updatedSessions);

      setActiveId((currentId) => {
        if (updatedSessions.some((session) => session.id === currentId)) {
          return currentId;
        }

        return updatedSessions[0]?.id ?? "";
      });
    }

    const channel = supabase
      .channel(`chat-sessions-${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "chat_sessions",
          filter: `user_id=eq.${user.id}`,
        },
        () => {
          void refreshSessions();
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user, supabase]);

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0];
  
  // return (
  //   <p style={{ fontSize: "10px", color: "gray" }}>
  //   Session ID: {active.id}
  // </p>
  // )

  useEffect(() => {
    if (sessionsLoading || sessions.length === 0) return;

    if (!sessions.some((s) => s.id === activeId)) {
      setActiveId(sessions[0]!.id);
    }
  }, [sessions, activeId, sessionsLoading]);

  const startChat = async () => {
    if (!user) return;

    const session = newSession();

    const { error } = await supabase
      .from("chat_sessions")
      .insert({
        id: session.id,
        user_id: user.id,
        title: session.title,
      });

    if (error) {
      console.error("Failed to create new chat:", error.message);
      setSessionError("Unable to create a new chat. Please try again.");
      return;
    }

    setSessions((previous) => [session, ...previous]);
    setActiveId(session.id);
    setListOpen(false);
  };

  const titleFor = async (id: string, text: string) => {
    const session = sessions.find((item) => item.id === id);

    if (!session || session.title !== "New chat" || !user) return;

    const newTitle = text.slice(0, 34);

    const { error } = await supabase
      .from("chat_sessions")
      .update({ title: newTitle })
      .eq("id", id)
      .eq("user_id", user.id);

    if (error) {
      console.error("Failed to update chat title:", error.message);
      setSessionError("Unable to update the chat title.");
      return;
    }

    setSessions((previous) =>
      previous.map((item) =>
        item.id === id ? { ...item, title: newTitle } : item,
      ),
    );
  };

  const removeSession = async (id: string) => {
    if (!user) return;

    const { error } = await supabase
      .from("chat_sessions")
      .delete()
      .eq("id", id)
      .eq("user_id", user.id);

    if (error) {
      console.error("Failed to delete chat session:", error.message);
      setSessionError("Unable to delete this chat. Please try again.");
      return;
    }

    const remaining = sessions.filter((session) => session.id !== id);

    if (remaining.length > 0) {
      setSessions(remaining);

      if (id === activeId) {
        setActiveId(remaining[0]!.id);
      }
    } else {
      const replacement = newSession();

      const { error: insertError } = await supabase
        .from("chat_sessions")
        .insert({
          id: replacement.id,
          user_id: user.id,
          title: replacement.title,
        });

      if (insertError) {
        console.error("Failed to create replacement chat:", insertError.message);
        setSessionError("Unable to create a replacement chat.");
        setSessions([]);
        setActiveId("");
        return;
      }

      setSessions([replacement]);
      setActiveId(replacement.id);
    }
  };

  return (
    <section className="relative mt-4 flex h-full min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-serif text-[22px] leading-none text-ink">
            Lumen
          </h2>
          <p className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-ink-soft">
            a friend to talk to
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setListOpen((value) => !value)}
            className="rounded-full bg-white/55 px-3.5 py-2 text-[12px] font-medium text-ink-soft ring-1 ring-ink/10 backdrop-blur-md transition-colors hover:bg-white/85"
          >
            Chats
          </button>
          <button
            onClick={startChat}
            className="rounded-full bg-ink px-3.5 py-2 text-[12px] font-medium text-vellum transition-opacity hover:opacity-90"
          >
            New
          </button>
        </div>
      </div>

      {listOpen && (
        <ul className="glass mt-3 space-y-1 rounded-2xl p-2 ring-1 ring-white/70">
          {sessions.map((session) => (
            <li key={session.id} className="flex items-center gap-1">
              <button
                onClick={() => {
                  setActiveId(session.id);
                  setListOpen(false);
                }}
                className={`flex-1 truncate rounded-xl px-3 py-2 text-left text-[13px] ${
                  session.id === active?.id
                    ? "bg-ink text-vellum"
                    : "text-ink-soft hover:bg-white/70"
                }`}
              >
                {session.title}
              </button>
              <button
                onClick={() => removeSession(session.id)}
                aria-label="Delete chat"
                className="rounded-xl px-2.5 py-2 font-mono text-[11px] text-ink-soft hover:text-alert"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}

      {sessionsLoading ? (
        <p>Loading chats...</p>
      ) : active ? (
        <ChatWindow
          key={active.id}
          sessionId={active.id}
          name={name}
          mindfulSynced={mindfulSynced}
          onFirstMessage={(text) => titleFor(active.id, text)}
        />
      ) : (
        <p>Unable to load your chats. Please refresh.</p>
      )}
    </section>
  );
}

function ChatWindow({
  sessionId,
  name,
  mindfulSynced,
  onFirstMessage,
}: {
  sessionId: string;
  name: string;
  mindfulSynced: boolean;
  onFirstMessage: (text: string) => void;
}) {
  const user = useAuth();
  const supabase = useMemo(() => createClient(), []);
  const savedMessageIds = useRef(new Set<string>());
  const savingMessageIds = useRef(new Set<string>());

  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [messageTimes, setMessageTimes] = useState<Record<string, string>>({});

  const boxRef = useRef<HTMLDivElement | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        body: { name, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      }),
    [name],
  );

  const { messages, setMessages, sendMessage, status } = useChat({
    id: sessionId,
    transport,
    onError: (chatError) =>
      setError(chatError.message || "Something went wrong."),
  });

  const busy = status === "submitted" || status === "streaming";

  // Ensure the database session exists before loading its messages.
  useEffect(() => {
    let cancelled = false;

    async function prepareSessionAndLoadMessages() {
      if (!user) {
        setHistoryLoading(false);
        return;
      }

      setHistoryLoading(true);
      savedMessageIds.current = new Set();
      savingMessageIds.current = new Set();

      const { data: existingSession, error: checkError } = await supabase
        .from("chat_sessions")
        .select("id")
        .eq("id", sessionId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (cancelled) return;

      if (checkError) {
        console.error("Failed to check chat session:", checkError.message);
        setError("Unable to load this chat. Please refresh and try again.");
        setHistoryLoading(false);
        return;
      }

      if (!existingSession) {
        const { error: insertError } = await supabase
          .from("chat_sessions")
          .insert({
            id: sessionId,
            user_id: user.id,
            title: "New chat",
          });

        if (cancelled) return;

        if (insertError) {
          console.error(
            "Failed to create chat session:",
            insertError.message,
          );
          setError("Unable to create this chat. Please refresh and try again.");
          setHistoryLoading(false);
          return;
        }
      }

      const { data, error: loadError } = await supabase
        .from("chat_messages")
        .select("id, client_message_id, role, content, created_at")
        .eq("user_id", user.id)
        .eq("session_id", sessionId)
        .order("created_at", { ascending: true });

      if (cancelled) return;

      if (loadError) {
        console.error("Failed to load chat history:", loadError.message);
        setError("Unable to load your chat history.");
      } else {
        savedMessageIds.current = new Set(
          (data ?? []).map((row) => row.client_message_id ?? row.id),
        );

        const loadedRows = data ?? [];
        setMessageTimes(Object.fromEntries(
          loadedRows.map((row) => [row.client_message_id ?? row.id, row.created_at]),
        ));
        const loadedMessages = loadedRows.map((row) => ({
          id: row.client_message_id ?? row.id,
          role: row.role as "user" | "assistant",
          parts: [{ type: "text" as const, text: row.content }],
        }));
        const uniqueMessages = Array.from(
          new Map(loadedMessages.map((message) => [message.id, message])).values(),
        );
        setMessages(uniqueMessages);
      }

      setHistoryLoading(false);
    }

    void prepareSessionAndLoadMessages();

    return () => {
      cancelled = true;
    };
  }, [sessionId, user, supabase, setMessages]);


  // Listen for messages inserted from other devices.
  useEffect(() => {
    if (historyLoading || !user) return;

    const channel = supabase
      .channel(`chat-messages-${sessionId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "chat_messages",
          filter: `session_id=eq.${sessionId}`,
        },
        (payload) => {
          const row = payload.new as {
            id: string;
            client_message_id: string | null;
            user_id: string;
            role: "user" | "assistant";
            content: string;
            created_at: string;
          };

          // Only accept messages belonging to this account.
          if (row.user_id !== user.id) return;

          const messageId = row.client_message_id ?? row.id;

          const incoming: UIMessage = {
            id: messageId,
            role: row.role,
            parts: [{ type: "text", text: row.content }],
          };

          setMessageTimes((previous) => ({ ...previous, [messageId]: row.created_at }));
          setMessages((previous) => {
            if (previous.some((message) => message.id === messageId)) return previous;
            return [...previous, incoming];
          });

          savedMessageIds.current.add(messageId);
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [historyLoading, sessionId, user, supabase, setMessages]);


  // Persist completed messages after the database history has loaded.
  useEffect(() => {
    if (historyLoading || !user || messages.length === 0) {
      return;
    }

    let cancelled = false;
    const currentUser = user;

    async function saveMessages() {
      for (const message of messages) {
        if (cancelled) return;

        if (
          savedMessageIds.current.has(message.id) ||
          savingMessageIds.current.has(message.id) ||
          (message.role !== "user" && message.role !== "assistant") ||
          (busy && message.role !== "user")
        ) {
          continue;
        }

        const content = message.parts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("")
          .trim();

        if (!content) continue;

        savingMessageIds.current.add(message.id);

        const { error: saveError } = await supabase
          .from("chat_messages")
          .upsert(
            {
              session_id: sessionId,
              user_id: currentUser.id,
              client_message_id: message.id,
              role: message.role,
              content,
            },
            {
              onConflict: "session_id,client_message_id",
              ignoreDuplicates: true,
            },
          );

        savingMessageIds.current.delete(message.id);

        if (saveError) {
          console.error("Failed to save chat message:", saveError.message);
        } else {
          savedMessageIds.current.add(message.id);
          setMessageTimes((previous) => ({
            ...previous,
            [message.id]: new Date().toISOString(),
          }));
        }
      }
    }

    void saveMessages();

    return () => {
      cancelled = true;
    };
  }, [messages, busy, historyLoading, user, supabase, sessionId]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [sessionId]);

  // Show a mindfulness thought at most once per visit when one is due.
  
  useEffect(() => {
    if (
      !mindfulSynced ||
      !user?.id ||
      mindfulShownThisVisit ||
      historyLoading ||
      messages.length > 0
    ) {
      return;
    }

    const phrase = dueMindfulPhrase();
    if (!phrase) return;

    mindfulShownThisVisit = true;

    const now = Date.now();
    void markMindfulShownInSupabase(user.id, now);

    setMessages([
      {
        id: `mindful-${Date.now()}`,
        role: "assistant",
        parts: [
          {
            type: "text",
            text: `Something I've been sitting with${name ? `, ${name}` : ""}:\n\n${phrase}`,
          },
        ],
      },
    ]);

    onFirstMessage("A thought for this fortnight");
  }, [
    mindfulSynced,
    user?.id,
    name,
    historyLoading,
    messages.length,
    setMessages,
    onFirstMessage,
  ]);


  useEffect(() => {
    boxRef.current?.scrollTo({
      top: boxRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, status]);

  const submit = async () => {
    const text = input.trim();

    if (!text || busy || historyLoading || !user) return;

    setError(null);

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    const accessToken = sessionData.session?.access_token;

    if (sessionError || !accessToken) {
      setError("Your session has expired. Please sign in again.");
      return;
    }

    if (messages.length === 0) {
      onFirstMessage(text);
    }

    void sendMessage(
      { text },
      { body: { accessToken } },
    );
    setInput("");
    inputRef.current?.focus();
  };

  return (
    <>
      <div
        ref={boxRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const distanceFromBottom =
            el.scrollHeight - el.scrollTop - el.clientHeight;

          setShowScrollButton(distanceFromBottom > 100);
        }}
        className="glass mt-3 min-h-[180px] min-w-0 flex-1 space-y-3 overflow-y-auto overscroll-y-contain touch-pan-y rounded-3xl p-4 ring-1 ring-white/70 [ -webkit-overflow-scrolling:touch ]"
      >
        {historyLoading && (
          <p className="mt-6 text-center text-[13px] text-ink-soft">
            Loading conversation…
          </p>
        )}

        {!historyLoading && messages.length === 0 && (
          <p className="mt-6 text-center font-serif text-[17px] leading-relaxed text-ink-soft">
            Hey{name ? ` ${name}` : ""} — how&apos;s your day going?
          </p>
        )}

        {messages.map((message: UIMessage) => (
          <Bubble
            key={message.id}
            role={message.role}
            text={textOf(message)}
            timestamp={messageTimes[message.id]}
          />
        ))}

        {busy && <ThinkingIndicator />}

        {error && (
          <p className="rounded-2xl bg-alert/10 px-3 py-2 text-[12px] text-alert">
            {error}
          </p>
        )}
      </div>

      {showScrollButton && (
        <button
          type="button"
          onClick={() => {
            boxRef.current?.scrollTo({
              top: boxRef.current.scrollHeight,
              behavior: "smooth",
            });
          }}
          className="absolute bottom-24 right-7 z-20 flex h-10 w-10 items-center justify-center rounded-full border border-white/70 bg-white/80 text-ink shadow-lg backdrop-blur-md transition hover:scale-105 dark:border-white/20 dark:bg-[#30283B]/90 dark:text-white"
          aria-label="Scroll to latest message"
        >
          <ChevronDown size={20} />
        </button>
      )}

      <div className="glass mt-3 flex items-end gap-2 rounded-3xl p-2 ring-1 ring-white/70">
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder="Say something…"
          disabled={historyLoading || !user}
          className="max-h-28 flex-1 resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed text-ink outline-none placeholder:text-ink-soft/60"
        />
        

        <button
          onClick={submit}
          disabled={busy || historyLoading || !user || input.trim().length === 0}
          className="rounded-full bg-ink px-4 py-2.5 text-[13px] font-medium text-vellum transition-opacity disabled:opacity-40"
        >
          {busy ? "…" : "Send"}
        </button>
      </div>
    </>
  );
}

function textOf(message: UIMessage): string {
  return message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim();
}

const URL_RE = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/g;

function linkify(text: string, mine: boolean) {
  const parts = text.split(URL_RE);

  return parts.map((part, index) => {
    if (!URL_RE.test(part)) return part;

    URL_RE.lastIndex = 0;
    const href = part.startsWith("http") ? part : `https://${part}`;

    return (
      <a
        key={index}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={`break-all underline underline-offset-2 ${
          mine ? "text-vellum" : "text-ink"
        }`}
      >
        {part}
      </a>
    );
  });
}

function formatMessageTimestamp(timestamp?: string): string {
  if (!timestamp) return "";
  const messageDate = new Date(timestamp);
  if (Number.isNaN(messageDate.getTime())) return "";
  const elapsedDays = Math.floor(Math.max(0, Date.now() - messageDate.getTime()) / 86_400_000);
  if (elapsedDays <= 2) {
    return new Intl.DateTimeFormat(undefined, {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    }).format(messageDate);
  }
  if (elapsedDays <= 7) return `${elapsedDays} days ago`;
  if (elapsedDays <= 28) {
    const weeks = Math.floor(elapsedDays / 7);
    return `${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
  }
  if (elapsedDays <= 365) {
    const months = Math.max(1, Math.floor(elapsedDays / 30));
    return `${months} ${months === 1 ? "month" : "months"} ago`;
  }
  const years = Math.max(1, Math.floor(elapsedDays / 365));
  return `${years} ${years === 1 ? "year" : "years"} ago`;
}

function ThinkingIndicator() {
  return <div className="flex w-fit items-center gap-2 rounded-2xl bg-white/55 px-3.5 py-2.5 ring-1 ring-ink/5" aria-label="Lumen is thinking">
    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-soft">Lumen is thinking</span>
    <span className="flex items-center gap-1"><i className="thinking-dot"/><i className="thinking-dot thinking-dot-delay-1"/><i className="thinking-dot thinking-dot-delay-2"/></span>
  </div>;
}
function Bubble({ role, text, timestamp }: { role: string; text: string; timestamp?: string | undefined }) {
  if (!text) return null;

  const mine = role === "user";
  const timeLabel = formatMessageTimestamp(timestamp);

  return (
    <div className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
      <p
        className={`max-w-[82%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-[15px] leading-relaxed ${
          mine
            ? "bg-ink text-vellum"
            : "bg-primary/20 text-ink ring-1 ring-primary/25 backdrop-blur-md"
        }`}
      >
        {linkify(text, mine)}
      </p>
      {timeLabel && (
        <span className="mt-1 px-1 font-mono text-[9px] text-ink-soft/75">{timeLabel}</span>
      )}
    </div>
  );
}
