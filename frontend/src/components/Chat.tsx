"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { REDACTED_TEXT, type Citation, type Conversation, type Message, type SseMeta } from "@vl/shared";
import { ApiError, api } from "@/lib/api";
import { useDocuments } from "@/lib/hooks";
import { readSse } from "@/lib/sse";
import { CitationPanel, locationLabel } from "./CitationPanel";
import { ConfirmDialog } from "./ConfirmDialog";
import { SafeMarkdown } from "./SafeMarkdown";

interface Source {
  n: number;
  citation: Citation;
}

/** Numbers sources by first appearance and inserts ⟦n⟧ markers at the end of each cited span. */
function prepareAnswer(m: Message): { text: string; sources: Source[] } {
  const sources: Source[] = [];
  const keyOf = (c: Citation) => c.passageId ?? `${c.state}-${c.ordinal}`;
  const numberOf = new Map<string, number>();
  for (const c of m.citations) {
    const k = keyOf(c);
    if (!numberOf.has(k)) {
      numberOf.set(k, sources.length + 1);
      sources.push({ n: sources.length + 1, citation: c });
    }
  }
  const inserts = new Map<number, Set<number>>();
  for (const c of m.citations) {
    let pos = Math.min(c.answerEnd, m.content.length);
    while (pos > c.answerStart && /\s/.test(m.content[pos - 1]!)) pos--;
    if (!inserts.has(pos)) inserts.set(pos, new Set());
    inserts.get(pos)!.add(numberOf.get(keyOf(c))!);
  }
  let text = m.content;
  for (const pos of [...inserts.keys()].sort((a, b) => b - a)) {
    const marks = [...inserts.get(pos)!].sort((a, b) => a - b).map((n) => `⟦${n}⟧`).join("");
    text = text.slice(0, pos) + marks + text.slice(pos);
  }
  return { text, sources };
}

