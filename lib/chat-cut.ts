import type { LibraryRange } from "@/lib/library";
import type { Plan, PlanRole } from "@/lib/plan";
import { assembleStoryboard, draftScript, type ChosenShot } from "@/lib/script";

export const selectionLimit = 60;
export const maxCutSeconds = 600;

function fitLengths(total: number, available: number[]) {
  const room = available.map((value) => Math.max(0.05, value));
  const target = Math.min(total, room.reduce((sum, value) => sum + value, 0));
  const shares = room.map(() => 0);
  let left = target;
  let open = room.map((_, index) => index);
  while (open.length && left > 0.0001) {
    const share = left / open.length;
    const capped: number[] = [];
    const rest: number[] = [];
    for (const index of open) {
      if (room[index] <= share) capped.push(index);
      else rest.push(index);
    }
    if (!capped.length) {
      for (const index of rest) shares[index] = share;
      const last = rest[rest.length - 1];
      shares[last] = Math.min(room[last], shares[last] + target - shares.reduce((sum, value) => sum + value, 0));
      break;
    }
    for (const index of capped) {
      shares[index] = room[index];
      left -= room[index];
    }
    open = rest;
  }
  return shares;
}

function titleCase(value: string) {
  return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export async function cutFromRanges(ranges: LibraryRange[], seconds: number, query: string, maxShot = 0): Promise<Plan> {
  const chosen = ranges.slice(0, selectionLimit);
  if (!chosen.length) throw new Error("Select a few clips first.");
  const duration = Math.min(maxCutSeconds, Math.max(0.05, Number(seconds) || 12));
  const cap = Number.isFinite(maxShot) && maxShot > 0 ? maxShot : 0;
  const shares = fitLengths(duration, chosen.map((range) => {
    const available = Math.max(0.05, range.end - range.start);
    return cap ? Math.min(available, cap) : available;
  }));
  const shots: ChosenShot[] = chosen.map((range, index) => ({
    id: range.id,
    file: `/library/pexels/${range.id}.mp4`,
    author: range.maker,
    sourcePage: range.page.startsWith("https://") ? range.page : undefined,
    seconds: shares[index] ?? 0.05,
    picture: query,
  }));
  const script = draftScript(`${duration} second ${query || "video"}`, "library");
  script.duration = duration;
  script.title = titleCase(query) || script.title || "Video";
  script.spokenLine = "";
  script.beats = shots.map((shot, index) => ({
    id: `beat-${index + 1}`,
    label: chosen[index]?.role === "detail" ? "Detail" : chosen[index]?.role === "action" ? "Action" : "Wide",
    picture: script.title,
    seconds: shot.seconds,
  }));
  const plan = assembleStoryboard(script, shots);
  plan.showSubtitle = false;
  plan.source = "library";
  plan.clips = plan.clips.map((clip, index) => {
    const range = chosen[index];
    const share = shares[index] ?? clip.end - clip.start;
    const role: PlanRole = range?.role === "detail" || range?.role === "action" ? range.role : "wide";
    return {
      ...clip,
      role,
      viewpoint: range?.viewpoint === "aerial" ? "aerial" : "ground",
      tags: [...(range?.scenes ?? []), ...(range?.actions ?? [])],
      start: range?.start ?? 0,
      end: (range?.start ?? 0) + share,
      stream: `/api/library?id=${clip.id}`,
      sourceDuration: Math.max(range?.duration ?? 0, (range?.start ?? 0) + share),
    };
  });
  plan.duration = Math.round(plan.clips.reduce((sum, clip) => sum + (clip.end - clip.start), 0) * 100) / 100;
  const shown = Number.isInteger(plan.duration) ? String(plan.duration) : plan.duration.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  plan.notes = [`Chosen from the library by scene, action, and camera.`, `${shown} seconds.`];
  return plan;
}
