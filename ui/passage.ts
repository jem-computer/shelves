import { Effect } from "effect";
import type { Passage } from "./data.ts";

// Offsets are SQLite code points, not JavaScript string indices. A network
// chunk can end inside a word or between paragraphs. Join before reflow.
export const readWhole = Effect.fn("Reader.readWhole")(function* (
  id: string,
  part: number,
  get: (offset: number) => Effect.Effect<typeof Passage.Type, unknown>,
) {
  let offset = 0;
  const chunks: string[] = [];
  while (true) {
    const p = yield* get(offset);
    const end = offset + Array.from(p.text).length;
    if (
      (p.next ?? p.length) !== end ||
      p.id !== id ||
      p.part !== part ||
      p.offset !== offset ||
      (p.next !== null && p.next <= offset)
    )
      return yield* Effect.fail(new Error("Unexpected passage"));
    chunks.push(p.text);
    if (p.next === null) return { ...p, offset: 0, text: chunks.join("") };
    offset = p.next;
  }
});

function paragraphs(text: string) {
  return text
    .split(/\n\s*\n/)
    .map((block) =>
      block.replace(/([^\n])\n/g, (_, last) =>
        last === "-" ? last : last + " ",
      ),
    );
}

// Keep likely running heads and folios in order, but group them quietly.
// Never delete a line based on heuristics.
export function reflow(text: string, pdf: boolean, title: string) {
  const blocks = paragraphs(text);
  const isFolio = (s: string) => /^[-–—· ]*\d{1,5}[-–—· ]*$/.test(s);
  const head =
    pdf && blocks.length > 1 && blocks[0].toLowerCase() === title.toLowerCase();
  let start = head ? 1 : 0;
  if (head) {
    const index = blocks.slice(0, 4).findIndex(isFolio);
    if (index > 0 && blocks.slice(1, index).every((s) => s.length < 32))
      start = index + 1;
  }
  const end =
    pdf && blocks.length > start + 1 && isFolio(blocks.at(-1)!)
      ? blocks.length - 1
      : blocks.length;
  return {
    heading: blocks.slice(0, start).join("  "),
    body: blocks.slice(start, end),
    footer: blocks.slice(end).join(" "),
  };
}
