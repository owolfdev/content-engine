import { readFileSync } from "node:fs";
import path from "node:path";
import type { ChatClip, SelectedClip } from "@/lib/chat";
import { cutFromRanges, maxCutSeconds, selectionLimit } from "@/lib/chat-cut";
import { appendRanges, moveShot, removeShot, shotLength, trimShot, type TrimEdge, type TrimMode } from "@/lib/edit-cut";
import type { Plan } from "@/lib/plan";
import { chooseLibraryRanges, filesForClip, ingestIncoming, rangesForIds, replaceIncoming, searchLibrary } from "@/lib/library";
import { lookFor } from "@/lib/note-pass";
import { blockedSelection, selectionNote } from "@/lib/selection-note";
import { searchPexelsAll } from "@/lib/sources/pexels";
import { styleGuide } from "@/lib/style";
import { asksForVoice, bannedHit, cleanLine, composeLine, lineAppearsIn, suppliedLine, voiceTopic } from "@/lib/voice-line";

export type CommandContext = {
  selection: SelectedClip[];
  clips: SelectedClip[];
  latestQuery: string;
  cut: Plan | null;
  request: string;
  priorRequest: string;
  wordmark: string;
  musicId: string;
};

export type Gallery = {
  query: string;
  total: number;
  clips: ChatClip[];
  perPage?: number;
  held?: boolean;
};

export type CommandEffect = {
  forModel: unknown;
  reply: string;
  browser: Gallery | null;
  preview: Plan | null;
  settings: boolean;
  clear: boolean;
  editing: boolean;
  replace: boolean;
  picked?: string[];
  line?: string;
  music?: string;
};

type CommandArgs = Record<string, string | number>;

const commandNames = ["count_videos", "show_videos", "search_pexels", "ingest", "analyze", "make_video", "make_cut", "voiceover", "edit_cut", "sound_and_text", "show_preview", "project_settings", "clear_history", "commands"] as const;

type CommandName = (typeof commandNames)[number];

export const tools = [
  {
    type: "function",
    function: {
      name: "count_videos",
      description: "Count videos already in the library for a subject. This does not search outside the library. Pass only the subject, never the guest's sentence.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", description: "Subject only, a few words, such as crows or pool at sunset." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "show_videos",
      description: "Open the library gallery for a subject. This does not search outside the library. Do not use this when the guest wants a video made from clips they already selected, and do not use this when they explicitly ask to search Pexels.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", description: "Subject only, a few words, such as wolves. Never a request, a length, or a whole sentence." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_pexels",
      description: "Search outside the library. Use this only when the guest explicitly asks to search Pexels. query is the subject. Pass maker only when they name one. Results are not in the library until ingest runs. The app writes the reply.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", description: "Subject only, a few words, such as children on the beach." },
          maker: { type: "string", description: "Maker name when they ask for one person's footage, such as Kindel Media. Omit it otherwise." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ingest",
      description: "Add videos from the latest outside search to the library. scope is all for every result, or selected for the clips the guest picked. Do not use this to search. If it is unclear whether they mean all results or the selection, ask instead of calling this. The app writes the reply.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scope: { type: "string", enum: ["all", "selected"], description: "all adds every result from the latest search. selected adds only the picked clips." },
          maker: { type: "string", description: "Only add this maker, when the guest names one on the ingest request, such as Kindel Media. Omit it otherwise." },
          shape: { type: "string", enum: ["16:9", "1:1", "9:16"], description: "Only add this frame, when the guest names a format such as 16:9. Omit it otherwise." },
        },
        required: ["scope"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "analyze",
      description: "Look through videos already listed for one element that is not in the records yet, such as birds. Call this only after the guest agrees to the look. query is only that element. scope is all for the videos listed, or selected for the clips they picked. The app writes the reply.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", description: "The element to look for, such as birds. Not a sentence." },
          scope: { type: "string", enum: ["all", "selected"], description: "all looks through the videos listed. selected looks through the picked clips." },
        },
        required: ["query", "scope"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "make_video",
      description: "Make a preview from videos already in the library when the guest asks for a video about a subject, or from the collection already on screen. The choice uses the stored scene, action, camera, and timed range. This does not search Pexels. Call this even when other clips are already selected. Also call this when they want only one maker's footage, or when they say they cannot see the video they just asked for about a subject. Do not use this when they want a video from the clips already selected and name no subject. The app writes the guest reply.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", description: "The subject they named, including its detail, such as blonde little girl on the beach. Do not shorten it and do not replace it with a broader subject. Never the guest's whole sentence. When they only name a maker, or they mean the collection on screen, pass the subject already on screen." },
          seconds: { type: "number", description: "Length of the whole video in seconds when they named one, including a word such as ten or thirty. Omit it when they did not name a length." },
          shot: { type: "number", description: "Maximum length of each shot in seconds, only when they set one, such as 2 for \"each shot should be only 2 seconds maximum\". This is not the length of the whole video. Omit it otherwise." },
          count: { type: "number", description: "How many videos to use, only when they name a number of videos or clips, such as 10 for \"ten videos\". Omit it when they did not." },
          random: { type: "boolean", description: "True only when they ask for a random choice." },
          collection: { type: "boolean", description: "True when they mean the videos already listed, such as \"this collection\" or \"these results\". False when they name a subject to find in the library." },
          maker: { type: "string", description: "The maker's name, only when the guest wants the video limited to that person's footage. Omit it otherwise." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "make_cut",
      description: "Make a preview from the clips already selected, and only when the guest names no new subject. Only clips already in the library can be used. Do not use this when they say \"about\" a subject, such as children on the beach, even if clips are selected or they say they cannot see a video. Call make_video for that. Do not use this to keep only one maker. The app writes the guest reply, so do not describe the preview yourself.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          seconds: { type: "number", description: "Requested length in seconds. Pass the number they asked for, including a length under one second." },
          title: { type: "string", description: "Short title burned into the preview." },
        },
        required: ["seconds"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "voiceover",
      description: "Propose a spoken line for the selected clips, or for the video already on screen. Call this when the guest asks for a voiceover, VO, or narration, including when they also ask for a video from the selected clips. The app writes the line when they did not supply the words, shows it, and waits. Do not write the line yourself. Do not say it was recorded. topic is what the line is about. line is their exact words, and only when they wrote those words to be spoken. seconds is the length of a new video when they named one.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          topic: { type: "string", description: "What the line is about, such as friendship and lasting memories at a resort. Omit it when they wrote the words." },
          line: { type: "string", description: "The exact words they wrote to be spoken. Omit it when they only named a topic." },
          seconds: { type: "number", description: "Length of a new video in seconds, only when they named one." },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_cut",
      description: "Open the editor on the video already on screen, or trim, move, remove, or add a shot. add puts selected clips that are not already in the video onto the end. Do not use this to make a new video or to search.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: { type: "string", enum: ["open", "trim", "move", "remove", "add"], description: "open shows the editor. trim changes one shot. move reorders a shot. remove drops a shot. add appends selected clips that are not already in the video." },
          clip: { type: "number", description: "Shot number, starting at 1 from the left." },
          edge: { type: "string", enum: ["start", "end", "length"], description: "Which part of the shot to change. length is how long it stays." },
          seconds: { type: "number", description: "Seconds to add, or the length to set. Negative makes a shot shorter." },
          mode: { type: "string", enum: ["by", "to"], description: "by adds the seconds. to sets the start, the end, or the length." },
          to: { type: "number", description: "For move, the destination shot number, starting at 1." },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sound_and_text",
      description: "Turn the music on or off, choose a track, turn the subtitle or the title on the picture on or off, or change the words of the title. The subtitle is the voiceover text written on the picture; turning it off keeps the voice. The title is the big heading at the start. Change only what they named. This never changes the shots or the voice.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          music: { type: "string", enum: ["on", "off", ...styleGuide.music.map((item) => item.id)], description: "on adds music, off removes it, or a track id." },
          subtitle: { type: "string", enum: ["on", "off"], description: "off removes the voiceover text from the picture and keeps the voice. on puts the text back." },
          title: { type: "string", enum: ["on", "off"], description: "off removes the title heading. on puts it back. Pass only when they mention the title." },
          heading: { type: "string", description: "New words for the title heading, exactly as they wrote them. Pass when they give the title text." },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "show_preview",
      description: "Show the video on screen again as a fresh preview at the bottom of the chat, with every change so far. Use when they ask for the preview, to see it, or to play it.",
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "project_settings",
      description: "Open the project settings panel. Use this when the guest wants to change the project, brand, logo, logo placement, fonts, or theme.",
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "clear_history",
      description: "Clear the conversation. Use this only when the guest asks to clear, reset, or delete the chat history.",
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "commands",
      description: "Return the command list. Use this when the guest asks which commands exist, how to type one, or for help.",
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    },
  },
];

