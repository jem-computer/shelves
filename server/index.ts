import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Stdio } from "effect";
import { Catalog, catalogLayer, LibraryError } from "./catalog.ts";
import { scan } from "./scan.ts";

Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args;
  const catalog = yield* Catalog;
  const folder =
    args.find((a) => !a.startsWith("--")) ?? (yield* catalog.root());
  if (!folder)
    return yield* new LibraryError({
      message:
        "Choose a library folder for the first scan. Run npm run index -- /path/to/books",
    });
  const result = yield* scan(
    folder,
    args.includes("--verify"),
    args.includes("--contents"),
  );
  yield* Console.log(result);
  if (result.errors)
    return yield* new LibraryError({
      message: "Some files could not be indexed.",
    });
}).pipe(
  Effect.provide(catalogLayer()),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
