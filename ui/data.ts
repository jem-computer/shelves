import { Schema as S } from "effect";

import { type Book, pageSize } from "../shared/library.ts";
export { Activity, Book, Catalog, Edit, Passage } from "../shared/library.ts";
export { pageSize };

const Browse = S.Struct({
  table: S.String,
  subject: S.String,
  offset: S.Number,
});
export const Filter = S.Struct({
  ...Browse.fields,
  q: S.String,
  returnTo: S.NullOr(Browse),
});
export const blank = {
  q: "",
  table: "",
  subject: "",
  offset: 0,
  returnTo: null,
};

// Remember the browse page once, even as the query and result page change.
export const search = (
  { table, subject, offset, returnTo }: typeof Filter.Type,
  q: string,
): typeof Filter.Type => {
  const browse = returnTo ?? { table, subject, offset };
  return q.trim()
    ? { ...blank, q, returnTo: browse }
    : { ...blank, ...browse, q };
};

export const catalogQuery = ({
  q,
  table,
  subject,
  offset,
}: typeof Filter.Type) =>
  new URLSearchParams({
    ...(q.trim() ? { q: q.trim() } : { table, folder: subject }),
    offset: String(offset),
    limit: String(pageSize + 1),
  }).toString();

export const jacket = (book: Book) =>
  "/covers/" + (book.coverKey ?? book.id) + ".jpg";
