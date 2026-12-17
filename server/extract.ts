import { load } from "cheerio";
import { Bytes, Effect, FileSystem, Path, Schema as S, Stream } from "effect";
import { Xml, Zip } from "effect/encoding";
import { ChildProcess } from "effect/process";
import sharp from "sharp";
import { outline } from "./research.ts";

class ExtractionError extends S.TaggedError<ExtractionError>()(
  "ExtractionError",
  {
    message: S.String,
  },
) {}
const MiB = 1024 * 1024;
const utf8 = new TextDecoder();

const poppler = Effect.fn("Extract.poppler")(
  function* (program: string, args: string[]) {
    const child = yield* ChildProcess.make(program, args, {
      stdin: "ignore",
      stderr: "ignore",
    });
    let size = 0;
    const chunks = yield* child.stdout.pipe(
      Stream.tap((chunk) =>
        (size += chunk.byteLength) > 64 * MiB
          ? Effect.fail(
              new ExtractionError({ message: "PDF output too large" }),
            )
          : Effect.void,
      ),
      Stream.runCollect,
    );
    if ((yield* child.exitCode) !== 0)
      return yield* new ExtractionError({ message: program + " failed" });
    return Bytes.concat(chunks);
  },
  Effect.scoped,
  Effect.timeout("2 minutes"),
);

export const pdfThumbnail = (file: string, page: number, size: number) =>
  poppler("pdftoppm", [
    "-f",
    String(page),
    "-singlefile",
    "-scale-to",
    String(size),
    "-png",
    file,
  ]);

const pdf = Effect.fn("Extract.pdf")(function* (path: string) {
  const info = utf8.decode(yield* poppler("pdfinfo", [path]));
  const stdout = utf8.decode(
    yield* poppler("pdftotext", ["-enc", "UTF-8", path, "-"]),
  );
  const pages = stdout.split("\f");
  if (pages.at(-1) === "") pages.pop();
  const cover = yield* pdfThumbnail(path, 1, 1080).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  return {
    chapters: (yield* outline(path)).filter((ch) => ch.part <= pages.length),
    title: info.match(/^Title:[ \t]*(.+)$/m)?.[1],
    author: info.match(/^Author:[ \t]*(.+)$/m)?.[1],
    parts: pages.map((text, i) => ({ text, label: "Page " + (i + 1) })),
    cover,
  };
});

// Zip.decode is sequential. Drain even discarded bodies under the same limits,
// including entries with no declared size until the trailing data descriptor.
const isCover = (name: string) =>
  /(?:^|[\/_.-])cover\.(?:jpe?g|png|webp)$/i.test(name);
export const archive = Effect.fn("Extract.archive")(function* (
  file: string,
  image?: string | ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const files = new Map<string, Uint8Array>();
  // A large photo book can have hundreds of megabytes of already compressed
  // artwork. Allow that work only in proportion to the compressed file size.
  const maxInflated = Math.min(
    640 * MiB,
    Math.max(160 * MiB, Number((yield* fs.stat(file)).size) * 4),
  );
  let total = 0,
    retained = 0;
  let foundCover = false;
  let entries = 0;
  yield* fs.stream(file).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.runForEach(({ header, body }) =>
      Effect.gen(function* () {
        const name = header.path;
        if (
          /^(?:\/|[a-z]:)|\\|(?:^|\/)\.\.(?:\/|$)/i.test(name) ||
          files.has(name)
        )
          return yield* new ExtractionError({
            message: "Invalid EPUB entry path",
          });
        const markup = /\.(?:xml|opf|ncx|x?html?)$/i.test(name);
        const keep =
          header.type === "File" &&
          (image !== undefined
            ? typeof image === "string"
              ? name === image
              : image.has(name)
            : markup || (!foundCover && isCover(name)));
        const limit = Math.min(
          32 * MiB,
          maxInflated - total,
          keep ? 160 * MiB - retained : Infinity,
        );
        if (++entries > 65535 || (header.size ?? 0) > limit)
          return yield* new ExtractionError({ message: "EPUB too large" });
        let size = 0;
        const chunks: Uint8Array[] = [];
        yield* Stream.runForEach(body, (chunk) => {
          size += chunk.byteLength;
          if (size > limit)
            return Effect.fail(
              new ExtractionError({ message: "EPUB too large" }),
            );
          if (keep) chunks.push(chunk);
          return Effect.void;
        });
        total += size;
        if (keep) {
          if (!markup) foundCover = true;
          retained += size;
          files.set(name, Bytes.concat(chunks));
        }
      }),
    ),
  );
  return files;
});

