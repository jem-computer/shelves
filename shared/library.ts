import { Effect, Schema as S } from "effect";

export const BookId = S.String.check(S.isPattern(/^[a-f0-9]{64}$/));
const Positive = S.Int.check(S.isGreaterThan(0));
const Offset = S.Int.check(S.isGreaterThanOrEqualTo(0));
const TableName = S.Trim.check(S.isMinLength(1), S.isMaxLength(64));
const Note = S.Trim.check(S.isMaxLength(1500));

export const Placement = S.Struct({
  id: BookId,
  table: TableName,
  part: Positive.pipe(S.withDecodingDefaultKey(Effect.succeed(1))),
  note: Note.pipe(S.withDecodingDefaultKey(Effect.succeed(""))),
});
export interface Placement extends S.Schema.Type<typeof Placement> {}
export const Pair = S.Struct({ id: BookId, other: BookId });
export const EditionEdit = S.Union([
  S.Struct({ action: S.tag("group"), ...Pair.fields }),
  S.Struct({ action: S.tag("separate"), id: BookId }),
]);
export const TableEdit = S.Union([
  S.Struct({ action: S.tag("pull"), ...Placement.fields }),
  S.Struct({ action: S.tag("remove"), table: TableName, id: BookId }),
  S.Struct({ action: S.tag("create"), table: TableName }),
]);
export const Edit = S.Union([
  ...TableEdit.members,
  ...EditionEdit.members,
]).pipe(S.toTaggedUnion("action"));

const filters = {
  scope: S.optionalKey(S.Literal("bibliographic")),
  folder: S.optionalKey(S.String.check(S.isMaxLength(1024))),
  q: S.String.check(S.isMaxLength(250)).pipe(
    S.withDecodingDefaultKey(Effect.succeed("")),
  ),
  subject: S.String.check(S.isMaxLength(1024)).pipe(
    S.withDecodingDefaultKey(Effect.succeed("")),
  ),
  table: S.String.check(S.isMaxLength(64)).pipe(
    S.withDecodingDefaultKey(Effect.succeed("")),
  ),
};
export const Search = S.Struct({
  ...filters,
  editions: S.optionalKey(S.Boolean),
  offset: Offset.pipe(S.withDecodingDefaultKey(Effect.succeed(0))),
  limit: Positive.check(S.isLessThanOrEqualTo(30)).pipe(
    S.withDecodingDefaultKey(Effect.succeed(10)),
  ),
});
export interface Search extends S.Schema.Type<typeof Search> {}
export const Read = S.Struct({
  id: BookId,
  part: Positive,
  offset: Offset.pipe(S.withDecodingDefaultKey(Effect.succeed(0))),
});

// A numbered section owns its nested material (e.g. extras). Preserve the entire
// original path on sources for exact filtering and libraries without a map.
export function sectionFor(path: string) {
  const parts = path.split("/");
  const section = parts.findIndex(
    (part) => /^\d{3}\s/.test(part) && !/^\d00\s/.test(part),
  );
  return section < 0 ? path : parts.slice(0, section + 1).join("/");
}

// Only the HTTP query string represents numbers as text.
export const pageSize = 60;
export const slotsPerBay = 12;
export const baysPerRoom = 6;
export const roomFor = (bay: number) => Math.floor((bay - 1) / baysPerRoom);
export const Bay = S.Struct({
  bay: Positive,
  section: S.String,
  volume: Positive,
  n: Positive,
});
export interface Bay extends S.Schema.Type<typeof Bay> {}
export const BayQuery = S.Struct({
  bay: S.NumberFromString.pipe(S.decodeTo(Positive)),
});
const queryOffset = S.NumberFromString.pipe(
  S.decodeTo(Offset),
  S.withDecodingDefaultKey(Effect.succeed("0")),
);
export const HttpSearch = S.Struct({
  ...filters,
  offset: queryOffset,
  limit: S.NumberFromString.pipe(
    S.decodeTo(Positive.check(S.isLessThanOrEqualTo(100))),
    S.withDecodingDefaultKey(Effect.succeed(String(pageSize))),
  ),
});
export const HttpRead = S.Struct({
  id: BookId,
  part: S.NumberFromString.pipe(S.decodeTo(Positive)),
  offset: queryOffset,
});

const bibliographic = {
  id: BookId,
  title: S.String,
  author: S.String,
  format: S.Literals(["PDF", "EPUB"]),
  parts: Positive,
  expected: S.NullOr(Positive),
};
export const Book = S.Struct({
  ...bibliographic,
  editionCount: Positive,
  cover: S.Number,
  coverRatio: S.Number,
  coverKey: S.NullOr(BookId),
  bay: Positive,
  slot: Positive,
  subject: S.String,
  note: S.String,
  sender: S.String,
  part: Positive,
  excerpt: S.String,
  readingNote: S.String,
  onTables: S.Array(S.String),
});
export interface Book extends S.Schema.Type<typeof Book> {}
const Groups = S.Array(S.Struct({ name: S.String, n: S.Number }));
export const Overview = S.Struct({
  online: S.Boolean,
  count: S.Number,
  tables: Groups,
  subjects: Groups,
  folders: Groups,
  bays: S.Array(Bay),
});
export const Catalog = S.Struct({
  ...Overview.fields,
  books: S.Array(Book),
  demo: S.Boolean,
  readOnly: S.optionalKey(S.Boolean),
  remote: S.optionalKey(S.Boolean),
});
export const Passage = S.Struct({
  ...bibliographic,
  part: Positive,
  text: S.String,
  label: S.String,
  engine: S.NullOr(S.String),
  confidence: S.NullOr(S.Number),
  length: Offset,
  offset: Offset,
  next: S.NullOr(Offset),
});
export const Activity = S.NullOr(
  S.Struct({
    id: BookId,
    part: Positive,
    title: S.String,
    format: S.String,
    bay: Positive,
    verb: S.Literals(["read", "left"]),
    at: S.Number,
  }),
);

export const Heading = S.Struct({ part: Positive, title: S.String });
export interface Heading extends S.Schema.Type<typeof Heading> {}
export const BookQuery = S.Struct({ id: BookId });
export const Details = S.Struct({
  id: BookId,
  editions: S.Array(Book),
  chapters: S.Array(S.Struct({ ...Heading.fields, endPart: Positive })),
  summary: S.Array(S.Struct({ part: Positive, text: S.String })),
  subjects: S.Array(S.String),
  related: S.Array(S.Struct({ id: BookId, title: S.String, bay: Positive })),
  method: S.String,
});

export const Health = S.Struct({
  reviewed: Offset,
  recognized: Offset,
  recognizedBooks: Offset,
  partial: S.Array(
    S.Struct({ title: S.String, parts: Positive, expected: Positive }),
  ),
  failures: S.Array(S.Struct({ path: S.String, reason: S.String })),
  books: Offset,
  files: Offset,
  pages: Offset,
  empty: Offset,
  uncovered: Offset,
  anonymous: Offset,
  contents: Offset,
  issues: Offset,
  processed: Offset,
  scanning: S.Boolean,
});
