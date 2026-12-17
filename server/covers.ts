import { Effect, FileSystem, Path } from "effect";
import type { SqlClient } from "effect/sql";
import sharp from "sharp";

// Preserve the importer's cache and its original aspect ratio. Overrides are
// immutable thumbnails, selected by a database pointer after rendering.
export const indexCovers = Effect.fn("Covers.index")(function* (
  sql: SqlClient.SqlClient,
  dir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rows = yield* sql<{
    id: string;
    cover: number;
  }>`SELECT id,cover FROM books
    WHERE id NOT IN (SELECT id FROM cover_art)`;
  for (const { id, cover } of rows) {
    const file = path.join(dir, "covers", id + ".jpg");
    const ratio = cover
      ? yield* Effect.gen(function* () {
          if ((yield* fs.realPath(file)) !== file) return 0;
          const { width, height } = yield* Effect.tryPromise(() =>
            sharp(file).metadata(),
          );
          return width / height;
        }).pipe(Effect.orElseSucceed(() => 0))
      : 0;
    yield* sql`INSERT OR IGNORE INTO cover_art(id,originalRatio) VALUES(${id},${ratio})`;
  }
});

export const initializeCovers = Effect.fn("Covers.initialize")(function* (
  sql: SqlClient.SqlClient,
  dir: string,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS cover_art(
    id TEXT PRIMARY KEY REFERENCES books, originalRatio REAL NOT NULL,
    digest TEXT, ratio REAL, recipe TEXT)`;
  yield* sql`CREATE VIEW IF NOT EXISTS jacketed AS
    SELECT b.id,b.title,b.author,b.format,b.parts,a.digest coverKey,
      coalesce(a.ratio,a.originalRatio,0) coverRatio,
      coalesce(a.ratio,a.originalRatio,0)>0 cover
    FROM editions b LEFT JOIN cover_art a USING(id)`;
  const [missing] =
    yield* sql`SELECT 1 FROM books WHERE id NOT IN (SELECT id FROM cover_art) LIMIT 1`;
  if (missing) yield* sql.withTransaction(indexCovers(sql, dir));
});
