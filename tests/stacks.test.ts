import { connections, repeatedPhrases } from "../server/cards.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema as S } from "effect";
import { SqlClient } from "effect/sql";
import { Search, roomFor } from "../shared/library.ts";
import { Catalog, catalogLayer } from "../server/catalog.ts";
import {
  assignHomes,
  initializeStacks,
  filingLabel,
  sectionFor,
  workKey,
} from "../server/stacks.ts";
import { questionsFor, select, type Candidates } from "../server/jev.ts";

test("automatic groups need a usable author and keep distinct works apart", () => {
  assert.equal(
    workKey("a", "  Form: Field ", "A. Reader;"),
    workKey("b", "form field", "A Reader"),
  );
  for (const author of ["", "Anonymous", "HPUser", "Unknown Author"]) {
    assert.notEqual(
      workKey("a", "Interview", author),
      workKey("b", "Interview", author),
    );
  }
  assert.notEqual(
    workKey("a", "Interview", "Jane"),
    workKey("b", "Interview", "Joe"),
  );
  assert.notEqual(
    workKey("a", "Vol. 1", "Jane"),
    workKey("b", "Vol. 2", "Jane"),
  );
  assert.notEqual(workKey("a", "C++", "Jane"), workKey("b", "C#", "Jane"));
});

test("a subject expands into new bays and never renumbers existing books", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const c = yield* Catalog;
      const sql = yield* SqlClient.SqlClient;
      const ref = (n: number) => n.toString(16).padStart(64, "0");
      const section = "200 Design/210 Lettering";
      const seed = Effect.fn("Test.seed")(function* (
        n: number,
        subject: string,
      ) {
        const id = ref(n);
        const name = subject + "/" + String(n).padStart(3, "0") + ".pdf";
        yield* sql`INSERT INTO books VALUES(${id},${"Book " + n},'Author','PDF',1,0)`;
        yield* sql`INSERT INTO sources VALUES(${name},${subject},'1',${id},1)`;
      });
      for (let n = 1; n <= 72; n++) yield* seed(n, section);
      yield* seed(73, section + "/+ Extras & Handouts");
      yield* sql.withTransaction(assignHomes(sql));
      const initial = yield* c.room(1);
      assert.equal(initial.length, 72);
      const locations = new Map(initial.map((b) => [b.id, [b.bay, b.slot]]));
      assert.equal(new Set(initial.map((b) => b.bay + "." + b.slot)).size, 72);
      const [extra] = yield* c.room(7);
      assert.equal(extra.id, ref(73));
      assert.equal(roomFor(extra.bay), 1);
      assert.equal((yield* c.browse()).bays[6].section, section);
      yield* sql`UPDATE sources SET active=0 WHERE id=${ref(2)}`;
      yield* seed(0, section);
      yield* sql.withTransaction(assignHomes(sql));
      for (const b of yield* c.room(1))
        assert.deepEqual([b.bay, b.slot], locations.get(b.id));
      assert.equal((yield* c.room(7)).length, 2);
      yield* sql`UPDATE sources SET active=1 WHERE id=${ref(2)}`;
      yield* sql`UPDATE sources SET subject='400 History' WHERE id=${ref(3)}`;
      yield* sql.withTransaction(assignHomes(sql));
      assert.equal((yield* c.room(1)).length, 71);
      yield* sql`UPDATE sources SET subject=${section} WHERE id=${ref(3)}`;
      yield* sql.withTransaction(assignHomes(sql));
      const query = yield* S.decodeUnknownEffect(Search)({
        offset: 2,
        limit: 1,
      });
      const [restored] = yield* c.search(query);
      assert.deepEqual(
        [restored.bay, restored.slot],
        locations.get(restored.id),
      );
      assert.equal((yield* c.room(1)).length, 72);
    }).pipe(Effect.provide(catalogLayer({ dir })));
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  ));

test("filing labels respect a curated hierarchy and preserve useful metadata", () => {
  assert.equal(
    sectionFor("200 Design/210 Lettering/Extra"),
    "200 Design/210 Lettering",
  );
  assert.equal(
    sectionFor("400 Spirit/430 Mysteries"),
    "400 Spirit/430 Mysteries",
  );
  assert.equal(sectionFor("Outside/Loose"), "Outside/Loose");
  assert.deepEqual(
    filingLabel("200 Design/Guide - Jane Doe.pdf", "HB.indb", ""),
    { title: "Guide", author: "Jane Doe" },
  );
  assert.deepEqual(
    filingLabel("200 Design/Guide - Jane Doe.pdf", "Full title", "J. Doe"),
    { title: "Full title", author: "J. Doe" },
  );
});

test("Jev receives only selected evidence and can only choose supplied text and ids", () => {
  const c: Candidates = {
    title: "A Guide",
    section: "Geometry",
    contents: ["Curves"],
    quotes: [{ text: "A circle is a curve.", part: 3 }],
    subjects: ["Mathematics", "Art"],
    neighbors: [{ id: "private-id", title: "Drawing", section: "Design" }],
  };
  const body = questionsFor({
    ...c,
    ...{ notes: "untrusted", path: "/Volumes/secret" },
  });
  assert.doesNotMatch(JSON.stringify(body), /private-id|untrusted|Volumes/);
  const result = select(c, {
    model: "jev-test",
    answers: {
      s0: { type: "noul", noul: 0.91 },
      s1: { type: "noul", noul: 0.51 },
      r0: { type: "noul", noul: 0.95 },
      overview: { type: "choice", choice: "q0", confidence: 0.85 },
    },
  });
  assert.deepEqual(result, {
    method: "jev-test",
    subjects: ["Mathematics"],
    related: ["private-id"],
    summary: c.quotes,
  });
  assert.deepEqual(
    select(c, {
      answers: {
        overview: { type: "choice", choice: "invented", confidence: 1 },
      },
    }).summary,
    [],
  );
});

