import { initializeCovers } from "./covers.ts";
import { hash } from "./files.ts";
import { initializeStacks } from "./stacks.ts";
import { SqliteClient } from "@effect/sql-sqlite-node";
import {
  Cache,
  Clock,
  Duration,
  Exit,
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema as S,
  Stdio,
  Struct,
} from "effect";
import { SqlClient } from "effect/sql";
import {
  Activity,
  Health,
  slotsPerBay,
  Details,
  baysPerRoom,
  roomFor,
  Heading,
  Book,
  Overview,
  Passage,
  type Placement,
  type Search,
} from "../shared/library.ts";
import { RoomWork } from "../shared/room-catalog.ts";

export class LibraryError extends S.TaggedError<LibraryError>()(
  "LibraryError",
  {
    message: S.String,
  },
) {}

const initialize = Effect.fn("Catalog.initialize")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`PRAGMA foreign_keys=ON`;
  yield* sql`CREATE TABLE IF NOT EXISTS library(root TEXT UNIQUE)`;
  yield* sql`CREATE TABLE IF NOT EXISTS books(
      id TEXT PRIMARY KEY, title TEXT, author TEXT, format TEXT, parts INTEGER, cover INTEGER)`;
  yield* sql`CREATE TABLE IF NOT EXISTS sources(
      path TEXT PRIMARY KEY, subject TEXT, stamp TEXT, id TEXT REFERENCES books, active INTEGER)`;
  yield* sql`CREATE INDEX IF NOT EXISTS copies ON sources(id,active)`;
  yield* sql`CREATE VIRTUAL TABLE IF NOT EXISTS metadata USING fts5(id UNINDEXED,title,author,subject,tokenize='unicode61 remove_diacritics 2')`;
  yield* sql`CREATE TABLE IF NOT EXISTS passages(
      rowid INTEGER PRIMARY KEY, id TEXT REFERENCES books, part INTEGER, label TEXT, body TEXT, UNIQUE(id,part))`;
  yield* sql`CREATE VIRTUAL TABLE IF NOT EXISTS fulltext USING fts5(body,content=passages,content_rowid=rowid,tokenize='unicode61 remove_diacritics 2')`;
  yield* sql`CREATE TABLE IF NOT EXISTS recognitions(
   id TEXT,part INTEGER, engine TEXT NOT NULL,confidence REAL,characters INTEGER NOT NULL,at INTEGER NOT NULL,
   PRIMARY KEY(id,part),FOREIGN KEY(id,part) REFERENCES passages(id,part))`;
  yield* sql`CREATE TABLE IF NOT EXISTS recoveries(
    id TEXT PRIMARY KEY REFERENCES books,digest TEXT NOT NULL,expected INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS headings(id TEXT REFERENCES books,part INTEGER,title TEXT,PRIMARY KEY(id,part,title))`;
  yield* sql`CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY REFERENCES books, method TEXT NOT NULL, summary TEXT NOT NULL, subjects TEXT NOT NULL, related TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS scan_errors(path TEXT PRIMARY KEY,reason TEXT NOT NULL)`;
  yield* sql`CREATE VIRTUAL TABLE IF NOT EXISTS suggested USING fts5(id UNINDEXED,subjects,tokenize='unicode61 remove_diacritics 2')`;
  yield* sql`CREATE TABLE IF NOT EXISTS scan_status(singleton INTEGER PRIMARY KEY CHECK(singleton=1),processed INTEGER,issues INTEGER,scanning INTEGER,at INTEGER)`;
  yield* sql`CREATE TABLE IF NOT EXISTS text_coverage(id TEXT PRIMARY KEY REFERENCES books,hasText INTEGER NOT NULL)`;
  yield* sql`INSERT OR IGNORE INTO text_coverage
    SELECT b.id,EXISTS(SELECT 1 FROM passages p WHERE p.id=b.id AND body<>'')
    FROM books b WHERE NOT EXISTS (SELECT 1 FROM text_coverage WHERE id=b.id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS desks(name TEXT PRIMARY KEY)`;
  yield* sql`INSERT OR IGNORE INTO desks VALUES ('Reading table'),('For you'),('For agents')`;
  yield* sql`CREATE TABLE IF NOT EXISTS pulls(
      name TEXT REFERENCES desks, id TEXT REFERENCES books, part INTEGER, note TEXT, sender TEXT, updated INTEGER,
      PRIMARY KEY(name,id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS activity(slot INTEGER PRIMARY KEY CHECK(slot=1),
      id TEXT REFERENCES books, part INTEGER, verb TEXT, at INTEGER)`;
});

