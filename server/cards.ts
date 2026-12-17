import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { embed } from "./research.ts";
import type { Candidates } from "./jev.ts";

const skip = new Set(
  "with from into your that this about chapter section first second contents book introduction guide part will what which does have used these more when most there using edition page also after been other same each some they their while then where name author time work should such only just even want very like could would every many much them were take through make than know rights reserved without copyright published text here preface exercise exercises project projects image images library title about using acknowledgments acknowledgements index glossary basics starting being simple basic different example examples things might these those words before during because table important learning number right great people still across begin again introduction authors index about includes including titles between".split(
    " ",
  ),
);
const tokens = (s: string) =>
  (s.toLowerCase().match(/[\p{L}][\p{L}-]{3,}/gu) ?? []).filter(
    (t) => !skip.has(t),
  );
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const unique = <T>(a: T[]) => [...new Set(a)];

// Prefer the publisher's own multi-word terms when they recur in the text.
// Match complete phrases. Separate words from a heading may be unrelated.
export function repeatedPhrases(
  title: string,
  headings: readonly string[],
  samples: readonly string[],
) {
  const normalize = (s: string) =>
    " " + s.toLowerCase().replace(/[^\p{L}-]+/gu, " ") + " ";
  const pages = samples.map(normalize);
  const phrases = new Map<string, number>();
  for (const heading of headings) {
    const words = normalize(heading).trim().split(" ");
    for (let i = 0; i < words.length - 1; i++) {
      for (const length of [2, 3]) {
        if (i + length > words.length) continue;
        const group = words.slice(i, i + length);
        if (group.some((t) => t.length < 4 || skip.has(t))) continue;
        const term = group.join(" ");
        if (phrases.has(term) || normalize(title).includes(" " + term + " "))
          continue;
        const count = pages.filter((page) =>
          page.includes(" " + term + " "),
        ).length;
        if (count >= 2) phrases.set(term, count * length);
      }
    }
  }
  return [...phrases]
    .sort((a, b) => b[1] - a[1])
    .map(([term]) => term[0].toUpperCase() + term.slice(1))
    .slice(0, 2);
}

export const descriptions = Effect.fn("Cards.descriptions")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const books = yield* sql<{
    id: string;
    title: string;
    section: string;
    author: string;
  }>`
    SELECT b.id,b.title,b.author,section FROM editions b JOIN homes USING(id) JOIN bays USING(bay)
    WHERE EXISTS(SELECT 1 FROM sources WHERE id=b.id AND active) ORDER BY b.id`;
  return yield* Effect.forEach(books, (book) =>
    Effect.gen(function* () {
      const toc = yield* sql<{
        title: string;
      }>`SELECT title FROM headings WHERE id=${book.id} ORDER BY part LIMIT 32`;
      const rows = yield* sql<{
        part: number;
        body: string;
      }>`SELECT part,substr(body,1,3600) body FROM passages
      WHERE id=${book.id} AND length(body)>65 ORDER BY part LIMIT 18`;
      const contents = toc
        .map((r) => clean(r.title))
        .filter(
          (s) =>
            s.length > 3 &&
            !/^(cover|title page|copyright|contents|page \d+)|_\d{3,}|\.pdf$/i.test(
              s,
            ),
        );
      const phrases = repeatedPhrases(
        book.title,
        contents,
        rows.map((r) => r.body),
      );
      const topic = new Set(tokens([book.title, ...contents].join(" ")));
      const quotes = rows
        .flatMap(({ part, body }) =>
          body
            .split(/\n\s*\n/)
            .flatMap((paragraph) => clean(paragraph).split(/(?<=[.!?])\s+/u))
            .flatMap((t) => {
              const text = t.trim();
              if (
                !/^[A-Z].{45,275}[.!?]$/u.test(text) ||
                text.split(" ").length < 8 ||
                /@|advertis|copyright|isbn|©|[0-9]{4}|www\.|http|permission|published by|all rights|\.com|printed in|dedicat|reserved|publisher|licenses?\b|bookmarks|table of contents/i.test(
                  text,
                )
              )
                return [];
              const relevance = unique(tokens(text)).filter((t) =>
                topic.has(t),
              ).length;
              return [
                {
                  text,
                  part,
                  score:
                    relevance +
                    (/\b(this book|learn|explores?|introduces?)\b/i.test(text)
                      ? 3
                      : 0),
                },
              ];
            }),
        )
        .sort((a, b) => b.score - a.score);
      const selected = quotes
        .filter((q, i) => quotes.findIndex((x) => x.part === q.part) === i)
        .slice(0, 4)
        .map(({ text, part }) => ({ text, part }));
      const section =
        book.section
          .split("/")
          .at(-1)
          ?.replace(/^\d+\s+/, "") ?? book.section;
      const text = [
        book.title,
        section,
        ...contents.slice(0, 7),
        ...selected.map((q) => q.text),
      ]
        .join(". ")
        .slice(0, 900);
      // The archive also holds personal papers, duplicates and administrative
      // folders. Keep it locally searchable, outside the recommendation pool.
      const archived = /^(?:\d+ )?archive(?:\/|$)/i.test(book.section);
      return {
        ...book,
        section,
        contents,
        quotes: selected,
        text,
        archived,
        phrases,
      };
    }),
  );
});