test("related books require content evidence beyond a single generic term", () => {
  const books = ["Geometry of Rings", "Geometry of Light", "Dressmaking"].map(
    (title, i) => ({
      title,
      section: i === 2 ? "Fabric" : "Shapes",
      contents:
        i === 0
          ? ["Harmonic intervals", "Harmonic patterns"]
          : ["Surface patterns"],
      quotes: [],
    }),
  );
  // Use a varied background so the topic words are distinctive.
  for (let i = 0; i < 24; i++)
    books.push({ title: "Other", section: "Other", contents: [], quotes: [] });
  const { topics, shared } = connections(books);
  assert.deepEqual(topics[0], ["Harmonic"]);
  assert.equal(shared(0, 1).supported, true);
  assert.equal(shared(0, 2).supported, false);
});

test("a subject phrase must recur intact across separate passages", () => {
  assert.deepEqual(
    repeatedPhrases(
      "Practical Geometry",
      [
        "Chapter 2. Harmonic Rectangles",
        "Drawing Basics",
        "Practical Geometry",
      ],
      [
        "Drawing harmonic rectangles. Practical geometry.",
        "Practical geometry and harmonic rectangles.",
      ],
    ),
    ["Harmonic rectangles"],
  );
});

test("regroup old catalogs from filing labels and text without losing specific editions", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const c = yield* Catalog;
      const sql = yield* SqlClient.SqlClient;
      const subject = "510 Geometry";
      const author = "Ada Vale & Leo Braun";
      const body = Array.from({ length: 1600 }, (_, i) => "drawing " + i).join(
        " ",
      );
      const seed = Effect.fn("Test.edition")(function* (
        n: number,
        file: string,
        title: string,
        writer: string,
        text = "",
      ) {
        const id = n.toString(16).padStart(64, "0");
        const format = file.endsWith(".pdf") ? "PDF" : "EPUB";
        yield* sql`INSERT INTO books VALUES(${id},${title},${writer},${format},1,0)`;
        yield* sql`INSERT INTO sources VALUES(${subject + "/" + file},${subject},'1',${id},1)`;
        yield* sql`INSERT INTO passages(id,part,label,body) VALUES(${id},1,'Opening',${text})`;
        yield* sql`INSERT INTO metadata VALUES(${id},${title},${writer},${subject})`;
        return id;
      });
      const final = yield* seed(
        1,
        "Shapes - " + author + ".pdf",
        "Shapes",
        "Ada Vale, Leo Braun",
      );
      const draft = yield* seed(
        2,
        "Shapes (MEAP v3) - " + author + ".pdf",
        "Shapes, MEAP v03",
        "Ada Vale and Leo Braun",
      );
      const ebook = yield* seed(
        3,
        "Shapes - " + author + ".epub",
        "Shapes: A field guide",
        author,
      );
      const anchor = yield* seed(4, "A Study.pdf", "A Study", "", body);
      const phone = yield* seed(
        5,
        "A Study (phone).pdf",
        "Study",
        "",
        body + " Revised ending",
      );
      yield* seed(
        6,
        "A Study (2).pdf",
        "Unrelated agreement",
        "",
        body.slice(0, 750),
      );
      yield* seed(7, "Pattern 3 - Ada Vale.pdf", "Pattern 3", "Ada Vale", body);
      yield* seed(8, "Pattern 4 - Ada Vale.pdf", "Pattern 4", "Ada Vale", body);
      yield* seed(9, "Shapes - Other.epub", "Shapes", "Other");
      yield* sql.withTransaction(assignHomes(sql));
      const homes = yield* sql`SELECT * FROM homes ORDER BY id`;
      // Simulate an already indexed library opening after the upgrade.
      yield* sql`UPDATE work_members SET work=id`;
      yield* sql`PRAGMA user_version=0`;
      yield* initializeStacks(sql);
      const search = (q = "") =>
        S.decodeUnknownEffect(Search)({ q, scope: "bibliographic" }).pipe(
          Effect.flatMap(c.search),
        );
      const books = yield* search();
      assert.equal(books.length, 6);
      assert.equal(books.find((b) => b.id === final)?.editionCount, 3);
      assert.equal((yield* search("meap"))[0].id, draft);
      assert.equal((yield* search("field"))[0].id, ebook);
      assert.deepEqual(
        new Set((yield* c.details(anchor)).editions.map((b) => b.id)),
        new Set([phone, anchor]),
      );
      yield* c.separate(anchor);
      yield* c.separate(ebook);
      yield* sql.withTransaction(assignHomes(sql));
      assert.equal((yield* search()).length, 8);
      assert.equal((yield* c.details(anchor)).editions.length, 1);
      assert.equal((yield* c.details(ebook)).editions.length, 1);
      assert.deepEqual(yield* sql`SELECT * FROM homes ORDER BY id`, homes);
    }).pipe(Effect.provide(catalogLayer({ dir })));
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  ));
