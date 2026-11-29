import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

export type LibraryClip = {
  id: string;
  maker: string;
  page: string;
  duration: number;
  width: number;
  height: number;
  location: string;
};

export type IncomingClip = LibraryClip & {
  makerUrl: string;
  link: string;
  image: string;
  query: string;
};

const stopWords = new Set(["a", "an", "the", "of", "on", "in", "at", "for", "and", "with", "about", "to"]);

export function libraryRoot() {
  const file = process.env.LIBRARY_DB || path.join(process.cwd(), "..", "video-library", "library.sqlite");
  return path.resolve(path.dirname(file));
}

export function filesForClip(id: string, location: string) {
  if (!/^\d+$/.test(id) || !location || location.startsWith("http")) return null;
  const root = libraryRoot();
  const file = path.resolve(location);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  if (!existsSync(file)) return null;
  const still = path.join(path.dirname(file), "stills", id, "0.jpg");
  return { file, still: existsSync(still) ? still : "" };
}

export function clipFile(id: string) {
  if (!/^\d+$/.test(id)) return null;
  const db = database();
  try {
    const row = db.prepare("SELECT location FROM clips WHERE id = ?").get(id) as { location?: string } | undefined;
    return filesForClip(id, row?.location ?? "");
  } finally {
    db.close();
  }
}

export type NotedRange = { id: number; start: number; end: number };

export type NotedClip = {
  id: string;
  location: string;
  ranges: NotedRange[];
};

export function clipsWithRanges(ids: string[]): NotedClip[] {
  const wanted = [...new Set(ids.filter((id) => /^\d+$/.test(id)))];
  if (!wanted.length) return [];
  const db = database();
  try {
    const rows = db.prepare(`
      SELECT c.id, c.location, r.id AS range_id, r.start, r.end
      FROM clips c
      LEFT JOIN ranges r ON r.clip_id = c.id
      WHERE c.id IN (${wanted.map(() => "?").join(",")})
    `).all(...wanted) as { id: string; location: string; range_id: number | null; start: number | null; end: number | null }[];
    const byId = new Map<string, NotedClip>();
    for (const row of rows) {
      const clip = byId.get(row.id) ?? { id: row.id, location: row.location, ranges: [] };
      if (row.range_id != null && row.start != null && row.end != null) {
        clip.ranges.push({ id: row.range_id, start: row.start, end: row.end });
      }
      byId.set(row.id, clip);
    }
    return wanted.flatMap((id) => {
      const clip = byId.get(id);
      return clip ? [clip] : [];
    });
  } finally {
    db.close();
  }
}

export function presentClipIds(ids: string[], term: string) {
  const wanted = ids.filter((id) => /^\d+$/.test(id));
  const key = term.trim().toLocaleLowerCase();
  if (!wanted.length || !key) return new Set<string>();
  const db = database();
  try {
    const rows = db.prepare(`
      SELECT DISTINCT clip_id FROM notes
      WHERE present = 1 AND term = ? AND clip_id IN (${wanted.map(() => "?").join(",")})
    `).all(key, ...wanted) as { clip_id: string }[];
    return new Set(rows.map((row) => row.clip_id));
  } finally {
    db.close();
  }
}

export function notedClipIds(ids: string[], term: string) {
  const wanted = ids.filter((id) => /^\d+$/.test(id));
  const key = term.trim().toLocaleLowerCase();
  if (!wanted.length || !key) return new Set<string>();
  const db = database();
  try {
    const rows = db.prepare(`
      SELECT DISTINCT clip_id FROM notes
      WHERE term = ? AND clip_id IN (${wanted.map(() => "?").join(",")})
    `).all(key, ...wanted) as { clip_id: string }[];
    return new Set(rows.map((row) => row.clip_id));
  } finally {
    db.close();
  }
}

