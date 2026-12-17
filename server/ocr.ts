import { Clock, Effect, FileSystem, Path, Schema as S, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { SqlClient } from "effect/sql";
import { Catalog, LibraryError } from "./catalog.ts";
import { spineImages } from "./extract.ts";
import { hash, stamp } from "./files.ts";

const Reading = S.fromJsonString(
  S.Struct({
    part: S.Int.check(S.isGreaterThan(0)),
    text: S.String.check(S.isMaxLength(200000)),
    confidence: S.optionalKey(
      S.Number.check(S.isBetween({ minimum: 0, maximum: 1 })),
    ),
  }),
);
export const engine = "apple-vision-accurate-en-v1";
export const verifyEdition = Effect.fn("OCR.verify")(function* (id: string) {
  const c = yield* Catalog;
  const recovery = yield* c.recovered(id);
  const file = recovery ?? (yield* c.source(id));
  const before = yield* stamp(file);
  if (
    (!recovery && (yield* hash(file)) !== id) ||
    (yield* stamp(file)) !== before
  )
    return yield* new LibraryError({
      message: "Source changed. Refresh the catalog first.",
    });
  return { file, before };
});

class Stalled extends S.TaggedError<Stalled>()("Stalled", { part: S.Int }) {}

const recognizeBatch = Effect.fn("OCR.recognizeBatch")(function* (
  id: string,
  format: string,
  parts: readonly number[],
  compact: boolean,
) {
  if (!parts.length) return;
  const { file, before } = yield* verifyEdition(id);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exe = yield* path.fromFileUrl(
    new URL("../.scratch/shelves-ocr", import.meta.url),
  );
  if (!(yield* fs.exists(exe)))
    return yield* new LibraryError({
      message: "Run npm run research on the Mac to build Vision support.",
    });
  let input = file;
  if (format === "EPUB") {
    const sections = yield* spineImages(file, parts);
    input = yield* fs.makeTempDirectoryScoped({ prefix: "shelves-ocr-" });
    for (const [i, images] of sections.entries()) {
      for (const [j, image] of images.entries())
        yield* fs.writeFile(path.join(input, parts[i] + "-" + j), image);
    }
  }
  const worker = yield* ChildProcess.make(
    exe,
    [
      format === "EPUB" ? "images" : compact ? "compact" : "pdf",
      input,
      ...parts.map(String),
    ],
    { stdin: "ignore", stderr: "ignore" },
  );
  let read = 0;
  yield* worker.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((s) => s.length > 0),
    Stream.timeoutOrElse({
      duration: "90 seconds",
      orElse: () =>
        Stream.fail(
          new Stalled({ part: parts[read] ?? parts[parts.length - 1] }),
        ),
    }),
    Stream.mapEffect((line) => S.decodeUnknownEffect(Reading)(line)),
    Stream.runForEach((r) =>
      Effect.gen(function* () {
        if (parts[read++] !== r.part)
          return yield* new LibraryError({ message: "Unexpected OCR page." });
        if ((yield* stamp(file)) !== before)
          return yield* new LibraryError({
            message: "Source changed during OCR.",
          });
        yield* saveRecognition(id, r.part, r.text, r.confidence, compact);
      }),
    ),
  );
  if ((yield* worker.exitCode) !== 0 || read !== parts.length)
    return yield* new LibraryError({
      message:
        "Vision could not render this batch. Check the Mac helper and source.",
    });
}, Effect.scoped);

// A pathological scan can stall Vision at one raster size. Release that
// process before one bounded retry, leaving committed pages untouched.
export const recognize = Effect.fn("OCR.recognize")(function* (
  id: string,
  format: string,
  parts: readonly number[],
) {
  const stalled = () =>
    new LibraryError({
      message: "Vision stalled. Resume from the first unfinished page.",
    });
  yield* recognizeBatch(id, format, parts, false).pipe(
    Effect.catchTag("Stalled", ({ part }) =>
      format !== "PDF"
        ? Effect.fail(stalled())
        : recognizeBatch(
            id,
            format,
            parts.slice(parts.indexOf(part)),
            true,
          ).pipe(Effect.catchTag("Stalled", () => Effect.fail(stalled()))),
    ),
  );
});

export const saveRecognition = Effect.fn("OCR.save")(function* (
  id: string,
  part: number,
  text: string,
  confidence?: number,
  compact = false,
) {
  const sql = yield* SqlClient.SqlClient;
  // Vision sometimes emits Unicode noncharacters between words. SQLite
  // versions disagree on their token boundaries, so index a space instead.
  const body = text.replace(/[\u0000\uFFFE\uFFFF]/g, " ").trim();
  const now = yield* Clock.currentTimeMillis;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [page] = yield* sql<{
        rowid: number;
      }>`SELECT rowid FROM passages WHERE id=${id} AND part=${part} AND body='' AND NOT EXISTS(SELECT 1 FROM recognitions WHERE id=${id} AND part=${part})`;
      if (!page) return;
      if (body) {
        yield* sql`INSERT INTO fulltext(fulltext,rowid,body) VALUES('delete',${page.rowid},'')`;
        yield* sql`UPDATE passages SET body=${body} WHERE rowid=${page.rowid}`;
        yield* sql`INSERT INTO fulltext(rowid,body) VALUES(${page.rowid},${body})`;
        yield* sql`UPDATE text_coverage SET hasText=1 WHERE id=${id}`;
      }
      yield* sql`INSERT INTO recognitions VALUES(${id},${part},${compact ? engine + "-compact" : engine},${confidence ?? null},${body.length},${now})`;
    }),
  );
});
