import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { sectionFor, slotsPerBay } from "../shared/library.ts";
import { assignWorks, filingName } from "./editions.ts";
export { workKey } from "./editions.ts";

export { sectionFor };

// The map names books "Title - Author.ext". Keep embedded metadata in books,
// overlaying only missing fields and obvious production filenames.
export function filingLabel(path: string, title: string, author: string) {
  if (!/^\d{3}\s/.test(path)) return { title, author };
  const name = filingName(path);
  const junk =
    /^(?:untitled|microsoft (?:word|powerpoint)|document\d*|\d{8,})|\.(?:pdf|indd|indb|docx?|qxd|pub|pptx?)$/i.test(
      title,
    );
  return {
    title:
      junk ||
      title === name.stem ||
      (name.title &&
        title === title.toUpperCase() &&
        title.length < name.title.length)
        ? (name.title ?? name.stem)
        : title,
    author: author || (name.author ?? ""),
  };
}

export const initializeStacks = Effect.fn("Stacks.initialize")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS bays (
    bay INTEGER PRIMARY KEY, section TEXT NOT NULL, volume INTEGER NOT NULL, UNIQUE(section,volume))`;
  yield* sql`CREATE TABLE IF NOT EXISTS positions(
    id TEXT NOT NULL REFERENCES books, bay INTEGER NOT NULL REFERENCES bays,
    slot INTEGER NOT NULL, PRIMARY KEY(id,bay), UNIQUE(bay,slot))`;
  yield* sql`CREATE TABLE IF NOT EXISTS homes(
    id TEXT PRIMARY KEY REFERENCES books, bay INTEGER NOT NULL, FOREIGN KEY(id,bay) REFERENCES positions(id,bay))`;
  yield* sql`CREATE TABLE IF NOT EXISTS labels(id TEXT PRIMARY KEY REFERENCES books,title TEXT,author TEXT)`;
  yield* sql`CREATE VIEW IF NOT EXISTS editions AS SELECT b.id,coalesce(l.title,b.title) title,coalesce(l.author,b.author) author,b.format,b.parts,b.cover FROM books b LEFT JOIN labels l USING(id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS work_members(
    id TEXT PRIMARY KEY REFERENCES books, work TEXT NOT NULL, manual INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE INDEX IF NOT EXISTS by_work ON work_members(work)`;
  yield* sql`CREATE VIEW IF NOT EXISTS live_members AS SELECT id,work FROM work_members m
    WHERE EXISTS(SELECT 1 FROM sources WHERE id=m.id AND active)`;
  const [legacy] =
    yield* sql`SELECT 1 FROM sources WHERE active AND id NOT IN (SELECT id FROM homes) LIMIT 1`;
  const [missing] =
    yield* sql`SELECT 1 FROM books WHERE id NOT IN (SELECT id FROM work_members) LIMIT 1`;
  const [version] = yield* sql<{ user_version: number }>`PRAGMA user_version`;
  // Recompute once for existing catalogs, without requiring a drive or a rescan.
  if (legacy || missing || version.user_version < 1)
    yield* sql.withTransaction(
      Effect.gen(function* () {
        if (legacy) yield* assignHomes(sql);
        else yield* assignWorks(sql);
        if (version.user_version < 1) yield* sql`PRAGMA user_version = 1`;
      }),
    );
});

// Append only. Positions are reservations, even when a drive is unplugged,
// an edition disappears or a book moves to another section and later returns.
export const assignHomes = Effect.fn("Stacks.assign")(function* (
  sql: SqlClient.SqlClient,
) {
  const sources = yield* sql<{
    id: string;
    subject: string;
    path: string;
    title: string;
    author: string;
  }>`SELECT id,subject,path,title,author FROM sources JOIN books USING(id) WHERE active ORDER BY CAST(subject AS INTEGER),subject COLLATE NOCASE,path COLLATE NOCASE,id`;
  const old = yield* sql<{
    id: string;
    section: string;
    bay: number;
  }>`SELECT p.id,p.bay,b.section FROM positions p JOIN bays b USING(bay)`;
  const last = yield* sql<{
    section: string;
    bay: number;
    volume: number;
    used: number;
  }>`SELECT section,bay,volume,1+max(slot) used FROM bays JOIN positions USING(bay) GROUP BY bay ORDER BY bay`;
  const tails = new Map(last.map((b) => [b.section, b]));
  const reserved = new Map(old.map((p) => [p.id + "/" + p.section, p.bay]));
  const existing = new Map(
    (yield* sql<{
      id: string;
      section: string;
    }>`SELECT id,section FROM homes JOIN bays USING(bay)`).map((h) => [
      h.id,
      h.section,
    ]),
  );
  const chosen = new Map<string, string>();
  for (const { id, subject } of sources) {
    const section = sectionFor(subject);
    if (!chosen.has(id) || existing.get(id) === section)
      chosen.set(id, section);
  }
  const named = new Set<string>();
  for (const source of sources) {
    if (
      named.has(source.id) ||
      chosen.get(source.id) !== sectionFor(source.subject)
    )
      continue;
    named.add(source.id);
    const label = filingLabel(source.path, source.title, source.author);
    yield* sql`INSERT OR REPLACE INTO labels VALUES(${source.id},${label.title},${label.author})`;
  }
  for (const [id, section] of chosen) {
    if (existing.get(id) === section) continue;
    let bay = reserved.get(id + "/" + section);
    if (!bay) {
      let tail = tails.get(section);
      if (!tail || tail.used >= slotsPerBay) {
        const volume = (tail?.volume ?? 0) + 1;
        const [row] = yield* sql<{
          bay: number;
        }>`INSERT INTO bays(section,volume) VALUES(${section},${volume}) RETURNING bay`;
        tail = { section, bay: row.bay, volume, used: 0 };
        tails.set(section, tail);
      }
      bay = tail.bay;
      yield* sql`INSERT INTO positions VALUES(${id},${bay},${tail.used++})`;
    }
    yield* sql`INSERT OR REPLACE INTO homes VALUES(${id},${bay})`;
  }
  yield* assignWorks(sql);
});
