import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { connection } from "next/server";
import { filesForClip } from "@/lib/library";

function clipLocation(id: string) {
  if (!/^\d+$/.test(id)) return "";
  const file = process.env.LIBRARY_DB || path.join(process.cwd(), "..", "video-library", "library.sqlite");
  const db = new DatabaseSync(file);
  try {
    const row = db.prepare("SELECT location FROM clips WHERE id = ?").get(id) as { location?: string } | undefined;
    return row?.location ?? "";
  } finally {
    db.close();
  }
}

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const still = url.searchParams.get("kind") === "still";
  const media = filesForClip(id, clipLocation(id));
  if (!media) return new Response(null, { status: 404 });
  const file = still ? media.still : media.file;
  if (!file) return new Response(null, { status: 404 });
  let size = 0;
  try {
    size = (await stat(file)).size;
  } catch {
    return new Response(null, { status: 404 });
  }
  if (still) {
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: { "Content-Type": "image/jpeg", "Content-Length": String(size), "Cache-Control": "private, max-age=3600" },
    });
  }
  const header = request.headers.get("range");
  if (!header) {
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=3600",
      },
    });
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  end = Math.min(end, size - 1);
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
    status: 206,
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
