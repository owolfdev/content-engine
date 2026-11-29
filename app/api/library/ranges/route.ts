import { connection } from "next/server";
import { rangesForIds } from "@/lib/library";
import { blockedSelection, selectionNote } from "@/lib/selection-note";

export async function POST(request: Request) {
  await connection();
  let body: { ids?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }
  const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
  const found = rangesForIds(ids.slice(0, 60));
  return Response.json(
    {
      ranges: found.ranges.map(({ location, ...range }) => range),
      reply: found.ranges.length ? selectionNote(found) : blockedSelection(found),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
