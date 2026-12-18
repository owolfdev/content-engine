"use client";

import { useEffect, useRef, useState } from "react";
import { loadSession, saveSession } from "@/app/brand-session";
import { ChatBrowserView } from "@/app/chat-browser";
import { ChatPreviewView } from "@/app/chat-preview";
import { ProjectSettings } from "@/app/project-settings";
import type { ChatClip, ChatMessage, SelectedClip } from "@/lib/chat";
import { appendRanges } from "@/lib/edit-cut";
import type { Plan } from "@/lib/plan";
import { defaultSession, styleGuide, type StyleSession } from "@/lib/style";
import { loadVoice } from "@/app/voice-memory";

const storageKey = "content-engine-chat";

function keepKnownSelection(message: ChatMessage): ChatMessage {
  if (message.kind !== "browser") return message;
  const known = new Set([...(message.remembered ?? []).map((clip) => clip.id), ...message.clips.map((clip) => clip.id)]);
  return { ...message, selected: message.selected.filter((id) => known.has(id)) };
}

function nextStep(messages: ChatMessage[]) {
  if (!messages.length) return "Ask what footage you have.";
  let browserSelected = 0;
  let sawBrowser = false;
  let previewAfterBrowser = false;
  for (const message of messages) {
    if (message.kind === "browser") {
      sawBrowser = true;
      browserSelected = message.selected.length;
      previewAfterBrowser = false;
    } else if (message.kind === "preview") {
      previewAfterBrowser = true;
    }
  }
  const pending = [...messages].reverse().find((message) => message.kind === "preview" && message.proposedLine && !message.plan.spokenLine.trim());
  if (pending) return "Record the spoken line, or ask for different words.";
  if (previewAfterBrowser) return "Ask for a change, edit the video, or download it.";
  if (sawBrowser && browserSelected > 0) return "Ask for a short cut from the selected clips.";
  if (sawBrowser) return "Select clips, or ask for another search.";
  return "Say yes to see the videos.";
}