const xml = (bytes: Uint8Array) =>
  Stream.make(bytes).pipe(Stream.pipeThroughChannel(Xml.decode()));
const localName = (name: string) => name.slice(name.lastIndexOf(":") + 1);

// An EPUB navigation link may target an anchor inside a spine item. Preserve
// the publisher's labels, but cite only the section we can actually reopen.
function navigation(
  path: Path.Path,
  files: Map<string, Uint8Array>,
  name: string,
  spine: readonly string[],
) {
  const bytes = files.get(name);
  if (!bytes) return [];
  const sections = new Map(spine.map((p, i) => [p, i + 1]));
  const result: { part: number; title: string }[] = [];
  const add = (link: string | undefined, label: string) => {
    if (!link || !label.trim()) return;
    let href: string;
    try {
      href = decodeURIComponent(link.split("#")[0]);
    } catch {
      return;
    }
    const part = sections.get(
      href ? path.join(path.dirname(name), href) : name,
    );
    if (part)
      result.push({
        part,
        title: label.replace(/\s+/g, " ").trim().slice(0, 180),
      });
  };
  if (/\.ncx$/i.test(name)) {
    const xml = load(utf8.decode(bytes), { xml: true });
    xml("navPoint").each((_, node) => {
      const point = xml(node);
      add(
        point.children("content").attr("src"),
        point.children("navLabel").text(),
      );
    });
  } else {
    const html = load(utf8.decode(bytes));
    html("nav").each((_, node) => {
      const nav = html(node);
      if (
        !nav.attr("epub:type")?.split(/\s+/).includes("toc") &&
        nav.attr("role") !== "doc-toc"
      )
        return;
      nav
        .find("a[href]")
        .each((_, a) => add(html(a).attr("href"), html(a).text()));
    });
  }
  return result;
}

// EPUB container and package are XML. Chapter content also comes as loose HTML,
// so use an HTML parser there to tolerate fragments, entities and missing end tags.
export const epubPackage = Effect.fn("Extract.epubPackage")(function* (
  file: string,
) {
  const path = yield* Path.Path;
  const files = yield* archive(file);
  const container = files.get("META-INF/container.xml");
  if (!container)
    return yield* new ExtractionError({ message: "EPUB container missing" });
  let opf = "";
  yield* Stream.runForEach(xml(container), (event) =>
    Effect.sync(() => {
      if (event._tag === "StartElement" && localName(event.name) === "rootfile")
        opf ||= event.attributes["full-path"];
    }),
  );
  const pkg = files.get(opf);
  if (!pkg)
    return yield* new ExtractionError({ message: "EPUB package missing" });
  const manifest = new Map<string, string>();
  const spine: string[] = [];
  const stack: string[] = [];
  let nav = "",
    ncx = "",
    coverId = "cover",
    title = "",
    author = "";
  yield* Stream.runForEach(xml(pkg), (event) =>
    Effect.gen(function* () {
      const parent = stack.at(-1);
      if (event._tag === "EndElement") stack.pop();
      if (event._tag === "Text") {
        if (parent === "title" && !title) title = event.text;
        if (parent === "creator" && !author) author = event.text;
      }
      if (event._tag !== "StartElement") return;
      const name = localName(event.name);
      stack.push(name);
      const attrs = event.attributes;
      if (name === "meta" && attrs.name === "cover") coverId = attrs.content;
      if (parent === "manifest" && name === "item") {
        const href = yield* Effect.try(() =>
          decodeURIComponent((attrs.href ?? "").split("#")[0]),
        );
        const target = path.join(path.dirname(opf), href);
        manifest.set(attrs.id, target);
        if (attrs.properties?.split(/\s+/).includes("nav")) nav = target;
        if (/\.ncx$/i.test(target)) ncx = target;
        if (attrs.properties?.split(/\s+/).includes("cover-image"))
          coverId = attrs.id;
      }
      if (parent === "spine" && name === "itemref") spine.push(attrs.idref);
    }),
  );
  return { files, manifest, spine, title, author, nav, ncx, coverId };
});

