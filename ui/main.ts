import { Command, Mount, Subscription, UiSchema, type View } from "@effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "@effect/ui/html";
import {
  Array as Arr,
  Effect,
  Layer,
  Queue,
  Schema as S,
  Stream,
} from "effect";
import {
  Edit,
  Activity,
  Book,
  Catalog,
  blank,
  catalogQuery,
  Filter,
  jacket,
  pageSize,
  search,
} from "./data.ts";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { RoomCatalog, RoomWork } from "../shared/room-catalog.ts";
import { Health, Details } from "../shared/library.ts";
import "./style.css";
import { reader, Settings, defaults, Status } from "./reader.ts";

const Directory = S.Array(
  S.Struct({ id: S.String, section: S.String, range: S.String }),
);
const reading = "Reading table";
const agents = "For agents";
const Notes = S.Record(S.String, S.String);
const Model = S.Struct({
  loadedFor: S.String,
  expanded: S.Array(S.String),
  activity: Activity,
  ...Filter.fields,
  catalog: S.NullOr(Catalog),
  list: S.Boolean,
  room: S.Boolean,
  directory: Directory,
  nearby: S.Array(RoomWork),
  visit: S.Number,
  target: S.String,
  layoutVersion: S.Number,
  requested: S.String,
  pin: S.String,
  info: S.NullOr(Details),
  grouping: S.Boolean,
  matchQuery: S.String,
  matchOffset: S.Number,
  matches: S.NullOr(S.Array(Book)),
  drafts: S.Record(
    S.String,
    S.Struct({
      part: S.Number,
      settings: Settings,
      notes: Notes,
      originalNotes: Notes,
      desk: S.String,
    }),
  ),
  reporting: S.Boolean,
  health: S.NullOr(Health),
  selected: S.NullOr(Book),
  status: S.NullOr(Status),
  attempt: S.Number,
  part: S.Number,
  settings: Settings,
  notes: Notes,
  originalNotes: Notes,
  feedback: S.String,
  manualCopy: S.Boolean,
  desk: S.String,
  creating: S.Boolean,
  revision: S.Number,
  notice: S.String,
  error: S.String,
});
const M = UiSchema.TaggedEnum({
  ToggleFolder: { path: S.String },
  Browsed: { table: S.String, subject: S.String },
  Searched: { q: S.String },
  Paged: { offset: S.Number },
  Loaded: { catalog: Catalog, key: S.String },
  Failed: { error: S.String, key: S.optionalKey(S.String) },
  Layout: { list: S.Boolean },
  Walked: { room: S.Boolean },
  Picked: {
    book: Book,
    info: S.optionalKey(Details),
    editionIds: S.optionalKey(S.Array(S.String)),
  },
  Locate: { id: S.String, shelf: S.optionalKey(S.Boolean) },
  Directory: { directory: Directory },
  Here: { nearby: S.Array(RoomWork) },
  Described: { info: Details },
  Manage: {},
  FindMatch: { q: S.String, offset: S.Number },
  Matches: { books: S.Array(Book) },
  Report: {},
  Reported: { health: Health },
  Turned: { part: S.Number },
  Adjusted: { settings: Settings },
  Displayed: { status: Status },
  Retried: {},
  Closed: {},
  Backdrop: {},
  Edited: { note: S.String },
  Targeted: { desk: S.String },
  Copy: { reference: S.String },
  Copied: { reference: S.String, ok: S.Boolean },
  TableFailed: { id: S.String, table: S.String },
  Creating: {},
  Saved: { edit: Edit },
  Changed: { edit: Edit },
  Refresh: {},
  Cleared: {},
  Visited: { activity: Activity },
});
const closed = {
  drafts: {},
  grouping: false,
  matches: null,
  matchQuery: "",
  matchOffset: 0,
  info: null,
  reporting: false,
  health: null,
  selected: null,
  status: null,
  attempt: 0,
  part: 1,
  settings: defaults,
  creating: false,
  notes: {},
  originalNotes: {},
  feedback: "",
  manualCopy: false,
  desk: "",
};
const hasDraft = (m: typeof Model.Type) => {
  if (m.creating) return m.desk !== "";
  if (!m.selected) return false;
  const edited = ({ notes, originalNotes }: (typeof m.drafts)[string]) =>
    Object.entries(notes).some(
      ([table, text]) => text !== (originalNotes[table] ?? ""),
    );
  // The live fields supersede the snapshot when revisiting an edition.
  return (
    edited(m) ||
    Object.entries(m.drafts).some(
      ([id, draft]) => id !== m.selected?.id && edited(draft),
    )
  );
};
// The native backdrop and empty space inside both target the dialog.
const backdropAt = (e: MouseEvent) => {
  const dialog = e.target;
  if (!(dialog instanceof HTMLDialogElement) || e.button !== 0) return null;
  const { left, top, right, bottom } = dialog.getBoundingClientRect();
  return e.clientX < left ||
    e.clientX >= right ||
    e.clientY < top ||
    e.clientY >= bottom
    ? dialog
    : null;
};
// Listen across openings so even a click immediately after showModal is seen.
const dialogEvents = Subscription.make("dialogEvents", null, () =>
  Stream.callback<typeof M.Type>(
    Effect.fnUntraced(function* (queue) {
      const controller = new AbortController();
      yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
      const options = { capture: true, signal: controller.signal };
      let pressed: HTMLDialogElement | null = null;
      const start = (e: PointerEvent) => {
        pressed = e.isPrimary ? backdropAt(e) : null;
      };
      const reset = () => {
        pressed = null;
      };
      const click = (e: MouseEvent) => {
        // WebKit doesn't focus clicked buttons. Give showModal a return target.
        if (e.target instanceof Element)
          e.target
            .closest<HTMLElement>('[aria-haspopup="dialog"]')
            ?.focus({ preventScroll: true });
        if (pressed && e.detail > 0 && backdropAt(e) === pressed)
          Queue.offerUnsafe(queue, M.Backdrop());
        reset();
      };
      window.addEventListener("pointerdown", start, options);
      window.addEventListener("pointercancel", reset, options);
      window.addEventListener("click", click, options);
    }),
  ),
);
const isEditionEdit = (edit: typeof Edit.Type) =>
  edit.action === "group" || edit.action === "separate";
