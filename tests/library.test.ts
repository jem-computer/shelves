import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeServices, NodeStream } from "@effect/platform-node";
import {
  Effect,
  FileSystem,
  Path,
  Schema as S,
  type Scope,
  Stream,
} from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { Zip } from "effect/encoding";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { ChildProcess } from "effect/process";
import { SqlClient } from "effect/sql";
import PDFDocument from "pdfkit";
import {
  Activity,
  Details,
  Book,
  Catalog as Listing,
  Overview,
  Passage,
  Placement,
  Search,
} from "../shared/library.ts";
import { RoomCatalog } from "../shared/room-catalog.ts";
import { Catalog, catalogLayer, ranges } from "../server/catalog.ts";
import sharp from "sharp";
import { saveRecognition, verifyEdition } from "../server/ocr.ts";
import { Report, repair, inspect } from "../server/repair.ts";
import { extract, spineImages } from "../server/extract.ts";
import { hash } from "../server/files.ts";
import { Section } from "../shared/reader.ts";
import { readWhole } from "../ui/passage.ts";
import { scan } from "../server/scan.ts";

test("outline ranges share start pages and include the final page", () => {
  assert.deepEqual(
    ranges(
      [
        { part: 2, title: "One" },
        { part: 2, title: "I" },
        { part: 8, title: "Two" },
      ],
      12,
    ).map((ch) => [ch.part, ch.endPart]),
    [
      [2, 7],
      [2, 7],
      [8, 12],
    ],
  );
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "shelves-" });
  const root = join(dir, "Resources");
  const folder = join(root, "510 Geometry");
  yield* fs.makeDirectory(folder, { recursive: true });
  const path = join(folder, "Test.pdf");
  const doc = new PDFDocument({
    info: { Title: "Sacred Geometry", Author: "A Test" },
  });
  doc.addPage().text("The vesica piscis. A quiet lens.");
  doc.end();
  yield* NodeStream.fromReadable({ evaluate: () => doc }).pipe(
    Stream.run(fs.sink(path)),
  );
  yield* Stream.make(
    Zip.file("mimetype", "application/epub+zip", { method: "Store" }),
    Zip.file(
      "META-INF/container.xml",
      '<container><rootfile full-path="OPS/book.opf"/></container>',
    ),
    Zip.file(
      "OPS/book.opf",
      '<package><metadata><dc:title>Études</dc:title></metadata><manifest><item id="toc" href="toc/map.ncx"/><item id="b" href="b.xhtml"/><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    ),
    Zip.file(
      "OPS/b.xhtml",
      "<h1>Second</h1><p>Vesica piscis</p><script>unwanted()</script>",
    ),
    Zip.file(
      "OPS/toc/map.ncx",
      '<ncx><navMap><navPoint><navLabel><text>Opening</text></navLabel><content src="../a.xhtml#start"/></navPoint><navPoint><navLabel><text>Last</text></navLabel><content src="../b.xhtml"/></navPoint></navMap></ncx>',
    ),
    Zip.file("OPS/a.xhtml", "<h1>First</h1><p>" + "📚".repeat(6022) + "</p>"),
  ).pipe(
    Stream.pipeThroughChannel(Zip.encode()),
    Stream.run(fs.sink(join(folder, "Guide.epub"))),
  );
  return { dir, root, folder, path, fs, join };
});

type Services =
  | Catalog
  | SqlClient.SqlClient
  | NodeServices.NodeServices
  | Scope.Scope
  | HttpClient.HttpClient;
function libraryTest(
  name: string,
  run: (
    f: Effect.Success<typeof fixture>,
  ) => Effect.Effect<void, unknown, Services>,
) {
  test(name, () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* run(f).pipe(
        Effect.provide(catalogLayer({ dir: f.join(f.dir, "index") })),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(FetchHttpClient.layer),
      Effect.provide(NodeServices.layer),
      Effect.timeout("20 seconds"),
      Effect.runPromise,
    ),
  );
}

libraryTest(
  "the index CLI requires a first folder and reuses only the saved root",
  ({ dir, join, root }) =>
    Effect.gen(function* () {
      const index = Effect.fnUntraced(function* (...args: string[]) {
        const child = yield* ChildProcess.make(
          process.execPath,
          ["server/index.ts", ...args],
          { env: { SHELVES_DATA: join(dir, "index"), PATH: process.env.PATH } },
        );
        return yield* child.exitCode;
      });
      const catalog = yield* Catalog;
      assert.notEqual(yield* index("--verify"), 0);
      assert.equal(yield* catalog.root(), "");
      assert.equal(yield* index(root), 0);
      const saved = yield* catalog.root();
      assert.equal(saved, yield* (yield* FileSystem.FileSystem).realPath(root));
      assert.equal(yield* index(), 0);
      assert.equal(yield* catalog.root(), saved);
    }),
);

