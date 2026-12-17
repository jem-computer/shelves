import { Effect, FileSystem, Path, Schema as S, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { Heading } from "../shared/library.ts";

const run = Effect.fn("Research.native")(
  function* (args: string[], input?: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const helper = yield* path.fromFileUrl(
      new URL("../.scratch/shelves-research", import.meta.url),
    );
    if (!(yield* fs.exists(helper)))
      return yield* Effect.fail(
        new Error("Run npm run research to build the Mac research helper."),
      );
    const child = yield* ChildProcess.make(helper, args, {
      stdin: input ? Stream.make(input).pipe(Stream.encodeText) : "ignore",
      stderr: "ignore",
    });
    const output = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runCollect,
    );
    if ((yield* child.exitCode) !== 0)
      return yield* Effect.fail(
        new Error("Mac research helper failed: " + args[0]),
      );
    return output.join("");
  },
  Effect.scoped,
  Effect.timeout("90 seconds"),
);

export const embed = Effect.fn("Research.embed")(function* (
  texts: readonly string[],
) {
  const json = yield* run(["embed"], JSON.stringify(texts));
  const vectors = yield* S.decodeUnknownEffect(
    S.fromJsonString(S.Array(S.Uint8ArrayFromBase64)),
  )(json);
  if (vectors.length !== texts.length)
    return yield* Effect.fail(new Error("Missing embeddings"));
  return vectors.map((bytes) => new Float32Array(bytes.slice().buffer));
});

export const outline = (file: string) =>
  run(["outline", file]).pipe(
    Effect.flatMap(S.decodeUnknownEffect(S.fromJsonString(S.Array(Heading)))),
    Effect.orElseSucceed(() => []),
  );