export function writeNotes(clipId: string, term: string, ranges: NotedRange[], spans: { start: number; end: number }[], present: boolean) {
  const key = term.trim().toLocaleLowerCase();
  const db = database();
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const overlapping = present
    ? ranges.filter((range) => spans.some((span) => range.start < span.end && range.end > span.start))
    : [];
  try {
    db.exec("BEGIN");
    db.prepare("DELETE FROM notes WHERE clip_id = ? AND term = ?").run(clipId, key);
    const insert = db.prepare("INSERT INTO notes (clip_id, range_id, term, present, detail, created_at) VALUES (?, ?, ?, ?, '', ?)");
    if (present && overlapping.length) {
      for (const range of overlapping) insert.run(clipId, range.id, key, 1, now);
    } else {
      insert.run(clipId, null, key, present ? 1 : 0, now);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may not have started.
    }
    throw error;
  } finally {
    db.close();
  }
}

export type LibraryRange = {
  id: string;
  maker: string;
  page: string;
  duration: number;
  location: string;
  start: number;
  end: number;
  role: "wide" | "detail" | "action";
  motion: "still" | "moving" | "handheld";
  viewpoint: "ground" | "aerial";
  light: string;
  scenes: string[];
  actions: string[];
};

const sceneWords: Record<string, string[]> = {
  beach: ["beach", "shore", "shallows", "waves", "sand"],
  villa: ["villa", "villas"],
  arrival: ["arrival", "arrive", "arriving", "pier", "dock"],
  pool: ["pool"],
  dining: ["dining", "dinner", "restaurant"],
  breakfast: ["breakfast"],
  room: ["room", "suite"],
  spa: ["spa", "massage"],
  fishing: ["fishing", "fish"],
};

const actionWords: Record<string, string[]> = {
  walking: ["walking", "walk", "walks"],
  playing: ["playing", "play", "volleyball", "swimming", "swim"],
  eating: ["eating", "eat"],
  cooking: ["cooking", "cook", "chef", "pizza", "kitchen"],
};

function namedTags(tokens: string[], table: Record<string, string[]>) {
  return Object.entries(table)
    .filter(([, words]) => words.some((word) => tokens.includes(word)))
    .map(([tag]) => tag);
}

function lightTag(tokens: string[]) {
  if (tokens.some((token) => ["sunset", "dusk", "evening"].includes(token))) return "sunset";
  if (tokens.some((token) => ["night", "nighttime"].includes(token))) return "night";
  if (tokens.some((token) => ["sunrise", "dawn", "morning", "day", "noon", "midday", "sunny"].includes(token))) return "day";
  return "";
}

