import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Effect, Queue, Schema as S, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { Passage, type Book } from "./data.ts";
import { Section } from "../shared/reader.ts";
import { followPosition } from "./position.ts";
import { readWhole, reflow } from "./passage.ts";
import "./reader.css";

export const Settings = S.Struct({ text: S.Boolean, zoom: S.Number });
export const defaults = { text: false, zoom: 100 };
export const Status = S.Struct({ label: S.String, failed: S.Boolean });
const Args = S.Struct({
  id: S.String,
  part: S.Number,
  pdf: S.Boolean,
  text: S.Boolean,
  recovered: S.Boolean,
});

const json = Effect.fn("Reader.json")(function* (path: string) {
  const response = yield* HttpClient.get(
    new URL(path, window.location.href),
  ).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
  return yield* response.json;
}, Effect.provide(FetchHttpClient.layer));

function formatted(root: HTMLElement, section: typeof Section.Type) {
  let parent = root;
  for (const token of section.tokens) {
    if (typeof token === "string") parent.append(token);
    else if ("open" in token) {
      const el = document.createElement(token.open);
      parent.append(el);
      parent = el;
    } else if ("close" in token) {
      if (parent !== root) parent = parent.parentElement!;
    } else {
      const url = section.images[token.image];
      const fallback = token.alt || "Image unavailable in preview";
      if (!url) parent.append("[" + fallback + " · See original EPUB]");
      else {
        const image = new Image();
        image.alt = token.alt;
        image.onerror = () => image.replaceWith(fallback);
        image.src = url;
        parent.append(image);
      }
    }
  }
}

const display = Effect.fn("Reader.display")(function* (
  root: HTMLElement,
  { id, part, pdf, text, recovered }: typeof Args.Type,
) {
  const query = "?id=" + id + "&part=" + part;
  const layout = "/api/layout" + query;
  if (!text && pdf) {
    const image = new Image();
    image.alt = (recovered ? "Recovered" : "Original") + " PDF page " + part;
    image.src = layout;
    yield* Effect.tryPromise(() => image.decode());
    root.replaceChildren(image);
    return image.alt;
  }
  if (!text) {
    const section = yield* json(layout).pipe(
      Effect.flatMap(S.decodeUnknownEffect(Section)),
    );
    formatted(root, section);
    if (!root.textContent?.trim() && !root.querySelector("img"))
      root.append("No preview for this section. See the original EPUB.");
    return "Formatted EPUB preview";
  }
  const p = yield* readWhole(id, part, (offset) =>
    json("/api/read" + query + "&offset=" + offset).pipe(
      Effect.flatMap(S.decodeUnknownEffect(Passage)),
    ),
  );
  const { heading, body, footer } = reflow(p.text, pdf, p.title);
  function furniture(value: string) {
    const el = document.createElement("div");
    el.className = "reader-folio";
    el.textContent = value;
    root.append(el);
  }
  if (heading) furniture(heading);
  for (const block of body) {
    const el = document.createElement("p");
    el.textContent = block;
    root.append(el);
  }
  if (footer) furniture(footer);
  if (!p.text)
    root.append(
      "No indexed text here. Switch to the " +
        (pdf ? "page" : "formatted") +
        " view to see the artwork.",
    );
  return p.engine
    ? "OCR text" +
        (p.confidence === null
          ? ""
          : " · " + Math.round(100 * p.confidence) + "% confidence")
    : "Extracted text" + (pdf ? " · Reading order may differ" : "");
});

const Surface = Mount.makeStream(
  "Reader.Surface",
  { args: Args },
  (root: HTMLDivElement, params) =>
    Stream.callback<typeof Status.Type>(
      Effect.fnUntraced(function* (queue) {
        const result = yield* display(root, params).pipe(
          Effect.match({
            onSuccess: (label) => ({ label, failed: false }),
            onFailure: () => ({
              label: params.text
                ? "Couldn’t load the full text."
                : "Preview unavailable. Try the extracted text or get the original.",
              failed: true,
            }),
          }),
        );
        if (!result.failed) {
          yield* Effect.acquireRelease(
            Effect.sync(() => followPosition(root, JSON.stringify(params))),
            (stop) => Effect.sync(stop),
          );
        }
        Queue.offerUnsafe(queue, result);
      }),
    ),
);

