import sharp from "sharp";
import { NodeStream } from "@effect/platform-node";
import { Effect, FileSystem, Option, Path, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { Catalog, LibraryError } from "./catalog.ts";
import { hash, stamp } from "./files.ts";
import { indexFile, rebuildListings } from "./scan.ts";

const maxBytes = 192 * 1024 * 1024;
const unsupported = () =>
  new LibraryError({
    message: "No supported recovery. Look for another copy of this scan.",
  });

// Limit recovery to truncated, linearized scans with one full-page JPEG per
// consecutive page. Stop at the first gap. Never reuse PDF actions or scripts.
export function jpegPrefix(bytes: Buffer) {
  const header = bytes.toString("latin1", 0, 1024);
  const linear = header.match(/\/Linearized\s+1\b([^>]+)/)?.[1] ?? "";
  const length = Number(linear.match(/\/L\s+(\d+)/)?.[1]);
  const expected = Number(linear.match(/\/N\s+(\d+)/)?.[1]);
  if (
    !header.startsWith("%PDF-") ||
    !(length > bytes.length) ||
    !(expected >= 2 && expected <= 10000) ||
    bytes.includes("/Encrypt")
  )
    return;
  const images: Buffer[] = [];
  let cursor = 0;
  while (images.length < expected) {
    const page = bytes.indexOf("/Type/Page", cursor, "latin1");
    if (page < 0 || page - cursor > 1024 * 1024) break;
    const prefix = bytes.toString(
      "latin1",
      Math.max(cursor, page - 2048),
      page,
    );
    const ref = prefix.match(
      /\/XObject\s*<<\s*\/Im0\s+(\d+)\s+0\s+R\s*>>[^]*$/,
    )?.[1];
    if (!ref || bytes[page + 10] === 115) break;
    const object = bytes.indexOf(ref + " 0 obj", page, "latin1");
    if (
      object < 0 ||
      object - page > 1024 * 1024 ||
      !/\s/.test(String.fromCharCode(bytes[object - 1]))
    )
      break;
    const image = bytes
      .toString("latin1", object, object + 1024)
      .match(/^\d+ 0 obj\s*<<([^>]+)>>\s*stream\r?\n/);
    if (
      !image ||
      !/\/Subtype\s*\/Image\b/.test(image[1]) ||
      !/\/Filter\s*\/DCTDecode\b/.test(image[1])
    )
      break;
    const size = Number(image[1].match(/\/Length\s+(\d+)\b/)?.[1]);
    const start = object + image[0].length;
    if (!(size > 0 && size <= 32 * 1024 * 1024) || start + size > bytes.length)
      break;
    const jpg = bytes.subarray(start, start + size);
    if (
      jpg[0] !== 255 ||
      jpg[1] !== 216 ||
      jpg.at(-2) !== 255 ||
      jpg.at(-1) !== 217
    )
      break;
    if (
      !/^\s*endstream\s*endobj/.test(
        bytes.toString("latin1", start + size, start + size + 50),
      )
    )
      break;
    images.push(jpg);
    cursor = start + size;
  }
  if (images.length) return { images, expected };
}

// Failed files do not yet have a book ID. Derive it only from a scanner
// failure under the configured root. No filesystem input comes from MCP.
export const failures = Effect.fn("Recovery.failures")(function* () {
  const c = yield* Catalog;
  const root = yield* c.root();
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const result: {
    id: string;
    file: string;
    title: string;
    relative: string;
    root: string;
  }[] = [];
  if (
    !root ||
    (yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => ""))) !== root
  )
    return result;
  const failed = yield* sql<{
    path: string;
  }>`SELECT path FROM scan_errors WHERE lower(path) LIKE '%.pdf' ORDER BY path`;
  for (const { path: relative } of failed) {
    const candidate = path.resolveWithin(root, relative);
    if (Option.isNone(candidate)) continue;
    const file = candidate.value;
    if (
      (yield* fs.realPath(file).pipe(Effect.orElseSucceed(() => ""))) !== file
    )
      continue;
    const stat = yield* fs.stat(file);
    if (stat.type !== "File" || Number(stat.size) > maxBytes) continue;
    result.push({
      id: yield* hash(file),
      file,
      relative,
      root,
      title: path.basename(relative),
    });
  }
  return result;
});

export const recover = Effect.fn("Recovery.create")(function* (id: string) {
  const c = yield* Catalog;
  if (yield* c.recovered(id)) return;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entry = (yield* failures()).find((row) => row.id === id);
  if (!entry)
    return yield* new LibraryError({
      message: "No matching failed PDF in this catalog.",
    });
  const before = yield* stamp(entry.file);
  const bytes = yield* fs.readFile(entry.file);
  const pages = jpegPrefix(
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  );
  if (!pages) return yield* unsupported();
  const dir = path.join(c.dir, "recovered");
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
  if ((yield* fs.realPath(dir)) !== dir)
    return yield* new LibraryError({ message: "Invalid recovery directory." });
  const tmp = yield* fs.makeTempDirectoryScoped({ directory: dir });
  const target = path.join(tmp, "recovered.pdf");
  const { default: PDFDocument } = yield* Effect.tryPromise(
    () => import("pdfkit"),
  );
  const dimensions = yield* Effect.forEach(pages.images, (image) =>
    Effect.tryPromise({
      try: () => sharp(image, { limitInputPixels: 40e6 }).metadata(),
      catch: unsupported,
    }),
  );
  const document = yield* Effect.try({
    try: () => {
      const doc = new PDFDocument({
        autoFirstPage: false,
        info: { Title: "Partial recovery" },
      });
      for (const [i, image] of pages.images.entries()) {
        const bitmap = dimensions[i];
        if (bitmap.width * bitmap.height > 40e6) throw unsupported();
        const height = 792,
          width = (height * bitmap.width) / bitmap.height;
        if (!(width >= 100 && width <= 3000)) throw unsupported();
        doc.addPage({ size: [width, height], margin: 0 });
        doc.image(image, 0, 0, { width, height });
      }
      doc.end();
      return doc;
    },
    catch: unsupported,
  });
  yield* NodeStream.fromReadable({ evaluate: () => document }).pipe(
    Stream.run(fs.sink(target)),
  );
  const digest = yield* hash(target);
  const file = path.join(dir, digest + ".pdf");
  yield* fs.rename(target, file);
  if (
    (yield* stamp(entry.file)) !== before ||
    (yield* fs.realPath(entry.file)) !== entry.file
  )
    return yield* new LibraryError({
      message: "Source changed. Refresh the catalog.",
    });
  yield* indexFile(entry.file, entry.relative, entry.root, true, false, {
    id,
    digest,
    file,
    expected: pages.expected,
  });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* rebuildListings();
      yield* sql`DELETE FROM scan_errors WHERE path=${entry.relative}`;
      yield* sql`UPDATE scan_status SET issues=(SELECT count(*) FROM scan_errors) WHERE singleton=1`;
    }),
  );
}, Effect.scoped);
