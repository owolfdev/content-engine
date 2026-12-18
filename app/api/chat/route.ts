import { connection } from "next/server";
import type { SelectedClip } from "@/lib/chat";
import { parseDirect, runCommand, subjectMention, tools, type Gallery } from "@/lib/commands";
import { acceptsLine, asksForVoice, lineInReply } from "@/lib/voice-line";
import { selectionLimit } from "@/lib/chat-cut";
import type { Plan, PlanClip } from "@/lib/plan";

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type ModelMessage = {
  role: string;
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

const instructions = `You are the editor helping a guest make a short video from the footage.

The guest normally writes in ordinary language. Read what they mean and call one command. The app runs only that command, with the arguments you pass. It does not turn their sentence into a search. After the command result, reply in one or two plain sentences.

If they ask which commands exist, how to type a command, or for help, call commands. The documentation in that result is the whole reply. Show it unchanged.

Otherwise interpret their intention:
- count_videos when they ask how many videos in the library match a subject. query is only the subject, a few words, such as crows. This searches the library only. Then ask if they want to see them. Do not use this when they asked you to make a video, and do not use this when they explicitly ask to search Pexels.
- show_videos when they ask to see footage already in the library, agree to look at the library, or say those videos are not on screen. query is the subject. This searches the library only. The gallery appears only because this command ran. Do not say the videos are on screen unless this command ran in this turn. Do not use this when they explicitly ask to search Pexels.
- search_pexels when they explicitly ask to search Pexels. query is the subject. Pass maker when they name one, such as Kindel Media, and keep that name out of query. The app writes the reply and shows the results. Those videos are not in the library yet.
- ingest when they ask to process or add the videos from that search. scope is all when they mean every result, including the ones on later pages. scope is selected when they mean the clips they picked. Pass maker when they name a creator, such as Kindel Media. Pass shape when they name a format: 16:9, 1:1, or 9:16. "ingest all of these search results in 16:9 from Kindel Media" is scope all, shape 16:9, maker Kindel Media. If a selection is on screen and their sentence could mean either all of the results or only the selection, ask which they mean and do not call a command.
- If they ask to search and do not say whether they mean the library or Pexels, ask which they mean and do not call a command.
- When they ask to find one element in the videos already listed, such as birds in these results, do not call show_videos or search_pexels. Ask, in these words, with their element in place of birds: "These videos have not been checked for birds. I can look through them. Should I?" Do not call analyze until they agree.
- analyze when they agree to that look. query is only the element, such as birds. scope is all for the videos listed, or selected for the clips they picked. If a selection is on screen and the sentence could mean either the whole list or the selection, ask which and do not call a command. The app writes the reply and shows the matches.
- make_video when they ask for a video about a subject, or a video from the collection already on screen, even if other clips are already selected. "make me a 30 second clip about children on the beach" is make_video, not make_cut. A voiceover topic is not a footage subject. This uses the library only. query is the subject they named, kept whole, such as blonde little girl on the beach. Do not shorten it, do not ask them to, and do not offer a different subject. Pass seconds whenever they named a length, including a word such as ten or thirty. Pass shot when they limit each shot, such as "each shot should be only 2 seconds maximum": shot is 2, and it is not the length of the whole video. Pass count when they name how many videos, such as 10 for "ten videos". Pass random true when they say random. Pass collection true when they mean the videos already listed, such as "this collection" or "these results", and pass the subject already on screen as query. Also call make_video when they want only one maker's footage, such as "use footage from Kindel Media only". Then pass maker as that name. If they say they cannot see a video they asked for about a subject, call make_video again with that subject, length, shot limit, count, and collection. Do not call count_videos, show_videos, make_cut, or search_pexels for that. Do not ask permission. If the library does not have the videos, the app says so. Do not search Pexels unless they explicitly asked.
- make_cut when they ask for a video from the clips already selected and do not name a new subject. seconds is the length they asked for, even when it is one second or less. When they did not name a length, the app keeps the length of the video on screen. A voiceover and subtitle setting on the video on screen carry over to the new one. Pass that number unchanged. The app uses only selected clips that are already in the library, writes the reply, and shows the preview. Do not describe the preview yourself, and do not ask for permission. Do not open a new search. Do not use make_cut to keep only one maker, and do not use it when they said "about" a subject. If they also ask for a voiceover, call voiceover instead of make_cut.
- voiceover when they ask for a voiceover, VO, or narration. Also call it when they ask for a video from the selected clips and a spoken line. The words after "about" in that request are the topic of the line, not footage to search for. Pass topic as that topic. Pass line only when they wrote the words to be spoken, unchanged. Pass seconds when they named a length for a new video. The app writes the line when they did not, shows it, and waits. Do not write the line yourself, do not say it was recorded, and do not call make_video or make_cut for the spoken topic.
- edit_cut when they want to edit the video already on screen, trim a shot, move a shot, drop a shot, or add selected clips to that video. action is open when they only want the editor, such as "let's edit this". action is add when they want the selected clips on the current video. Shot numbers start at 1 from the left. For "a little shorter", trim the end by about half a second with mode by. For "hold it for three seconds", set edge length, mode to, and seconds 3. For "start it two seconds later", set edge start, mode by, and seconds 2. Do not make a new cut and do not search.
- sound_and_text when they ask to add, remove, or change the music, or to remove or restore the subtitle or the title. The subtitle is the voiceover text on the picture. Removing it keeps the voice. "add music and remove the subtitle" is music on and subtitle off in one call. Pass title only when they mention the title. When they give new words for the title, pass heading with those words exactly. "For the title, let's use: Sun-filled days by the beach" is heading "Sun-filled days by the beach". The title is the main heading, not the subtitle. Never use edit_cut for these, and never trim, move, or remove a shot for them.
- show_preview when they ask for the preview, ask to see or play the video again, or ask for an updated preview. Do not tell them to download for that.
- When they ask to download or save the video, do not call a command. Reply: "Press Download video under the preview."
- project_settings when they ask to change the project, the brand, the logo, where the logo sits, the fonts, or the theme. The settings appear with that reply. Do not ask whether to open them, and do not turn that request into a footage search.
- clear_history when they ask to clear, reset, or delete the conversation. Do not search.

Do not mention commands, software, stock sites, servers, files, or how the app is built unless they asked to see the commands.
A spoken line is recorded only after they accept the line the app shows. Do not record it yourself.`;

function readMessages(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const message = item as { role?: unknown; text?: unknown };
    if ((message.role !== "user" && message.role !== "assistant") || typeof message.text !== "string") return [];
    const text = message.text.trim().slice(0, 1000);
    if (!text) return [];
    return [{ role: message.role, content: text }];
  }).slice(-24);
}

