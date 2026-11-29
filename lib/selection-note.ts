export function selectionNote(found: { missing: number; unanalyzed: number; burned: number }) {
  const parts: string[] = [];
  if (found.missing) parts.push(`${found.missing} ${found.missing === 1 ? "is" : "are"} not in the library yet`);
  if (found.unanalyzed) parts.push(`${found.unanalyzed} ${found.unanalyzed === 1 ? "has" : "have"} not been looked at yet`);
  if (found.burned) parts.push(`${found.burned} ${found.burned === 1 ? "has" : "have"} writing in the picture`);
  if (!parts.length) return "";
  const sentence = `${parts.join(", and ")}.`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export function blockedSelection(found: { missing: number; unanalyzed: number; burned: number }) {
  if (found.missing && !found.unanalyzed && !found.burned) return "Those videos are not in the library yet.";
  if (found.unanalyzed && !found.missing && !found.burned) return "Those videos have not been looked at yet, so a video cannot be cut from them.";
  if (found.burned && !found.missing && !found.unanalyzed) return "Those videos have writing in the picture, so none were used.";
  return selectionNote(found) || "Those videos are not ready to use.";
}