function SourceChip({ source, active, onOpen }: { source: Source; active: boolean; onOpen: () => void }) {
  const c = source.citation;
  if (c.state !== "live") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2 py-1 text-xs text-stone-500">
        [{source.n}] {c.state === "superseded" ? `superseded version (v${c.versionNumber})` : "source deleted"}
      </span>
    );
  }
  return (
    <button
      onClick={onOpen}
      className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1 text-left text-xs ${
        active ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 bg-white hover:border-stone-500"
      }`}
    >
      <span className="font-semibold">[{source.n}]</span>
      <span className="truncate">
        {c.documentName} (v{c.versionNumber}
        {locationLabel(c) ? `, ${locationLabel(c)}` : ""})
      </span>
    </button>
  );
}

function AssistantMessage({
  message,
  activeCitation,
  onOpen,
  onRetry,
}: {
  message: Message;
  activeCitation: Citation | null;
  onOpen: (c: Citation) => void;
  onRetry?: () => void;
}) {
  const { text, sources } = useMemo(() => prepareAnswer(message), [message]);
  if (message.status === "redacted") {
    return <p className="text-sm italic text-stone-500">{REDACTED_TEXT}</p>;
  }
  if (message.status === "not_found") {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{message.content}</div>
    );
  }
  if (message.status === "error") {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
        <span>{message.content}</span>
        {onRetry && (
          <button onClick={onRetry} className="shrink-0 rounded-md border border-red-300 bg-white px-2 py-1 text-xs">
            Retry
          </button>
        )}
      </div>
    );
  }
  const byNumber = new Map(sources.map((s) => [s.n, s]));
  return (
    <div>
      <SafeMarkdown
        text={text}
        renderMarker={(n) => {
          const s = byNumber.get(n);
          const live = s?.citation.state === "live";
          return (
            <button
              onClick={() => s && live && onOpen(s.citation)}
              className={`mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded px-1 align-super text-[10px] font-semibold ${
                live ? "bg-stone-200 text-stone-800 hover:bg-stone-300" : "bg-stone-100 text-stone-400"
              }`}
              title={live ? "Open source" : "Source no longer available"}
            >
              {n}
            </button>
          );
        }}
      />
      {sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {sources.map((s) => (
            <SourceChip
              key={s.n}
              source={s}
              active={activeCitation?.passageId === s.citation.passageId && s.citation.passageId !== null}
              onOpen={() => onOpen(s.citation)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Chat({ initialId, initialQuestion }: { initialId: string | null; initialQuestion?: string | null }) {
  const { documents } = useDocuments();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(initialId);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<{ question: string; text: string; meta: SseMeta | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<Citation | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [toDelete, setToDelete] = useState<Conversation | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const autoAsked = useRef(false);

  const loadList = useCallback(async () => {
    const r = await api.get<{ conversations: Conversation[] }>("/conversations");
    setConversations(r.conversations);
  }, []);

  const loadConversation = useCallback(async (id: string) => {
    try {
      const r = await api.get<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`);
      setConversation(r.conversation);
      setMessages(r.messages);
      setNotFound(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotFound(true);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    setActive(null);
    if (conversationId) void loadConversation(conversationId);
    else {
      setConversation(null);
      setMessages([]);
      setNotFound(false);
    }
  }, [conversationId, loadConversation]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streaming?.text]);

  const readyDocs = (documents ?? []).filter((d) => d.currentVersion);
  const scopeNames = conversation?.documentScope
    ? (documents ?? []).filter((d) => conversation.documentScope!.includes(d.id)).map((d) => d.name)
    : null;

  const send = useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q || streaming) return;
      setError(null);
      setInput("");
      let id = conversationId;
      try {
        if (!id) {
          const r = await api.post<{ conversation: Conversation }>("/conversations", {
            documentScope: scope.length ? scope : undefined,
          });
          id = r.conversation.id;
          setConversationId(id);
          setConversation(r.conversation);
          window.history.replaceState(null, "", `/chat/${id}`);
        }
        setStreaming({ question: q, text: "", meta: null });
        const res = await api.stream(`/conversations/${id}/messages`, { question: q });
        let final: Message | null = null;
        await readSse(res, (e) => {
          if (e.event === "meta") setStreaming((s) => (s ? { ...s, meta: e.data } : s));
          if (e.event === "delta") setStreaming((s) => (s ? { ...s, text: s.text + e.data.text } : s));
          if (e.event === "done") final = e.data.message;
          if (e.event === "error") setError(e.data.message);
        });
        void final;
        await loadConversation(id);
        void loadList();
      } catch (e) {
        setInput(q);
        setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
      } finally {
        setStreaming(null);
      }
    },
    [conversationId, scope, streaming, loadConversation, loadList],
  );

  useEffect(() => {
    if (initialQuestion && !autoAsked.current && conversationId && conversation) {
      autoAsked.current = true;
      window.history.replaceState(null, "", `/chat/${conversationId}`);
      void send(initialQuestion);
    }
  }, [initialQuestion, conversationId, conversation, send]);

  async function deleteConversation() {
    if (!toDelete) return;
    await api.del(`/conversations/${toDelete.id}`);
    if (toDelete.id === conversationId) {
      setConversationId(null);
      window.history.replaceState(null, "", "/chat");
    }
    setToDelete(null);
    void loadList();
  }

  const lastQuestion = [...messages].reverse().find((m) => m.role === "user")?.content;

  return (
    <div className="flex h-[calc(100vh-3.5rem)] min-h-0">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-stone-200 bg-white md:flex">
        <div className="p-3">
          <button
            onClick={() => {
              setConversationId(null);
              window.history.replaceState(null, "", "/chat");
            }}
            className="w-full rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-800"
          >
            New conversation
          </button>
        </div>
        <ul className="flex-1 overflow-y-auto px-2 pb-3 text-sm">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center">
              <button
                onClick={() => {
                  setConversationId(c.id);
                  window.history.replaceState(null, "", `/chat/${c.id}`);
                }}
                className={`flex-1 truncate rounded-md px-2 py-1.5 text-left ${
                  c.id === conversationId ? "bg-stone-100 font-medium" : "hover:bg-stone-50"
                }`}
              >
                {c.title}
              </button>
              <button
                onClick={() => setToDelete(c)}
                aria-label="Delete conversation"
                className="invisible rounded px-1.5 text-stone-400 hover:text-red-600 group-hover:visible"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-6">
            {notFound ? (
              <div className="py-16 text-center">
                <p className="mb-2 font-medium">Conversation not found</p>
                <Link href="/chat" className="text-sm underline">
                  Start a new conversation
                </Link>
              </div>
            ) : !conversationId ? (
              <div className="py-8">
                <h1 className="mb-1 text-xl font-semibold">Ask about your documents</h1>
                <p className="mb-5 text-sm text-stone-600">
                  Answers come only from your documents, with a source for every claim. If the answer isn&apos;t in them,
                  you&apos;ll be told so.
                </p>
                {documents && readyDocs.length === 0 ? (
                  <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    You have no ready documents yet. <Link href="/documents" className="underline">Upload one first.</Link>
                  </p>
                ) : (
                  <fieldset className="rounded-lg border border-stone-200 bg-white p-3">
                    <legend className="px-1 text-xs font-medium uppercase tracking-wide text-stone-500">Search in</legend>
                    <label className="flex items-center gap-2 py-1 text-sm">
                      <input type="checkbox" checked={scope.length === 0} onChange={() => setScope([])} />
                      All ready documents ({readyDocs.length})
                    </label>
                    <div className="mt-1 max-h-40 overflow-y-auto">
                      {readyDocs.map((d) => (
                        <label key={d.id} className="flex items-center gap-2 py-0.5 pl-5 text-sm text-stone-700">
                          <input
                            type="checkbox"
                            checked={scope.includes(d.id)}
                            onChange={(e) =>
                              setScope((s) => (e.target.checked ? [...s, d.id] : s.filter((x) => x !== d.id)))
                            }
                          />
                          <span className="truncate">{d.name}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </div>
            ) : (
              scopeNames && (
                <p className="mb-4 text-xs text-stone-500">Searching only: {scopeNames.join(", ") || "selected documents"}</p>
              )
            )}

            <div className="space-y-6">
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-stone-900 px-4 py-2 text-sm text-white">{m.content}</p>
                  </div>
                ) : (
                  <div key={m.id} className="text-[15px] leading-relaxed">
                    <AssistantMessage
                      message={m}
                      activeCitation={active}
                      onOpen={setActive}
                      onRetry={m.status === "error" && lastQuestion ? () => send(lastQuestion) : undefined}
                    />
                  </div>
                ),
              )}
              {streaming && (
                <>
                  <div className="flex justify-end">
                    <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-stone-900 px-4 py-2 text-sm text-white">
                      {streaming.question}
                    </p>
                  </div>
                  <div className="text-[15px] leading-relaxed">
                    {streaming.meta && streaming.meta.notReady.length > 0 && (
                      <p className="mb-2 text-xs text-amber-700">
                        Not searched yet (still processing): {streaming.meta.notReady.map((d) => d.name).join(", ")}
                      </p>
                    )}
                    {streaming.text ? (
                      <SafeMarkdown text={streaming.text.replace(/^NOT_FOUND\s*/, "")} />
                    ) : (
                      <p className="animate-pulse text-sm text-stone-500">Searching your documents…</p>
                    )}
                    {streaming.text && <p className="mt-2 text-xs text-stone-400">Checking sources…</p>}
                  </div>
                </>
              )}
            </div>
            <div ref={bottomRef} />
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
          className="border-t border-stone-200 bg-white"
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2 px-4 py-3">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              maxLength={2000}
              rows={1}
              placeholder="Ask a question about your documents…"
              disabled={notFound || (documents !== null && readyDocs.length === 0)}
              className="max-h-40 min-h-[42px] flex-1 resize-y rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500"
            />
            <button
              type="submit"
              disabled={!input.trim() || !!streaming}
              className="h-[42px] rounded-md bg-stone-900 px-4 text-sm font-medium text-white disabled:opacity-50"
            >
              Ask
            </button>
          </div>
          {error && <p className="mx-auto max-w-3xl px-4 pb-3 text-sm text-red-700">{error}</p>}
        </form>
      </section>

      {active && (
        <div className="fixed inset-0 z-20 bg-black/20 lg:static lg:z-auto lg:w-[420px] lg:shrink-0 lg:bg-transparent">
          <div className="ml-auto h-full w-full max-w-md lg:max-w-none">
            <CitationPanel citation={active} onClose={() => setActive(null)} />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={toDelete !== null}
        title="Delete this conversation?"
        body="The questions and answers in it are permanently deleted. Your documents are not affected."
        confirmLabel="Delete"
        danger
        onConfirm={deleteConversation}
        onClose={() => setToDelete(null)}
      />
    </div>
  );
}
