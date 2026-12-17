import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Stdio, Schema as S } from "effect";
import { catalogLayer, LibraryError } from "../server/catalog.ts";
import { inspect, repair, Repair, runBatch } from "../server/repair.ts";
import { CoverRecipe } from "../server/cover-repair.ts";

Effect.gen(function* () {
  const args = (yield* (yield* Stdio.Stdio).args).filter((a) => a !== "--demo");
  const [action, id, part] = args;
  if (action !== "ocr" || id !== "--all") {
    const request = yield* S.decodeUnknownEffect(Repair)({
      ...(action ? { action } : {}),
      ...(id ? { id } : {}),
      ...(action === "cover" && part
        ? {
            cover: yield* S.decodeUnknownEffect(S.fromJsonString(CoverRecipe))(
              part,
            ),
          }
        : part
          ? { part: Number(part) }
          : {}),
    });
    return yield* Console.log(JSON.stringify(yield* repair(request), null, 2));
  }
  let errors = 0;
  for (const item of yield* inspect()) {
    if (item.state !== "pending") continue;
    const batch = item.format === "PDF" ? 768 : 32;
    for (let left = item.remaining; left > 0;) {
      const parts = yield* runBatch(item, batch).pipe(
        Effect.catch((error) =>
          Console.error(
            error._tag === "LibraryError" ? error.message : error._tag,
          ).pipe(Effect.as(null)),
        ),
      );
      if (!parts) {
        yield* Console.error(
          "Check edition",
          item.id,
          "and resume from the first unprocessed page.",
        );
        errors++;
        break;
      }
      if (!parts.length) break;
      left -= parts.length;
      yield* Console.log(
        item.id.slice(0, 8),
        item.parts - left,
        "/",
        item.parts,
      );
    }
  }
  if (errors)
    return yield* new LibraryError({
      message: "Some editions need attention. Run inspect for details.",
    });
}).pipe(
  Effect.provide(catalogLayer()),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