libraryTest(
  "stable references, FTS, duplicate copies, table upserts, renames and a missing drive",
  (f) =>
    Effect.gen(function* () {
      const { fs, path, root, folder, join } = f;
      const c = yield* Catalog;
      const search = (filters: typeof Search.Encoded) =>
        S.decodeUnknownEffect(Search)(filters).pipe(Effect.flatMap(c.search));
      const original = yield* hash(path);
      yield* fs.copyFile(path, join(root, "copy.pdf"));
      assert.deepEqual(yield* scan(root), {
        added: 2,
        unchanged: 0,
        copies: 1,
        errors: 0,
        empty: 0,
      });
      assert.equal((yield* scan(root)).unchanged, 3);
      assert.equal((yield* c.browse()).count, 2);
      assert.equal((yield* search({ q: '"vesica" + pisc*' })).length, 2);
      assert.equal((yield* search({ q: '" OR &' })).length, 0);
      assert.equal((yield* search({ q: "sacred geometry" }))[0].id, original);
      assert.equal((yield* search({ subject: "510 Geometry" })).length, 2);
      assert.equal((yield* search({ q: "a test" }))[0].id, original);
      const [epub] = yield* search({ q: "etudes" });
      assert.match((yield* c.read(epub.id, 1)).text, /First.*📚/s);
      assert.equal((yield* scan(root, false, true)).unchanged, 3);
      assert.deepEqual((yield* c.details(epub.id)).chapters, [
        { part: 1, endPart: 1, title: "Opening" },
        { part: 2, endPart: 2, title: "Last" },
      ]);
      assert.equal((yield* c.read(epub.id, 1)).next, 6000);
      assert.equal((yield* c.read(epub.id, 1, 6000)).next, null);
      const whole = yield* readWhole(epub.id, 1, (offset) =>
        c.read(epub.id, 1, offset),
      );
      assert.equal(whole.text, "First\n\n" + "📚".repeat(6022));
      assert.doesNotMatch((yield* c.read(epub.id, 2)).text, /unwanted/);
      assert.ok(
        yield* Effect.isFailure(
          c.pull(
            { id: original, table: "Missing", part: 99, note: "" },
            "Agent",
          ),
        ),
      );
      assert.ok(yield* Effect.isFailure(c.read(original, 0)));
      assert.ok(yield* Effect.isFailure(c.source("../")));
      yield* c.pull(
        { id: original, table: "For you", part: 2, note: "Lens" },
        "Agent",
      );
      yield* c.pull(
        { id: original, table: "For you", part: 2, note: "Window" },
        "Agent",
      );
      yield* fs.rename(folder, join(root, "New"));
      yield* fs.remove(join(root, "copy.pdf"));
      yield* scan(root);
      assert.equal(yield* hash(yield* c.source(original)), original);
      assert.equal((yield* search({ subject: "510 Geometry" })).length, 0);
      assert.equal((yield* search({ table: "For you" })).length, 1);
      assert.match((yield* c.read(original, 2)).text, /lens/);
      yield* fs.rename(root, root + "-offline");
      assert.ok(yield* Effect.isFailure(scan(root)));
      assert.equal((yield* c.browse()).online, false);
      assert.equal((yield* search({})).length, 2);
      yield* fs.makeDirectory(root);
      assert.ok(yield* Effect.isFailure(scan(root)));
      assert.equal((yield* search({})).length, 2);
      yield* c.remove("For you", original);
      assert.equal((yield* search({ table: "For you" })).length, 0);
    }),
);

libraryTest(
  "metadata, ranked passages and suggestions share one filtered page order",
  (f) =>
    Effect.gen(function* () {
      const c = yield* Catalog;
      const sql = yield* SqlClient.SqlClient;
      const pdf = yield* hash(f.path);
      const epub = yield* hash(f.join(f.folder, "Guide.epub"));
      const other = f.join(f.root, "610 Maps");
      yield* f.fs.makeDirectory(other);
      yield* f.fs.rename(f.path, f.join(other, "Vesica.pdf"));
      yield* scan(f.root);
      const search = (filters: typeof Search.Encoded) =>
        S.decodeUnknownEffect(Search)({ q: "ves", ...filters }).pipe(
          Effect.flatMap(c.search),
        );
      const all = yield* search({});
      assert.deepEqual(
        all.map((b) => [b.id, b.part]),
        [
          [pdf, 2],
          [epub, 2],
        ],
      );
      assert.equal(all[0].excerpt, "");
      assert.match(all[1].excerpt, /Vesica/);
      assert.deepEqual(yield* search({ limit: 1 }), [all[0]]);
      assert.deepEqual(yield* search({ offset: 1, limit: 1 }), [all[1]]);
      assert.deepEqual(yield* search({ subject: "510 Geometry", limit: 1 }), [
        all[1],
      ]);
      assert.deepEqual(yield* search({ scope: "bibliographic" }), []);
      yield* sql`INSERT INTO suggested VALUES(${pdf},'Second sight')`;
      const [body, suggestion] = yield* search({ q: "second" });
      assert.equal(body.id, epub);
      assert.equal(suggestion.id, pdf);
      assert.equal(suggestion.excerpt, "Suggested subject · Second sight");
      const query = yield* S.decodeUnknownEffect(Search)({ q: "second" });
      assert.deepEqual(yield* c.search(query, { includeSuggestions: false }), [
        body,
      ]);
      yield* c.group(pdf, epub);
      assert.equal((yield* search({}))[0].id, pdf);
      assert.equal((yield* search({ q: "second" }))[0].id, epub);
      assert.deepEqual(yield* search({ offset: 1 }), []);
      assert.equal((yield* search({ editions: true })).length, 2);
    }),
);

