import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Effect, Stdio } from "effect";
import { FetchHttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { catalogLayer } from "./catalog.ts";
import { candidates } from "./cards.ts";
import { judge } from "./jev.ts";

Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args;
  const sql = yield* SqlClient.SqlClient;
  const live = args.includes("--jev");
  const key = live ? yield* Config.Redacted("TYPESAFE_API_KEY") : undefined;
  const limit = Number(
    args.find((a) => a.startsWith("--limit="))?.slice(8) ??
      (live ? 1 : Infinity),
  );
  if (live && (!Number.isSafeInteger(limit) || limit < 1))
    return yield* Effect.fail(
      new Error("Use --limit=N with a positive whole number."),
    );
  const prepared = yield* candidates();
  const done = new Set(
    (yield* sql<{
      id: string;
    }>`SELECT id FROM cards WHERE method LIKE 'jev%'`).map((row) => row.id),
  );
  const stats = {
    processed: 0,
    withExcerpts: 0,
    withSubjects: 0,
    withNeighbors: 0,
  };
  for (const { id, input, local, archived } of prepared) {
    if (stats.processed >= limit) break;
    if (done.has(id) || (live && archived)) continue;
    const card = key ? yield* judge(key, input) : local;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT OR REPLACE INTO cards VALUES(${id},${card.method},${JSON.stringify(card.summary)},${JSON.stringify(card.subjects)},${JSON.stringify(card.related)})`;
        yield* sql`DELETE FROM suggested WHERE id=${id}`;
        if (card.subjects.length)
          yield* sql`INSERT INTO suggested VALUES(${id},${card.subjects.join(" · ")})`;
      }),
    );
    stats.processed++;
    if (card.summary.length) stats.withExcerpts++;
    if (card.subjects.length) stats.withSubjects++;
    if (card.related.length) stats.withNeighbors++;
  }
  yield* Console.log(stats);
}).pipe(
  Effect.provide(catalogLayer()),
  Effect.provide(FetchHttpClient.layer),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