function listed(value: string | null) {
  return (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

function roleOf(value: string): LibraryRange["role"] {
  if (value === "detail" || value === "action" || value === "wide") return value;
  return "wide";
}

function motionOf(value: string): LibraryRange["motion"] {
  if (value === "still" || value === "moving" || value === "handheld") return value;
  return "moving";
}

type RangeRow = {
  id: string;
  maker: string | null;
  page: string | null;
  duration: number;
  location: string;
  subject: string | null;
  collection: string | null;
  start: number;
  end: number;
  role: string;
  motion: string;
  viewpoint: string;
  light: string;
  burned: number;
  scenes: string | null;
  actions: string | null;
  notes: string | null;
  analyzed: number;
};

function rangeRows(ids: string[] | null) {
  const db = database();
  try {
    const where = ids?.length ? `WHERE c.id IN (${ids.map(() => "?").join(",")})` : "";
    return db.prepare(`
      SELECT c.id, c.maker, c.page, c.duration, c.location, c.subject, c.collection,
        r.start, r.end, r.role, r.motion, r.viewpoint, r.light, r.burned_in_text AS burned,
        GROUP_CONCAT(DISTINCT s.scene) AS scenes,
        GROUP_CONCAT(DISTINCT a.action) AS actions,
        (SELECT GROUP_CONCAT(n.term, ' ') FROM notes n
          WHERE n.clip_id = c.id AND n.present = 1 AND (n.range_id = r.id OR n.range_id IS NULL)) AS notes,
        CASE WHEN r.id IS NULL THEN 0 ELSE 1 END AS analyzed
      FROM clips c
      LEFT JOIN ranges r ON r.clip_id = c.id
      LEFT JOIN range_scenes s ON s.range_id = r.id
      LEFT JOIN range_actions a ON a.range_id = r.id
      ${where}
      GROUP BY c.id, r.id
    `).all(...(ids ?? [])) as RangeRow[];
  } finally {
    db.close();
  }
}

function wordMatches(haystack: string, word: string) {
  if (haystack.includes(word)) return true;
  return word.length > 4 && word.endsWith("e") && haystack.includes(word.slice(0, -1));
}

function matchesWords(row: RangeRow, words: string[]) {
  if (!words.length) return true;
  const haystack = [row.maker, row.page, row.subject, row.collection, row.scenes, row.actions, row.notes]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase()
    .replace(/[-_/]+/g, " ");
  return words.every((word) => wordMatches(haystack, word));
}

export function chooseLibraryRanges(query: string, count: number, options: { ids?: string[] | null; maker?: string; random?: boolean } = {}) {
  const words = wordsOf(query);
  const rows = rangeRows(options.ids?.length ? options.ids : null);
  const present = new Set(rows.map((row) => row.id)).size;
  const wanted = (options.maker ?? "").trim().toLocaleLowerCase();
  const makerRows = wanted
    ? rows.filter((row) => {
        const author = (row.maker ?? "").trim().toLocaleLowerCase();
        return author === wanted || (wanted.length >= 3 && author.includes(wanted));
      })
    : rows;
  const exact = wanted ? makerRows.filter((row) => (row.maker ?? "").trim().toLocaleLowerCase() === wanted) : makerRows;
  const kept = exact.length ? exact : makerRows;
  const matching = kept.filter((row) => matchesWords(row, words));
  const known = new Set(matching.map((row) => row.id));
  const analyzed = matching.filter((row) => row.analyzed && row.end > row.start);
  const clean = analyzed.filter((row) => !row.burned && row.end - row.start >= 0.2);
  const scenes = namedTags(words, sceneWords);
  const actions = namedTags(words, actionWords);
  const light = lightTag(words);
  const best = new Map<string, { range: LibraryRange; score: number }>();
  for (const row of clean) {
    const range: LibraryRange = {
      id: row.id,
      maker: row.maker ?? "",
      page: row.page ?? "",
      duration: row.duration,
      location: row.location,
      start: row.start,
      end: row.end,
      role: roleOf(row.role),
      motion: motionOf(row.motion),
      viewpoint: row.viewpoint === "aerial" ? "aerial" : "ground",
      light: row.light,
      scenes: listed(row.scenes),
      actions: listed(row.actions),
    };
    let score = 0;
    score += scenes.filter((scene) => range.scenes.includes(scene)).length * 5;
    score += actions.filter((action) => range.actions.includes(action)).length * 4;
    if (light && range.light === light) score += 3;
    if (range.motion === "still") score += 2;
    if (range.motion === "handheld") score -= 2;
    if (range.end - range.start >= 2) score += 1;
    const current = best.get(range.id);
    const longer = !current || range.end - range.start > current.range.end - current.range.start;
    if (!current || score > current.score || (score === current.score && longer)) best.set(range.id, { range, score });
  }
  const ranked = [...best.values()].sort((left, right) => right.score - left.score || left.range.id.localeCompare(right.range.id));
  const wantedCount = Math.max(0, Math.floor(count));
  const chosen = options.random ? shuffle(ranked).slice(0, wantedCount) : arrange(ranked, wantedCount);
  return {
    ranges: chosen.map((item) => item.range),
    matched: known.size,
    analyzed: new Set(analyzed.map((row) => row.id)).size,
    usable: best.size,
    listed: present,
  };
}

export function rangesForIds(ids: string[]) {
  const wanted = ids.filter((id) => /^\d+$/.test(id));
  const rows = wanted.length ? rangeRows(wanted) : [];
  const byId = new Map<string, RangeRow[]>();
  for (const row of rows) {
    const group = byId.get(row.id) ?? [];
    group.push(row);
    byId.set(row.id, group);
  }
  const ranges: LibraryRange[] = [];
  let missing = 0;
  let unanalyzed = 0;
  let burned = 0;
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const group = byId.get(id);
    if (!group) {
      missing += 1;
      continue;
    }
    const analyzed = group.filter((row) => row.analyzed && row.end > row.start);
    if (!analyzed.length) {
      unanalyzed += 1;
      continue;
    }
    const clean = analyzed.filter((row) => !row.burned && row.end - row.start >= 0.2);
    if (!clean.length) {
      burned += 1;
      continue;
    }
    const row = clean.sort((left, right) => right.end - right.start - (left.end - left.start))[0];
    ranges.push({
      id: row.id,
      maker: row.maker ?? "",
      page: row.page ?? "",
      duration: row.duration,
      location: row.location,
      start: row.start,
      end: row.end,
      role: roleOf(row.role),
      motion: motionOf(row.motion),
      viewpoint: row.viewpoint === "aerial" ? "aerial" : "ground",
      light: row.light,
      scenes: listed(row.scenes),
      actions: listed(row.actions),
    });
  }
  return { ranges, missing, unanalyzed, burned };
}

function shuffle<T>(items: T[]) {
  const copy = items.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const item = copy[index];
    copy[index] = copy[swap];
    copy[swap] = item;
  }
  return copy;
}