libraryTest(
  "browse refreshes local counts and checks the drive even without a database change",
  (f) =>
    Effect.gen(function* () {
      const c = yield* Catalog;
      yield* scan(f.root);
      const id = yield* hash(f.path);
      const first = yield* c.browse();
      assert.equal(first.online, true);
      yield* f.fs.rename(f.root, f.root + "-offline");
      assert.deepEqual(yield* c.browse(), { ...first, online: false });
      yield* c.pull({ table: "Notes", id, part: 1, note: "" }, "Agent");
      assert.ok(
        (yield* c.browse()).tables.some((t) => t.name === "Notes" && t.n === 1),
      );
    }),
);

libraryTest(
  "group before pagination, rank each format, and preserve per-edition references and overrides",
  (f) =>
    Effect.gen(function* () {
      const { fs, join, folder, root } = f;
      const c = yield* Catalog;
      const search = (filters: typeof Search.Encoded = {}) =>
        S.decodeUnknownEffect(Search)(filters).pipe(Effect.flatMap(c.search));
      const ebook = join(folder, "Études - C Reader.epub");
      yield* fs.rename(join(folder, "Guide.epub"), ebook);
      const companion = join(folder, "A.pdf");
      const doc = new PDFDocument({
        info: { Title: "Études", Author: "C Reader;" },
      });
      doc.text("Only the printed preface.");
      doc.end();
      yield* NodeStream.fromReadable({ evaluate: () => doc }).pipe(
        Stream.run(fs.sink(companion)),
      );
      yield* scan(root);
      const pdf = yield* hash(companion);
      const epub = yield* hash(ebook);
      const other = yield* hash(f.path);
      const panel = yield* c.browse();
      assert.equal(panel.count, 2);
      assert.equal(panel.subjects[0].n, 2);
      assert.equal(panel.folders[0].n, 2);
      assert.equal((yield* c.health()).books, 3);
      const room = yield* c.room(1);
      assert.equal(room.length, 3);
      const [first] = yield* search({ limit: 1 });
      assert.equal(first.editionCount, 2);
      assert.equal((yield* search({ limit: 1, offset: 1 }))[0].id, other);
      assert.equal((yield* search({ offset: 2 })).length, 0);
      assert.equal((yield* search({ q: "etudes", editions: true })).length, 2);
      assert.equal(
        (yield* search({ q: "etudes", scope: "bibliographic" })).length,
        1,
      );
      assert.equal(
        (yield* search({ q: "preface", scope: "bibliographic" })).length,
        0,
      );
      assert.equal((yield* search({ q: "preface" }))[0].id, pdf);
      const [hit] = yield* search({ q: "Second" });
      assert.equal(hit.id, epub);
      assert.equal(hit.part, 2);
      assert.match(hit.excerpt, /Second/);
      assert.deepEqual(
        new Set((yield* c.details(pdf)).editions.map((b) => b.id)),
        new Set([pdf, epub]),
      );
      yield* c.pull(
        { table: "Notes", id: pdf, note: "Printed", part: 1 },
        "Reader",
      );
      yield* c.pull(
        { table: "Notes", id: epub, note: "Digital", part: 2 },
        "Agent",
      );
      assert.ok(yield* Effect.isFailure(c.group(pdf, epub)));
      assert.ok(yield* Effect.isFailure(c.group(pdf, "0".repeat(64))));
      assert.ok(yield* Effect.isFailure(c.separate(other)));
      yield* c.separate(epub);
      yield* scan(root);
      assert.equal((yield* search()).length, 3);
      yield* c.group(pdf, epub);
      yield* c.group(other, epub);
      assert.equal((yield* search())[0].editionCount, 3);
      yield* c.separate(other);
      yield* scan(root);
      assert.equal((yield* search()).length, 2);
      const notes = yield* search({ table: "Notes" });
      assert.equal(notes.length, 2);
      assert.equal(notes.find((b) => b.id === epub)?.note, "Digital");
      assert.equal(notes.find((b) => b.id === pdf)?.note, "Printed");
      assert.deepEqual(
        (yield* c.room(1)).map((b) => [b.id, b.bay, b.slot]),
        room.map((b) => [b.id, b.bay, b.slot]),
      );
      yield* fs.rename(ebook, join(f.dir, "offline.epub"));
      yield* scan(root);
      assert.equal((yield* c.details(pdf)).editions.length, 1);
      assert.equal((yield* search({ table: "Notes" })).length, 2);
      yield* fs.rename(join(f.dir, "offline.epub"), ebook);
      yield* scan(root);
      assert.equal((yield* c.details(pdf)).editions.length, 2);
    }),
);

