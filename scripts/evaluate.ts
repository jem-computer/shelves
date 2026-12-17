// Gold sets are local filename fragments. They are used only for scoring,
// never as retrieval hints. One hit is sufficient for a multi-edition work.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Schema as S, Stdio } from "effect";
import { SqlClient } from "effect/sql";
import { Catalog, catalogLayer } from "../server/catalog.ts";
import { descriptions, dot } from "../server/cards.ts";
import { embed } from "../server/research.ts";
import { Search } from "../shared/library.ts";

const Cases = S.NonEmptyArray(
  S.Struct({
    question: S.NonEmptyString,
    keywords: S.NonEmptyString,
    expected: S.NonEmptyArray(S.NonEmptyString),
  }),
);
Effect.gen(function* () {
  const file = (yield* (yield* Stdio.Stdio).args).find(
    (s) => !s.startsWith("--"),
  );
  if (!file)
    return yield* Effect.fail(
      new Error(
        "Supply a JSON file with question, keywords and expected filename fragments.",
      ),
    );
  const fs = yield* FileSystem.FileSystem;
  const queries = yield* S.decodeUnknownEffect(S.fromJsonString(Cases))(
    yield* fs.readFileString(file),
  );
  const sql = yield* SqlClient.SqlClient;
  const catalog = yield* Catalog;
  const books = yield* descriptions();
  const byPath = yield* sql<{
    id: string;
    path: string;
  }>`SELECT id,path FROM sources WHERE active`;
  const vectors = yield* embed([
    ...books.map((b) => b.text),
    ...queries.map((q) => q.question),
    ...queries.map((q) => q.keywords),
  ]);
  const totals = {
    question: 0,
    keywords: 0,
    semantic: 0,
    semanticKeywords: 0,
    fused: 0,
  };
  let eligible = 0;
  const lexical = Effect.fn("Eval.fts")(function* (q: string) {
    const params = yield* S.decodeUnknownEffect(Search)({ q, limit: 30 });
    return (yield* catalog.search(
      { ...params, editions: true },
      { includeSuggestions: false },
    )).map((b) => b.id);
  });
  for (const [i, { question, keywords, expected }] of queries.entries()) {
    const answers = new Set(
      byPath
        .filter((s) =>
          expected.some((t) =>
            s.path.split("/").at(-1)?.toLowerCase().includes(t.toLowerCase()),
          ),
        )
        .map((s) => s.id),
    );
    if (!answers.size) {
      yield* Console.log("No indexed target for question " + (i + 1));
      continue;
    }
    eligible++;
    const raw = yield* lexical(question);
    const terms = yield* lexical(keywords);
    const nearest = (query: Float32Array) =>
      books
        .map((b, j) => ({ id: b.id, score: dot(query, vectors[j]) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 30)
        .map((r) => r.id);
    const semantic = nearest(vectors[books.length + i]);
    const semanticKeywords = nearest(
      vectors[books.length + queries.length + i],
    );
    const votes = new Map<string, number>();
    for (const list of [terms, semantic])
      for (const [i, id] of list.entries())
        votes.set(id, (votes.get(id) ?? 0) + 1 / (60 + i + 1));
    const fused = [...votes].sort((a, b) => b[1] - a[1]).map((r) => r[0]);
    const rank = (ids: string[]) => ids.findIndex((id) => answers.has(id)) + 1;
    const ranks = {
      question: rank(raw),
      keywords: rank(terms),
      semantic: rank(semantic),
      semanticKeywords: rank(semanticKeywords),
      fused: rank(fused),
    };
    for (const key of Object.keys(ranks) as (keyof typeof totals)[])
      if (ranks[key] > 0 && ranks[key] <= 5) totals[key]++;
    yield* Console.log(i + 1, ranks);
  }
  yield* Console.log({
    editions: books.length,
    eligible,
    total: queries.length,
    top5: totals,
  });
}).pipe(
  Effect.provide(catalogLayer()),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