function arrange(ranked: { range: LibraryRange; score: number }[], count: number) {
  const pools: Record<LibraryRange["role"], { range: LibraryRange; score: number }[]> = {
    wide: ranked.filter((item) => item.range.role === "wide"),
    action: ranked.filter((item) => item.range.role === "action"),
    detail: ranked.filter((item) => item.range.role === "detail"),
  };
  const order: LibraryRange["role"][] = ["wide", "action", "detail"];
  const chosen: { range: LibraryRange; score: number }[] = [];
  const used = new Set<string>();
  let roleIndex = 0;
  while (chosen.length < count) {
    let picked = false;
    for (let attempt = 0; attempt < order.length; attempt += 1) {
      const role = order[(roleIndex + attempt) % order.length];
      const previous = chosen.at(-1)?.range;
      const next = pools[role].find((item) => !used.has(item.range.id) && !(previous?.viewpoint === "aerial" && item.range.viewpoint === "aerial"));
      if (!next) continue;
      used.add(next.range.id);
      chosen.push(next);
      roleIndex = (order.indexOf(role) + 1) % order.length;
      picked = true;
      break;
    }
    if (picked) continue;
    const next = ranked.find((item) => !used.has(item.range.id));
    if (!next) break;
    used.add(next.range.id);
    chosen.push(next);
  }
  return chosen;
}