libraryTest(
  "cover repairs preserve originals, survive rescans and reset independently",
  (f) =>
    Effect.gen(function* () {
      const c = yield* Catalog;
      const pdf = yield* hash(f.path);
      const epub = yield* hash(f.join(f.folder, "Guide.epub"));
      yield* scan(f.root);
      const original = yield* hash(f.join(c.dir, "covers", pdf + ".jpg"));
      const [before] = (yield* c.details(pdf)).editions;
      assert.equal((yield* c.health()).uncovered, 1);
      yield* repair({
        action: "cover",
        id: pdf,
        cover: { source: "page", page: 2, crop: [0.5, 0, 1, 1], rotate: 270 },
      });
      const [changed] = (yield* c.details(pdf)).editions;
      assert.ok(changed.coverKey);
      assert.ok(Math.abs(changed.coverRatio - 2 / before.coverRatio) < 0.02);
      assert.equal(
        yield* hash(f.join(c.dir, "covers", changed.coverKey + ".jpg")),
        changed.coverKey,
      );
      assert.ok(
        yield* Effect.isFailure(
          repair({
            action: "cover",
            id: pdf,
            cover: { source: "page", crop: [0.8, 0, 0.2, 1] },
          }),
        ),
      );
      assert.ok(
        yield* Effect.isFailure(
          repair({
            action: "cover",
            id: pdf,
            cover: { source: "page", page: 3 },
          }),
        ),
      );
      assert.ok(
        yield* Effect.isFailure(
          repair({
            action: "cover",
            id: epub,
            cover: { source: "edition", donor: epub },
          }),
        ),
      );
      yield* repair({
        action: "cover",
        id: epub,
        cover: { source: "edition", donor: pdf },
      });
      yield* scan(f.root, true);
      assert.equal((yield* c.health()).uncovered, 0);
      assert.equal(
        (yield* c.details(pdf)).editions[0].coverKey,
        changed.coverKey,
      );
      assert.equal(
        (yield* c.details(epub)).editions[0].coverRatio,
        changed.coverRatio,
      );
      for (const id of [epub, pdf])
        yield* repair({ action: "cover", id, cover: { source: "reset" } });
      assert.deepEqual((yield* c.details(pdf)).editions[0], before);
      assert.equal((yield* c.health()).uncovered, 1);
      assert.equal(
        yield* hash(f.join(c.dir, "covers", pdf + ".jpg")),
        original,
      );
      assert.equal(yield* hash(f.path), pdf);
      assert.equal((yield* c.read(pdf, 2)).part, 2);
    }),
);

libraryTest("a symlink cannot substitute a different original", (f) =>
  Effect.gen(function* () {
    const { fs, root, path, dir, join } = f;
    const c = yield* Catalog;
    yield* scan(root);
    const id = yield* hash(path);
    const outside = join(dir, "file.pdf");
    yield* fs.rename(path, outside);
    yield* fs.symlink(outside, path);
    assert.ok(yield* Effect.isFailure(c.source(id)));
    yield* scan(root);
    assert.equal((yield* c.browse()).count, 1);
  }),
);

libraryTest(
  "a remote reading session keeps tables and edition groups read-only",
  (f) =>
    Effect.gen(function* () {
      yield* scan(f.root);
      const service = yield* ChildProcess.make(
        process.execPath,
        ["server/http.ts", "--native", "--read-only"],
        {
          env: {
            SHELVES_DATA: f.join(f.dir, "index"),
            PORT: "0",
            PATH: process.env.PATH,
          },
          stderr: "inherit",
        },
      );
      const base = yield* service.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
      assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
      const listing = yield* HttpClient.get(base + "/api/books?q=vesica").pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Listing)),
      );
      assert.equal(listing.readOnly, true);
      assert.equal(listing.books.length, 2);
      const layout = base + "/api/library-layout";
      const denied = yield* HttpClient.get(layout, {
        headers: { origin: "https://unrelated.example" },
      });
      assert.equal(denied.status, 403);
      const response = yield* HttpClient.get(
        layout +
          "?q=absent&table=For+agents&subject=Unknown&folder=Empty&bay=99&offset=100&limit=1",
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "private, no-store");
      const raw = yield* response.json;
      const catalog = yield* S.decodeUnknownEffect(RoomCatalog)(raw);
      assert.deepEqual(raw, catalog);
      assert.doesNotMatch(JSON.stringify(raw), /Test\.pdf|Guide\.epub/);
      assert.equal(catalog.works.length, 2);
      assert.deepEqual(
        catalog,
        yield* HttpClient.get(layout).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(RoomCatalog)),
        ),
      );
      const id = yield* hash(f.path);
      // The read-only HTTP connection must see commits from a separate client.
      yield* (yield* Catalog).pull(
        { table: "Updates", id, part: 2, note: "" },
        "Agent",
      );
      const updated = yield* HttpClient.get(
        base + "/api/books?table=Updates",
      ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Listing)));
      assert.ok(updated.tables.some((t) => t.name === "Updates" && t.n === 1));
      assert.equal(updated.books[0].id, id);
      assert.equal(updated.readOnly, true);
      for (const url of [
        "/api/read?id=" + id + "&part=2",
        "/api/layout?id=" + id + "&part=2",
        "/covers/" + id + ".jpg",
        "/original/" + id,
      ]) {
        const response = yield* HttpClient.get(base + url);
        assert.equal(response.status, 200);
        assert.equal(response.headers["cache-control"], "private, no-store");
      }
      const epub = yield* hash(f.join(f.folder, "Guide.epub"));
      const formatted = yield* HttpClient.get(
        base + "/api/layout?id=" + epub + "&part=1",
      ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Section)));
      assert.ok(formatted.tokens.includes("📚".repeat(6022)));
      assert.equal(
        (yield* HttpClient.get(base + "/api/layout?id=" + epub + "&part=3"))
          .status,
        400,
      );
      const edit = (route: string, body: unknown) =>
        HttpClientRequest.post(base + "/api/" + route, {
          headers: { origin: base },
        }).pipe(
          HttpClientRequest.bodyJson(body),
          Effect.flatMap(HttpClient.execute),
        );
      assert.equal(
        (yield* edit("table", { action: "create", table: "Denied" })).status,
        403,
      );
      for (const table of ["Reading table", "For agents"]) {
        const response = yield* edit("table", {
          action: "pull",
          id,
          table,
          part: 2,
          note: "Compare the arcs",
        });
        assert.equal(response.status, 403);
      }
      assert.equal(
        (yield* edit("editions", { action: "separate", id })).status,
        403,
      );
      yield* Stream.run(Stream.empty, service.stdin);
      assert.equal(yield* service.exitCode, 0);
    }),
);

