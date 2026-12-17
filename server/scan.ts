import {
  Clock,
  Console,
  Effect,
  FileSystem,
  Path,
  type PlatformError,
  Stream,
} from "effect";
import { SqlClient } from "effect/sql";
import { Catalog, LibraryError } from "./catalog.ts";
import { indexCovers } from "./covers.ts";
import { assignHomes } from "./stacks.ts";
import { outline } from "./research.ts";
import { extract } from "./extract.ts";
import { hash, stamp } from "./files.ts";

function walk(
  fs: FileSystem.FileSystem,
  path: Path.Path,
  dir: string,
): Stream.Stream<string, PlatformError.PlatformError> {
  return Stream.fromIterableEffect(fs.readDirectoryEntries(dir)).pipe(
    Stream.filter((e) => !e.name.startsWith(".")),
    Stream.flatMap((e) => {
      const file = path.join(dir, e.name);
      if (e.type === "Directory") return walk(fs, path, file);
      return e.type === "File" && /\.(pdf|epub)$/i.test(file)
        ? Stream.make(file)
        : Stream.empty;
    }),
  );
}

export const indexFile = Effect.fn("Scan.indexFile")(function* (
  file: string,
  relative: string,
  root: string,
  verify: boolean,
  contents: boolean,
  recovered?: { file: string; digest: string; expected: number; id: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const catalog = yield* Catalog;
  const subject =
    path.dirname(relative) === "." ? "Unfiled" : path.dirname(relative);
  const before = yield* stamp(file);
  const [prior] = yield* sql<{
    id: string;
    stamp: string;
  }>`SELECT id,stamp FROM sources WHERE path=${relative} AND active`;
  if (!verify && !contents && prior?.stamp === before)
    return "unchanged" as const;
  const id = yield* hash(file);
  if (recovered && recovered.id !== id)
    return yield* new LibraryError({ message: "Failed source has changed." });
  const [known] = yield* sql<{
    parts: number;
  }>`SELECT parts FROM books WHERE id=${id}`;
  const data = known ? null : yield* extract(recovered?.file ?? file);
  if (recovered && data)
    data.title = path.basename(relative, path.extname(relative));
  // Rebuild contents for pre-outline catalogs without replacing passages,
  // original metadata, references, table notes or shelf positions.
  const headings =
    known && contents
      ? file.toLowerCase().endsWith(".pdf")
        ? (yield* outline(file)).filter((h) => h.part <= known.parts)
        : (yield* extract(file)).chapters.filter((h) => h.part <= known.parts)
      : data?.chapters;
  if ((yield* stamp(file)) !== before)
    return yield* new LibraryError({ message: "File changed during indexing" });
  if (data?.cover)
    yield* fs.writeFile(
      path.join(catalog.dir, "covers", id + ".jpg"),
      data.cover,
    );

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`INSERT OR IGNORE INTO library VALUES (${root})`;
      if (data) {
        yield* sql`INSERT INTO books VALUES (${id},${data.title},${data.author},${data.format},${data.parts.length},${Number(!!data.cover)})`;
        yield* sql`INSERT INTO text_coverage VALUES(${id},${Number(data.parts.some((p) => p.text))})`;
        for (const [i, part] of data.parts.entries()) {
          yield* sql`INSERT INTO passages(id,part,label,body) VALUES (${id},${i + 1},${part.label},${part.text})`;
        }
        yield* sql`INSERT INTO fulltext(rowid,body) SELECT rowid,body FROM passages WHERE id=${id}`;
      }
      if (recovered)
        yield* sql`INSERT OR IGNORE INTO recoveries VALUES(${id},${recovered.digest},${recovered.expected})`;
      if (headings?.length) {
        yield* sql`DELETE FROM headings WHERE id=${id}`;
        for (const ch of headings)
          yield* sql`INSERT OR IGNORE INTO headings VALUES(${id},${ch.part},${ch.title})`;
      }
      yield* sql`INSERT OR REPLACE INTO sources VALUES(${relative},${subject},${before},${id},1)`;
    }),
  );
  if (!data)
    return prior?.id === id ? ("unchanged" as const) : ("copies" as const);
  return data.parts.some((p) => p.text)
    ? ("added" as const)
    : ("empty" as const);
});

export const rebuildListings = Effect.fn("Scan.listings")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* assignHomes(sql);
  yield* indexCovers(sql, (yield* Catalog).dir);
  yield* sql`DELETE FROM metadata`;
  yield* sql`INSERT INTO metadata SELECT b.id,b.title,b.author,group_concat(s.subject || ' ' || s.path,' ')
      FROM editions b JOIN sources s ON b.id=s.id WHERE s.active GROUP BY b.id`;
});

export const scan = Effect.fn("Scan.library")(function* (
  folder: string,
  verify = false,
  contents = false,
) {
  const c = yield* Catalog;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(folder);
  const previous = yield* c.root();
  if (previous && previous !== root)
    return yield* new LibraryError({
      message: "This catalog belongs to a different folder",
    });
  const device = (yield* fs.stat(root)).dev;
  const result = { added: 0, unchanged: 0, copies: 0, errors: 0, empty: 0 };
  yield* sql`CREATE TEMP TABLE IF NOT EXISTS seen(path PRIMARY KEY)`;
  yield* sql`DELETE FROM seen`;
  const report = Effect.fn("Scan.progress")(function* (scanning: boolean) {
    const now = yield* Clock.currentTimeMillis;
    const processed =
      result.added + result.copies + result.unchanged + result.errors;
    yield* sql`INSERT OR REPLACE INTO scan_status VALUES(1,${processed},${result.errors},${Number(scanning)},${now})`;
  });
  yield* sql`DELETE FROM scan_errors`;
  yield* report(true);
  yield* walk(fs, path, root).pipe(
    Stream.runForEach((file) =>
      Effect.gen(function* () {
        const relative = path.relative(root, file);
        yield* sql`INSERT INTO seen VALUES(${relative})`;
        yield* indexFile(file, relative, root, verify, contents).pipe(
          Effect.matchEffect({
            onFailure: (error) => {
              result.errors++;
              const reason =
                error._tag === "ExtractionError"
                  ? error.message
                  : error._tag === "ZipError"
                    ? "EPUB archive unreadable"
                    : error._tag === "XmlError"
                      ? "EPUB metadata unreadable"
                      : "Could not index this file";
              return sql`INSERT OR REPLACE INTO scan_errors VALUES(${relative},${reason})`.pipe(
                Effect.andThen(Console.error(relative, error.message)),
              );
            },
            onSuccess: (status) =>
              Effect.sync(() => {
                result[status]++;
                if (status === "empty") result.added++;
              }),
          }),
        );
        if (
          (result.added + result.copies + result.unchanged + result.errors) %
            10 ===
          0
        )
          yield* report(true);
      }),
    ),
    Effect.onError(() => report(false).pipe(Effect.ignore)),
  );
  yield* report(false);
  // Retain the previous catalog on traversal failures, empty mounts or lost drives.
  const [seen] = yield* sql`SELECT 1 FROM seen LIMIT 1`;
  if (!seen || (yield* fs.stat(root)).dev !== device)
    return yield* new LibraryError({
      message: "Missing or empty library. Previous records retained.",
    });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // Keep a root for recovery even when every book on this scan failed.
      yield* sql`INSERT OR IGNORE INTO library VALUES (${root})`;
      if (!result.errors)
        yield* sql`UPDATE sources SET active=0 WHERE path NOT IN(SELECT path FROM seen)`;
      yield* rebuildListings();
    }),
  );
  return result;
});