const request = Effect.fn("Library.request")(function* (
  path: string,
  edit?: typeof Edit.Type,
) {
  const url = new URL(path, window.location.href);
  const req = edit
    ? yield* HttpClientRequest.post(url).pipe(
        HttpClientRequest.schemaBodyJson(Edit)(edit),
      )
    : HttpClientRequest.get(url);
  const response = yield* HttpClient.execute(req).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );
  return yield* response.json;
}, Effect.provide(FetchHttpClient.layer));
class Change extends Command.Service<Change>()("Change", {
  args: { edit: Edit },
  success: M,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ edit }) =>
      request(isEditionEdit(edit) ? "/api/editions" : "/api/table", edit).pipe(
        Effect.flatMap(
          S.decodeUnknownEffect(S.Struct({ ok: S.Literal(true) })),
        ),
        Effect.match({
          onSuccess: () => M.Changed({ edit }),
          onFailure: () =>
            edit.action === "pull" || edit.action === "remove"
              ? M.TableFailed({ id: edit.id, table: edit.table })
              : M.Failed({
                  error: isEditionEdit(edit)
                    ? "Couldn’t change the group. Refresh and try again."
                    : "Couldn’t update the table. Check the connection.",
                }),
        }),
      ),
    ),
  );
}
class CopyReference extends Command.Service<CopyReference>()("CopyReference", {
  args: { reference: S.String },
  success: M,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ reference }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(reference)).pipe(
        Effect.match({
          onSuccess: () => M.Copied({ reference, ok: true }),
          onFailure: () => M.Copied({ reference, ok: false }),
        }),
      ),
    ),
  );
}
const Room = Mount.makeStream(
  "Room",
  {
    args: {
      visit: S.Number,
      target: S.String,
      pin: S.String,
      activity: Activity,
    },
  },
  (canvas: HTMLCanvasElement, { visit, activity, pin, target }, changes) =>
    Stream.callback<typeof M.Type>(
      Effect.fnUntraced(function* (queue) {
        const emit = (m: typeof M.Type) => Queue.offerUnsafe(queue, m);
        const catalog = yield* request("/api/library-layout").pipe(
          Effect.flatMap(S.decodeUnknownEffect(RoomCatalog)),
          Effect.catch(() =>
            Effect.sync(() => {
              emit(
                M.Failed({ error: "Couldn’t load the books in this room." }),
              );
              return null;
            }),
          ),
        );
        if (!catalog) return;
        if (!catalog.works.length) {
          emit(M.Failed({ error: "There are no books in the library yet." }));
          return;
        }
        const load = Effect.tryPromise(async () => await import("./room.ts"));
        const room = yield* Effect.acquireRelease(
          load.pipe(
            Effect.flatMap((module) =>
              Effect.try(() =>
                module.enter(
                  canvas,
                  catalog,
                  (work) => {
                    canvas.focus({ preventScroll: true });
                    emit(M.Picked(work));
                  },
                  (nearby) => emit(M.Here({ nearby })),
                ),
              ),
            ),
            Effect.catch(() =>
              Effect.sync(() => {
                emit(
                  M.Failed({
                    error: "3D needs WebGL 2. Try opening Shelves on your Mac.",
                  }),
                );
                return null;
              }),
            ),
          ),
          (room) => Effect.sync(() => room?.dispose()),
        );
        if (room) {
          emit(M.Directory({ directory: room.directory }));
          let last = -1;
          const update = (args: {
            visit: number;
            target: string;
            pin: string;
            activity: typeof Activity.Type;
          }) => {
            // Walking and agent updates change the display, never the camera.
            if (last !== args.visit) {
              last = args.visit;
              room.focus(args.target);
              canvas.focus({ preventScroll: true });
            }
            room.follow(args.pin || args.activity?.id);
          };
          update({ visit, pin, activity, target });
          yield* Stream.runForEach(changes, (args) =>
            Effect.sync(() => update(args)),
          ).pipe(Effect.forkScoped);
        }
      }),
    ),
);
const icons = import.meta.glob<string>(
  "/node_modules/lucide-static/icons/{library,book-open,inbox,send,plus,lamp-desk,search,layout-grid,list,door-open,x,chevron-left,chevron-right,chevron-down,download,refresh-cw,bookmark,check,monitor,arrow-left,book-marked,book-copy}.svg",
  { eager: true, query: "?url", import: "default" },
);
const icon = (h: Html.H<typeof M.Type>, name: string) =>
  h.i.class("icon").attrs({
    "aria-hidden": "true",
    style:
      "--icon:url(" +
      JSON.stringify(
        icons["/node_modules/lucide-static/icons/" + name + ".svg"],
      ) +
      ")",
  });
const titleFor = (s: string) =>
  (s.split("/").at(-1) ?? s).replace(/^\d+[.\d]*[\s_-]+/, "");
const location = (b: Book) =>
  b.format === "PDF" ? "Page " + b.part : "Section " + b.part;