function database() {
  const file = process.env.LIBRARY_DB || path.join(process.cwd(), "..", "video-library", "library.sqlite");
  const db = new DatabaseSync(file);
  const columns = db.prepare("PRAGMA table_info(clips)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "subject")) {
    db.exec("ALTER TABLE clips ADD COLUMN subject TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY,
      clip_id TEXT NOT NULL,
      range_id INTEGER,
      term TEXT NOT NULL,
      present INTEGER NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notes_clip_term ON notes(clip_id, term);
    CREATE TABLE IF NOT EXISTS incoming (
      id TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      maker TEXT,
      maker_url TEXT,
      page TEXT,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      duration REAL NOT NULL,
      location TEXT NOT NULL,
      link TEXT NOT NULL,
      image TEXT NOT NULL
    );
  `);
  return db;
}

function wordsOf(query: string) {
  return query
    .toLocaleLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !stopWords.has(word));
}

export function searchLibrary(query: string): LibraryClip[] {
  const words = wordsOf(query);
  if (!words.length) return [];
  const db = database();
  try {
    const rows = db.prepare(`
      SELECT c.id, c.maker, c.page, c.duration, c.width, c.height, c.location, c.subject, c.collection,
        GROUP_CONCAT(DISTINCT s.scene) AS scenes,
        GROUP_CONCAT(DISTINCT a.action) AS actions,
        (SELECT GROUP_CONCAT(n.term) FROM notes n WHERE n.clip_id = c.id AND n.present = 1) AS notes
      FROM clips c
      LEFT JOIN ranges r ON r.clip_id = c.id
      LEFT JOIN range_scenes s ON s.range_id = r.id
      LEFT JOIN range_actions a ON a.range_id = r.id
      GROUP BY c.id
    `).all() as {
      id: string;
      maker: string | null;
      page: string | null;
      duration: number;
      width: number;
      height: number;
      location: string;
      subject: string | null;
      collection: string | null;
      scenes: string | null;
      actions: string | null;
      notes: string | null;
    }[];
    return rows.flatMap((row) => {
      const haystack = [row.maker, row.page, row.subject, row.collection, row.scenes, row.actions, row.notes]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase()
        .replace(/[-_/]+/g, " ");
      if (!words.every((word) => wordMatches(haystack, word))) return [];
      return [{
        id: row.id,
        maker: row.maker ?? "",
        page: row.page ?? "",
        duration: row.duration,
        width: row.width,
        height: row.height,
        location: row.location,
      }];
    });
  } finally {
    db.close();
  }
}

export function replaceIncoming(clips: IncomingClip[]) {
  const db = database();
  try {
    db.exec("BEGIN");
    db.exec("DELETE FROM incoming");
    const insert = db.prepare(`
      INSERT INTO incoming (id, query, maker, maker_url, page, width, height, duration, location, link, image)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const clip of clips) {
      insert.run(clip.id, clip.query, clip.maker, clip.makerUrl, clip.page, clip.width, clip.height, clip.duration, clip.location, clip.link, clip.image);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

function filterIncoming<T extends { maker: string | null; width: number; height: number }>(rows: T[], maker: string, shape: string) {
  let kept = rows;
  const wanted = maker.trim().toLocaleLowerCase();
  if (wanted) {
    const matches = kept.filter((row) => {
      const author = (row.maker ?? "").trim().toLocaleLowerCase();
      return author === wanted || (wanted.length >= 3 && author.includes(wanted));
    });
    const exact = matches.filter((row) => (row.maker ?? "").trim().toLocaleLowerCase() === wanted);
    kept = exact.length ? exact : matches;
  }
  if (shape) {
    kept = kept.filter((row) => {
      if (!row.width || !row.height) return false;
      const ratio = row.width / row.height;
      if (shape === "16:9") return ratio >= 1.6 && ratio <= 1.85;
      if (shape === "9:16") return ratio >= 0.54 && ratio <= 0.66;
      return ratio >= 0.9 && ratio <= 1.12;
    });
  }
  return kept;
}

export function ingestIncoming(options: { ids: string[] | null; maker?: string; shape?: string }) {
  const { ids, maker = "", shape = "" } = options;
  const db = database();
  try {
    const rows = (ids
      ? db.prepare(`SELECT * FROM incoming WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids)
      : db.prepare("SELECT * FROM incoming").all()) as {
        id: string;
        query: string;
        maker: string | null;
        maker_url: string | null;
        page: string | null;
        width: number;
        height: number;
        duration: number;
      }[];
    if (!ids && !rows.length) return { added: 0, already: 0, missing: false, empty: true, matched: 0 };
    if (ids && !ids.length) return { added: 0, already: 0, missing: false, empty: true, matched: 0 };
    if (ids && !rows.length) return { added: 0, already: 0, missing: true, empty: false, matched: 0 };
    const matched = filterIncoming(rows, maker, shape);
    if (!matched.length) return { added: 0, already: 0, missing: false, empty: false, matched: 0 };
    const existing = new Set(
      (db.prepare("SELECT id FROM clips").all() as { id: string }[]).map((row) => row.id),
    );
    const insert = db.prepare(`
      INSERT INTO clips (
        id, collection, duration, width, height, fps, soft,
        maker, maker_url, page, license, audio_class, location, analyzed_at, subject
      ) VALUES (?, 'pexels', ?, ?, ?, 0, 0, ?, ?, ?, 'Pexels License', 'unknown', ?, ?, ?)
    `);
    const found = new Set(rows.map((row) => row.id));
    let added = 0;
    let already = 0;
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    db.exec("BEGIN");
    for (const row of matched) {
      if (existing.has(row.id)) {
        already += 1;
        continue;
      }
      insert.run(row.id, row.duration, row.width, row.height, row.maker, row.maker_url, row.page, row.page, now, row.query);
      added += 1;
    }
    db.exec("COMMIT");
    const missing = ids ? ids.some((id) => !found.has(id)) : false;
    return { added, already, missing, empty: false, matched: matched.length };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may not have started.
    }
    throw error;
  } finally {
    db.close();
  }
}
