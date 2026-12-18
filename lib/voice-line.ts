const voiceCue = /\b(?:vo|v\.o\.|voiceover|voice-over|voice over|narration|narrate)\b/i;

export function asksForVoice(text: string) {
  return voiceCue.test(text);
}

export function acceptsLine(text: string) {
  const line = text.trim().replace(/[.!]+$/, "");
  return /^(?:yes|yeah|yep|ok|okay|sure|go ahead|sounds good|that works|perfect|record it|do it)(?:[, ]+please)?$/i.test(line);
}

export function cleanLine(value: string) {
  return value.replace(/^["“”']+|["“”']+$/g, "").replace(/\s+/g, " ").trim();
}

export function wordsOf(line: string) {
  return line.trim().split(/\s+/).filter(Boolean);
}

export function wordBudget(seconds: number) {
  return Math.max(8, Math.min(80, Math.round(Math.max(1, seconds) * 2)));
}

export function lineInReply(text: string) {
  const match = text.match(/Spoken line: “([^”]+)”/);
  return match ? cleanLine(match[1]) : "";
}

export function quotedLine(text: string) {
  const match = text.match(/[“"]([^”"]{8,400})[”"]/);
  return match ? cleanLine(match[1]) : "";
}

export function suppliedLine(text: string) {
  const quoted = quotedLine(text);
  if (quoted) return quoted;
  const match = text.match(/\b(?:say|the line is|line is|the words are|words are|read)\s*:?\s+([^?.!]{12,400})/i);
  return match ? cleanLine(match[1]) : "";
}

export function voiceTopic(text: string) {
  const match = text.match(/\b(?:vo|v\.o\.|voiceover|voice-over|voice over|narration)\s+about\s+([^?.!]{1,160})/i);
  if (!match) return "";
  return match[1].replace(/\s+/g, " ").trim();
}

export function lineAppearsIn(line: string, text: string) {
  const words = line.toLocaleLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  if (words.length < 6) return false;
  const hay = new Set(text.toLocaleLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2));
  const hit = words.filter((word) => hay.has(word)).length;
  return hit / words.length >= 0.7;
}

export function bannedHit(line: string, banned: string[]) {
  const lower = line.toLocaleLowerCase();
  return banned.find((item) => item.trim() && lower.includes(item.toLocaleLowerCase())) ?? "";
}

function firstSentences(value: string) {
  const clean = cleanLine(value);
  const parts = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
  return cleanLine(parts.slice(0, 2).join(" "));
}

function lineProblem(text: string, words: number, banned: string[]) {
  if (!text) return "empty";
  if (text.length > 400) return "long";
  if (wordsOf(text).length > words) return "words";
  if (bannedHit(text, banned)) return "banned";
  return "";
}

export async function composeLine(input: { topic: string; seconds: number; wordmark: string; banned: string[] }) {
  const key = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL || "gpt-4.1-mini";
  if (!key) throw new Error("The spoken line could not be written.");
  const words = wordBudget(input.seconds);
  const name = input.wordmark.trim().slice(0, 80);
  const banned = input.banned.map((item) => item.trim()).filter(Boolean);
  const system = [
    "You write one spoken line for a short resort film.",
    name ? `The property is called "${name}". Use that name once.` : "No property name is set. Do not invent one.",
    `The line is about: ${input.topic.slice(0, 160)}`,
    `It is read aloud over a ${Math.max(1, Math.round(input.seconds))} second video. Use at most ${words} words.`,
    "One or two sentences. Plain spoken English. No quotation marks. No title. No hashtags.",
    banned.length ? `Never use these phrases: ${banned.join(", ")}.` : "",
    "Reply with the line only.",
  ].filter(Boolean).join("\n");

  let previous = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const messages = previous
      ? [
          { role: "system", content: system },
          { role: "user", content: `Shorter. At most ${words} words. Avoid the banned phrases.\n${previous}` },
        ]
      : [
          { role: "system", content: system },
          { role: "user", content: "Write the line." },
        ];
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, temperature: 0.4 }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
    if (!response.ok) throw new Error("The spoken line could not be written.");
    const text = firstSentences(body?.choices?.[0]?.message?.content ?? "");
    if (!lineProblem(text, words, banned)) return text;
    previous = text || previous;
  }
  throw new Error("The spoken line could not be written.");
}