function makerSummary(clips: SelectedClip[]) {
  const counts = new Map<string, number>();
  for (const clip of clips) {
    const name = clip.author?.trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 24)
    .map(([name, count]) => `${name} (${count})`)
    .join(", ");
}

function readSelection(value: unknown, limit = selectionLimit): SelectedClip[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const clip = item as { id?: unknown; link?: unknown; author?: unknown; sourcePage?: unknown; duration?: unknown; image?: unknown };
    if (typeof clip.id !== "string" || typeof clip.link !== "string") return [];
    return [{
      id: clip.id,
      link: clip.link,
      author: typeof clip.author === "string" ? clip.author : undefined,
      sourcePage: typeof clip.sourcePage === "string" ? clip.sourcePage : undefined,
      duration: Number(clip.duration) || 8,
      image: typeof clip.image === "string" && clip.image.startsWith("https://") ? clip.image.slice(0, 500) : undefined,
    }];
  }).slice(0, limit);
}

function argumentsOf(call: ToolCall) {
  try {
    const parsed = JSON.parse(call.function.arguments) as Record<string, unknown>;
    const args: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const cap = key === "line" ? 400 : key === "topic" ? 160 : 80;
      if (typeof value === "string") args[key] = value.trim().slice(0, cap);
      else if (typeof value === "number" && Number.isFinite(value)) args[key] = value;
      else if (typeof value === "boolean") args[key] = value ? 1 : 0;
    }
    return args;
  } catch {
    return {};
  }
}

function readCut(value: unknown): Plan | null {
  if (!value || typeof value !== "object") return null;
  const plan = value as Plan;
  if (!Array.isArray(plan.clips)) return null;
  const clips = plan.clips.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const clip = item as PlanClip;
    const start = Number(clip.start);
    const end = Number(clip.end);
    if (typeof clip.id !== "string" || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    return [{ ...clip, start, end }];
  });
  if (!clips.length) return null;
  return { ...plan, clips };
}

async function complete(key: string, model: string, messages: ModelMessage[]) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, tools, temperature: 0.2 }),
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
  });
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string };
    choices?: { message?: ModelMessage }[];
  } | null;
  if (!response.ok) {
    throw new Error("The reply did not come back.");
  }
  const message = body?.choices?.[0]?.message;
  if (!message) throw new Error("The reply did not come back.");
  return message;
}

