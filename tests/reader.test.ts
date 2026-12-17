import { test } from "node:test";
import assert from "node:assert/strict";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Stream, Schema as S } from "effect";
import { Zip } from "effect/encoding";
import { section } from "../server/reader.ts";
import { Section } from "../shared/reader.ts";
import { readWhole, reflow } from "../ui/passage.ts";

test("reader keeps every character across code-point chunks before reflow", () =>
  Effect.gen(function* () {
    const chunks = [
      "The tide 🌊 re",
      "turns\nacross the sand.\n",
      "\nA lantern-\nlit pier.",
    ];
    const length = Array.from(chunks.join("")).length;
    const part = {
      id: "a".repeat(64),
      part: 2,
      parts: 2,
      title: "",
      author: "",
      format: "EPUB" as const,
      expected: null,
      label: "Section 2",
      length,
      confidence: null,
      engine: null,
    };
    let i = 0;
    const result = yield* readWhole(part.id, 2, (offset) => {
      const text = chunks[i++];
      return Effect.succeed({
        ...part,
        text,
        offset,
        next: i === chunks.length ? null : offset + Array.from(text).length,
      });
    });
    assert.equal(result.text, chunks.join(""));
    assert.deepEqual(reflow(result.text, false, "").body, [
      "The tide 🌊 returns across the sand.",
      "A lantern-lit pier.",
    ]);
    for (const changes of [
      { part: 1 },
      { offset: 2 },
      { id: "b".repeat(64) },
      { next: 0 },
      { text: "partial" },
    ]) {
      assert.ok(
        yield* Effect.isFailure(
          readWhole(part.id, 2, () =>
            Effect.succeed({
              ...part,
              offset: 0,
              next: null,
              text: result.text,
              ...changes,
            }),
          ),
        ),
      );
    }
  }).pipe(Effect.runPromise));

test("page furniture remains in order and numbers inside prose survive", () => {
  assert.deepEqual(
    reflow(
      "THE COAST\n\nLog\n\n17\n\nOne\nline.\n\n42\n\nMore.\n\n18",
      true,
      "The Coast",
    ),
    {
      heading: "THE COAST  Log  17",
      body: ["One line.", "42", "More."],
      footer: "18",
    },
  );
});

test("formatted sections follow the spine and keep only inert formatting and local manifest images", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.makeTempFileScoped();
    yield* Stream.make(
      Zip.file(
        "META-INF/container.xml",
        '<container><rootfile full-path="OPS/book.opf"/></container>',
      ),
      Zip.file(
        "OPS/book.opf",
        '<package><manifest><item id="a" href="a.html"/><item id="b" href="pages/b.html"/><item id="map" href="map.png"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
      ),
      Zip.file("OPS/a.html", "Last section"),
      Zip.file(
        "OPS/pages/b.html",
        '<style>hidden</style><p onclick="run()">First <em>shore</em></p><script>hidden</script><img src="../map.png" alt="Cove" onerror="run()"><img src="../undeclared.png"><img src="https://example.invalid/map.png"><iframe src="file:///hidden"></iframe><a href="javascript:run()">Last</a>',
      ),
      Zip.file("OPS/map.png", "map"),
      Zip.file("OPS/undeclared.png", "hidden"),
    ).pipe(Stream.pipeThroughChannel(Zip.encode()), Stream.run(fs.sink(file)));
    const content = yield* S.decodeUnknownEffect(Section)(
      yield* section(file, 1),
    );
    assert.deepEqual(content.images, ["data:image/png;base64,bWFw"]);
    assert.deepEqual(content.tokens, [
      { open: "p" },
      "First ",
      { open: "em" },
      "shore",
      { close: true },
      { close: true },
      { image: 0, alt: "Cove" },
      { image: -1, alt: "" },
      { image: -1, alt: "" },
      "Last",
    ]);
    assert.deepEqual((yield* section(file, 2)).tokens, ["Last section"]);
    assert.ok(
      !S.is(Section)({
        ...content,
        images: ["https://example.invalid/map.png"],
      }),
    );
    assert.ok(!S.is(Section)({ ...content, tokens: [{ open: "script" }] }));
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  ));
