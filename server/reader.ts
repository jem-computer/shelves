import { load } from "cheerio";
import { Effect, Path, Schema as S } from "effect";
import { ElementName, type Token } from "../shared/reader.ts";
import { archive, epubPackage } from "./extract.ts";

const mime = new Map([
  ["jpg", "jpeg"],
  ["jpeg", "jpeg"],
  ["png", "png"],
  ["webp", "webp"],
  ["gif", "gif"],
]);

// Follow the same spine as indexing. Only resolve declared raster assets in
// the archive, never feed a document-supplied path to a filesystem or network.
export const section = Effect.fn("Reader.section")(function* (
  file: string,
  part: number,
) {
  const path = yield* Path.Path;
  const { files, manifest, spine } = yield* epubPackage(file);
  const name = manifest.get(spine[part - 1]);
  const page = name && files.get(name);
  if (!page) return yield* Effect.fail(new Error("Missing section"));
  const base = path.dirname(name);
  const assets = new Set(manifest.values());
  const requested = new Map<string, number>();
  function image(href: string) {
    try {
      const ref = decodeURIComponent(href.split(/[?#]/)[0]);
      if (/^(?:[a-z][a-z\d+.-]*:|\/)|\\/i.test(ref)) return -1;
      const key = path.join(base, ref);
      if (
        !assets.has(key) ||
        !mime.has(path.extname(key).slice(1).toLowerCase())
      )
        return -1;
      if (!requested.has(key)) requested.set(key, requested.size);
      return requested.get(key)!;
    } catch {
      return -1;
    }
  }
  const allowed = S.is(ElementName);
  const tokens = yield* Effect.try(() => {
    const html = load(new TextDecoder().decode(page));
    html("script, style, template, iframe, noscript").remove();
    const tokens: (typeof Token.Type)[] = [];
    const body = html("body").contents().toArray();
    const walk = (nodes: typeof body) => {
      for (const node of nodes) {
        if (node.type === "text") tokens.push(node.data);
        if (node.type !== "tag") continue;
        const { name, attribs } = node;
        if (name === "image" || name === "img") {
          tokens.push({
            image: image(
              attribs.src ?? attribs.href ?? attribs["xlink:href"] ?? "",
            ),
            alt: attribs.alt ?? "",
          });
          continue;
        }
        if (name === "svg" && !html(node).find("image").length) {
          tokens.push({ image: -1, alt: "Vector graphic" });
        }
        const tag = [
          "section",
          "article",
          "aside",
          "header",
          "footer",
          "main",
          "nav",
        ].includes(name)
          ? "div"
          : name;
        if (allowed(tag)) {
          tokens.push({ open: tag });
          walk(node.children);
          tokens.push({ close: true });
        } else walk(node.children);
      }
    };
    walk(body);
    return tokens;
  });
  const names = new Set(requested.keys());
  const bytes = names.size
    ? yield* archive(file, names)
    : new Map<string, Uint8Array>();
  const images = Array.from(names, (key) => {
    const data = bytes.get(key);
    return data
      ? "data:image/" +
          mime.get(path.extname(key).slice(1).toLowerCase()) +
          ";base64," +
          Buffer.from(data).toString("base64")
      : null;
  });
  return { tokens, images };
});
