import { Effect, FileSystem, Path, Schema as S } from "effect";
import { Digest } from "effect/crypto";
import { SqlClient } from "effect/sql";
import sharp from "sharp";
import { BookId } from "../shared/library.ts";
import { Catalog, LibraryError } from "./catalog.ts";
import { epubThumbnail, pdfThumbnail } from "./extract.ts";
import { verifyEdition } from "./ocr.ts";
import { stamp } from "./files.ts";
import { bookplate } from "./bookplate.ts";

const edge = S.Number.check(S.isBetween({ minimum: 0, maximum: 1 }));
const label = S.Trim.check(S.isMinLength(1), S.isMaxLength(250));
export const CoverRecipe = S.Struct({
  source: S.Literals(["page", "edition", "title", "reset"]),
  donor: S.optionalKey(BookId),
  page: S.optionalKey(S.Int.check(S.isGreaterThan(0))),
  crop: S.optionalKey(S.Tuple([edge, edge, edge, edge])),
  rotate: S.optionalKey(S.Literals([90, 180, 270])),
  title: S.optionalKey(label),
  author: S.optionalKey(S.Trim.check(S.isMaxLength(180))),
});
export interface CoverRecipe extends S.Schema.Type<typeof CoverRecipe> {}

const invalid = (message: string) => new LibraryError({ message });
const lookup = Effect.fn("Covers.lookup")(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    id: string;
    title: string;
    author: string;
    format: string;
    parts: number;
    cover: number;
    coverKey: string | null;
  }>`
   SELECT * FROM jacketed WHERE id=${id} AND EXISTS(SELECT 1 FROM sources WHERE id=${id} AND active)`;
  if (!row) return yield* invalid("Edition unavailable.");
  return row;
});

export const renderCover = Effect.fn("Covers.render")(function* (
  id: string,
  recipe: CoverRecipe,
) {
  const { source, page = 1, donor, crop, rotate } = recipe;
  const b = yield* lookup(id);
  const c = yield* Catalog;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let input: Uint8Array | undefined;
  if (source === "title") {
    input = yield* Effect.tryPromise(() =>
      bookplate(
        id,
        recipe.title ?? b.title.slice(0, 250),
        recipe.author ?? b.author.slice(0, 180),
      ),
    );
  } else if (source === "edition") {
    if (!donor || donor === id)
      return yield* invalid(
        "Specify another edition with a verified matching jacket.",
      );
    const other = yield* lookup(donor);
    if (!other.cover)
      return yield* invalid("The chosen edition has no jacket.");
    const file = path.join(
      c.dir,
      "covers",
      (other.coverKey ?? other.id) + ".jpg",
    );
    if ((yield* fs.realPath(file)) !== file)
      return yield* invalid("Unavailable jacket.");
    input = yield* fs.readFile(file);
  } else if (source === "page") {
    if (page > b.parts || (b.format === "EPUB" && page !== 1))
      return yield* invalid("Invalid cover page.");
    const { file, before } = yield* verifyEdition(id);
    input =
      b.format === "PDF"
        ? yield* pdfThumbnail(file, page, 2200)
        : yield* epubThumbnail(file);
    if ((yield* stamp(file)) !== before)
      return yield* invalid("The source changed. Refresh the catalog.");
  }
  if (!input) return yield* invalid("No usable artwork found.");
  let image = sharp(input, { limitInputPixels: 40e6 }).autoOrient();
  const {
    autoOrient: { width, height },
  } = yield* Effect.tryPromise(() => image.metadata());
  if (crop) {
    const [left, top, right, bottom] = crop;
    const x = Math.round(left * width),
      y = Math.round(top * height);
    const w = Math.round(right * width) - x,
      h = Math.round(bottom * height) - y;
    if (w < 32 || h < 32)
      return yield* invalid("Use a larger, ordered cover rectangle.");
    image.extract({ left: x, top: y, width: w, height: h });
  }
  // Sharp can move rotations ahead of extraction when resizing. Materialize
  // the selected rectangle so coordinates always refer to the upright source.
  if (rotate) {
    const pixels = yield* Effect.tryPromise(() => image.png().toBuffer());
    image = sharp(pixels).rotate(rotate);
  }
  return yield* Effect.tryPromise(() =>
    image
      .flatten({ background: "white" })
      .resize({
        width: 1120,
        height: 1120,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer({ resolveWithObject: true }),
  );
});

export const repairCover = Effect.fn("Covers.repair")(function* (
  id: string,
  recipe: CoverRecipe,
) {
  const sql = yield* SqlClient.SqlClient;
  if (recipe.source === "reset") {
    yield* lookup(id);
    yield* sql`UPDATE cover_art SET digest=NULL,ratio=NULL,recipe=NULL WHERE id=${id}`;
    return;
  }
  const { data, info } = yield* renderCover(id, recipe);
  const c = yield* Catalog;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const key = yield* Digest.Digest.use((d) =>
    d.digestHex(Digest.sha256, data),
  ).pipe(Effect.provide(Digest.layerWebCrypto));
  const dir = path.join(c.dir, "covers");
  const temp = yield* fs.makeTempFileScoped({
    directory: dir,
    prefix: "jacket-",
  });
  yield* fs.writeFile(temp, data);
  yield* fs.rename(temp, path.join(dir, key + ".jpg"));
  const record = yield* S.encodeEffect(S.fromJsonString(CoverRecipe))(recipe);
  yield* sql`UPDATE cover_art SET digest=${key},ratio=${info.width / info.height},recipe=${record} WHERE id=${id}`;
}, Effect.scoped);