libraryTest(
  "a real MCP client sees an HTTP handoff and replies to the same catalog",
  (f) =>
    Effect.gen(function* () {
      const { fs, root, path, dir, join } = f;
      yield* scan(root);
      const env = { SHELVES_DATA: join(dir, "index"), PORT: "0" };
      const service = yield* ChildProcess.make(
        process.execPath,
        ["server/http.ts", "--native"],
        { env, stderr: "inherit" },
      );
      const base = yield* service.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
      assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
      const id = yield* hash(path);
      assert.equal((yield* HttpClient.get(base + "/")).status, 200);
      const notices = yield* HttpClient.get(base + "/THIRD_PARTY_NOTICES.txt");
      assert.equal(notices.status, 200);
      const licenses = yield* notices.text;
      for (const name of [
        "@effect/ui",
        "@manzanita/effect-cassowary",
        "effect",
        "lucide-static",
        "three",
      ])
        assert.ok(licenses.includes("## " + name + " - "), name);
      assert.match(licenses, /Feather/);
      const cover = yield* HttpClient.get(base + "/covers/" + id + ".jpg");
      assert.equal(cover.headers["content-type"], "image/jpeg");
      assert.equal(cover.headers["x-content-type-options"], "nosniff");
      assert.equal(
        (yield* HttpClient.get(base + "/api/read?id=" + id + "&part=2")).status,
        200,
      );
      const post = (origin: string, body: unknown, route = "table") =>
        HttpClientRequest.post(base + "/api/" + route, {
          headers: { origin },
        }).pipe(
          HttpClientRequest.bodyJson(body),
          Effect.flatMap(HttpClient.execute),
        );
      const edit = {
        id,
        table: "For agents",
        part: 2,
        note: "Check the lens",
        action: "pull",
      };
      assert.equal(
        (yield* post("https://unrelated.example", edit)).status,
        403,
      );
      assert.equal((yield* post(base, { ...edit, table: "  " })).status, 400);
      assert.equal((yield* post(base, { ...edit, part: 0 })).status, 400);
      assert.equal(
        (yield* post(base, { ...edit, extra: "a".repeat(8500) })).status,
        400,
      );
      assert.equal(
        (yield* post(base, { action: "create", table: "Extra" })).status,
        200,
      );
      assert.equal(
        (yield* post(base, { action: "pull", table: "Extra", id })).status,
        200,
      );
      assert.equal(
        (yield* post(base, { action: "remove", table: "Extra", id })).status,
        200,
      );
      assert.equal((yield* post(base, edit)).status, 200);
      const other = yield* hash(join(f.folder, "Guide.epub"));
      const shortlist = {
        ...edit,
        id: other,
        table: "Reading table",
        note: "",
      };
      assert.equal((yield* post(base, shortlist)).status, 200);
      assert.equal(
        (yield* HttpClient.get(base + "/api/books?limit=101")).status,
        400,
      );
      const client = yield* McpClient.McpClient;
      const tools = yield* client.listTools();
      const tool = (name: string) => {
        const match = tools.find((t) => t.name === name);
        assert.ok(match);
        return match;
      };
      assert.equal(tools.length, 8);
      const skills = yield* client.listSkills();
      assert.equal(skills[0].frontmatter.name, "repair");
      const skill = yield* client.getSkill({ uri: skills[0].uri });
      assert.equal(skill.uri, "skill://shelves/repair/SKILL.md");
      const resource = yield* client.readResource({ uri: skill.uri });
      assert.equal(resource.contents.length, 1);
      const inspect = yield* client.callTool({
        tool: tool("repair"),
        arguments: {},
        schema: Report,
      });
      assert.deepEqual(inspect.items, []);
      const refused = yield* client.callTool({
        tool: tool("repair"),
        arguments: { action: "ocr", limit: 99 },
      });
      assert.equal(refused.isError, true);
      const unchanged = yield* client.callTool({
        tool: tool("repair"),
        arguments: { action: "ocr", id, part: 2 },
        schema: Report,
      });
      assert.deepEqual(unchanged.attempted, []);

      assert.equal(tool("search_books").annotations?.readOnlyHint, true);
      assert.equal(tool("leave_book").annotations?.destructiveHint, true);
      assert.equal(
        (yield* client.callTool({
          tool: tool("browse_library"),
          schema: Overview,
        })).count,
        2,
      );
      const search = tool("search_books");
      assert.equal(
        (yield* client.callTool({ tool: search, arguments: { limit: 31 } }))
          .isError,
        true,
      );
      const checkTable = Effect.fnUntraced(function* (expected: typeof edit) {
        const res = yield* client.callTool({
          tool: search,
          arguments: { table: expected.table },
        });
        // The 2025 protocol carries top-level arrays as JSON text.
        const [text] = res.content;
        assert.ok(text.type === "text");
        const [hit] = yield* S.decodeUnknownEffect(
          S.fromJsonString(S.Array(Book)),
        )(text.text);
        assert.equal(hit.id, expected.id);
        assert.equal(hit.part, expected.part);
        assert.equal(hit.note, expected.note);
        const passage = yield* client.callTool({
          tool: tool("read_passage"),
          arguments: { id: hit.id, part: hit.part },
          schema: Passage,
        });
        assert.match(passage.label, hit.id === id ? /^Page 2/ : /^Section 2/);
        assert.match(passage.text, /piscis/);
        return hit;
      });
      const hit = yield* checkTable(edit);
      assert.equal(hit.sender, "Reader");
      yield* checkTable(shortlist);
      const details = yield* client.callTool({
        tool: tool("describe_book"),
        arguments: { id: hit.id },
        schema: Details,
      });
      assert.equal(details.id, hit.id);
      const restored = yield* client.callTool({
        tool: tool("repair"),
        arguments: {
          action: "cover",
          id: other,
          cover: { source: "title", title: "Études & <notes>" },
        },
        schema: Report,
      });
      assert.equal(restored.items[0].coverSource, "title");
      const entry = yield* HttpClient.get(
        base + "/api/details?id=" + other,
      ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Details)));
      const [jacket] = entry.editions;
      assert.equal(jacket.cover, 1);
      assert.equal(jacket.coverRatio, 2 / 3);
      assert.ok(jacket.coverKey);
      assert.equal(
        (yield* HttpClient.get(base + "/covers/" + jacket.coverKey + ".jpg"))
          .status,
        200,
      );
      const group = { action: "group", id, other };
      assert.equal((yield* post(base, group)).status, 400);
      assert.equal(
        (yield* post("https://unrelated.example", group, "editions")).status,
        403,
      );
      assert.equal((yield* post(base, group, "editions")).status, 200);
      const ungroup = yield* client.callTool({
        tool: tool("separate_edition"),
        arguments: { id },
        schema: Details,
      });
      assert.equal(ungroup.editions.length, 1);
      const grouped = yield* client.callTool({
        tool: tool("group_editions"),
        arguments: { id, other },
        schema: Details,
      });
      assert.equal(grouped.editions.length, 2);
      const listing = yield* HttpClient.get(base + "/api/books").pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Listing)),
      );
      assert.equal(listing.count, 1);
      assert.equal(listing.books[0].editionCount, 2);
      const layout = yield* HttpClient.get(base + "/api/library-layout").pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(RoomCatalog)),
      );
      assert.deepEqual(
        layout.works.map((w) => w.book),
        listing.books,
      );
      assert.deepEqual(
        layout.works[0].editionIds.toSorted(),
        [id, other].sort(),
      );
      assert.equal(
        (yield* post(base, { action: "separate", id }, "editions")).status,
        200,
      );
      const room = yield* HttpClient.get(
        base + "/api/room?bay=" + hit.bay,
      ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(S.Array(Book))));
      assert.ok(room.some((b) => b.id === hit.id && b.slot === hit.slot));
      const leave = tool("leave_book");
      const p = yield* client.callTool({
        tool: leave,
        arguments: { id, table: "  Notes " },
        schema: Placement,
      });
      assert.deepEqual(p, { id, table: "Notes", part: 1, note: "" });
      yield* client.callTool({
        tool: leave,
        arguments: { id, part: 2, table: "For you", note: "Start here" },
      });
      const json = yield* HttpClient.get(
        base + "/api/books?table=For%20you",
      ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Listing)));
      assert.equal(json.books[0].note, "Start here");
      assert.equal(json.books[0].sender, "Agent");
      const activity = yield* HttpClient.get(base + "/api/activity").pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Activity)),
      );
      assert.equal(activity?.verb, "left");
      assert.equal(activity?.part, 2);
      assert.equal(activity?.id, id);
      assert.equal(
        (yield* HttpClient.get(base + "/original/" + id)).status,
        200,
      );
      yield* fs.writeFileString(path, "changed");
      assert.equal(
        (yield* HttpClient.get(base + "/api/layout?id=" + id + "&part=2"))
          .status,
        409,
      );
      assert.equal(
        (yield* HttpClient.get(base + "/original/" + id)).status,
        409,
      );
      yield* Stream.run(Stream.empty, service.stdin);
      assert.equal(yield* service.exitCode, 0);
    }).pipe(
      Effect.provide(
        McpClient.layerStdio({
          name: "researcher",
          extensions: { skills: true },
          version: "1",
          protocol: McpProtocol.v2025_11_25,
          timeout: "5 seconds",
          command: ChildProcess.make(process.execPath, ["server/mcp.ts"], {
            env: { SHELVES_DATA: f.join(f.dir, "index") },
            stderr: "inherit",
          }),
        }),
      ),
    ),
);

