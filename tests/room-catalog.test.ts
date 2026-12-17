import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema as S } from "effect";
import { SqlClient } from "effect/sql";
import { Catalog, catalogLayer } from "../server/catalog.ts";
import { assignHomes } from "../server/stacks.ts";
import { roomFor } from "../shared/library.ts";
import { RoomCatalog } from "../shared/room-catalog.ts";

test("the whole room partitions active editions across bays without moving reservations", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const c = yield* Catalog;
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* c.roomCatalog(), { works: [] });

      const early = "100 Nature/110 Tides";
      const late = "900 Maps/910 Islands/Field guides";
      const seed = Effect.fn("Test.edition")(function* (
        n: number,
        subject: string,
        title: string,
        file: string,
      ) {
        const id = n.toString(16).padStart(64, "0");
        const format = file.endsWith(".pdf") ? "PDF" : "EPUB";
        yield* sql`INSERT INTO books VALUES(${id},${title},'Iris Reed',${format},2,1)`;
        yield* sql`INSERT INTO sources VALUES(${subject + "/" + file},${subject},'1',${id},1)`;
        yield* sql`INSERT INTO cover_art(id,originalRatio) VALUES(${id},0.7)`;
        return id;
      });
      const draft = yield* seed(1, early, "Islands", "A (MEAP v3).pdf");
      yield* sql`INSERT INTO passages(id,part,label,body) VALUES(${draft},2,'Two','Draft shoreline')`;
      for (let n = 2; n <= 102; n++)
        yield* seed(n, early, "Tide " + n, "Tide " + n + ".pdf");
      const published = yield* seed(103, late, "Islands", "Islands.pdf");
      const ebook = yield* seed(104, late, "Islands", "Islands.epub");
      const separate = yield* seed(105, late, "Islands", "Companion.pdf");
      const missing = yield* seed(106, early, "Islands", "Absent.pdf");
      yield* sql`INSERT INTO sources VALUES('990 Spare/copy.pdf','990 Spare','1',${published},1)`;
      yield* sql.withTransaction(assignHomes(sql));
      yield* c.separate(separate);
      yield* sql`UPDATE sources SET active=0 WHERE id=${missing}`;
      yield* sql.withTransaction(assignHomes(sql));
      yield* sql`PRAGMA query_only=ON`;
      const reservations = sql`SELECT * FROM positions ORDER BY id,bay`;
      const before = yield* reservations;
      const first = yield* c.room(1);
      const catalog = yield* c.roomCatalog();
      const { works } = yield* S.decodeUnknownEffect(RoomCatalog)(catalog);
      assert.equal(works.length, 103);
      const active = yield* sql<{
        id: string;
      }>`SELECT DISTINCT id FROM sources WHERE active ORDER BY id`;
      assert.deepEqual(
        works.flatMap((w) => w.editionIds).sort(),
        active.map((row) => row.id),
      );
      for (const { book, editionIds } of works) {
        assert.equal(book.id, editionIds[0]);
        assert.equal(book.editionCount, editionIds.length);
      }
      const group = works.find((w) => w.book.id === published);
      assert.ok(group);
      assert.deepEqual(group.editionIds, [published, ebook, draft]);
      assert.equal(group.book.subject, late);
      assert.deepEqual(works.find((w) => w.book.id === separate)?.editionIds, [
        separate,
      ]);
      assert.ok(first.some((b) => b.id === draft));
      assert.ok(roomFor(group.book.bay) > 0);
      assert.deepEqual(
        (yield* c.details(draft)).editions.map((b) => b.id).sort(),
        group.editionIds.toSorted(),
      );
      assert.equal((yield* c.read(draft, 2)).text, "Draft shoreline");
      assert.deepEqual(yield* c.room(1), first);
      assert.deepEqual(yield* reservations, before);
      assert.deepEqual(yield* c.roomCatalog(), catalog);
      assert.deepEqual(
        works.map((w) => w.book),
        yield* c.search({
          q: "",
          table: "",
          subject: "",
          offset: 0,
          limit: -1,
        }),
      );
    }).pipe(Effect.provide(catalogLayer({ dir })));
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  ));