export function commandGuide() {
  return readFileSync(path.join(process.cwd(), "COMMANDS.md"), "utf8").trim();
}

function isCommand(name: string): name is CommandName {
  return (commandNames as readonly string[]).includes(name);
}

function namedValue(rest: string, key: string) {
  const match = rest.match(new RegExp(`(?:^|\\s)${key}=(?:"([^"]*)"|(\\S+))`, "i"));
  return match ? (match[1] ?? match[2] ?? "") : null;
}

function contentWords(value: string) {
  return value.toLocaleLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !/^(?:a|an|the|of|on|in|at|for|and|with|about|to)$/.test(word));
}

function sameSubject(typed: string, named: string) {
  const given = contentWords(typed);
  return contentWords(named).every((word) => given.some((item) => item === word || (word.length > 4 && word.endsWith("e") && item === word.slice(0, -1)) || (item.length > 4 && item.endsWith("e") && word === item.slice(0, -1))));
}

function subjectQuery(value: string) {
  const query = value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b(?:in|from|using)\s+(?:this|that|the)\s+(?:set|collection|search|results)\b.*$/i, "")
    .replace(/^(?:(?:a|an|the)\s+)+/i, "")
    .trim();
  const words = query.split(" ").filter((word) => word && !/^(?:a|an|the|of|on|in|at|for|and|with|about|to)$/i.test(word));
  if (!query || words.length > 6) return "";
  if (/^(yes|yeah|yep|ok|okay|sure|please)$/i.test(query)) return "";
  if (/\b(make|made|assemble|selected|selection|second|seconds|minute|render|download|cut|wait|wanted|above)\b/i.test(query)) return "";
  if (!/^[a-z0-9][a-z0-9 '&-]*$/i.test(query)) return "";
  return query;
}

export function parseDirect(text: string): { error: string } | { name: CommandName; args: CommandArgs } | null {
  const match = text.trim().match(/^([a-zA-Z][a-zA-Z0-9_]*)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  const name = match[1].toLowerCase();
  if (!isCommand(name)) return null;
  const rest = (match[2] ?? "").trim();
  if (name === "commands" || name === "project_settings" || name === "clear_history" || name === "show_preview") {
    return rest ? { error: `${name} is typed on its own.` } : { name, args: {} };
  }
  if (name === "edit_cut") return parseEdit(rest);
  if (name === "sound_and_text") {
    const music = namedValue(rest, "music") ?? "";
    const subtitle = namedValue(rest, "subtitle") ?? "";
    const title = namedValue(rest, "title") ?? "";
    const heading = namedValue(rest, "heading") ?? "";
    if (!music && !subtitle && !title && !heading) return { error: "sound_and_text needs music, subtitle, title, or heading. For example: sound_and_text music=on subtitle=off" };
    return { name, args: { music, subtitle, title, heading } };
  }
  if (name === "make_video") return parseMakeVideo(rest);
  if (name === "voiceover") return parseVoice(rest);
  if (name === "search_pexels") return parseSearch(rest);
  if (name === "ingest") return parseIngest(rest);
  if (name === "analyze") return parseAnalyze(rest);
  if (name === "count_videos" || name === "show_videos") {
    const query = (namedValue(rest, "query") ?? rest).trim().replace(/\s+/g, " ").slice(0, 80);
    return query ? { name, args: { query } } : { error: `${name} needs a subject. For example: ${name} wolves` };
  }
  if (!rest) return { error: "make_cut needs a length in seconds. For example: make_cut 12" };
  const typed = namedValue(rest, "seconds");
  const seconds = Number(typed ?? (/^\d+(?:\.\d+)?$/.test(rest) ? rest : Number.NaN));
  if (!Number.isFinite(seconds) || seconds <= 0) return { error: "make_cut needs a length in seconds. For example: make_cut 1" };
  return { name, args: { seconds, title: (namedValue(rest, "title") ?? "").slice(0, 80) } };
}

export async function runCommand(name: string, args: CommandArgs, context: CommandContext, source: "model" | "direct"): Promise<CommandEffect> {
  if (name === "commands") {
    const reply = commandGuide();
    return { forModel: { documentation: reply }, reply, browser: null, preview: null, settings: false, clear: false, editing: false, replace: false };
  }
  if (name === "project_settings") {
    return { forModel: { opened: true }, reply: "Here are the project settings.", browser: null, preview: null, settings: true, clear: false, editing: false, replace: false };
  }
  if (name === "clear_history") {
    return { forModel: { cleared: true }, reply: "", browser: null, preview: null, settings: false, clear: true, editing: false, replace: false };
  }
  if (name === "count_videos" || name === "show_videos") {
    const raw = typeof args.query === "string" ? args.query : "";
    const query = source === "model" ? subjectQuery(raw) : raw.trim();
    if (!query) {
      return {
        forModel: { error: "query must be a short subject, such as wolves. If the guest asked for a video about a subject, call make_video. If they asked for a video from selected clips, call make_cut." },
        reply: "That needs a short subject, such as wolves.",
        browser: null,
        preview: null,
        settings: false,
        clear: false,
        editing: false,
        replace: false,
      };
    }
    const found = searchLibrary(query);
    if (name === "count_videos") {
      return {
        forModel: { query, total: found.length, library: true },
        reply: found.length ? `There are ${found.length} videos about ${query}. Would you like to see them?` : `There are no videos about ${query}.`,
        browser: null,
        preview: null,
        settings: false,
        clear: false,
        editing: false,
        replace: false,
      };
    }
    return {
      forModel: { query, total: found.length, showing: found.length, library: true },
      reply: found.length ? `Here are ${found.length} videos about ${query}.` : `There are no videos about ${query}.`,
      browser: found.length ? { query, total: found.length, clips: libraryClips(found), perPage: 12, held: true } : null,
      preview: null,
      settings: false,
      clear: false,
      editing: false,
      replace: false,
    };
  }
  if (name === "search_pexels") return searchOutside(args, source);
  if (name === "ingest") return ingestVideos(args, context);
  if (name === "analyze") return analyzeVideos(args, source, context);
  if (name === "make_video") return makeVideo(args, source, context);
  if (name === "voiceover") return speakLine(args, context);
  if (name === "make_cut") {
    if (source === "model" && asksForVoice(context.request)) {
      return {
        forModel: { made: false, error: "The guest asked for a spoken line. Call voiceover. Pass topic for what the line is about. Pass line only when they wrote the words to say. Do not call make_cut or make_video for the spoken topic." },
        reply: "A spoken line can be written for this video.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
    if (source === "model") {
      const subject = wantedSubject(context);
      if (subject) {
        const seconds = statedSeconds(context.request) ?? statedSeconds(context.priorRequest);
        const length = seconds ? ` and seconds ${seconds}` : "";
        return {
          forModel: { made: false, error: `The guest asked for a video about ${subject}. Call make_video with query "${subject}"${length}. Do not call make_cut.` },
          reply: `That should be a new video about ${subject}.`,
          browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
        };
      }
    }
    const stated = statedSeconds(context.request);
    const fallback = context.cut?.duration ?? defaultCutSeconds;
    const asked = source === "model" && stated === null ? fallback : Number(args.seconds);
    if (!Number.isFinite(asked) || asked <= 0) {
      return { forModel: { made: false, error: "Pass the length in seconds." }, reply: "A length in seconds is needed.", browser: null, preview: null, settings: false, clear: false, editing: false, replace: false };
    }
    if (!context.selection.length) {
      return {
        forModel: { made: false, error: "No clips are selected. If the guest named a subject, call make_video with that subject. Otherwise ask them to select clips. Do not call count_videos." },
        reply: "Select a few clips first.",
        browser: null,
        preview: null,
        settings: false,
        clear: false,
        editing: false,
        replace: false,
      };
    }
    const seconds = Math.min(maxCutSeconds, Math.round(asked * 100) / 100);
    const title = typeof args.title === "string" ? args.title : "";
    const found = rangesForIds(context.selection.map((clip) => clip.id).slice(0, selectionLimit));
    if (!found.ranges.length) {
      const reply = blockedSelection(found);
      return { forModel: { made: false, error: reply, missing: found.missing, unanalyzed: found.unanalyzed }, reply, browser: null, preview: null, settings: false, clear: false, editing: false, replace: false };
    }
    const preview = await cutFromRanges(found.ranges, seconds, title || context.latestQuery);
    const dropsVoice = /\b(?:no|without|drop|remove|lose)\b[^.]{0,20}\b(?:vo|voice|voiceover|voice over|narration)\b/i.test(context.request);
    const carried = context.cut && context.cut.spokenLine.trim() && !dropsVoice;
    if (context.cut) {
      preview.hideTitle = context.cut.hideTitle;
      preview.showSubtitle = context.cut.showSubtitle;
      if (carried) preview.spokenLine = context.cut.spokenLine;
    }
    const length = Number.isInteger(preview.duration) ? String(preview.duration) : preview.duration.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
    const trimmed = context.selection.length > selectionLimit ? ` The first ${selectionLimit} selected clips are in it.` : "";
    const skipped = selectionNote(found);
    const capped = asked > maxCutSeconds ? " Ten minutes is the longest video, so this one is ten minutes." : "";
    const voiceNote = carried ? ` The voiceover is on it${preview.showSubtitle ? ", with the subtitle" : ""}.` : "";
    const reply = `Here is a ${length} second video from the selected clips.${trimmed}${skipped ? ` ${skipped}` : ""}${capped}${voiceNote}`;
    return { forModel: { made: true, seconds: preview.duration, clips: preview.clips.length, title: preview.title, missing: found.missing, unanalyzed: found.unanalyzed }, reply, browser: null, preview, settings: false, clear: false, editing: false, replace: false };
  }
  if (name === "edit_cut") {
    if (source === "model" && asksForSoundOrText(context.request)) {
      return {
        forModel: { error: "The guest asked about music or the words on the picture. Call sound_and_text. Do not trim, move, or remove shots." },
        reply: "That is a change to the sound or the words.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
    return editCut(args, context);
  }
  if (name === "sound_and_text") return soundAndText(args, context);
  if (name === "show_preview") {
    if (!context.cut) {
      return { forModel: { error: "No video is on screen." }, reply: "Make a video first.", browser: null, preview: null, settings: false, clear: false, editing: false, replace: false };
    }
    return { forModel: { shown: true }, reply: "Here is the preview.", browser: null, preview: context.cut, settings: false, clear: false, editing: false, replace: false };
  }
  return { forModel: { error: "That action is not available." }, reply: "That action is not available.", browser: null, preview: null, settings: false, clear: false, editing: false, replace: false };
}

const firstCutClips = 4;
const defaultCutSeconds = 15;

const numberWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
};

const amountPattern = "(\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty)";

function amount(raw: string) {
  const value = numberWords[raw.toLowerCase()] ?? Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function statedSeconds(text: string) {
  const shot = statedShot(text);
  const pattern = new RegExp(`\\b${amountPattern}\\s*-?\\s*seconds?\\b`, "gi");
  for (const match of text.matchAll(pattern)) {
    const value = amount(match[1]);
    if (!value || (shot && Math.abs(value - shot) < 0.01)) continue;
    return value;
  }
  return null;
}

function statedCount(text: string) {
  const match = text.match(new RegExp(`\\b${amountPattern}\\s+(?:random\\s+)?(?:different\\s+)?(?:videos?|clips?)\\b`, "i"));
  return match ? amount(match[1] ?? "") : null;
}

function askedRandom(text: string) {
  return /\brandom\b/i.test(text);
}

function askedCollection(text: string) {
  return /\b(?:this|that)\s+collection\b|\bthese\s+(?:results|videos|clips)\b|\bthis\s+(?:set|search)\b/i.test(text);
}

function statedShot(text: string) {
  const patterns = [
    new RegExp(`(?:each|every|per)\\s+(?:shot|clip)\\b[^.]{0,48}?${amountPattern}\\s*-?\\s*seconds?`, "i"),
    new RegExp(`${amountPattern}\\s*-?\\s*seconds?(?:\\s+maximum|\\s+max)?\\s+(?:per|each|a)\\s+(?:shot|clip)`, "i"),
    new RegExp(`(?:shot|clip)s?\\s+(?:of|at|under|to)\\s+${amountPattern}\\s*-?\\s*seconds?`, "i"),
    new RegExp(`no\\s+(?:shot|clip)\\s+(?:longer|more)\\s+than\\s+${amountPattern}`, "i"),
    new RegExp(`${amountPattern}\\s*-?\\s*second\\s+(?:shot|clip)s?\\b`, "i"),
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    const value = match ? amount(match[1]) : null;
    if (value) return value;
  }
  return null;
}

export function subjectMention(text: string) {
  let found = "";
  for (const part of text.split(/\babout\s+/i).slice(1)) {
    const phrase = part
      .replace(/[?.!].*$/, "")
      .replace(/^(?:(?:a|an|the|my|some)\s+)+/i, "")
      .replace(/^(?:\d+(?:\.\d+)?\s*-?\s*seconds?\s+)?(?:clip|video|film|footage)\s+/i, "")
      .trim();
    const query = subjectQuery(phrase);
    if (query) found = query;
  }
  return found;
}

function missedVideo(text: string) {
  return /\b(?:do not|don't|dont|cannot|can't|cant|did not|didn't|didnt)\s+see\b|\bwhere is (?:it|that|the video)\b/i.test(text);
}

function wantedSubject(context: CommandContext) {
  const current = subjectMention(context.request);
  if (current) return current;
  if (missedVideo(context.request)) return subjectMention(context.priorRequest);
  return "";
}

function makerName(value: string) {
  const name = value.trim().replace(/\s+/g, " ").replace(/^["']|["']$/g, "");
  if (!name || name.length > 80 || name.split(" ").length > 6) return "";
  if (/\b(make|video|clip|clips|footage|only|just|using|from|about)\b/i.test(name)) return "";
  if (!/^[a-z0-9][a-z0-9 '&.,-]*$/i.test(name)) return "";
  return name;
}

function clipsByMaker(clips: SelectedClip[], maker: string) {
  const wanted = maker.trim().toLocaleLowerCase();
  const matches = clips.filter((clip) => {
    const author = clip.author?.trim().toLocaleLowerCase().replace(/\s+/g, " ") ?? "";
    if (!author || wanted.length < 3) return false;
    return author === wanted || author.includes(wanted);
  });
  const exact = matches.filter((clip) => clip.author?.trim().toLocaleLowerCase() === wanted);
  return exact.length ? exact : matches;
}

function lengthLabel(seconds: number) {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function shotsNeeded(total: number, shot: number | null) {
  if (!shot) return firstCutClips;
  return Math.min(selectionLimit, Math.max(1, Math.ceil(total / shot)));
}

function parseSearch(rest: string): { error: string } | { name: "search_pexels"; args: CommandArgs } {
  const maker = namedValue(rest, "maker") ?? "";
  const query = rest.replace(/(?:^|\s)maker=(?:"[^"]*"|\S+)/i, "").trim().replace(/\s+/g, " ");
  if (!query) return { error: "search_pexels needs a subject. For example: search_pexels children on the beach" };
  return { name: "search_pexels", args: maker ? { query, maker } : { query } };
}

function parseIngest(rest: string): { error: string } | { name: "ingest"; args: CommandArgs } {
  const maker = namedValue(rest, "maker") ?? "";
  const shape = (namedValue(rest, "shape") ?? "").trim();
  const stripped = rest.replace(/(?:^|\s)(?:maker|shape|scope)=(?:"[^"]*"|\S+)/gi, " ").trim().toLowerCase();
  const scope = !stripped || stripped === "all" ? "all" : stripped === "selected" ? "selected" : "";
  if (!scope) return { error: "ingest is typed on its own, or as ingest selected." };
  if (shape && shape !== "16:9" && shape !== "9:16" && shape !== "1:1") return { error: "shape is 16:9, 1:1, or 9:16." };
  const args: CommandArgs = { scope };
  if (maker) args.maker = maker;
  if (shape) args.shape = shape;
  return { name: "ingest", args };
}

function parseAnalyze(rest: string): { error: string } | { name: "analyze"; args: CommandArgs } {
  if (!rest) return { error: "analyze needs what to look for. For example: analyze birds" };
  const named = namedValue(rest, "query");
  const scopeNamed = (namedValue(rest, "scope") ?? "").toLowerCase();
  let query = named ?? rest;
  query = query.replace(/(?:^|\s)(?:query|scope)=(?:"[^"]*"|\S+)/gi, " ");
  const selected = scopeNamed === "selected" || /\bselected\b/i.test(query);
  query = query.replace(/\bselected\b/gi, " ").trim().replace(/\s+/g, " ").replace(/^["']|["']$/g, "").slice(0, 40);
  if (!query) return { error: "analyze needs what to look for. For example: analyze birds" };
  if (scopeNamed && scopeNamed !== "all" && scopeNamed !== "selected") return { error: "analyze scope is all or selected." };
  return { name: "analyze", args: { query, scope: selected ? "selected" : "all" } };
}

function agreesToLook(text: string) {
  return /^(yes|yeah|yep|ok|okay|sure|do it|go ahead|look)\b/i.test(text.trim());
}

function parseMakeVideo(rest: string): { error: string } | { name: "make_video"; args: CommandArgs } {
  if (!rest) return { error: "make_video needs a subject. For example: make_video children on the beach" };
  const named = namedValue(rest, "query");
  const secondsNamed = namedValue(rest, "seconds");
  const makerNamed = namedValue(rest, "maker");
  const shotNamed = namedValue(rest, "shot");
  const countNamed = namedValue(rest, "count");
  let query = named ?? rest;
  query = query.replace(/(?:^|\s)(?:maker|seconds|shot|count)=(?:"[^"]*"|\S+)/gi, " ");
  const random = /\brandom\b/i.test(query);
  const collection = /\bcollection\b/i.test(query);
  query = query.replace(/\b(?:random|collection)\b/gi, " ");
  let seconds = secondsNamed ? Number(secondsNamed) : Number.NaN;
  if (!named && !secondsNamed) {
    const split = query.match(/^(.*\D)\s+(\d+(?:\.\d+)?)$/);
    if (split) {
      query = split[1];
      seconds = Number(split[2]);
    }
  }
  query = query.trim().replace(/\s+/g, " ").replace(/^["']|["']$/g, "").slice(0, 80);
  const maker = makerNamed?.trim().replace(/^["']|["']$/g, "").slice(0, 80) ?? "";
  const shot = shotNamed ? Number(shotNamed) : Number.NaN;
  const count = countNamed ? Number(countNamed) : Number.NaN;
  if (!query && !maker && !collection) return { error: "make_video needs a subject. For example: make_video children on the beach" };
  const args: CommandArgs = {};
  if (query) args.query = query;
  if (maker) args.maker = maker;
  if (Number.isFinite(seconds) && seconds > 0) args.seconds = seconds;
  if (Number.isFinite(shot) && shot > 0) args.shot = shot;
  if (Number.isFinite(count) && count > 0) args.count = count;
  if (random) args.random = 1;
  if (collection) args.collection = 1;
  return { name: "make_video", args };
}

function shotNote(preview: Plan, shot: number | null) {
  if (!shot) return "";
  const spans = preview.clips.map((clip) => clip.end - clip.start);
  const longest = Math.max(...spans);
  if (longest > shot + 0.05) return "";
  const label = lengthLabel(shot);
  const even = spans.every((span) => Math.abs(span - shot) < 0.05);
  return even ? ` Each shot is ${label} seconds.` : ` No shot is longer than ${label} seconds.`;
}

function videoReply(preview: Plan, about: string, asked: number, extra: string) {
  const length = lengthLabel(preview.duration);
  const capped = asked > maxCutSeconds ? " Ten minutes is the longest video, so this one is ten minutes." : "";
  return `Here is a ${length} second video ${about}.${extra}${capped}`;
}

function libraryClips(clips: { id: string; maker: string; page: string; duration: number; location: string }[]): ChatClip[] {
  return clips.map((clip) => {
    const remote = clip.location.startsWith("https://") && clip.location.includes(".mp4") ? clip.location : "";
    const local = remote ? null : filesForClip(clip.id, clip.location);
    return {
      id: clip.id,
      link: remote || (local ? `/api/library?id=${clip.id}` : ""),
      image: local?.still ? `/api/library?id=${clip.id}&kind=still` : undefined,
      author: clip.maker || undefined,
      sourcePage: clip.page.startsWith("https://") ? clip.page : undefined,
      duration: clip.duration,
    };
  });
}

function blank(reply: string, extra: Partial<CommandEffect> = {}): CommandEffect {
  return {
    forModel: extra.forModel ?? {},
    reply,
    browser: extra.browser ?? null,
    preview: null,
    settings: false,
    clear: false,
    editing: false,
    replace: false,
  };
}

async function searchOutside(args: CommandArgs, source: "model" | "direct"): Promise<CommandEffect> {
  const raw = typeof args.query === "string" ? args.query : "";
  const query = source === "model" ? subjectQuery(raw) : raw.trim();
  if (!query) return blank("That needs a short subject, such as children on the beach.", { forModel: { error: "query must be a short subject." } });
  const typedMaker = typeof args.maker === "string" ? args.maker : "";
  const maker = makerName(typedMaker);
  if (typedMaker.trim() && !maker) {
    return blank("Name the maker, such as Kindel Media.", { forModel: { error: "maker must be a person's name, such as Kindel Media." } });
  }
  const found = await searchPexelsAll(query);
  const matches = maker ? found.hits.filter((hit) => clipsByMaker([hit], maker).length > 0) : found.hits;
  replaceIncoming(matches.map((hit) => ({
    id: hit.id,
    query,
    maker: hit.author ?? "",
    makerUrl: hit.authorUrl ?? "",
    page: hit.sourcePage ?? "",
    width: hit.width,
    height: hit.height,
    duration: hit.duration,
    location: hit.sourcePage ?? "",
    link: hit.link,
    image: hit.image ?? "",
  })));
  if (!matches.length) {
    const reply = maker ? `Nothing from ${maker} came up for ${query}.` : `Nothing came up for ${query}.`;
    return blank(reply, { forModel: { query, maker: maker || undefined, total: 0 } });
  }
  const stopped = found.capped ? ` The search stopped after ${matches.length} videos.` : "";
  const reply = maker
    ? `Here are ${matches.length} videos about ${query} from ${maker}.${stopped}`
    : `Here are ${matches.length} videos about ${query}.${stopped}`;
  return blank(reply, {
    forModel: { query, maker: maker || undefined, total: matches.length, capped: found.capped },
    browser: {
      query,
      total: matches.length,
      perPage: 12,
      held: true,
      clips: matches.map((hit) => ({
        id: hit.id,
        link: hit.link,
        image: hit.image,
        author: hit.author,
        sourcePage: hit.sourcePage,
        duration: hit.duration,
      })),
    },
  });
}

function ingestVideos(args: CommandArgs, context: CommandContext): CommandEffect {
  const scope = args.scope === "selected" ? "selected" : args.scope === "all" ? "all" : "";
  if (!scope) return blank("Say whether to add every video from the search, or only the selected ones.", { forModel: { error: "scope must be all or selected." } });
  const typedMaker = typeof args.maker === "string" ? args.maker : "";
  const maker = makerName(typedMaker);
  if (typedMaker.trim() && !maker) {
    return blank("Name the maker, such as Kindel Media.", { forModel: { error: "maker must be a person's name, such as Kindel Media." } });
  }
  const shape = args.shape === "16:9" || args.shape === "9:16" || args.shape === "1:1" ? args.shape : "";
  if (args.shape !== undefined && args.shape !== "" && !shape) {
    return blank("The format is 16:9, 1:1, or 9:16.", { forModel: { error: "shape must be 16:9, 1:1, or 9:16." } });
  }
  if (scope === "selected" && !context.selection.length) {
    return blank("Select the videos to add.", { forModel: { added: 0 } });
  }
  const result = ingestIncoming({
    ids: scope === "selected" ? context.selection.map((clip) => clip.id) : null,
    maker,
    shape,
  });
  if (result.empty) return blank("Search for the videos first.", { forModel: { added: 0 } });
  if (result.missing && result.matched === 0 && result.added === 0 && result.already === 0) {
    return blank("Those videos are not in the latest search.", { forModel: { added: 0 } });
  }
  if (result.matched === 0) {
    const limit = [shape, maker ? `from ${maker}` : ""].filter(Boolean).join(" ");
    return blank(limit ? `None of these videos are ${limit}.` : "None of these videos can be added.", { forModel: { added: 0, maker: maker || undefined, shape: shape || undefined } });
  }
  const detail = [shape, maker ? `from ${maker}` : ""].filter(Boolean).join(" ");
  const noun = result.added === 1 ? "video" : "videos";
  const added = result.added === 0
    ? ""
    : detail
      ? `Added ${result.added} ${noun}, ${detail}, to the library.`
      : `Added ${result.added} ${noun} to the library.`;
  const already = result.already
    ? `${result.added === 0 ? "" : " "}${result.already} ${result.already === 1 ? "was" : "were"} already in the library.`
    : "";
  const missing = result.missing ? " Some of the selected videos were not in the latest search." : "";
  return blank(`${added}${already}${missing}`, { forModel: { added: result.added, already: result.already, maker: maker || undefined, shape: shape || undefined } });
}

async function analyzeVideos(args: CommandArgs, source: "model" | "direct", context: CommandContext): Promise<CommandEffect> {
  const raw = typeof args.query === "string" ? args.query : "";
  const query = (source === "model" ? subjectQuery(raw) : raw.trim()).toLocaleLowerCase();
  if (!query) {
    return blank("That needs a short thing to look for, such as birds.", { forModel: { error: "query must be the element, such as birds." } });
  }
  const agreed = agreesToLook(context.request) || agreesToLook(context.priorRequest);
  if (source === "model" && !agreed) {
    return blank(`These videos have not been checked for ${query}. I can look through them. Should I?`, { forModel: { asked: true, query } });
  }
  const selected = args.scope === "selected";
  const pool = selected ? context.selection : context.clips;
  if (!pool.length) {
    const reply = selected ? "Select a few clips first." : "Show a collection first.";
    return blank(reply, { forModel: { error: reply } });
  }
  const result = await lookFor(query, pool.map((clip) => clip.id));
  const found = searchLibrary(query).filter((clip) => result.ids.includes(clip.id));
  const skipped = result.missing ? ` ${result.missing} ${result.missing === 1 ? "has" : "have"} not been looked at yet, so ${result.missing === 1 ? "it was" : "they were"} skipped.` : "";
  const failed = result.failed ? ` ${result.failed} could not be checked.` : "";
  const reply = found.length
    ? `${found.length} of these ${result.ids.length} videos have ${query}.${skipped}${failed}`
    : `None of these videos have ${query}.${skipped}${failed}`;
  return {
    forModel: { query, checked: result.checked, found: found.length, missing: result.missing, failed: result.failed },
    reply,
    browser: found.length ? { query, total: found.length, clips: libraryClips(found), perPage: 12, held: true } : null,
    preview: null,
    settings: false,
    clear: false,
    editing: false,
    replace: false,
  };
}

async function makeVideo(args: CommandArgs, source: "model" | "direct", context: CommandContext): Promise<CommandEffect> {
  if (source === "model" && asksForVoice(context.request)) {
    return {
      forModel: { made: false, error: "The guest asked for a spoken line. Call voiceover. Pass topic for what the line is about. Pass line only when they wrote the words to say. Do not call make_cut or make_video for the spoken topic." },
      reply: "A spoken line can be written for this video.",
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  const raw = typeof args.query === "string" ? args.query : "";
  const named = source === "model" ? subjectMention(context.request) : "";
  const typed = source === "model" ? subjectQuery(raw) : raw.trim();
  if (named && typed && !sameSubject(typed, named)) {
    return {
      forModel: { made: false, error: `The guest asked for a video about ${named}. Pass query "${named}". Do not substitute a different subject and do not ask them to shorten it.` },
      reply: "That should use the subject you named.",
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  const query = typed || named;
  const typedMaker = typeof args.maker === "string" ? args.maker : "";
  const maker = makerName(typedMaker);
  if (typedMaker.trim() && !maker) {
    return {
      forModel: { made: false, error: "maker must be a person's name, such as Kampus Production. Pass the subject separately as query." },
      reply: "Name the maker, such as Kampus Production.",
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  const namedLength = args.seconds !== undefined;
  if (source === "model") {
    const stated = statedSeconds(context.request) ?? (missedVideo(context.request) ? statedSeconds(context.priorRequest) : null);
    if (stated && (!namedLength || Math.abs(Number(args.seconds) - stated) > 0.01)) {
      return {
        forModel: { made: false, error: `The guest asked for ${stated} seconds. Pass seconds: ${stated}.` },
        reply: "A length in seconds is needed.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
  }
  const namedShot = args.shot !== undefined;
  if (source === "model") {
    const stated = statedShot(context.request) ?? (missedVideo(context.request) ? statedShot(context.priorRequest) : null);
    if (stated && (!namedShot || Math.abs(Number(args.shot) - stated) > 0.01)) {
      return {
        forModel: { made: false, error: `The guest asked for shots of at most ${stated} seconds. Pass shot: ${stated}. Do not use that number as the video length.` },
        reply: "A length for each shot is needed.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
  }
  const shot = namedShot && Number(args.shot) > 0 ? Number(args.shot) : null;
  const namedCount = args.count !== undefined;
  if (source === "model") {
    const stated = statedCount(context.request);
    if (stated && (!namedCount || Math.abs(Number(args.count) - stated) > 0.01)) {
      return {
        forModel: { made: false, error: `The guest asked for ${stated} videos. Pass count: ${stated}. Do not use that number as the video length unless they also named a length.` },
        reply: "A number of videos is needed.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
    if (askedRandom(context.request) && Number(args.random) !== 1) {
      return {
        forModel: { made: false, error: "The guest asked for a random choice. Pass random: true." },
        reply: "Say if the choice should be random.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
    if (askedCollection(context.request) && Number(args.collection) !== 1) {
      return {
        forModel: { made: false, error: "The guest means the videos already listed. Pass collection: true and the subject already on screen." },
        reply: "The videos already listed can be used.",
        browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
      };
    }
  }
  const collection = Number(args.collection) === 1;
  const random = Number(args.random) === 1;
  const subject = query || (collection ? context.latestQuery.trim() : "");
  const asked = namedLength ? Number(args.seconds) : maker && context.cut ? context.cut.duration : defaultCutSeconds;
  if (!Number.isFinite(asked) || asked <= 0) {
    return { forModel: { made: false, error: "Pass the length in seconds, or omit it." }, reply: "A length in seconds is needed.", browser: null, preview: null, settings: false, clear: false, editing: false, replace: false };
  }
  if (!subject && !maker && !collection) {
    return {
      forModel: { made: false, error: "query must be a short subject, such as children on the beach. If the guest asked for a video from selected clips, call make_cut." },
      reply: "That needs a short subject, such as children on the beach.",
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  if (collection && !context.clips.length) {
    return {
      forModel: { made: false, error: "No collection is on screen. Ask the guest to show videos first, or call make_video with a subject and collection false." },
      reply: "Show a collection first.",
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  const needed = namedCount ? Math.min(selectionLimit, Math.max(1, Math.round(Number(args.count)))) : shotsNeeded(Math.min(asked, maxCutSeconds), shot);
  const found = chooseLibraryRanges(subject, needed, {
    ids: collection ? context.clips.map((clip) => clip.id) : null,
    maker,
    random,
  });
  const label = subject ? `about ${subject}` : maker ? `from ${maker}` : "from this collection";
  if (!found.usable) {
    const reply = collection && found.listed === 0
      ? "Those videos are not in the library yet."
      : collection && !found.matched
        ? `There are no videos ${label} in this set.`
      : found.matched && !found.analyzed
        ? `The videos ${label} have not been looked at yet, so a video cannot be cut from them.`
        : found.analyzed
          ? `The videos ${label} have writing in the picture, so none were used.`
          : maker && !found.matched
            ? `Nothing from ${maker} is in the library${subject ? ` for ${subject}` : ""}.`
            : `There are no videos ${label}. Ask to search Pexels if you want to look further.`;
    return {
      forModel: { made: false, query: subject, maker: maker || undefined, matched: found.matched, analyzed: found.analyzed },
      reply,
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  const preview = await cutFromRanges(found.ranges, asked, subject || maker || "this collection", shot ?? 0);
  const shortfall = found.usable < needed ? ` The library had ${found.usable} matching ${found.usable === 1 ? "video" : "videos"}.` : "";
  return {
    forModel: { made: true, query: subject, maker: maker || undefined, seconds: preview.duration, clips: preview.clips.length, shot, matched: found.usable, random, collection },
    reply: videoReply(preview, label, asked, `${shortfall}${shotNote(preview, shot)}`),
    browser: null,
    preview,
    settings: false,
    clear: false,
    editing: false,
    replace: false,
    picked: preview.clips.map((clip) => clip.id),
  };
}

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

function ordinal(index: number) {
  return ordinals[index] ?? `clip ${index + 1}`;
}

function idle(reply: string, extra: { error?: string; preview?: Plan | null; editing?: boolean } = {}): CommandEffect {
  return {
    forModel: extra.error ? { error: extra.error } : { opened: true },
    reply,
    browser: null,
    preview: extra.preview ?? null,
    settings: false,
    clear: false,
    editing: extra.editing ?? true,
    replace: true,
  };
}

function numberArg(value: string | number | null | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function parseVoice(rest: string): { name: "voiceover"; args: CommandArgs } {
  const args: CommandArgs = {};
  const line = namedValue(rest, "line");
  const topic = namedValue(rest, "topic");
  const seconds = Number(namedValue(rest, "seconds"));
  if (line) args.line = line.slice(0, 400);
  if (topic) args.topic = topic.slice(0, 160);
  if (Number.isFinite(seconds) && seconds > 0) args.seconds = seconds;
  if (!line && !topic) {
    const body = rest
      .replace(/(?:^|\s)(?:line|topic)=(?:"[^"]*"|\S+)/gi, "")
      .replace(/(?:^|\s)seconds=(?:"[^"]*"|\S+)/gi, "")
      .trim();
    const about = body.replace(/^about\s+/i, "").trim();
    const words = about.split(/\s+/).filter(Boolean);
    if (about && (/^about\s+/i.test(body) || words.length <= 12)) args.topic = about.slice(0, 160);
    else if (about) args.line = about.slice(0, 400);
  }
  return { name: "voiceover", args };
}

function usesSelection(text: string, hasCut: boolean) {
  if (/\b(?:from (?:these|the selected|my selected|this selection|the selection)|selected (?:clips|videos)|these (?:clips|videos))\b/i.test(text)) return true;
  if (/\b(?:make|create|assemble)\b/i.test(text) && /\b(?:video|clip|film)\b/i.test(text)) return true;
  return !hasCut;
}

function spokenLength(seconds: number) {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

async function speakLine(args: CommandArgs, context: CommandContext): Promise<CommandEffect> {
  const fresh = usesSelection(context.request, Boolean(context.cut));
  const written = suppliedLine(context.request) || suppliedLine(context.priorRequest);
  const argLine = cleanLine(typeof args.line === "string" ? args.line : "");
  const currentTopic = voiceTopic(context.request);
  const priorTopic = voiceTopic(context.priorRequest);
  const argTopic = typeof args.topic === "string" ? args.topic.trim() : "";
  const flat = (value: string) => value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const sameTopic = [currentTopic, priorTopic, argTopic].some((item) => item && flat(argLine) === flat(item));
  const guestText = `${context.request}\n${context.priorRequest}`;
  const exact = written || (argLine && lineAppearsIn(argLine, guestText) && !sameTopic ? argLine : "");
  const topic = currentTopic || argTopic || priorTopic || (!exact ? argLine : "");
  const fail = (reply: string, preview: Plan | null = null): CommandEffect => ({
    forModel: { proposed: false, error: reply },
    reply,
    browser: null,
    preview,
    settings: false,
    clear: false,
    editing: false,
    replace: false,
  });

  let preview: Plan | null = null;
  let note = "";
  if (fresh || !context.cut) {
    if (!context.selection.length) return fail("Select a few clips first.");
    const stated = statedSeconds(context.request) ?? statedSeconds(context.priorRequest);
    const asked = stated ?? (Number(args.seconds) > 0 ? Number(args.seconds) : defaultCutSeconds);
    if (!Number.isFinite(asked) || asked <= 0) return fail("A length in seconds is needed.");
    const found = rangesForIds(context.selection.map((clip) => clip.id).slice(0, selectionLimit));
    if (!found.ranges.length) return fail(blockedSelection(found));
    const seconds = Math.min(maxCutSeconds, Math.round(asked * 100) / 100);
    preview = await cutFromRanges(found.ranges, seconds, topic || context.latestQuery || "Video");
    const trimmed = context.selection.length > selectionLimit ? ` The first ${selectionLimit} selected clips are in it.` : "";
    const skipped = selectionNote(found);
    const capped = asked > maxCutSeconds ? " Ten minutes is the longest video, so this one is ten minutes." : "";
    note = `${trimmed}${skipped ? ` ${skipped}` : ""}${capped}`;
  } else {
    preview = { ...context.cut, spokenLine: "" };
  }

  if (!exact && !topic) return fail("Say what the spoken line is about.", fresh ? preview : null);
  let spoken = exact;
  if (!spoken) {
    try {
      spoken = await composeLine({ topic, seconds: preview.duration, wordmark: context.wordmark, banned: styleGuide.bannedLines });
    } catch {
      return fail("The spoken line could not be written. Try again in a moment.", fresh ? preview : null);
    }
  } else if (spoken.length > 400) {
    return fail(`That line is ${spoken.length} characters. The limit is 400.`, fresh ? preview : null);
  }
  const banned = bannedHit(spoken, styleGuide.bannedLines);
  if (banned) return fail(`“${banned}” is not used for this brand.`, fresh ? preview : null);

  const opening = fresh ? `Here is a ${spokenLength(preview.duration)} second video from the selected clips.${note}` : "";
  const reply = `${opening}${opening ? "\n\n" : ""}Spoken line: “${spoken}”\n\nRecord it below, or say yes.`;
  return {
    forModel: { proposed: true, line: spoken, seconds: preview.duration },
    reply,
    browser: null,
    preview,
    settings: false,
    clear: false,
    editing: false,
    replace: !fresh && Boolean(context.cut),
    line: spoken,
  };
}

function parseEdit(rest: string): { error: string } | { name: "edit_cut"; args: CommandArgs } {
  if (!rest) return { name: "edit_cut", args: { action: "open" } };
  const action = (namedValue(rest, "action") ?? rest.split(/\s+/)[0] ?? "").toLowerCase();
  if (action === "open") return { name: "edit_cut", args: { action: "open" } };
  if (action === "remove") {
    const clip = numberArg(namedValue(rest, "clip") ?? rest.match(/\d+/)?.[0]);
    return Number.isFinite(clip) ? { name: "edit_cut", args: { action, clip } } : { error: "edit_cut remove needs a clip number. For example: edit_cut remove clip=2" };
  }
  if (action === "move") {
    const clip = numberArg(namedValue(rest, "from") ?? namedValue(rest, "clip"));
    const to = numberArg(namedValue(rest, "to"));
    if (!Number.isFinite(clip) || !Number.isFinite(to)) return { error: "edit_cut move needs two places. For example: edit_cut move from=3 to=1" };
    return { name: "edit_cut", args: { action, clip, to } };
  }
  if (action === "add") return { name: "edit_cut", args: { action: "add" } };
  if (action === "trim") {
    const clip = numberArg(namedValue(rest, "clip"));
    const edge = (namedValue(rest, "edge") ?? "end").toLowerCase();
    const mode = (namedValue(rest, "mode") ?? (namedValue(rest, "to") ? "to" : "by")).toLowerCase();
    const seconds = numberArg(namedValue(rest, "seconds") ?? namedValue(rest, "by") ?? namedValue(rest, "to"));
    if (!Number.isFinite(clip) || !Number.isFinite(seconds)) return { error: "edit_cut trim needs a clip and a length. For example: edit_cut trim clip=2 edge=end by=-0.5" };
    return { name: "edit_cut", args: { action, clip, edge, mode, seconds } };
  }
  return { error: "edit_cut can open, trim, move, remove, or add. For example: edit_cut add" };
}

function editCut(args: CommandArgs, context: CommandContext): CommandEffect {
  const cut = context.cut;
  const action = String(args.action ?? "open");
  if (!cut) {
    return idle("Make a video first.", { error: "No video is on screen. If the guest wants a new video from selected clips, call make_cut. Do not search.", editing: true });
  }
  if (action === "open") return idle("Here is the editor.");
  const index = Math.round(numberArg(args.clip ?? args.from)) - 1;
  if (action === "remove") {
    const result = removeShot(cut, index);
    if ("error" in result) return idle(result.error, { error: result.error });
    return { ...idle(`The ${ordinal(index)} clip is out.`, { preview: result.plan }), forModel: { removed: index + 1, clips: result.plan.clips.length } };
  }
  if (action === "move") {
    const to = Math.round(numberArg(args.to)) - 1;
    const result = moveShot(cut, index, to);
    if ("error" in result) return idle(result.error, { error: result.error });
    return { ...idle(`The ${ordinal(index)} clip is now ${to === 0 ? "first" : ordinal(to)}.`, { preview: result.plan }), forModel: { moved: index + 1, to: to + 1 } };
  }
  if (action === "add") {
    if (!context.selection.length) return idle("Select a few clips first.", { error: "No clips are selected. Ask the guest to select clips. Do not search." });
    const found = rangesForIds(context.selection.map((clip) => clip.id));
    if (!found.ranges.length) {
      const reply = blockedSelection(found);
      return idle(reply, { error: reply });
    }
    const result = appendRanges(cut, found.ranges);
    if ("error" in result) return idle(result.error, { error: result.error });
    const skipped = selectionNote(found);
    const reply = `${result.added === 1 ? "Added 1 clip." : `Added ${result.added} clips.`}${skipped ? ` ${skipped}` : ""}`;
    return { ...idle(reply, { preview: result.plan }), forModel: { added: result.added, clips: result.plan.clips.length, seconds: result.plan.duration } };
  }
  if (action === "trim") {
    const edge = String(args.edge ?? "end") as TrimEdge;
    const mode = String(args.mode ?? "by") as TrimMode;
    if (edge !== "start" && edge !== "end" && edge !== "length") return idle("That edit needs a start, an end, or a length.", { error: "edge must be start, end, or length." });
    if (mode !== "by" && mode !== "to") return idle("That edit needs a change in seconds.", { error: "mode must be by or to." });
    const before = cut.clips[index];
    const result = trimShot(cut, index, edge, numberArg(args.seconds), mode);
    if ("error" in result) return idle(result.error, { error: result.error });
    const after = result.plan.clips[index];
    if (!before || !after) return idle("That clip is not in the video.", { error: "That clip is not in the video." });
    const name = `The ${ordinal(index)} clip`;
    let reply = `${name} is updated.`;
    if (edge === "length") reply = `${name} is ${shotLength(after).toFixed(1).replace(/\.0$/, "")} seconds.`;
    else if (after.start > before.start + 0.01) reply = `${name} starts later.`;
    else if (after.start < before.start - 0.01) reply = `${name} starts earlier.`;
    else if (shotLength(after) < shotLength(before) - 0.01) reply = `${name} is shorter.`;
    else if (shotLength(after) > shotLength(before) + 0.01) reply = `${name} is longer.`;
    return { ...idle(reply, { preview: result.plan }), forModel: { trimmed: index + 1, seconds: shotLength(after) } };
  }
  return idle("The editor can open, trim, move, remove, or add a clip.", { error: "action must be open, trim, move, remove, or add." });
}

function cleanHeading(raw: string) {
  return raw.replace(/\s+/g, " ").trim().replace(/^["“”']+|["“”']+$/g, "").trim().slice(0, 80);
}

function asksForSoundOrText(request: string) {
  const sound = /\b(?:music|soundtrack|song|track|subtitles?|captions?|titles?|text|words on)\b/i.test(request);
  const shots = /\b(?:clips?|shots?|scenes?)\b/i.test(request);
  return sound && !shots;
}

function soundAndText(args: CommandArgs, context: CommandContext): CommandEffect {
  const musicArg = String(args.music ?? "").trim().toLowerCase();
  const subtitleArg = String(args.subtitle ?? "").trim().toLowerCase();
  const titleArg = String(args.title ?? "").trim().toLowerCase();
  const wantsSubtitle = subtitleArg === "on" || subtitleArg === "off";
  const heading = cleanHeading(String(args.heading ?? ""));
  const wantsTitle = titleArg === "on" || titleArg === "off" || Boolean(heading);
  const parts: string[] = [];
  let music: string | undefined;
  if (musicArg === "off" || musicArg === "none") {
    music = "none";
    parts.push("The music is off.");
  } else if (musicArg) {
    const chosen =
      styleGuide.music.find((item) => item.id === musicArg) ??
      styleGuide.music.find((item) => item.id === context.musicId) ??
      styleGuide.music[0];
    if (chosen) {
      music = chosen.id;
      parts.push(`The music is ${chosen.title}.`);
    }
  }
  let preview: Plan | null = null;
  if (wantsSubtitle || wantsTitle) {
    if (!context.cut) {
      parts.push("Make a video first, then the words can change.");
    } else {
      preview = { ...context.cut };
      if (wantsSubtitle) {
        preview.showSubtitle = subtitleArg === "on";
        const voiced = Boolean(context.cut.spokenLine.trim());
        if (subtitleArg === "off") parts.push(voiced ? "The subtitle is off. The voice stays." : "The subtitle is off.");
        else parts.push("The subtitle is on the picture.");
      }
      if (heading) {
        preview.title = heading;
        preview.hideTitle = false;
        parts.push(`The title is now “${heading}”.`);
      } else if (wantsTitle) {
        preview.hideTitle = titleArg === "off";
        parts.push(titleArg === "off" ? "The title is off." : "The title is on.");
      }
    }
  }
  if (!parts.length) {
    return {
      forModel: { error: "Pass music as on, off, or a track, or subtitle or title as on or off." },
      reply: "Say whether the music or the words should change.",
      browser: null, preview: null, settings: false, clear: false, editing: false, replace: false,
    };
  }
  return {
    forModel: { music: music ?? "unchanged", subtitle: subtitleArg || "unchanged", title: titleArg || "unchanged", voice: "unchanged" },
    reply: parts.join(" "),
    browser: null,
    preview,
    settings: false,
    clear: false,
    editing: Boolean(preview),
    replace: Boolean(preview),
    music,
  };
}