const Def = Html.component({ name: "Shelves", model: Model, message: M });
const cover = Def.fragment((h, b: Book, stacked: boolean = false) =>
  h.span
    .class("binding", stacked && "stacked")
    .attr("style", "--ratio:" + (b.coverRatio || 0.69))
    .children(
      b.cover
        ? h.img.attrs({
            src: jacket(b),
            alt: "",
            loading: "lazy",
            draggable: "false",
          })
        : h.span.class("cloth").children(b.title, h.small(b.author)),
      stacked &&
        h.span
          .class("edition-count")
          .children(icon(h, "book-copy"), String(b.editionCount)),
    ),
);
const sidebar = Def.fragment((h, m: typeof Model.Type) => {
  const cat = m.catalog;
  // A sibling like "500 Nature Studies" can sort before "500 Nature/Field guides".
  const sections = Arr.groupBy(
    cat?.folders ?? [],
    ({ name }) => name.split("/", 1)[0] + "/",
  );
  const folders = Object.values(sections).flat();
  const parents = new Set(
    folders
      .filter((f) => f.name.includes("/"))
      .map((f) => f.name.slice(0, f.name.lastIndexOf("/"))),
  );
  const wings = new Set(
    [...parents].filter(
      (name) =>
        /^\d00\s/.test(name) && !cat?.subjects.some((s) => s.name === name),
    ),
  );
  const nav = (name: string, label: string, glyph: string, n: number) =>
    h.button
      .class("nav", m.table === name && !m.subject && "active")
      .on("click", M.Browsed({ table: name, subject: "" }))
      .children(
        icon(h, glyph),
        h.span(label),
        h.small
          .class(name === "For you" && n > 0 && "badge")
          .children(String(n)),
      );
  const count = (name: string) =>
    cat?.tables.find((t) => t.name === name)?.n ?? 0;
  return h.aside.class("sidebar").children(
    h.div
      .class("brand")
      .children(h.img.attrs({ src: "/mark.svg", alt: "" }), "Shelves"),
    h.nav.children(
      nav("", "All books", "library", cat?.count ?? 0),
      nav("For you", "Left for you", "inbox", count("For you")),
      nav("For agents", "For agents", "send", count("For agents")),
      h.h3.children(
        "Tables",
        cat &&
          !cat.readOnly &&
          h.button
            .class("tiny")
            .attr("aria-label", "New table")
            .attr("aria-haspopup", "dialog")
            .on("click", M.Creating())
            .children(icon(h, "plus")),
      ),
      cat?.tables
        .filter((t) => !["For agents", "For you"].includes(t.name))
        .map((t) =>
          nav(
            t.name,
            t.name,
            t.name === "Reading table" ? "lamp-desk" : "book-open",
            t.n,
          ),
        ),
      h.h3("Subjects"),
      folders.flatMap<View.Content<typeof M.Type>>(({ name, n }) => {
        const parts = name.split("/");
        const wing = parts.length === 1 && wings.has(name);
        const start = wings.has(parts[0]) ? 1 : 0;
        for (let i = start + 1; i < parts.length; i++) {
          if (!m.expanded.includes(parts.slice(0, i).join("/"))) return [];
        }
        const label = wing ? name : titleFor(name) || parts[parts.length - 1];
        const selected = m.subject === name;
        const button = h.button
          .key(name)
          .class("nav", wing ? "wing" : "topic", wing && selected && "active")
          .attrs({ title: name, "aria-current": String(selected) })
          .on("click", M.Browsed({ table: "", subject: name }))
          .children(h.span(label), h.small(String(n)));
        if (wing) return [button];
        const depth = parts.length - start - 1;
        const open = m.expanded.includes(name);
        const childSelected = m.subject.startsWith(name + "/");
        return [
          h.div
            .key(name)
            .class(
              "branch",
              depth > 0 && "nested",
              selected && "active",
              childSelected && "ancestor",
            )
            .attr("style", "--depth:" + Math.min(depth, 4))
            .children(
              parents.has(name)
                ? h.button
                    .class("fold")
                    .attrs({
                      "aria-label": (open ? "Collapse " : "Expand ") + label,
                      "aria-expanded": String(open),
                    })
                    .on("click", M.ToggleFolder({ path: name }))
                    .children(icon(h, open ? "chevron-down" : "chevron-right"))
                : h.i.class("leaf"),
              button,
            ),
        ];
      }),
    ),
    h.footer.children(
      h.button
        .class("stats")
        .on("click", M.Report())
        .attr("aria-label", "Library health")
        .attr("aria-haspopup", "dialog")
        .children(
          icon(h, "monitor"),
          h.div.children(
            h.strong(cat?.demo ? "Demo library" : "Library health"),
            h.span(
              !cat?.online
                ? "Offline catalog"
                : cat.readOnly
                  ? "Read-only catalog"
                  : cat.remote
                    ? "Remote catalog"
                    : "Local catalog",
            ),
          ),
        ),
      h.button
        .class("tiny")
        .attr("aria-label", "Refresh library")
        .on("click", M.Refresh())
        .children(icon(h, "refresh-cw")),
    ),
  );
});
const extent = (b: Book) =>
  b.parts +
  (b.format === "PDF"
    ? b.parts === 1
      ? " page"
      : " pages"
    : b.parts === 1
      ? " section"
      : " sections");
const matchLimit = 12;
const manage = Def.fragment((h, m: typeof Model.Type, b: Book) => {
  const current = m.info?.editions ?? [];
  const choices = m.matches
    ?.slice(0, matchLimit)
    .filter((candidate) => !current.some((item) => item.id === candidate.id));
  const page = (offset: number) => M.FindMatch({ q: m.matchQuery, offset });
  const row = (book: Book, linked: boolean) =>
    h.div
      .class("edition-row")
      .key(book.id)
      .children(
        cover(h, book),
        h.div.children(
          h.strong(book.title),
          h.small(
            [book.author, book.format, extent(book)]
              .filter(Boolean)
              .join(" · "),
          ),
          h.small(book.subject),
        ),
        (!linked || current.length > 1) &&
          h.button
            .class(linked ? "plain" : "primary")
            .disabled(h.isRunning(Change))
            .on(
              "click",
              M.Saved({
                edit: linked
                  ? { action: "separate", id: book.id }
                  : { action: "group", id: b.id, other: book.id },
              }),
            )
            .children(
              linked
                ? "Separate"
                : book.editionCount > 1
                  ? "Group all " + book.editionCount
                  : "Group",
            ),
      );
  return h.section.class("manage").children(
    h.button
      .class("back")
      .on("click", M.Manage())
      .children(icon(h, "arrow-left"), "Back to book"),
    h.h2("Group editions"),
    h.p(
      "Keep one cover on the shelf. Each edition keeps its own file, place and notes.",
    ),
    current.map((item) => row(item, true)),
    h.h3("Find another edition"),
    h.input
      .attrs({
        "aria-label": "Find another edition",
        placeholder: "Search by title or author",
        maxlength: "250",
        type: "search",
      })
      .value(m.matchQuery)
      .on("input", ({ value }) => M.FindMatch({ q: value, offset: 0 })),
    choices
      ? choices.length
        ? choices.map((item) => row(item, false))
        : h.p("No other matches. Try fewer words or a different title.")
      : h.p("Searching…"),
    m.matches &&
      (m.matchOffset > 0 || m.matches.length > matchLimit) &&
      h.div.class("pages").children(
        h.button
          .disabled(!m.matchOffset)
          .on("click", page(m.matchOffset - matchLimit))
          .children("Previous"),
        h.button
          .disabled(m.matches.length <= matchLimit)
          .on("click", page(m.matchOffset + matchLimit))
          .children("Next"),
      ),
  );
});
const contents = Def.fragment((h, m: typeof Model.Type, b: Book) => {
  const chapters = m.info?.chapters ?? [];
  if (!chapters.length) return null;
  const unit = b.format === "PDF" ? "Page" : "Section";
  const label = ({ part, endPart }: (typeof chapters)[number]) =>
    endPart > part ? unit + "s " + part + "–" + endPart : unit + " " + part;
  // Older EPUBs use the passage label itself as a heading.
  const heading = (ch: (typeof chapters)[number]) => {
    const title = ch.title.trim();
    const prefix = label(ch);
    if (title === prefix) return "";
    return title.startsWith(prefix + " · ")
      ? title.slice(prefix.length + 3)
      : title;
  };
  // Multiple headings can start on the same page or EPUB spine item.
  const current = chapters.filter(
    (ch) => ch.part <= m.part && m.part <= ch.endPart,
  );
  const active = current.length === 1 ? current[0] : undefined;
  return h.div.class("card-notes").children(
    h.select
      .class("toc")
      .attr("aria-label", "Contents")
      .value("")
      .on("change", ({ value }) =>
        value ? M.Turned({ part: Number(value) }) : undefined,
      )
      .children(
        h.option.attr("value", "").children("Contents · " + chapters.length),
        chapters.map((ch) =>
          h.option
            .attr("value", String(ch.part))
            .children([label(ch), heading(ch)].filter(Boolean).join(" · ")),
        ),
      ),
    active &&
      !!heading(active) &&
      h.div
        .class("current-chapter")
        .children(h.small("Reading · " + label(active)), h.p(heading(active))),
  );
});
const referenceFor = (m: typeof Model.Type) => {
  const p = m.selected;
  if (!p) return "";
  const { title, author, format, id } = p;
  const part = m.part;
  const label = location({ ...p, part });
  return [
    [title, author, format, label].filter(Boolean).join(" · "),
    "read_passage " + JSON.stringify({ id, part, offset: 0 }),
    m.notes[agents]?.trim(),
  ]
    .filter(Boolean)
    .join("\n");
};