libraryTest(
  "EPUB decoding rejects missing packages, invalid paths and oversized streamed entries",
  (f) =>
    Effect.gen(function* () {
      const file = f.join(f.folder, "bad.epub");
      const write = (entry: Zip.ContentEntry | Zip.Entry) =>
        Stream.make(entry).pipe(
          Stream.pipeThroughChannel(Zip.encode()),
          Stream.run(f.fs.sink(file)),
        );
      yield* write(
        Zip.file(
          "META-INF/container.xml",
          '<container><rootfile full-path="missing.opf"/></container>',
        ),
      );
      assert.match(
        (yield* Effect.flip(extract(file))).message,
        /package missing/,
      );
      yield* write(Zip.file("../evil.xhtml", "invalid path"));
      assert.match(
        (yield* Effect.flip(extract(file))).message,
        /Invalid EPUB entry path/,
      );
      // A deflated stream has no size in its local header. Even an unrelated
      // resource must stop the decoder before it advances to the next entry.
      const chunk = new Uint8Array(1024 * 1024);
      yield* write(
        Zip.fileStream(
          "extra.bin",
          Stream.range(1, 33).pipe(Stream.map(() => chunk)),
        ),
      );
      assert.match(
        (yield* Effect.flip(extract(file))).message,
        /EPUB too large/,
      );
    }),
);

