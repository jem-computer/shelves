import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { Effect, FileSystem, Stream } from "effect";

// Digest.digestHex expects the complete file. Stream large originals through
// Node's incremental hash instead of holding a second copy in memory.
export const hash = Effect.fn("Files.hash")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const h = createHash("sha256");
  yield* fs
    .stream(file)
    .pipe(Stream.runForEach((chunk) => Effect.sync(() => h.update(chunk))));
  return h.digest("hex");
});

// FileSystem.Info exposes milliseconds. Keep exact nanoseconds for existing
// catalog stamps and changes to same-sized files in the same millisecond.
export const stamp = Effect.fn("Files.stamp")(function* (file: string) {
  const info = yield* Effect.tryPromise(() => stat(file, { bigint: true }));
  return [info.dev, info.ino, info.size, info.mtimeNs].join(":");
});