export function dot(a: Float32Array, b: Float32Array) {
  if (!a.length || a.length !== b.length) return 0;
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}

// Connections need evidence beyond the embedding. A distinctive title word
// must recur in the other book, or the books must share several content terms.
export function connections(
  books: readonly {
    title: string;
    section: string;
    contents: readonly string[];
    quotes: readonly { text: string }[];
  }[],
) {
  const titles = books.map((b) => new Set(tokens(b.title)));
  const fields = books.map((b) => [
    ...b.contents,
    ...b.quotes.map((q) => q.text),
  ]);
  const evidence = fields.map((lines) =>
    lines.map((line) => new Set(tokens(line))),
  );
  const terms = books.map(
    (_, i) =>
      new Set([...titles[i], ...evidence[i].flatMap((set) => [...set])]),
  );
  const frequencies = new Map<string, number>();
  for (const set of terms)
    for (const token of set)
      frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
  const weight = (token: string) =>
    Math.log((books.length + 1) / (frequencies.get(token) ?? 1));
  const topics = books.map((b, i) =>
    [...terms[i]]
      .flatMap((word) => {
        if (
          titles[i].has(word) ||
          b.section.toLowerCase().includes(word) ||
          word.length < 5 ||
          word.endsWith("-")
        )
          return [];
        const lines = evidence[i].filter((set) => set.has(word)).length;
        if (lines < 2 || weight(word) < 1.8) return [];
        return [{ word, score: weight(word) * Math.log(1 + lines) }];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((t) => t.word[0].toUpperCase() + t.word.slice(1)),
  );
  const shared = (i: number, j: number) => {
    let overlap = 0,
      matches = 0,
      anchor = false;
    for (const term of terms[i]) {
      if (!terms[j].has(term) || weight(term) < 1.8) continue;
      const a = titles[i].has(term),
        b = titles[j].has(term);
      if ((a && b) || ((a || b) && weight(term) > 3)) anchor = true;
      overlap += weight(term) * (a && b ? 4 : a || b ? 2 : 1);
      matches++;
    }
    return {
      overlap,
      supported:
        anchor || matches >= (books[i].section === books[j].section ? 3 : 5),
    };
  };
  return { topics, shared, terms };
}

export const candidates = Effect.fn("Cards.candidates")(function* () {
  const books = yield* descriptions();
  const sections = unique(
    books.filter((b) => !b.archived).map((b) => b.section),
  );
  const all = yield* embed([...books.map((b) => b.text), ...sections]);
  const { topics, shared, terms } = connections(books);
  return books.map((book, i) => {
    const similarity = (j: number) => dot(all[i], all[j]);
    const mentions = (text: string, title: string) =>
      title.length >= 9 && text.toLowerCase().includes(title.toLowerCase());
    const neighbors = books
      .flatMap((b, j) => {
        if (i === j || b.archived || b.title === book.title) return [];
        const reference =
          mentions(b.text, book.title) || mentions(book.text, b.title);
        const { overlap, supported } = shared(i, j);
        const score = similarity(j) + 0.035 * overlap + (reference ? 1 : 0);
        return [
          {
            id: b.id,
            title: b.title,
            section: b.section,
            score,
            supported: reference || (supported && score > 0.5),
          },
        ];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    const tags = sections
      .map((name, j) => ({
        name,
        score: similarity(books.length + j),
        overlap: tokens(name).filter((t) => terms[i].has(t)).length,
      }))
      .filter((t) => t.name !== book.section)
      .sort(
        (a, b) => Number(b.overlap) - Number(a.overlap) || b.score - a.score,
      );
    const topicsForBook = [
      ...book.phrases,
      ...topics[i].filter(
        (t) =>
          !book.phrases.some((p) => p.toLowerCase().includes(t.toLowerCase())),
      ),
    ];
    const input: Candidates = {
      ...book,
      neighbors,
      subjects: unique([...topicsForBook, ...tags.map((t) => t.name)]).slice(
        0,
        5,
      ),
    };
    return {
      id: book.id,
      archived: book.archived,
      input,
      local: {
        method: "Apple Natural Language · extractive",
        summary: book.quotes.slice(0, 2),
        subjects: unique([
          ...topicsForBook,
          ...tags
            .filter((t) => t.overlap >= 2 || (t.overlap && t.score >= 0.55))
            .map((t) => t.name),
        ]).slice(0, 3),
        related: neighbors
          .filter((n) => n.supported)
          .slice(0, 3)
          .map((n) => n.id),
      },
    };
  });
});