libraryTest(
  "Library health distinguishes a broken file from a healthy edition",
  (f) =>
    Effect.gen(function* () {
      const c = yield* Catalog;
      yield* f.fs.writeFileString(f.join(f.folder, "broken.pdf"), "not a PDF");
      assert.equal((yield* scan(f.root)).errors, 1);
      const report = yield* c.health();
      assert.equal(report.books, 2);
      assert.equal(report.processed, 3);
      assert.equal(report.issues, 1);
      assert.equal(report.scanning, false);
      assert.equal(report.failures[0].path, "510 Geometry/broken.pdf");
    }),
);

libraryTest(
  "a folder counts each edition once, including nested paths but excluding similarly named siblings",
  (f) =>
    Effect.gen(function* () {
      const c = yield* Catalog;
      const { folder, join, fs, root } = f;
      const inner = join(folder, "Exercises", "Series A");
      yield* fs.makeDirectory(inner, { recursive: true });
      yield* fs.copyFile(f.path, join(inner, "another copy.pdf"));
      yield* fs.rename(join(folder, "Guide.epub"), join(inner, "Guide.epub"));
      yield* fs.makeDirectory(folder + " books");
      yield* fs.copyFile(
        f.path,
        join(folder + " books", "Someone else's filing.pdf"),
      );
      yield* scan(root);
      const { folders } = yield* c.browse();
      assert.deepEqual(
        folders
          .filter((s) => s.name.startsWith("510 Geometry/"))
          .map((s) => s.n),
        [2, 2],
      );
      const search = (filters: typeof Search.Encoded) =>
        S.decodeUnknownEffect(Search)(filters).pipe(Effect.flatMap(c.search));
      assert.equal((yield* search({ subject: "510 Geometry" })).length, 1);
      assert.equal((yield* search({ folder: "510 Geometry" })).length, 2);
      assert.equal((yield* search({ folder: "510 Geo" })).length, 0);
      assert.equal(
        (yield* search({ folder: "510 Geometry/Exercises" })).length,
        2,
      );
      assert.equal(
        (yield* search({
          folder: "510 Geometry/Exercises/Series A",
          q: "etudes",
        })).length,
        1,
      );
    }),
);