export function ChatScreen({ titleFont, bodyFont }: { titleFont: string; bodyFont: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<StyleSession | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const wasBusy = useRef(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as ChatMessage[];
        if (Array.isArray(parsed)) setMessages(parsed.map(keepKnownSelection));
      }
    } catch {
      setMessages([]);
    }
    setSession(loadSession());
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) localStorage.setItem(storageKey, JSON.stringify(messages));
  }, [messages, ready]);

  const lastId = messages.at(-1)?.id;
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lastId, busy]);

  useEffect(() => {
    if (wasBusy.current && !busy) inputRef.current?.focus();
    wasBusy.current = busy;
  }, [busy]);

  useEffect(() => {
    document.title = session?.wordmark.trim() || "Video";
  }, [session]);

  async function addToVideo(clips: SelectedClip[]) {
    const openCut = [...messages].reverse().find((message) => message.kind === "preview" && message.editing);
    const latestCut = [...messages].reverse().find((message) => message.kind === "preview");
    const cutMessage = openCut ?? latestCut;
    if (!cutMessage || cutMessage.kind !== "preview") return "Make a video first.";
    const response = await fetch("/api/library/ranges", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: clips.map((clip) => clip.id) }),
    });
    const data = (await response.json().catch(() => null)) as { ranges?: Parameters<typeof appendRanges>[1]; reply?: string } | null;
    if (!response.ok || !data?.ranges?.length) return data?.reply || "Those videos are not in the library yet.";
    const result = appendRanges(cutMessage.plan, data.ranges);
    if ("error" in result) return result.error;
    setMessages((current) =>
      current.map((message) => {
        if (message.kind !== "preview" || message.id !== cutMessage.id) return message;
        return { ...message, plan: result.plan, prior: message.plan, editing: true };
      }),
    );
    const added = result.added === 1 ? "Added 1 clip." : `Added ${result.added} clips.`;
    return data.reply ? `${added} ${data.reply}` : added;
  }

  function updateSession(next: StyleSession) {
    setSession(next);
    saveSession(next);
  }

  function clearHistory() {
    setMessages([]);
    setDraft("");
  }

  function toggleClip(messageId: string, clip: ChatClip) {
    setMessages((current) =>
      current.map((message) => {
        if (message.kind !== "browser" || message.id !== messageId) return message;
        const has = message.selected.includes(clip.id);
        const selected = has ? message.selected.filter((id) => id !== clip.id) : [...message.selected, clip.id];
        const remembered = (message.remembered ?? []).filter((item) => item.id !== clip.id);
        if (!has) remembered.push(clip);
        return { ...message, selected, remembered };
      }),
    );
  }

  function setEditing(messageId: string, editing: boolean) {
    setMessages((current) =>
      current.map((message) => (message.kind === "preview" && message.id === messageId ? { ...message, editing } : message)),
    );
  }

  function undoCut(messageId: string) {
    setMessages((current) =>
      current.map((message) => {
        if (message.kind !== "preview" || message.id !== messageId || !message.prior) return message;
        return { ...message, plan: message.prior, prior: undefined };
      }),
    );
  }

  function changeCut(messageId: string, next: Plan, remember: boolean) {
    setMessages((current) =>
      current.map((message) => {
        if (message.kind !== "preview" || message.id !== messageId) return message;
        return { ...message, plan: next, prior: remember ? message.plan : message.prior, editing: true };
      }),
    );
  }

  function showPage(messageId: string, query: string, page: number, perPage: number, clips: ChatClip[], total: number) {
    setMessages((current) =>
      current.map((message) => {
        if (message.kind !== "browser" || message.id !== messageId) return message;
        const remembered = [...(message.remembered ?? [])];
        for (const clip of message.clips) {
          if (message.selected.includes(clip.id) && !remembered.some((item) => item.id === clip.id)) remembered.push(clip);
        }
        return { ...message, query, page, perPage, clips, total, remembered };
      }),
    );
  }

  async function send(typed?: string) {
    const text = (typed ?? draft).trim();
    if (!text || busy) return;
    const history = [...messages, { id: crypto.randomUUID(), role: "user" as const, kind: "text" as const, text }];
    setMessages(history);
    if (typed === undefined) setDraft("");
    setBusy(true);
    const browser = [...history].reverse().find((message) => message.kind === "browser");
    const openCut = [...history].reverse().find((message) => message.kind === "preview" && message.editing);
    const latestCut = [...history].reverse().find((message) => message.kind === "preview");
    const cutMessage = openCut ?? latestCut;
    const cut = cutMessage?.kind === "preview" ? cutMessage.plan : null;
    const cutId = cutMessage?.id ?? "";
    const voiceMessage = [...history].reverse().find((message) => message.kind === "preview" && message.proposedLine && !message.plan.spokenLine.trim());
    const voiceId = voiceMessage?.kind === "preview" ? voiceMessage.id : "";
    const clipRecord = (clip: ChatClip): SelectedClip => ({ id: clip.id, link: clip.link, author: clip.author, sourcePage: clip.sourcePage, duration: clip.duration, image: clip.image });
    const selection: SelectedClip[] = browser
      ? browser.selected.flatMap((id) => {
          const clip = (browser.remembered ?? []).find((item) => item.id === id) ?? browser.clips.find((item) => item.id === id);
          return clip ? [clipRecord(clip)] : [];
        })
      : [];
    const footage: SelectedClip[] = [];
    const seen = new Set<string>();
    for (const clip of [...(browser?.clips ?? []), ...(browser?.remembered ?? [])]) {
      if (seen.has(clip.id)) continue;
      seen.add(clip.id);
      footage.push(clipRecord(clip));
      if (footage.length >= 80) break;
    }
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          messages: history.filter((message) => message.kind === "text").map((message) => ({ role: message.role, text: message.text })),
          selection,
          clips: footage,
          latestQuery: browser?.query ?? "",
          cut,
          wordmark: session?.wordmark ?? "",
          musicId: session?.musicId ?? "none",
          pendingLine: voiceMessage?.kind === "preview" ? voiceMessage.proposedLine ?? "" : "",
        }),
      });
      const data = (await response.json()) as {
        error?: string;
        reply?: string;
        browser?: { query: string; total: number; clips: ChatClip[]; perPage?: number; held?: boolean };
        preview?: Plan;
        settings?: boolean;
        clear?: boolean;
        editing?: boolean;
        replace?: boolean;
        picked?: string[];
        line?: string | null;
        voice?: "propose" | "record" | null;
        music?: string | null;
      };
      if (response.ok && data.music) updateSession({ ...(session ?? defaultSession(styleGuide)), musicId: data.music });
      let voiceError = "";
      if (response.ok && data.voice === "record" && data.line) {
        try {
          await loadVoice(data.line);
        } catch (error) {
          voiceError = error instanceof Error ? error.message : "The spoken line could not be recorded.";
        }
      }
      if (response.ok && data.clear) {
        clearHistory();
        return;
      }
      const reply = voiceError || data.reply || data.error || "The reply did not come back.";
      const added: ChatMessage[] = [{ id: crypto.randomUUID(), role: "assistant", kind: "text", text: reply }];
      if (response.ok && data.browser) {
        const previous = [...history].reverse().find((message) => message.kind === "browser");
        const fromPreview = data.preview && !data.replace ? data.preview.clips.map((clip) => clip.id) : null;
        const selected = fromPreview ?? previous?.selected ?? [];
        const remembered = fromPreview
          ? data.browser.clips.filter((clip) => selected.includes(clip.id))
          : previous?.remembered ?? [];
        added.push({
          id: crypto.randomUUID(),
          role: "assistant",
          kind: "browser",
          query: data.browser.query,
          total: data.browser.total,
          clips: data.browser.clips,
          selected,
          remembered,
          page: 1,
          perPage: data.browser.perPage ?? 12,
          held: data.browser.held ?? false,
        });
      }
      if (response.ok && data.settings) {
        added.push({ id: crypto.randomUUID(), role: "assistant", kind: "settings" });
      }
      if (response.ok && data.preview && !data.replace) {
        added.push({
          id: crypto.randomUUID(),
          role: "assistant",
          kind: "preview",
          plan: data.preview,
          proposedLine: data.voice === "propose" && data.line ? data.line : undefined,
        });
      }
      const recorded = response.ok && data.voice === "record" && Boolean(data.line) && !voiceError;
      const voiceSource = voiceMessage ?? latestCut;
      if (recorded && data.line && voiceSource?.kind === "preview") {
        added.push({
          id: crypto.randomUUID(),
          role: "assistant",
          kind: "preview",
          plan: { ...voiceSource.plan, spokenLine: data.line },
        });
      }
      setMessages((current) => {
        const revised = data.replace
          ? current.map((message) => {
              if (message.kind !== "preview" || message.id !== cutId) return message;
              if (!data.preview) return { ...message, editing: true };
              return {
                ...message,
                editing: data.editing ?? true,
                prior: data.voice === "propose" ? message.prior : message.plan,
                plan: data.preview,
                proposedLine: data.voice === "propose" && data.line ? data.line : message.proposedLine,
              };
            })
          : current;
        const voiced = recorded
          ? revised.map((message) => (message.kind === "preview" && message.id === voiceId ? { ...message, proposedLine: undefined, editing: false } : message))
          : revised;
        const freshCard = added.some((message) => message.kind === "preview");
        const settled = freshCard ? voiced.map((message) => (message.kind === "preview" && message.editing ? { ...message, editing: false } : message)) : voiced;
        const next = [...settled, ...added];
        if (!data.picked?.length) return next;
        let index = -1;
        for (let cursor = next.length - 1; cursor >= 0; cursor -= 1) {
          if (next[cursor].kind === "browser") {
            index = cursor;
            break;
          }
        }
        if (index < 0) return next;
        const message = next[index];
        if (message.kind !== "browser") return next;
        const picked = data.picked.filter((id) => message.clips.some((clip) => clip.id === id) || (message.remembered ?? []).some((clip) => clip.id === id));
        if (!picked.length) return next;
        const remembered = [...(message.remembered ?? [])];
        for (const id of picked) {
          const clip = message.clips.find((item) => item.id === id);
          if (clip && !remembered.some((item) => item.id === id)) remembered.push(clip);
        }
        const copy = next.slice();
        copy[index] = { ...message, selected: picked, remembered };
        return copy;
      });
    } catch {
      setMessages((current) => [
        ...current,
        { id: crypto.randomUUID(), role: "assistant", kind: "text", text: "The reply did not come back." },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const openCut = [...messages].reverse().find((message) => message.kind === "preview" && message.editing);
  const latestCut = [...messages].reverse().find((message) => message.kind === "preview");
  const currentCut = openCut ?? latestCut;
  const videoIds = currentCut?.kind === "preview" ? currentCut.plan.clips.map((clip) => clip.id) : [];
  const brand = session ?? defaultSession(styleGuide);

  return (
    <div className="flex min-h-dvh flex-col bg-white text-zinc-900">
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8">
          {messages.map((message) => {
            if (message.kind === "text") {
              return (
                <p key={message.id} className={`max-w-[40rem] whitespace-pre-wrap text-sm leading-6 ${message.role === "user" ? "self-end text-zinc-900" : "self-start text-zinc-700"}`}>
                  {message.text}
                </p>
              );
            }
            if (message.kind === "browser") {
              return (
                <ChatBrowserView
                  key={message.id}
                  message={message}
                  onToggle={(clip) => toggleClip(message.id, clip)}
                  onPage={(query, page, perPage, clips, total) => showPage(message.id, query, page, perPage, clips, total)}
                  hasVideo={currentCut?.kind === "preview"}
                  videoIds={videoIds}
                  onAdd={addToVideo}
                />
              );
            }
            if (message.kind === "settings") {
              return session ? <ProjectSettings key={message.id} session={session} onChange={updateSession} /> : null;
            }
            return (
              <ChatPreviewView
                key={message.id}
                plan={message.plan}
                proposedLine={message.proposedLine}
                busy={busy}
                onRecord={() => void send("yes")}
                editing={message.editing}
                canUndo={Boolean(message.prior)}
                titleFont={titleFont}
                bodyFont={bodyFont}
                session={brand}
                onEdit={(editing) => setEditing(message.id, editing)}
                onUndo={() => undoCut(message.id)}
                onChange={(next, remember) => changeCut(message.id, next, remember)}
              />
            );
          })}
          {busy ? <p className="text-sm text-zinc-500">Working…</p> : null}
          <div ref={endRef} />
        </div>
      </div>
      <form
        className="mx-auto flex w-full max-w-2xl flex-col gap-2 bg-white px-4 pt-3 pb-12"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={busy || !ready}
            placeholder="Ask about the footage"
            className="min-w-0 flex-1 rounded-full border border-zinc-300 px-4 py-3 text-sm outline-none"
          />
          <button
            type="button"
            className="shrink-0 rounded-full border border-zinc-300 px-4 py-3 text-sm disabled:opacity-50"
            disabled={busy || messages.length === 0}
            onClick={clearHistory}
          >
            Clear
          </button>
        </div>
        <p className="text-xs text-zinc-400">{nextStep(messages)}</p>
      </form>
    </div>
  );
}