const handoff = Def.fragment((h, m: typeof Model.Type, b: Book) => {
  const busy = h.isRunning(Change) || h.isRunning(CopyReference);
  const disabled = busy || !m.status || m.status.failed;
  const desk = m.catalog?.readOnly ? agents : m.desk;
  const sending = desk === agents;
  const text = Object.hasOwn(m.notes, desk) ? m.notes[desk] : "";
  const note = (placeholder: string) =>
    h.textarea
      .attrs({
        "aria-label": m.catalog?.readOnly
          ? "Reference note"
          : sending
            ? "Note for agents"
            : "Table note",
        placeholder,
        maxlength: "1500",
      })
      .disabled(busy)
      .value(text)
      .on("input", ({ value }) => M.Edited({ note: value }));
  const status = h.div.attr("role", "status").children(m.feedback);
  if (m.catalog?.readOnly) {
    const reference = referenceFor(m);
    return h.div
      .class("handoff")
      .children(
        h.p(
          "Read-only · Browse and download here. To save to Reading table or send to agents, copy this reference into an editable session.",
        ),
        note("Optional note to include with the reference…"),
        h.div
          .class("actions")
          .children(
            h.button
              .class("primary")
              .disabled(disabled)
              .on("click", M.Copy({ reference }))
              .children(icon(h, "book-copy"), "Copy reference"),
            status,
          ),
        m.manualCopy &&
          h.textarea
            .attrs({ readonly: "", "aria-label": "Reference to copy manually" })
            .value(reference),
      );
  }
  const save = (table: string, text: string) =>
    M.Saved({
      edit: {
        action: "pull",
        id: b.id,
        table,
        part: m.part,
        note: text.trim(),
      },
    });
  const inside = b.onTables.includes(desk);
  return h.div.class("handoff").children(
    desk
      ? [
          note(
            sending
              ? "What should agents look for in this passage?"
              : "Leave a note with this passage…",
          ),
          h.div.class("actions").children(
            h.button
              .class("tiny")
              .attr("aria-label", "Back to book actions")
              .disabled(busy)
              .on("click", M.Targeted({ desk: "" }))
              .children(icon(h, "arrow-left")),
            h.select
              .attr("aria-label", "Choose a table")
              .disabled(busy)
              .value(desk)
              .on("change", ({ value }) => M.Targeted({ desk: value }))
              .children(
                m.catalog?.tables.map((t) =>
                  h.option.attr("value", t.name).children(t.name),
                ),
              ),
            inside &&
              h.button
                .class("plain")
                .disabled(busy)
                .on(
                  "click",
                  M.Saved({
                    edit: { action: "remove", id: b.id, table: desk },
                  }),
                )
                .children("Remove"),
            h.button
              .class("primary")
              .disabled(disabled || (sending && !text.trim()))
              .on("click", save(desk, text))
              .children(
                icon(h, sending ? "send" : "bookmark"),
                inside ? "Update" : sending ? "Send passage" : "Save",
              ),
          ),
          inside &&
            h.p("Updating replaces the location and note for this edition."),
        ]
      : h.div.class("actions").children(
          h.button
            .class("primary")
            .disabled(disabled)
            .on("click", save(reading, b.readingNote))
            .children(
              icon(h, "bookmark"),
              b.onTables.includes(reading)
                ? "Update Reading table"
                : "Save to Reading table",
            ),
          h.button
            .class("send")
            .disabled(busy)
            .on("click", M.Targeted({ desk: agents }))
            .children(icon(h, "send"), "Send to agents…"),
          h.button
            .class("more")
            .disabled(busy)
            .on("click", M.Targeted({ desk: m.table || reading }))
            .children("More…"),
        ),
    status,
  );
});
const details = Def.fragment((h, m: typeof Model.Type, b: Book) => {
  const editions = m.info?.editions ?? [];
  return h.div.class("details").children(
    h.section.class("book-info").children(
      !!b.cover && cover(h, b),
      h.h2(b.title.trim() || "Untitled"),
      !!b.author.trim() && h.p(b.author),
      editions.length > 1 &&
        h.div
          .class("edition-switch")
          .attrs({ role: "group", "aria-label": "Choose edition" })
          .children(
            editions.map((item) => {
              const same = editions.filter(
                (other) => other.format === item.format,
              );
              const label =
                item.format +
                (same.length > 1 ? " " + (same.indexOf(item) + 1) : "");
              return h.button
                .attrs({
                  "aria-pressed": String(item.id === b.id),
                  title: [item.title, extent(item), item.subject].join(" · "),
                })
                .on("click", () =>
                  item.id === b.id ? undefined : M.Picked({ book: item }),
                )
                .children(label, h.span(extent(item)));
            }),
          ),
      editions.length <= 1 &&
        h.div.class("eyebrow").children(b.format + " · " + extent(b)),
      !!b.subject.trim() && h.small(b.subject),
      h.button
        .class("locate")
        .on("click", M.Locate({ id: b.id }))
        .children(icon(h, "library"), "Find in library"),
      b.expected !== null &&
        h.div.class("recovery").children(
          h.small(
            "Partial recovery · " + b.parts + " of " + b.expected + " pages",
          ),
          h.a
            .class("original")
            .attrs({ href: "/original/" + b.id + "/recovered", download: "" })
            .children(icon(h, "download"), "Get recovered PDF"),
        ),
      h.a
        .class("original")
        .attrs({ href: "/original/" + b.id, download: "" })
        .children(
          icon(h, "download"),
          b.expected !== null
            ? "Get damaged original"
            : "Get original " + b.format,
        ),
      !m.catalog?.readOnly &&
        editions.length > 0 &&
        h.button
          .class("edit-editions")
          .on("click", M.Manage())
          .children(
            icon(h, "book-copy"),
            editions.length > 1 ? "Manage editions" : "Group editions…",
          ),
      contents(h, m, b),
    ),
    h.section.class("reading").children(
      reader(
        h,
        b,
        m.part,
        m.settings,
        m.status,
        m.attempt,
        {
          turn: (part) => M.Turned({ part }),
          change: (settings) => M.Adjusted({ settings }),
          loaded: (status) => M.Displayed({ status }),
          retry: M.Retried(),
        },
        b.note,
      ),
      handoff(h, m, b),
    ),
  );
});
const books = Def.fragment((h, m: typeof Model.Type) => {
  const data = m.catalog;
  if (!data || catalogQuery(m) !== m.loadedFor)
    return h.div.class("empty").children(m.error || "Loading books…");
  const list = m.list || !!m.returnTo || !!m.table;
  const shown = data.books.slice(0, pageSize);
  return h.div
    .class("viewport", !list && "wood")
    .key(m.loadedFor + ":" + list)
    .children(
      !shown.length
        ? h.div.class("empty").children(
            icon(h, "book-open"),
            h.h2(
              m.returnTo
                ? "No matches in the library"
                : m.table
                  ? "This table is empty"
                  : "No books yet",
            ),
            h.p(
              m.returnTo
                ? "Try fewer words or check the spelling."
                : m.table === "For you"
                  ? "An agent can leave you a book here with leave_book."
                  : m.table && data.readOnly
                    ? "Books left on this table will appear here."
                    : m.table
                      ? "Open a book and choose this table to leave a passage."
                      : data.readOnly
                        ? "No books have been indexed yet."
                        : "Index a folder of PDFs and EPUBs to get started.",
            ),
            m.returnTo
              ? h.button
                  .class("primary")
                  .on("click", M.Searched({ q: "" }))
                  .children("Back to browsing")
              : m.table &&
                  h.button
                    .class("primary")
                    .on("click", M.Browsed({ table: "", subject: "" }))
                    .children("All books"),
          )
        : h.div.class(list ? "rows" : "shelves").children(
            shown.map((book, i) =>
              h.button
                .class(list ? "row" : "book")
                .key(book.id)
                .attrs({
                  "aria-haspopup": "dialog",
                  "aria-label":
                    book.title +
                    (book.editionCount > 1
                      ? ", " + book.editionCount + " editions"
                      : ""),
                  title: [
                    book.title,
                    book.author,
                    book.editionCount > 1 && book.editionCount + " editions",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                  style:
                    "--height:" +
                    [100, 92, 96, 100, 90, 97, 94, 100, 91, 95, 94, 98][
                      i % 12
                    ] /
                      100,
                })
                .on("click", M.Picked({ book }))
                .children(
                  cover(h, book, !list && book.editionCount > 1),
                  list
                    ? h.div
                        .class("description")
                        .children(
                          h.h2(book.title),
                          h.small(
                            [
                              book.author,
                              book.subject,
                              book.format,
                              book.editionCount > 1 &&
                                book.editionCount + " editions",
                            ]
                              .filter(Boolean)
                              .join("  ·  "),
                          ),
                          book.note &&
                            h.p
                              .class("note")
                              .children(
                                book.sender +
                                  "  ·  " +
                                  location(book) +
                                  "   —   " +
                                  book.note,
                              ),
                          book.excerpt &&
                            h.p(location(book) + "   —   " + book.excerpt),
                        )
                    : null,
                  list && icon(h, "chevron-right"),
                ),
            ),
          ),
      (m.offset > 0 || data.books.length > pageSize) &&
        h.div.class("pages").children(
          h.button
            .disabled(!m.offset)
            .on("click", M.Paged({ offset: m.offset - pageSize }))
            .children("Previous"),
          h.span(m.offset + 1 + " – " + (m.offset + shown.length)),
          h.button
            .disabled(data.books.length <= pageSize)
            .on("click", M.Paged({ offset: m.offset + pageSize }))
            .children("Next"),
        ),
    );
});
const App = Def.make({
  init: () => ({
    ...blank,
    ...closed,
    expanded: [],
    loadedFor: "",
    catalog: null,
    activity: null,
    room: false,
    directory: [],
    nearby: [],
    layoutVersion: 0,
    visit: 0,
    target: "",
    requested: "",
    pin: "",
    list: false,
    notice: "",
    revision: 0,
    error: "",
  }),
  update: {
    Visited: ($, { activity }) =>
      $.evolve({
        activity,
        revision: (n) => (activity?.verb === "left" ? n + 1 : n),
      }),
    ToggleFolder: ($, { path }) =>
      $.evolve({
        expanded: (xs) =>
          xs.includes(path) ? xs.filter((x) => x !== path) : [...xs, path],
      }),
    Browsed: ($, { table, subject }) =>
      $.evolve({ ...blank, table, subject, notice: "", error: "" }),
    Searched: ($, { q }) => $.evolve({ ...search($.model, q), error: "" }),
    Paged: ($, { offset }) => $.evolve({ offset, error: "" }),
    Loaded: ($, { catalog, key }) =>
      key === catalogQuery($.model)
        ? $.evolve({ catalog, loadedFor: key, error: "" })
        : $.model,
    Failed: ($, { error, key }) =>
      key !== undefined && key !== catalogQuery($.model)
        ? $.model
        : $.evolve({
            error,
            room: false,
            requested: "",
            directory: [],
            nearby: [],
            ...closed,
          }),
    Layout: ($, { list }) => $.evolve({ list }),
    Directory: ($, { directory }) => $.evolve({ directory }),
    Here: ($, { nearby }) => $.evolve({ nearby }),
    Walked: ($, { room }) =>
      $.evolve({
        room,
        error: "",
        requested: "",
        directory: [],
        nearby: [],
        visit: (n) => n + 1,
        pin:
          room && ($.model.returnTo || $.model.table)
            ? ($.model.catalog?.books[0]?.id ?? "")
            : "",
        target:
          room &&
          ($.model.returnTo ||
            $.model.table ||
            $.model.subject ||
            $.model.offset)
            ? ($.model.catalog?.books[0]?.id ?? "")
            : "",
      }),
    Locate: ($, { id, shelf }) =>
      $.evolve({
        ...closed,
        room: true,
        visit: (n) => n + 1,
        pin: shelf ? "" : id,
        target: id,
        requested: "",
        error: "",
      }),
    Described: ($, { info }) =>
      $.evolve({
        info: info.id === $.model.selected?.id ? info : $.model.info,
      }),
    Manage: ($) =>
      $.evolve({
        grouping: !$.model.grouping,
        matchQuery: $.model.selected?.title.slice(0, 250) ?? "",
        matchOffset: 0,
        matches: null,
      }),
    FindMatch: ($, { q, offset }) =>
      $.evolve({ matchQuery: q, matchOffset: offset, matches: null }),
    Matches: ($, { books }) => $.evolve({ matches: books }),
    Picked: ($, { book: clicked, editionIds, info }) => {
      // A cover can stand for an edition absent from the current flat page.
      const { pin } = $.model;
      if (pin !== clicked.id && editionIds?.includes(pin))
        return $.evolve({ requested: pin });
      // Switching formats in the same dialog should never copy a page
      // number or an unfinished handoff into another edition.
      const { selected, part, settings, notes, originalNotes, desk, drafts } =
        $.model;
      const book =
        $.model.catalog?.books.find((b) => b.id === clicked.id) ?? clicked;
      const initial = $.model.catalog?.readOnly
        ? {}
        : {
            [reading]: book.readingNote,
            ...($.model.table && book.sender
              ? { [$.model.table]: book.note }
              : {}),
          };
      return $.evolve({
        ...closed,
        selected: book,
        info: info ?? null,
        requested: "",
        drafts: selected
          ? {
              ...drafts,
              [selected.id]: { part, settings, notes, originalNotes, desk },
            }
          : {},
        ...(drafts[book.id] ?? {
          part: book.part,
          notes: initial,
          originalNotes: initial,
        }),
      });
    },
    Turned: ($, { part }) =>
      $.evolve({
        part,
        status: null,
        feedback: "",
        manualCopy: false,
        attempt: (n) => n + 1,
      }),
    Adjusted: ($, { settings }) =>
      $.evolve({
        settings,
        status: settings.text === $.model.settings.text ? $.model.status : null,
      }),
    Displayed: ($, { status }) => $.evolve({ status }),
    Retried: ($) => $.evolve({ attempt: (n) => n + 1, status: null }),
    Report: ($) => $.evolve({ ...closed, reporting: true }),
    Reported: ($, { health }) => $.evolve({ health }),
    Closed: ($) => $.evolve(closed),
    Backdrop: ($) => $.evolve(hasDraft($.model) ? {} : closed),
    Edited: ($, { note }) =>
      $.evolve({
        notes: (notes) => ({ ...notes, [$.model.desk || agents]: note }),
        feedback: "",
        manualCopy: false,
      }),
    Targeted: ($, { desk }) => $.evolve({ desk, feedback: "" }),
    Copy: ($, { reference }) => $.run(CopyReference.make({ reference })),
    Copied: ($, { reference, ok }) =>
      reference !== referenceFor($.model)
        ? $.model
        : $.evolve({
            feedback: ok
              ? "Reference copied. Nothing was saved or sent."
              : "Clipboard unavailable. Select and copy the text below.",
            manualCopy: !ok,
          }),
    TableFailed: ($, { id, table }) => {
      const feedback =
        "Couldn’t update “" +
        table +
        "”. Check your connection and editing access, then try again.";
      return $.evolve(
        $.model.selected?.id === id ? { feedback } : { error: feedback },
      );
    },
    Creating: ($) => $.evolve({ ...closed, creating: true, desk: "" }),
    Saved: ($, { edit }) =>
      $.model.catalog?.readOnly
        ? $.model
        : $.evolve({ feedback: "", error: "" }).run(Change.make({ edit })),
    Changed: ($, { edit }) => {
      const b = $.model.selected;
      if (edit.action === "pull" && b?.id === edit.id) {
        const table = edit.table;
        const here = $.model.table === table;
        return $.evolve({
          originalNotes: (original) => ({ ...original, [table]: edit.note }),
          notes: (notes) => ({ ...notes, [table]: edit.note }),
          selected: {
            ...b,
            onTables: [...new Set([...b.onTables, table])],
            ...(table === reading ? { readingNote: edit.note } : {}),
            ...(here
              ? { note: edit.note, part: edit.part, sender: "Reader" }
              : {}),
          },
          desk: "",
          feedback:
            (table === agents ? "Sent to “For agents”" : "Saved to " + table) +
            " · " +
            b.format +
            " · " +
            location({ ...b, part: edit.part }),
          revision: (n) => n + 1,
        });
      }
      return $.evolve({
        ...(edit.action === "pull" ||
        (edit.action === "remove" && b?.id !== edit.id)
          ? {}
          : closed),
        revision: (n) => n + 1,
        offset: isEditionEdit(edit) ? 0 : $.model.offset,
        // A manual grouping can reflow the plan. Reopen on the edited ID.
        ...(isEditionEdit(edit) && $.model.room
          ? {
              layoutVersion: $.model.layoutVersion + 1,
              target: $.model.selected?.id ?? "",
              pin: $.model.selected?.id ?? "",
              directory: [],
              nearby: [],
            }
          : {}),
        notice:
          edit.action === "group"
            ? "Editions grouped"
            : edit.action === "separate"
              ? "Edition separated"
              : (edit.action === "create"
                  ? "Created "
                  : edit.action === "pull"
                    ? "Saved to "
                    : "Removed from ") + edit.table,
      });
    },
    Refresh: ($) => $.evolve({ revision: (n) => n + 1 }),
    Cleared: ($) => $.evolve({ notice: "" }),
  },
  subscriptions: ({ model: m }) => [
    dialogEvents,
    Subscription.make("activity", null, () =>
      Stream.tick("2 seconds").pipe(
        Stream.mapEffect(() =>
          request("/api/activity").pipe(
            Effect.flatMap(S.decodeUnknownEffect(Activity)),
            Effect.catch(() => Effect.succeed(null)),
          ),
        ),
        Stream.changesWith((a, b) => a?.at === b?.at),
        Stream.map((activity) => M.Visited({ activity })),
      ),
    ),
    Subscription.make(
      "catalog",
      [catalogQuery(m), m.revision] as const,
      ([key]) =>
        Stream.fromEffect(
          Effect.gen(function* () {
            if (m.returnTo) yield* Effect.sleep("120 millis");
            const catalog = yield* request("/api/books?" + key).pipe(
              Effect.flatMap(S.decodeUnknownEffect(Catalog)),
            );
            return M.Loaded({ catalog, key });
          }).pipe(
            Effect.catch(() =>
              Effect.succeed(
                M.Failed({
                  key,
                  error: "Couldn’t load the catalog. Try refreshing.",
                }),
              ),
            ),
          ),
        ),
    ),
    m.grouping &&
      Subscription.make("matches", [m.matchQuery, m.matchOffset], () =>
        Stream.fromEffect(
          Effect.sleep("140 millis").pipe(
            Effect.andThen(
              request(
                "/api/books?" +
                  new URLSearchParams({
                    q: m.matchQuery,
                    scope: "bibliographic",
                    offset: String(m.matchOffset),
                    limit: String(matchLimit + 1),
                  }),
              ),
            ),
            Effect.flatMap(S.decodeUnknownEffect(Catalog)),
            Effect.match({
              onSuccess: ({ books }) => M.Matches({ books }),
              onFailure: () => M.Failed({ error: "Couldn’t find editions." }),
            }),
          ),
        ),
      ),
    m.reporting &&
      Subscription.make("health", null, () =>
        Stream.tick("2 seconds").pipe(
          Stream.mapEffect(() =>
            request("/api/health").pipe(
              Effect.flatMap(S.decodeUnknownEffect(Health)),
              Effect.match({
                onSuccess: (health) => M.Reported({ health }),
                onFailure: () =>
                  M.Failed({ error: "Catalog report unavailable." }),
              }),
            ),
          ),
        ),
      ),
    !!m.requested &&
      Subscription.make("edition", m.requested, () =>
        Stream.fromEffect(
          request("/api/details?id=" + m.requested).pipe(
            Effect.flatMap(S.decodeUnknownEffect(Details)),
            Effect.match({
              onSuccess: (info) => {
                const book = info.editions.find((b) => b.id === m.requested);
                return book
                  ? M.Picked({ book, info })
                  : M.Failed({ error: "This edition is no longer available." });
              },
              onFailure: () =>
                M.Failed({ error: "Couldn’t open this edition." }),
            }),
          ),
        ),
      ),
    m.selected &&
      !m.info &&
      Subscription.make("details", m.selected.id, () =>
        Stream.fromEffect(
          request("/api/details?id=" + m.selected?.id).pipe(
            Effect.flatMap(S.decodeUnknownEffect(Details)),
            Effect.match({
              onSuccess: (info) => M.Described({ info }),
              onFailure: () => M.Failed({ error: "Book details unavailable." }),
            }),
          ),
        ),
      ),
    m.notice !== "" &&
      Subscription.make("notice", m.revision, () =>
        Stream.fromEffect(Effect.as(Effect.sleep("2200 millis"), M.Cleared())),
      ),
    !m.selected &&
      !m.creating &&
      HtmlSubscription.onWindow("focus", () => M.Refresh()),
    (m.room || !!m.q) &&
      !m.selected &&
      !m.creating &&
      !m.reporting &&
      HtmlSubscription.shortcuts([
        {
          key: "Escape",
          whileTyping: true,
          message: m.room ? M.Walked({ room: false }) : M.Searched({ q: "" }),
        },
      ]),
  ],
  view: (h, m) => {
    const here = m.nearby[0]?.book.id ?? "";
    const index = m.directory.findIndex((item) => item.id === here);
    const neighbor = (step: number) =>
      m.directory[
        ((index < 0 && step < 0 ? 0 : index) + step + m.directory.length) %
          m.directory.length
      ]?.id ?? "";
    const title =
      m.table === "For you"
        ? "Left for you"
        : m.table || titleFor(m.subject) || "All books";
    const list = m.list || !!m.returnTo || !!m.table;
    return h.div.class("app").children(
      sidebar(h, m),
      h.main.children(
        h.header.children(
          h.h1(title),
          h.label.class("search").children(
            icon(h, "search"),
            h.input
              .attrs({
                type: "text",
                placeholder: "Search library",
                "aria-label": "Search all books and passages",
                id: "search",
                maxlength: "250",
              })
              .value(m.q)
              .on("input", ({ value }) => M.Searched({ q: value })),
            m.q
              ? h.button
                  .class("tiny")
                  .attr("aria-label", "Clear search")
                  .on("click", M.Searched({ q: "" }))
                  .children(icon(h, "x"))
              : h.kbd("⌘F"),
          ),
          !m.table &&
            !m.returnTo &&
            h.div.class("switch").children(
              [false, true].map((value) =>
                h.button
                  .class(!value === !list && "chosen")
                  .attr("aria-label", value ? "List view" : "Shelf view")
                  .on("click", M.Layout({ list: value }))
                  .children(icon(h, value ? "list" : "layout-grid")),
              ),
            ),
          h.button
            .class("primary", "enter")
            .attr("aria-label", "Enter library")
            .disabled(
              !m.catalog?.books.length || m.loadedFor !== catalogQuery(m),
            )
            .on("click", M.Walked({ room: true }))
            .children(icon(h, "door-open"), h.span("Enter library")),
        ),
        books(h, m),
      ),
      m.room &&
        m.catalog &&
        h.div.class("room").children(
          h.canvas
            .key("library-" + m.layoutVersion)
            .attrs({
              tabindex: "0",
              "aria-label":
                "Walk the library. Use the subject and book menus to browse without walking.",
            })
            .onMount(
              Room({
                visit: m.visit,
                target: m.target,
                pin: m.pin,
                activity: m.activity,
              }),
            ),
          h.div.class("wayfinding").children(
            h.button
              .class("tiny")
              .attr("aria-label", "Previous shelf")
              .disabled(!m.directory.length)
              .on("click", M.Locate({ shelf: true, id: neighbor(-1) }))
              .children(icon(h, "chevron-left")),
            h.select
              .attr("aria-label", "Go to a subject")
              .value(here)
              .on("change", ({ value }) =>
                value ? M.Locate({ shelf: true, id: value }) : undefined,
              )
              .children(
                h.option
                  .attr("value", "")
                  .disabled(true)
                  .children(
                    m.directory.length ? "Go to a subject" : "Opening library…",
                  ),
                m.directory.map(({ id, section, range }) =>
                  h.option
                    .attr("value", id)
                    .children(
                      section.split("/").map(titleFor).reverse().join(" · ") +
                        range,
                    ),
                ),
              ),
            h.button
              .class("tiny")
              .attr("aria-label", "Next shelf")
              .disabled(!m.directory.length)
              .on("click", M.Locate({ shelf: true, id: neighbor(1) }))
              .children(icon(h, "chevron-right")),
          ),
          m.nearby.length > 0 &&
            h.select
              .class("shelf-books")
              .attr("aria-label", "Open a book on this shelf")
              .value("")
              .on("change", ({ value }) => {
                const work = m.nearby.find((w) => w.book.id === value);
                return work ? M.Picked(work) : undefined;
              })
              .children(
                h.option.attr("value", "").children("Books here"),
                m.nearby.map(({ book }) =>
                  h.option
                    .attr("value", book.id)
                    .children(book.title + " · " + book.author),
                ),
              ),
          m.activity &&
            h.button
              .class("agent")
              .on("click", M.Locate({ id: m.activity.id }))
              .children(
                "Agent " +
                  m.activity.verb +
                  " " +
                  m.activity.title +
                  " · " +
                  (m.activity.format === "PDF" ? "p. " : "§ ") +
                  m.activity.part,
              ),
          h.button
            .class("exit")
            .on("click", M.Walked({ room: false }))
            .children(icon(h, "arrow-left"), "Back to " + title),
          h.div
            .class("controls")
            .children(
              h.span
                .class("key-hint")
                .children(
                  "WASD to walk　·　Drag to look　·　Q / E to tilt　·　Click a cover",
                ),
              h.span
                .class("touch-hint")
                .children("Hold to walk · Drag to look · Tap a cover"),
            ),
        ),
      (m.notice || m.error) &&
        h.div
          .class("toast")
          .attr("role", "status")
          .children(m.error || m.notice),
      (m.selected || m.creating || m.reporting) &&
        h.dialog
          .modal(true)
          .on("cancel", M.Closed())
          .children(
            h.button
              .class("tiny", "close")
              .attr("aria-label", "Close")
              .on("click", M.Closed())
              .children(icon(h, "x")),
            m.reporting
              ? h.section.class("report").children(
                  h.h2("Library health"),
                  m.health
                    ? h.div.children(
                        h.p(
                          m.health.scanning
                            ? "Indexing · " +
                                m.health.processed +
                                " files checked"
                            : m.health.processed
                              ? "Last scan · " +
                                m.health.processed +
                                " files checked"
                              : "Indexed collection",
                        ),
                        ...Object.entries({
                          "Source files": m.health.files,
                          "Distinct editions": m.health.books,
                          "Pages and sections": m.health.pages,
                          "With contents": m.health.contents,
                          "OCR pages checked": m.health.reviewed,
                          "Pages with OCR text": m.health.recognized,
                          "Books with OCR text": m.health.recognizedBooks,
                          "No searchable text": m.health.empty,
                          "Missing cover": m.health.uncovered,
                          "Missing author": m.health.anonymous,
                          "Files with errors": m.health.issues,
                        }).map(([label, n]) =>
                          h.div
                            .class("metric")
                            .children(
                              h.span(label),
                              h.strong(n.toLocaleString()),
                            ),
                        ),
                        m.health.partial.map((item) =>
                          h.p
                            .class("issue")
                            .children(
                              h.strong(item.title),
                              " · Partial recovery · " +
                                item.parts +
                                " of " +
                                item.expected +
                                " pages",
                            ),
                        ),
                        m.health.failures.map((item) =>
                          h.p
                            .class("issue")
                            .attr("title", item.path)
                            .children(
                              h.strong(
                                item.path.split("/").at(-1) ?? item.path,
                              ),
                              " · " + item.reason,
                            ),
                        ),
                      )
                    : h.p("Checking the catalog…"),
                )
              : m.selected
                ? m.grouping
                  ? manage(h, m, m.selected)
                  : details(h, m, m.selected)
                : h.form
                    .class("create")
                    .on(
                      "submit",
                      M.Saved({
                        edit: {
                          action: "create",
                          table: m.desk.trim(),
                        },
                      }),
                    )
                    .children(
                      h.h2("New reading table"),
                      h.input
                        .attrs({
                          autofocus: "",
                          placeholder: "Table name",
                          maxlength: "64",
                          "aria-label": "Table name",
                        })
                        .value(m.desk)
                        .on("input", ({ value }) =>
                          M.Targeted({ desk: value }),
                        ),
                      h.button
                        .class("primary")
                        .disabled(
                          !m.desk.trim() ||
                            m.catalog?.tables.some(
                              (t) => t.name === m.desk.trim(),
                            ) === true,
                        )
                        .children("Create table"),
                    ),
          ),
    );
  },
});
const root = document.getElementById("app");
if (!root) throw Error("Missing app root");
document.addEventListener("keydown", (e) => {
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key === "f" &&
    !document.querySelector("dialog, .room")
  ) {
    e.preventDefault();
    document.getElementById("search")?.focus();
  }
});
Layer.launch(
  BrowserHost.mount(App, {}, root).pipe(
    Layer.provide([Change.layer, CopyReference.layer]),
  ),
).pipe(Effect.runFork);