function narratesCut(text: string) {
  return /preview is ready|preview it now|made a |made the |i made |now ready|video is ready|ready for you to watch|ready for preview|here is a .+ video/i.test(text);
}

function guestMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
  return !timedOut && message && !/pexels|openai|api|key|env|server|model/i.test(message) ? message : "The reply did not come back.";
}

export async function POST(request: Request) {
  await connection();
  const key = process.env.OPENAI_API_KEY;

  let payload: { messages?: unknown; selection?: unknown; clips?: unknown; latestQuery?: unknown; cut?: unknown; wordmark?: unknown; pendingLine?: unknown; musicId?: unknown } = {};
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    payload = {};
  }
  const history = readMessages(payload.messages);
  if (!history.length || history.at(-1)?.role !== "user") {
    return Response.json({ error: "Write a message first." }, { status: 400 });
  }
  const selection = readSelection(payload.selection);
  const clips = readSelection(payload.clips, 80);
  const latestQuery = typeof payload.latestQuery === "string" ? payload.latestQuery.trim().slice(0, 80) : "";
  const cut = readCut(payload.cut);
  const wordmark = typeof payload.wordmark === "string" ? payload.wordmark.trim().slice(0, 80) : "";
  const musicId = typeof payload.musicId === "string" ? payload.musicId.trim().slice(0, 40) : "none";
  const makers = makerSummary(clips.length ? clips : selection);
  const context = [
    wordmark ? `The property is called "${wordmark}". Use that name.` : "No property name is set. Do not invent one.",
    latestQuery
      ? `The browser on screen searched for "${latestQuery}". ${selection.length} clip${selection.length === 1 ? " is" : "s are"} selected.`
      : selection.length
        ? `${selection.length} clips are selected.`
        : "No browser is open and no clips are selected.",
    makers ? `Makers on screen: ${makers}.` : "",
    cut ? `A video is on screen with ${cut.clips.length} clips, lasting ${cut.duration} seconds. Its title reads "${cut.title}" and is ${cut.hideTitle ? "off" : "on"}. ${cut.spokenLine?.trim() ? `It has a recorded voiceover; its subtitle is ${cut.showSubtitle ? "on" : "off"}.` : "It has no voiceover."}` : "No video is on screen yet.",
    musicId && musicId !== "none" ? `Music is on: ${musicId}.` : "Music is off.",
  ].filter(Boolean).join(" ");

  const userTurns = history.filter((message) => message.role === "user");
  const commandContext = {
    selection,
    clips,
    latestQuery,
    cut,
    request: userTurns.at(-1)?.content ?? "",
    priorRequest: userTurns.at(-2)?.content ?? "",
    wordmark,
    musicId,
  };
  const sentLine = typeof payload.pendingLine === "string" ? payload.pendingLine.trim().slice(0, 400) : "";
  const earlier = history.at(-2);
  const pendingLine = sentLine || (earlier?.role === "assistant" ? lineInReply(earlier.content ?? "") : "");
  const latest = history.at(-1)?.content ?? "";
  if (pendingLine && acceptsLine(latest)) {
    return Response.json({ reply: "The spoken line is recorded. Play the voice on its own, or play the video with it.", browser: null, preview: null, settings: false, clear: false, editing: false, replace: false, picked: null, line: pendingLine, voice: "record" });
  }
  const direct = parseDirect(latest);
  if (direct) {
    if ("error" in direct) return Response.json({ reply: direct.error, browser: null, preview: null });
    try {
      const effect = await runCommand(direct.name, direct.args, commandContext, "direct");
      return Response.json({ reply: effect.reply, browser: effect.browser, preview: effect.preview, settings: effect.settings, clear: effect.clear, editing: effect.editing, replace: effect.replace, picked: effect.picked ?? null, line: effect.line ?? null, voice: effect.line ? "propose" : null, music: effect.music ?? null });
    } catch (error) {
      return Response.json({ error: guestMessage(error) }, { status: 502 });
    }
  }
  if (!key) {
    return Response.json({ error: "The assistant is unavailable right now." }, { status: 503 });
  }

  const messages: ModelMessage[] = [
    { role: "system", content: `${instructions}\n\n${context}` },
    ...history,
  ];
  const model = process.env.OPENAI_MODEL || "gpt-4.1-mini";
  let browser: Gallery | null = null;
  let preview: Plan | null = null;
  let reply = "";
  let settings = false;
  let clear = false;
  let editing = false;
  let replace = false;
  let picked: string[] | null = null;
  let line: string | null = null;
  let music: string | null = null;

  try {
    let acted = false;
    for (let round = 0; round < 3; round += 1) {
      const message = await complete(key, model, messages);
      const calls = message.tool_calls ?? [];
      if (!calls.length) {
        const text = message.content?.trim() ?? "";
        const subject = subjectMention(commandContext.request) || subjectMention(commandContext.priorRequest);
        const wantsVideo = /\b(?:make|create|assemble)\b/i.test(commandContext.request) && /\b(?:video|clip|film)\b/i.test(commandContext.request);
        if (!acted && round < 2 && asksForVoice(commandContext.request)) {
          messages.push({ role: "assistant", content: text });
          messages.push({
            role: "system",
            content: "No spoken line was proposed. Call voiceover. Pass topic for what the line is about. Pass line only when they wrote the words to say. Do not call make_video or make_cut for the spoken topic, and do not write the line yourself.",
          });
          continue;
        }
        if (!acted && round < 2 && (narratesCut(text) || (wantsVideo && Boolean(subject)))) {
          messages.push({ role: "assistant", content: text });
          messages.push({
            role: "system",
            content: subject
              ? `No video was made. Call make_video with query "${subject}". Pass the length they named. Do not ask them to shorten the subject or to use a different one. Do not call make_cut, and do not describe the video.`
              : selection.length
                ? `${selection.length} clips are selected. Call make_cut with the length they asked for. The app writes the reply and shows the preview.`
                : "No clips are selected. If they asked for a video about a subject, call make_video with that subject. If they meant selected clips, there are none. Do not say a preview is ready.",
          });
          continue;
        }
        reply = text || reply;
        break;
      }
      acted = true;
      messages.push({ role: "assistant", content: message.content ?? "", tool_calls: calls });
      let showGuide = false;
      let edited = false;
      let made = false;
      const soundReplies: string[] = [];
      for (const call of calls) {
        const effect = await runCommand(call.function.name, argumentsOf(call), commandContext, "model");
        if (effect.browser) browser = effect.browser;
        if (effect.preview) preview = effect.preview;
        if (effect.picked) picked = effect.picked;
        if (effect.line) line = effect.line;
        if (effect.music) music = effect.music;
        if (call.function.name === "sound_and_text") soundReplies.push(effect.reply);
        if (effect.settings) {
          settings = true;
          reply = effect.reply;
        }
        if (effect.clear) {
          clear = true;
          reply = "";
        }
        if (effect.editing || effect.replace) {
          editing = effect.editing;
          replace = effect.replace;
          preview = effect.preview;
          reply = effect.reply;
          edited = true;
        }
        if (call.function.name === "count_videos" || call.function.name === "show_videos" || call.function.name === "search_pexels" || call.function.name === "ingest" || call.function.name === "analyze") {
          reply = effect.reply;
          made = true;
        }
        if (call.function.name === "make_cut" || call.function.name === "make_video") {
          const outcome = effect.forModel as { made?: boolean; error?: string };
          const needsLength = call.function.name === "make_cut" && outcome.made === false && outcome.error === "Pass the length in seconds.";
          const needsVideo = call.function.name === "make_cut" && outcome.made === false && typeof outcome.error === "string" && outcome.error.startsWith("The guest asked for a video about");
          const needsVoice = outcome.made === false && typeof outcome.error === "string" && outcome.error.startsWith("The guest asked for a spoken line");
          const needsSubject = outcome.made === false && Boolean(outcome.error);
          if (!needsLength && !needsVideo && !needsVoice && !(call.function.name === "make_video" && needsSubject)) {
            reply = effect.reply;
            preview = effect.preview;
            made = true;
          }
        }
        if (call.function.name === "show_preview") {
          reply = effect.reply;
          preview = effect.preview;
          made = true;
        }
        if (call.function.name === "voiceover") {
          reply = effect.reply;
          preview = effect.preview;
          if (effect.replace) replace = true;
          made = true;
        }
        if (call.function.name === "commands") {
          reply = effect.reply;
          showGuide = true;
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(effect.forModel) });
      }
      if (soundReplies.length) {
        reply = soundReplies.join(" ");
        made = true;
      }
      if (showGuide || settings || clear || edited || made) break;
    }
  } catch (error) {
    return Response.json({ error: guestMessage(error) }, { status: 502 });
  }

  return Response.json({
    reply: clear ? "" : reply || "Done.",
    browser,
    preview,
    settings,
    clear,
    editing,
    replace,
    picked,
    line,
    voice: line ? "propose" : null,
    music,
  });
}