export function reader<Msg>(
  h: Html.H<Msg>,
  book: Book,
  part: number,
  settings: typeof Settings.Type,
  status: typeof Status.Type | null,
  attempt: number,
  actions: {
    turn: (part: number) => Msg;
    change: (settings: typeof Settings.Type) => Msg;
    loaded: (status: typeof Status.Type) => Msg;
    retry: Msg;
  },
  note: string,
) {
  const pdf = book.format === "PDF";
  const unit = pdf ? "page" : "section";
  const location = (pdf ? "Page " : "Section ") + part + " of " + book.parts;
  const { text, zoom } = settings;
  const params = {
    id: book.id,
    part,
    pdf,
    text,
    recovered: book.expected !== null,
  };
  const mode = (value: boolean, label: string) =>
    h.button
      .attrs({ "aria-pressed": String(text === value) })
      .on("click", () =>
        value === text ? undefined : actions.change({ text: value, zoom: 100 }),
      )
      .children(label);
  return [
    h.nav
      .class("reader-nav")
      .attr("aria-label", "Reading controls")
      .children(
        h.div.class("reader-turn").children(
          h.button
            .attr("aria-label", "Previous " + unit)
            .disabled(!status || part <= 1)
            .on("click", actions.turn(part - 1))
            .children("‹"),
          h.label.children(
            pdf ? "Page " : "Section ",
            h.input
              .attrs({
                type: "number",
                inputmode: "numeric",
                min: "1",
                max: String(book.parts),
                "aria-label": "Go to " + unit,
                style:
                  "width:" + Math.max(3, String(book.parts).length + 1) + "ch",
              })
              .disabled(!status)
              .key(book.id + "-" + part + "-" + attempt)
              .attr("value", String(part))
              .on("change", ({ value }) => {
                const target = Number(value);
                return actions.turn(
                  Number.isInteger(target) &&
                    target >= 1 &&
                    target <= book.parts
                    ? target
                    : part,
                );
              }),
            " of " + book.parts,
          ),
          h.span
            .class("reader-hidden")
            .attr("aria-live", "polite")
            .children(location),
          h.button
            .attr("aria-label", "Next " + unit)
            .disabled(!status || part >= book.parts)
            .on("click", actions.turn(part + 1))
            .children("›"),
        ),
        h.div
          .class("reader-mode")
          .children(
            mode(
              false,
              pdf ? (params.recovered ? "Recovered" : "Original") : "Formatted",
            ),
            mode(true, "Text"),
          ),
        h.div.class("reader-zoom").children(
          h.button
            .attr("aria-label", "Zoom out")
            .disabled(zoom <= 75)
            .on("click", actions.change({ ...settings, zoom: zoom - 25 }))
            .children("−"),
          h.button
            .attr("aria-label", "Reset zoom")
            .on("click", actions.change({ ...settings, zoom: 100 }))
            .children(zoom + "%"),
          h.button
            .attr("aria-label", "Zoom in")
            .disabled(zoom >= 250)
            .on("click", actions.change({ ...settings, zoom: zoom + 25 }))
            .children("+"),
        ),
      ),
    h.article
      .key(JSON.stringify([params, attempt]))
      .class("reader-scroll", pdf && !text && "reader-page")
      .attrs({
        tabindex: "0",
        "aria-label": location,
        "aria-busy": String(!status),
        style: "--scale:" + zoom / 100,
      })
      .children(
        note &&
          h.blockquote.children(
            h.strong(
              book.sender + " · " + (pdf ? "Page " : "Section ") + book.part,
            ),
            note,
          ),
        h.div
          .class(
            "reader-status",
            !!status && !status.failed && pdf && !text && "reader-hidden",
          )
          .attr("role", "status")
          .children(
            status?.label ?? "Loading " + unit + "…",
            status?.failed &&
              h.button.on("click", actions.retry).children("Retry"),
          ),
        h.div
          .class("reader-body")
          .onMount(Surface(params).pipe(Mount.map(actions.loaded))),
      ),
  ];
}