const BookRows = S.Array(
  S.Struct({
    ...Book.fields,
    onTables: S.fromJsonString(Book.fields.onTables),
  }),
);
const RoomRows = S.Array(
  S.Struct({
    ...BookRows.value.fields,
    editionIds: S.fromJsonString(RoomWork.fields.editionIds),
  }),
);
const OverviewRows = S.Struct(Struct.omit(Overview.fields, ["online"]));
const PassageRow = S.Struct(Struct.omit(Passage.fields, ["offset", "next"]));

// Consecutive headings may share a page. Give them the same inclusive range.
export function ranges(headings: readonly Heading[], parts: number) {
  let endPart = parts;
  return headings
    .toReversed()
    .map((h, i, descending) => {
      if (i > 0 && descending[i - 1].part !== h.part)
        endPart = descending[i - 1].part - 1;
      return { ...h, endPart };
    })
    .reverse();
}

const makeCatalog = (dir: string, project: string, demo: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* initialize(sql);
    yield* initializeStacks(sql);
    yield* initializeCovers(sql, dir);

    const root = Effect.fn("Catalog.root")(function* () {
      const [row] = yield* sql<{
        root: string;
      }>`SELECT root FROM library LIMIT 1`;
      return row?.root ?? "";
    });
    const table = Effect.fn("Catalog.table")(function* (name: string) {
      yield* sql`INSERT OR IGNORE INTO desks VALUES(${name})`;
    });
    const pull = Effect.fn("Catalog.pull")(function* (
      p: Placement,
      sender: "Reader" | "Agent",
    ) {
      const [book] =
        yield* sql`SELECT id FROM books WHERE id=${p.id} AND parts>=${p.part}`;
      if (!book)
        return yield* new LibraryError({
          message: "Book or location not found",
        });
      yield* table(p.table);
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT OR REPLACE INTO pulls VALUES (${p.table},${p.id},${p.part},${p.note},${sender},${now})`;
      return p;
    }, sql.withTransaction);
    const remove = Effect.fn("Catalog.remove")(function* (
      name: string,
      id: string,
    ) {
      yield* sql`DELETE FROM pulls WHERE name=${name} AND id=${id}`;
    });

    const health = Effect.fn("Catalog.health")(function* () {
      const [counts] =
        yield* sql`SELECT count(*) books,(SELECT count(*) FROM sources WHERE active) files,
        coalesce(sum(parts),0) pages, count(*) FILTER(WHERE NOT hasText) empty,
        count(*) FILTER(WHERE NOT cover) uncovered, count(*) FILTER(WHERE author='') anonymous,
        count(*) FILTER(WHERE format='EPUB' OR EXISTS(SELECT 1 FROM headings WHERE id=b.id)) contents
        FROM jacketed b JOIN text_coverage USING(id) WHERE EXISTS (SELECT 1 FROM sources WHERE id=b.id AND active)`;
      const [ocr] =
        yield* sql`SELECT count(*) reviewed,count(*) FILTER(WHERE characters>0) recognized,
         count(DISTINCT id) FILTER(WHERE characters>0) recognizedBooks FROM recognitions r
         WHERE EXISTS(SELECT 1 FROM sources WHERE active AND id=r.id)`;
      const partial =
        yield* sql`SELECT title,parts,expected FROM recoveries r JOIN editions USING(id)
        WHERE EXISTS(SELECT 1 FROM sources WHERE active AND id=r.id)`;
      const [status] = yield* sql<{
        processed: number;
        issues: number;
        scanning: number;
        at: number;
      }>`SELECT * FROM scan_status WHERE singleton=1`;
      const failures =
        yield* sql`SELECT path,reason FROM scan_errors ORDER BY path LIMIT 50`;
      return yield* S.decodeUnknownEffect(Health)({
        ...counts,
        ...ocr,
        partial,
        failures,
        issues: status?.issues ?? 0,
        processed: status?.processed ?? 0,
        scanning:
          !!status?.scanning &&
          (yield* Clock.currentTimeMillis) - status.at < 480000,
      });
    });
    const overview = Effect.fn("Catalog.overview")(function* () {
      const base = yield* root();
      const [count] =
        yield* sql`SELECT count(DISTINCT work) AS n FROM live_members`;
      const subjects =
        yield* sql`SELECT subject AS name,count(DISTINCT work) AS n FROM sources JOIN work_members USING(id) WHERE active GROUP BY subject ORDER BY cast(subject AS INTEGER),subject`;
      // Keep exact filing paths for agents. Count a work once per ancestor,
      // including intermediate folders that have no books of their own.
      const folders = yield* sql`WITH RECURSIVE tree(work,name,tail) AS (
        SELECT work,'',subject || '/' FROM sources JOIN work_members USING(id) WHERE active
        UNION
        SELECT work,name || substr(tail,1,instr(tail,'/')),substr(tail,instr(tail,'/')+1) FROM tree WHERE tail<>''
      ) SELECT rtrim(name,'/') name,count(DISTINCT work) n FROM tree WHERE name<>''
        GROUP BY name ORDER BY cast(name AS INTEGER),name COLLATE NOCASE`;
      const tables =
        yield* sql`SELECT d.name,count(p.id) AS n FROM desks d LEFT JOIN pulls p ON d.name=p.name GROUP BY d.name ORDER BY d.rowid`;
      const bays =
        yield* sql`SELECT bay,section,volume,count(*) n FROM homes JOIN bays USING(bay)
        WHERE EXISTS(SELECT 1 FROM sources WHERE sources.id=homes.id AND active)
        GROUP BY bay ORDER BY cast(section as integer),section COLLATE NOCASE,volume`;
      return {
        base,
        data: yield* S.decodeUnknownEffect(OverviewRows)({
          bays,
          count: count?.n,
          subjects,
          folders,
          tables,
        }),
      };
    });
    // data_version tracks commits from other connections (scanner, MCP).
    // total_changes covers writes on this connection. Drive availability
    // can change independently, so check it even on a cache hit.
    const overviews = yield* Cache.makeWith((_revision: string) => overview(), {
      capacity: 1,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? Duration.infinity : Duration.zero,
    });
    const browse = Effect.fn("Catalog.browse")(function* () {
      const [row] = yield* sql<{
        revision: string;
      }>`SELECT data_version || ':' || total_changes() revision FROM pragma_data_version`;
      const { base, data } = yield* Cache.get(overviews, row.revision);
      return { ...data, online: !!base && (yield* fs.exists(base)) };
    });

    const coverOrder = sql`b.cover DESC,
      (s.path LIKE '%(MEAP v%' OR b.title LIKE '% MEAP v%'),
      cast(s.subject AS INTEGER),b.format DESC,s.path COLLATE NOCASE,b.id`;

    const roomCatalog = Effect.fn("Catalog.roomCatalog")(function* () {
      // Match the unfiltered shelf's first active source per edition. Rank
      // across the entire catalog before looking up the winner's reservation.
      const rows = yield* sql`WITH active AS (
        SELECT id,min(path) path FROM sources WHERE active GROUP BY id
      ), ranked AS (
        SELECT b.id,m.work,s.subject,s.path,
          row_number() OVER(PARTITION BY m.work ORDER BY ${coverOrder}) choice
        FROM active a JOIN sources s ON s.path=a.path
        JOIN jacketed b ON b.id=a.id JOIN work_members m ON m.id=a.id
      ), members AS (
        SELECT work,count(*) editionCount,json_group_array(id ORDER BY choice) editionIds
        FROM ranked GROUP BY work
      ), tables AS (
        SELECT id,json_group_array(name ORDER BY name) onTables,
          max(note) FILTER(WHERE name='Reading table') readingNote
        FROM pulls GROUP BY id
      )
      SELECT b.*,r.subject,h.bay,pos.slot+1 slot,m.editionCount,m.editionIds,
        rec.expected,'' note,'' sender,'' excerpt,
        coalesce((SELECT min(part) FROM passages WHERE id=b.id AND body<>''),1) part,
        coalesce(t.onTables,'[]') onTables,coalesce(t.readingNote,'') readingNote
      FROM ranked r JOIN members m ON m.work=r.work
      JOIN jacketed b ON b.id=r.id JOIN homes h ON h.id=r.id
      JOIN positions pos ON pos.id=h.id AND pos.bay=h.bay
      LEFT JOIN recoveries rec ON rec.id=r.id LEFT JOIN tables t ON t.id=r.id
      WHERE r.choice=1 ORDER BY cast(r.subject AS INTEGER),r.path COLLATE NOCASE,r.id`;
      const works = yield* S.decodeUnknownEffect(RoomRows)(rows);
      return {
        works: works.map(({ editionIds, ...book }) => ({ book, editionIds })),
      };
    });

    const search = Effect.fn("Catalog.search")(function* (
      {
        q,
        subject,
        folder = "",
        table,
        limit,
        offset,
        editions,
        scope,
      }: Search,
      {
        room,
        editionOf,
        includeSuggestions = true,
      }: {
        room?: number;
        editionOf?: string;
        includeSuggestions?: boolean;
      } = {},
    ) {
      const words = q.match(/[\p{L}\p{N}]+/gu)?.slice(0, 16);
      const expr = words?.map((w) => '"' + w + '"*').join(" AND ") ?? "";
      if (q.trim() && !expr) return [];
      const metadata = sql`SELECT id,0 tier,rank score,NULL part,'' excerpt,NULL passage
        FROM metadata WHERE metadata MATCH ${scope === "bibliographic" ? "{title author} : (" + expr + ")" : expr}`;
      // Filter and rank all editions first. A passage unique to a sibling
      // must open that exact file, even when another cover usually wins.
      const grouped = !editions && !table && room === undefined && !editionOf;
      const order = sql`c.tier,c.score,c.updated DESC,cast(c.subject AS INTEGER),c.path COLLATE NOCASE,c.id`;
      const page = (includeBody: boolean) => {
        const hits = includeBody
          ? sql`hits AS (
        ${metadata}
        UNION ALL
        SELECT p.id,1,f.rank,p.part,'',f.rowid
        FROM fulltext f JOIN passages p ON p.rowid=f.rowid WHERE fulltext MATCH ${expr}
        ${
          includeSuggestions
            ? sql`UNION ALL
        SELECT id,2,rank,NULL,'Suggested subject · '||subjects,NULL FROM suggested WHERE suggested MATCH ${expr}`
            : sql``
        }
      ), ranked AS (SELECT *,row_number() OVER(PARTITION BY id ORDER BY tier,score,part) AS n FROM hits),`
          : expr
            ? sql`ranked AS (SELECT *,1 n FROM (${metadata})),`
            : sql``;
        // Scan the prefix index once for the selected snippets. Unary + keeps
        // SQLite from expanding the prefix separately for every rowid.
        const snippets = includeBody
          ? sql`, snippets AS MATERIALIZED (
          SELECT rowid,snippet(fulltext,0,'','',' … ',28) excerpt FROM fulltext
          WHERE fulltext MATCH ${expr} AND +rowid IN (SELECT passage FROM page WHERE tier=1)
        )`
          : sql``;
        return sql`WITH ${hits} candidates AS (
      SELECT b.id,m.work,h.bay,pos.slot+1 slot,s.subject,s.path,p.updated,
        coalesce(p.note,'') note,coalesce(p.sender,'') sender,
        ${expr ? sql`coalesce(r.part,p.part)` : sql`p.part`} hitPart,
        ${expr ? sql`r.tier,r.score,r.excerpt,r.passage` : sql`0 tier,0 score,'' excerpt`},
        ${
          grouped
            ? sql`row_number() OVER(PARTITION BY m.work ORDER BY
          ${expr ? sql`r.tier,r.score,` : sql``} ${coverOrder})`
            : sql`1`
        } choice
      FROM jacketed b
      JOIN work_members m ON m.id=b.id
      JOIN homes h ON h.id=b.id
      JOIN positions pos ON pos.id=h.id AND pos.bay=h.bay
      JOIN sources s ON s.rowid=(SELECT rowid FROM sources WHERE id=b.id AND (${subject}='' OR subject=${subject}) AND (${folder}='' OR instr(subject||'/',${folder}||'/')=1) ORDER BY active DESC,path LIMIT 1)
      LEFT JOIN pulls p ON p.id=b.id AND p.name=${table}
      ${expr ? sql`JOIN ranked r ON r.id=b.id AND r.n=1` : sql``}
      WHERE CASE WHEN ${table}<>'' THEN p.id IS NOT NULL ELSE s.active=1 END
      ${editionOf ? sql`AND m.work=(SELECT work FROM work_members WHERE id=${editionOf})` : sql``}
      ${room === undefined ? sql`` : sql`AND h.bay BETWEEN ${room * baysPerRoom + 1} AND ${(room + 1) * baysPerRoom}`}
      ), page AS MATERIALIZED (
        SELECT * FROM candidates c WHERE choice=1 ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}
      ) ${snippets}
      SELECT b.*,c.bay,c.slot,c.subject,c.note,c.sender,
        ${includeBody ? sql`coalesce(t.excerpt,c.excerpt)` : sql`c.excerpt`} excerpt,
        max(1,(SELECT count(*) FROM live_members WHERE work=c.work)) editionCount,
        (SELECT expected FROM recoveries WHERE id=b.id) expected,
        coalesce(c.hitPart,(SELECT min(part) FROM passages WHERE id=b.id AND body<>''),1) part,
        (SELECT json_group_array(name) FROM pulls WHERE id=b.id) AS onTables,
        coalesce((SELECT note FROM pulls WHERE id=b.id AND name='Reading table'),'') AS readingNote
      FROM page c JOIN jacketed b ON b.id=c.id
      ${includeBody ? sql`LEFT JOIN snippets t ON t.rowid=c.passage` : sql``}
      ORDER BY ${order}`;
      };
      // Lower tiers cannot displace a full page of filtered, grouped metadata.
      // If it falls short, rank all tiers together to include sibling editions.
      let rows = yield* page(false);
      if (
        expr &&
        scope !== "bibliographic" &&
        (limit < 0 || rows.length < limit)
      )
        rows = yield* page(true);
      return yield* S.decodeUnknownEffect(BookRows)(rows);
    });

    const group = Effect.fn("Catalog.group")(function* (
      id: string,
      other: string,
    ) {
      const works = yield* sql<{
        work: string;
      }>`SELECT DISTINCT work FROM live_members WHERE id IN (${id},${other})`;
      if (works.length !== 2)
        return yield* new LibraryError({
          message: "Choose two different books in the library.",
        });
      const [key] = yield* sql<{
        value: string;
      }>`SELECT 'manual:' || hex(randomblob(16)) AS value`;
      yield* sql`UPDATE work_members SET manual=1,work=${key.value} WHERE work IN (${works[0].work},${works[1].work})`;
    }, sql.withTransaction);

    const separate = Effect.fn("Catalog.separate")(function* (id: string) {
      // An authorless group can already use this edition's ID as its key.
      const [row] =
        yield* sql`UPDATE work_members SET manual=1,work='separate:' || id
        WHERE id=${id} AND id IN (SELECT id FROM live_members)
        AND (SELECT count(*) FROM live_members WHERE work=work_members.work)>1 RETURNING id`;
      if (!row)
        return yield* new LibraryError({
          message: "Choose an edition of a grouped book.",
        });
    }, sql.withTransaction);

    const read = Effect.fn("Catalog.read")(function* (
      id: string,
      part: number,
      offset = 0,
    ) {
      const [row] =
        yield* sql`SELECT p.id,b.title,b.author,b.format,p.part,b.parts,p.label,
       (SELECT expected FROM recoveries WHERE id=b.id) expected,
       (SELECT engine FROM recognitions WHERE id=p.id AND part=p.part) engine,
       (SELECT confidence FROM recognitions WHERE id=p.id AND part=p.part) confidence,
      substr(p.body,${offset + 1},6000) AS text,length(p.body) AS length
      FROM passages p JOIN editions b ON b.id=p.id WHERE p.id=${id} AND p.part=${part}`;
      if (!row)
        return yield* new LibraryError({ message: "Unknown book or location" });
      const passage = yield* S.decodeUnknownEffect(PassageRow)(row);
      return {
        ...passage,
        offset,
        next: passage.length > offset + 6000 ? offset + 6000 : null,
      };
    });

    const details = Effect.fn("Catalog.details")(function* (id: string) {
      const [book] = yield* sql<{
        parts: number;
      }>`SELECT parts FROM books WHERE id=${id}`;
      if (!book) return yield* new LibraryError({ message: "Unknown book" });
      let chapters =
        yield* sql`SELECT part,title FROM headings WHERE id=${id} ORDER BY part,rowid`;
      if (!chapters.length) {
        chapters =
          yield* sql`SELECT part, label AS title FROM passages WHERE id=${id} AND label LIKE 'Section %' ORDER BY part`;
      }
      const [card] = yield* sql<{
        method: string;
        summary: string;
        subjects: string;
      }>`SELECT method,summary,subjects FROM cards WHERE id=${id}`;
      const related =
        yield* sql`SELECT b.id,b.title,h.bay FROM cards c,json_each(c.related) r
        JOIN editions b ON b.id=r.value JOIN homes h ON h.id=b.id
        WHERE c.id=${id} AND EXISTS (SELECT 1 FROM sources WHERE active AND id=b.id)
        AND b.id NOT IN (SELECT id FROM work_members WHERE work=(SELECT work FROM work_members WHERE id=${id})) ORDER BY r.key`;
      const { subjects, summary } = Details.fields;
      return yield* S.decodeUnknownEffect(Details)({
        id,
        editions: yield* search(
          { q: "", subject: "", table: "", offset: 0, limit: -1 },
          { editionOf: id },
        ),
        chapters: ranges(
          yield* S.decodeUnknownEffect(S.Array(Heading))(chapters),
          book.parts,
        ),
        related,
        method: card?.method ?? "",
        subjects: yield* S.decodeUnknownEffect(S.fromJsonString(subjects))(
          card?.subjects ?? "[]",
        ),
        summary: yield* S.decodeUnknownEffect(S.fromJsonString(summary))(
          card?.summary ?? "[]",
        ),
      });
    });

    const recovered = Effect.fn("Catalog.recovered")(function* (id: string) {
      const [recovery] = yield* sql<{
        digest: string;
      }>`SELECT digest FROM recoveries WHERE id=${id}`;
      if (!recovery) return;
      const file = path.join(dir, "recovered", recovery.digest + ".pdf");
      if (
        (yield* fs.realPath(file)) !== file ||
        (yield* hash(file)) !== recovery.digest
      )
        return yield* new LibraryError({
          message: "Recovered copy unavailable or changed.",
        });
      return file;
    });
    const source = Effect.fn("Catalog.source")(function* (id: string) {
      const base = yield* root();
      if (!base || (yield* fs.realPath(base)) !== base)
        return yield* new LibraryError({ message: "Library offline" });
      const copies = yield* sql<{
        path: string;
      }>`SELECT path FROM sources WHERE id=${id} AND active`;
      for (const copy of copies) {
        const file = path.resolveWithin(base, copy.path);
        if (
          Option.isSome(file) &&
          (yield* fs.exists(file.value)) &&
          (yield* fs.realPath(file.value)) === file.value
        )
          return file.value;
      }
      return yield* new LibraryError({ message: "Original unavailable" });
    });

    // Only the last agent location is retained. Never log search terms or book text.
    const visit = Effect.fn("Catalog.visit")(function* (
      id: string,
      part: number,
      verb: "read" | "left",
    ) {
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT OR REPLACE INTO activity VALUES (1,${id},${part},${verb},${now})`;
    });
    const activity = Effect.fn("Catalog.activity")(function* () {
      const since = (yield* Clock.currentTimeMillis) - 15000;
      const [row] =
        yield* sql`SELECT a.id,a.part,a.verb,a.at,b.title,b.format,h.bay FROM activity a
      JOIN editions b USING(id) JOIN homes h USING(id) WHERE a.at>${since}`;
      return yield* S.decodeUnknownEffect(Activity)(row ?? null);
    });

    return {
      dir,
      project,
      demo,
      root,
      browse,
      search,
      details,
      group,
      separate,
      health,
      roomCatalog,
      room: (bay: number) =>
        search(
          {
            q: "",
            subject: "",
            table: "",
            offset: 0,
            limit: slotsPerBay * baysPerRoom,
          },
          { room: roomFor(bay) },
        ),
      read,
      pull,
      table,
      remove,
      source,
      recovered,
      visit,
      activity,
    };
  });

export class Catalog extends Context.Service<
  Catalog,
  Effect.Success<ReturnType<typeof makeCatalog>>
>()("shelves/Catalog") {}

// Each process owns one scoped connection. The indexer shares it with the catalog
// so that its temporary seen table and per-book transactions stay on that connection.
export const catalogLayer = (options: { demo?: boolean; dir?: string } = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const project = yield* path.fromFileUrl(new URL("../", import.meta.url));
      const demo =
        options.demo ?? (yield* (yield* Stdio.Stdio).args).includes("--demo");
      const dir =
        options.dir ??
        (demo
          ? path.join(project, ".shelves", "demo")
          : yield* Config.String("SHELVES_DATA").pipe(
              Config.withDefault(path.join(project, ".shelves", "library")),
            ));
      yield* fs.makeDirectory(path.join(dir, "covers"), {
        recursive: true,
        mode: 0o700,
      });
      const database = SqliteClient.layer({
        filename: path.join(dir, "books.sqlite"),
      });
      return Layer.effect(
        Catalog,
        makeCatalog(yield* fs.realPath(dir), project, demo),
      ).pipe(Layer.provideMerge(database));
    }),
  );