const epub = Effect.fn("Extract.epub")(function* (file: string) {
  const path = yield* Path.Path;
  const { files, manifest, spine, title, author, nav, ncx, coverId } =
    yield* epubPackage(file);
  const assets = new Set(manifest.values());
  const parts = yield* Effect.forEach(spine, (id, i) =>
    Effect.gen(function* () {
      const page = files.get(manifest.get(id) ?? "");
      if (!page)
        return yield* new ExtractionError({
          message: "Missing EPUB section " + (i + 1),
        });
      return yield* Effect.try(() => {
        const html = load(utf8.decode(page));
        html("script,style,noscript").remove();
        html("p,div,br,li,h1,h2,h3").append("\n\n");
        const heading =
          html("h1,h2,h3").first().text().trim() || html("title").text().trim();
        return {
          images: html("body img,body image")
            .toArray()
            .flatMap((node) => {
              const el = html(node);
              const href =
                el.attr("src") ?? el.attr("href") ?? el.attr("xlink:href");
              if (
                !href ||
                /^(?:[a-z][a-z\d+.-]*:|[\/\\])/i.test(href) ||
                !/\.(?:jpe?g|png|webp)$/i.test(href)
              )
                return [];
              const base = path.dirname(manifest.get(id) ?? "");
              let resource;
              try {
                resource = path.join(base, decodeURIComponent(href));
              } catch {
                return [];
              }
              return assets.has(resource) ? [resource] : [];
            }),
          text: html("body").text(),
          label:
            "Section " +
            (i + 1) +
            (heading ? " · " + heading.slice(0, 120) : ""),
        };
      });
    }),
  );
  const coverName = manifest.get(coverId);
  let cover =
    coverName && /\.(?:jpe?g|png|webp)$/i.test(coverName)
      ? files.get(coverName)
      : undefined;
  // EPUBs can name the jacket arbitrarily. Re-read just that entry when the
  // package points somewhere other than the usual cover image.
  if (!cover && coverName && /\.(?:jpe?g|png|webp)$/i.test(coverName)) {
    cover = (yield* archive(file, coverName)).get(coverName);
  }
  cover ??= [...files].find(([name]) => isCover(name))?.[1];
  const sections = spine.map((id) => manifest.get(id) ?? "");
  let chapters = navigation(path, files, nav, sections);
  if (!chapters.length) chapters = navigation(path, files, ncx, sections);
  if (!chapters.length)
    chapters = parts.map(({ label }, i) => ({
      part: i + 1,
      title: label.split(" · ").slice(1).join(" · ") || label,
    }));
  return { title, author, parts, cover, chapters };
});

// Resolve an image-only spine section entirely inside the EPUB. ZIP paths
// never become filenames on the host, and remote links are never fetched.
export const spineImages = Effect.fn("Extract.spineImages")(function* (
  file: string,
  parts: readonly number[],
) {
  const book = yield* epub(file);
  const requested = parts.map((part) => book.parts[part - 1]?.images ?? []);
  if (requested.some((images) => images.length > 16))
    return yield* new ExtractionError({
      message: "Too many images in this section",
    });
  const assets = yield* archive(file, new Set(requested.flat()));
  return requested.map((images) =>
    images
      .map((name) => assets.get(name))
      .filter((bytes) => bytes !== undefined),
  );
});

export const epubThumbnail = Effect.fn("Extract.epubThumbnail")(function* (
  file: string,
) {
  return (yield* epub(file)).cover;
});

export const extract = Effect.fn("Extract.book")(function* (file: string) {
  const path = yield* Path.Path;
  const ext = path.extname(file);
  const format = ext.slice(1).toUpperCase();
  const data = yield* format === "PDF" ? pdf(file) : epub(file);
  if (!data.parts.length)
    return yield* new ExtractionError({ message: "No pages" });
  const image = data.cover;
  const cover = image
    ? yield* Effect.tryPromise(() =>
        sharp(image, { limitInputPixels: 40e6 })
          .autoOrient()
          .resize({
            height: 900,
            width: 1080,
            fit: "inside",
            withoutEnlargement: true,
          })
          .flatten({ background: "white" })
          .jpeg({ quality: 89 })
          .toBuffer(),
      ).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  return {
    title: data.title?.trim() || path.basename(file, ext),
    author: data.author?.trim() || "",
    format,
    chapters: data.chapters,
    cover,
    parts: data.parts.map((p) => ({
      ...p,
      text: p.text
        .replace(/\0/g, "")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    })),
  };
});
