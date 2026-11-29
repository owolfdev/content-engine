import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { clipsWithRanges, filesForClip, notedClipIds, presentClipIds, writeNotes, type NotedClip } from "@/lib/library";

type Span = { start: number; end: number };

function sample<T>(items: T[], count: number) {
  if (items.length <= count) return items;
  const picked: T[] = [];
  for (let index = 0; index < count; index += 1) {
    const at = Math.round((index * (items.length - 1)) / (count - 1));
    picked.push(items[at]);
  }
  return picked;
}

function framesOf(clip: NotedClip) {
  const media = filesForClip(clip.id, clip.location);
  if (!media) return [];
  const dir = path.join(path.dirname(media.file), "stills", clip.id);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((name) => /^\d+\.jpg$/.test(name))
    .sort((left, right) => Number(left.split(".")[0]) - Number(right.split(".")[0]));
  return sample(files, 12).map((name) => ({
    t: Number(name.split(".")[0]),
    file: path.join(dir, name),
  }));
}

function spansOf(value: unknown, frames: { t: number }[]): Span[] {
  if (!value || typeof value !== "object") return [];
  const raw = (value as { spans?: unknown }).spans;
  if (!Array.isArray(raw)) return [];
  const last = frames.at(-1)?.t ?? 0;
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const start = Number((item as { start?: unknown }).start);
    const end = Number((item as { end?: unknown }).end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    return [{ start: Math.max(0, start), end: Math.min(last + 1, end) }];
  });
}

async function ask(term: string, frames: { t: number; file: string }[]) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("The footage could not be checked right now.");
  const content: { type: string; text?: string; image_url?: { url: string } }[] = [
    {
      type: "text",
      text: `These frames are from one clip, about one second apart. Is "${term}" visible in the picture? Reply with JSON only: {"present": true or false, "spans": [{"start": 0, "end": 2}]}. spans are the seconds where it is visible. If it is not visible, present is false and spans is empty. Do not guess.`,
    },
  ];
  for (const frame of frames) {
    content.push({ type: "text", text: `t=${frame.t}` });
    content.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${readFileSync(frame.file).toString("base64")}` },
    });
  }
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "You answer with JSON about what is visible in the frames." },
        { role: "user", content },
      ],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error("The footage could not be checked right now.");
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content ?? "";
  const parsed = JSON.parse(text) as { present?: unknown };
  const present = parsed.present === true;
  return { present, spans: present ? spansOf(parsed, frames) : [] };
}

async function checkClip(term: string, clip: NotedClip) {
  const frames = framesOf(clip);
  if (!frames.length) return "missing" as const;
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const answer = await ask(term, frames);
      const spans = answer.spans.length ? answer.spans : answer.present ? frames.map((frame) => ({ start: frame.t, end: frame.t + 1 })) : [];
      writeNotes(clip.id, term, clip.ranges, spans, answer.present);
      return answer.present ? "found" as const : "clear" as const;
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof Error ? last : new Error("The footage could not be checked right now.");
}

async function pool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let index = 0;
  async function next() {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()));
}

export async function lookFor(term: string, ids: string[]) {
  const key = term.trim().toLocaleLowerCase();
  const clips = clipsWithRanges(ids);
  const done = notedClipIds(clips.map((clip) => clip.id), key);
  const pending = clips.filter((clip) => !done.has(clip.id));
  let missing = 0;
  let failed = 0;
  await pool(pending, 4, async (clip) => {
    try {
      const result = await checkClip(key, clip);
      if (result === "missing") missing += 1;
    } catch {
      failed += 1;
    }
  });
  const idsChecked = clips.map((clip) => clip.id);
  return {
    term: key,
    checked: idsChecked.length - failed - missing,
    found: presentClipIds(idsChecked, key).size,
    missing,
    failed,
    ids: idsChecked,
  };
}
