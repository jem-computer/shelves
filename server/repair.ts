import { Effect, Schema as S } from "effect";
import { SqlClient } from "effect/sql";
import { BookId } from "../shared/library.ts";
import { LibraryError } from "./catalog.ts";
import { recognize } from "./ocr.ts";
import { failures, recover } from "./recovery.ts";
import { CoverRecipe, repairCover } from "./cover-repair.ts";

const Positive = S.Int.check(S.isGreaterThan(0));
export const Repair = S.Struct({
  action: S.Literals(["inspect", "ocr", "recover", "cover"]).pipe(
    S.withDecodingDefaultKey(Effect.succeed("inspect")),
  ),
  id: S.optionalKey(BookId),
  cover: S.optionalKey(CoverRecipe),
  part: S.optionalKey(Positive),
  limit: S.optionalKey(Positive.check(S.isLessThanOrEqualTo(12))),
});
export interface Repair extends S.Schema.Type<typeof Repair> {}

const Task = S.Struct({
  id: BookId,
  title: S.String,
  format: S.Literals(["PDF", "EPUB"]),
  state: S.Literals(["failed", "pending", "complete", "no-text"]),
  parts: S.Int,
  expected: S.NullOr(Positive),
  reviewed: S.Int,
  recognized: S.Int,
  remaining: S.Int,
  next: S.NullOr(Positive),
  coverSource: S.Literals(["missing", "original", "page", "edition", "title"]),
  coverRatio: S.Number,
});
export interface Task extends S.Schema.Type<typeof Task> {}
export const Report = S.Struct({
  items: S.Array(Task),
  attempted: S.Array(Positive),
});

// A book with native text is never selected for bulk OCR. Explicit single-page
// calls can still help with scans embedded in a mostly searchable edition.
export const inspect = Effect.fn("Repair.inspect")(function* (id?: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    id: string;
    title: string;
    format: string;
    parts: number;
    expected: number | null;
    reviewed: number;
    recognized: number;
    remaining: number;
    next: number | null;
    coverSource: string;
    coverRatio: number;
  }>`SELECT b.id,b.title,b.format,b.parts,d.expected,b.coverRatio,
   coalesce(json_extract(a.recipe,'$.source'),CASE WHEN b.cover THEN 'original' ELSE 'missing' END) coverSource,
   count(r.part) reviewed,
   count(*) FILTER(WHERE r.characters>0) recognized,
   count(*) FILTER(WHERE p.body='' AND r.part IS NULL) remaining,
   min(p.part) FILTER(WHERE p.body='' AND r.part IS NULL) next
   FROM jacketed b JOIN text_coverage t ON b.id=t.id
   LEFT JOIN cover_art a ON a.id=b.id
   JOIN passages p ON b.id=p.id LEFT JOIN recognitions r ON p.id=r.id AND p.part=r.part
   LEFT JOIN recoveries d ON b.id=d.id
   WHERE EXISTS (SELECT 1 FROM sources WHERE active AND id=b.id)
   AND ${id ? sql`b.id=${id}` : sql`(NOT t.hasText OR d.id IS NOT NULL OR EXISTS (SELECT 1 FROM recognitions x WHERE x.id=b.id))`}
   GROUP BY b.id
   ${id ? sql`` : sql`HAVING NOT t.hasText OR d.id IS NOT NULL OR (remaining>0 AND b.parts=reviewed+remaining)`}
   ORDER BY b.parts,b.title`;
  const failed =
    id && rows.length
      ? []
      : (yield* failures()).filter((f) => !id || f.id === id);
  if (id && !rows.length && !failed.length)
    return yield* new LibraryError({
      message: "No active edition or failed PDF with this ID.",
    });
  return yield* S.decodeUnknownEffect(S.Array(Task))([
    ...failed.map(({ id, title }) => ({
      id,
      title,
      format: "PDF",
      state: "failed",
      coverSource: "missing",
      coverRatio: 0,
      parts: 0,
      expected: null,
      reviewed: 0,
      recognized: 0,
      remaining: 0,
      next: null,
    })),
    ...rows.map((r) => ({
      ...r,
      state: r.remaining
        ? "pending"
        : r.reviewed === r.parts && !r.recognized
          ? "no-text"
          : "complete",
    })),
  ]);
});

export const runBatch = Effect.fn("Repair.runBatch")(function* (
  item: Task,
  limit: number,
  part?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  if (item.state === "failed")
    return yield* new LibraryError({
      message: "Recover the failed PDF before OCR.",
    });
  if (part && part > item.parts)
    return yield* new LibraryError({ message: "Unknown page or section." });
  if (!part && item.parts !== item.reviewed + item.remaining && item.remaining)
    return yield* new LibraryError({
      message:
        "This edition has native text. Specify the exact blank part to recognize.",
    });
  const parts = (yield* sql<{ part: number }>`SELECT p.part FROM passages p
 WHERE p.id=${item.id} AND p.body='' AND NOT EXISTS(SELECT 1 FROM recognitions r WHERE r.id=p.id AND r.part=p.part)
 ${part ? sql`AND p.part=${part}` : sql``} ORDER BY p.part LIMIT ${limit}`).map(
    (r) => r.part,
  );
  yield* recognize(item.id, item.format, parts);
  return parts;
});

export const repair = Effect.fn("Repair.run")(function* ({
  action,
  id,
  cover,
  limit,
  part,
}: Repair) {
  if (action === "inspect") return { items: yield* inspect(id), attempted: [] };
  if (!id)
    return yield* new LibraryError({
      message: "Specify one catalog ID for this action.",
    });
  if (action === "cover") {
    if (!cover)
      return yield* new LibraryError({ message: "Specify a cover source." });
    yield* repairCover(id, cover);
    return { items: yield* inspect(id), attempted: [] };
  }
  if (action === "recover") {
    yield* recover(id);
    return { items: yield* inspect(id), attempted: [] };
  }
  const [item] = yield* inspect(id);
  const attempted = yield* runBatch(item, limit ?? 6, part);
  return { items: yield* inspect(id), attempted };
});