libraryTest(
  "OCR checkpoints update full text once, retain native pages and survive rescans",
  (f) =>
    Effect.gen(function* () {
      const c = yield* Catalog;
      const id = yield* hash(f.path);
      yield* scan(f.root);
      yield* saveRecognition(id, 1, "Precise optical\uFFFEcalibration", 0.89);
      yield* saveRecognition(id, 1, "unrelated replacement", 0.5);
      yield* saveRecognition(id, 2, "unrelated replacement", 0.5);
      const [hit] = yield* c.search(
        yield* S.decodeUnknownEffect(Search)({ q: "optical calibration" }),
      );
      assert.equal(hit.part, 1);
      assert.match(hit.excerpt, /optical calibration/);
      assert.equal((yield* c.health()).reviewed, 1);
      assert.deepEqual((yield* repair({ id, action: "ocr" })).attempted, []);
      yield* scan(f.root, true);
      const repaired = yield* c.read(id, 1);
      assert.equal(repaired.confidence, 0.89);
      assert.equal(repaired.text, "Precise optical calibration");
      const native = yield* c.read(id, 2);
      assert.equal(native.engine, null);
      assert.match(native.text, /piscis/);
      yield* f.fs.writeFileString(f.path, "modified");
      assert.ok(yield* Effect.isFailure(verifyEdition(id)));
    }),
);

libraryTest(
  "repair salvages a prefix into a separate PDF and rejects changed or unsupported sources",
  (f) =>
    Effect.gen(function* () {
      const file = f.join(f.folder, "Damaged.pdf");
      const picture = yield* Effect.promise(() =>
        sharp({
          create: {
            width: 300,
            height: 450,
            channels: 3,
            background: "#eaeaea",
          },
        })
          .jpeg()
          .toBuffer(),
      );
      const page = Buffer.from(
        "1 0 obj<</XObject<</Im0 2 0 R>>/Type/Page>>endobj\n2 0 obj<</Subtype/Image/Length " +
          picture.length +
          "/Filter/DCTDecode>>stream\n",
      );
      yield* f.fs.writeFile(
        file,
        Buffer.concat([
          Buffer.from(
            "%PDF-1.4\n11 0 obj<</Linearized 1/L 999999/N 2>>endobj\n",
          ),
          page,
          picture,
          Buffer.from("\nendstream\nendobj\n"),
          page,
          picture.subarray(0, 30),
        ]),
      );
      const id = yield* hash(file);
      const c = yield* Catalog;
      assert.equal((yield* scan(f.root)).errors, 1);
      assert.equal((yield* inspect(id))[0].state, "failed");
      const [record] = (yield* repair({ id, action: "recover" })).items;
      assert.equal(record.expected, 2);
      assert.equal(record.parts, 1);
      assert.equal(record.remaining, 1);
      assert.equal((yield* c.health()).issues, 0);
      assert.equal((yield* c.health()).empty, 1);
      assert.equal(yield* hash(file), id);
      const copy = yield* c.recovered(id);
      assert.ok(copy && copy !== file);
      assert.equal((yield* extract(copy)).parts.length, 1);
      yield* repair({ id, action: "recover" });
      assert.equal((yield* scan(f.root)).errors, 0);
      assert.equal((yield* c.read(id, 1)).expected, 2);
      yield* saveRecognition(id, 1, "");
      assert.equal((yield* inspect(id))[0].state, "no-text");
      yield* f.fs.writeFileString(copy, "damaged again");
      assert.ok(yield* Effect.isFailure(c.recovered(id)));
      yield* f.fs.writeFileString(file, "no JPEGs");
      yield* scan(f.root);
      assert.ok(
        yield* Effect.isFailure(
          repair({ id: yield* hash(file), action: "recover" }),
        ),
      );
    }),
);

libraryTest(
  "EPUB OCR follows spine order and uses only local manifest images",
  (f) =>
    Effect.gen(function* () {
      const target = f.join(f.dir, "illustrated.epub");
      yield* Stream.make(
        Zip.file(
          "META-INF/container.xml",
          '<container><rootfile full-path="OPS/book.opf"/></container>',
        ),
        Zip.file(
          "OPS/book.opf",
          '<package><manifest><item id="p" href="pages/p.html"/><item id="q" href="q.html"/><item id="im" href="photos/b.jpg"/><item id="cover" href="a.png"/></manifest><spine><itemref idref="q"/><itemref idref="p"/></spine></package>',
        ),
        Zip.file(
          "OPS/pages/p.html",
          '<img src="../photos/b.jpg"><img src="unknown.png"><img src="https://example.org/never.jpg">',
        ),
        Zip.file("OPS/q.html", '<img src="a.png">'),
        Zip.file("OPS/photos/b.jpg", "second"),
        Zip.file("OPS/a.png", "first"),
        Zip.file("OPS/pages/unknown.png", "ignored"),
      ).pipe(
        Stream.pipeThroughChannel(Zip.encode()),
        Stream.run(f.fs.sink(target)),
      );
      const images = yield* spineImages(target, [2, 1]);
      assert.deepEqual(
        images.map((p) => p.map((bytes) => new TextDecoder().decode(bytes))),
        [["second"], ["first"]],
      );
    }),
);
