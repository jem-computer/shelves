import { Effect, Hash } from "effect";
import type { SqlClient } from "effect/sql";

// Use the public filing labels. Retain subtitles, numbers and meaningful
// symbols (e.g. C, C++ and C#). Never infer a match from a title alone.
const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]|&#8217;|&rsquo;/gu, "")
    .replace(/[\s.,;:!?"“”()\[\]–—-]+/gu, " ")
    .trim();

export function workKey(id: string, title: string, author: string) {
  const name = normalize(author);
  const label = normalize(title);
  if (
    !/\p{L}/u.test(name) ||
    !/[\p{L}\p{N}]/u.test(label) ||
    /^(?:unknown(?: author)?|anonymous|various(?: authors)?|admin(?:istrator)?|author|hpuser|user|n\/?a|none)$/u.test(
      name,
    ) ||
    /^(?:untitled|document\s*\d*|unknown)$/u.test(label)
  )
    return id;
  return JSON.stringify([label, name]);
}

type Edition = {
  id: string;
  title: string;
  author: string;
  path: string | null;
  work: string | null;
};

// Use the same filename convention as the displayed filing label.
export function filingName(path: string) {
  const stem = (path.split("/").at(-1) ?? path).replace(/\.(epub|pdf)$/i, "");
  const match = stem.match(/^(.+) - ([^-].*)$/);
  const named =
    /^\d{3}\s/.test(path) &&
    !path.includes("+ Extras") &&
    match &&
    !/^(?:vol\.?|part|lesson|chapter|exercise|module)\s*\d/i.test(match[2]);
  return {
    stem,
    title: named ? match[1] : undefined,
    author: named ? match[2] : undefined,
  };
}

const writer = (s: string) => normalize(s.replace(/\s+(?:and|&)\s+/gi, " "));

// Filenames nominate candidates. A bare name, a copy number, or a similar
// jacket isn't evidence on its own. Keep volume numbers and language symbols.
function filing(e: Edition) {
  if (!e.path) return;
  const name = filingName(e.path);
  const title = (name.title ?? name.stem.split(" -- ")[0]).replace(
    /\s*\(MEAP v?\d+\)$/i,
    "",
  );
  const plain = title.replace(
    /\s+\((?:\d+|phone|printer|tablet|\d+(?:st|nd|rd|th) ed\.?)\)$/i,
    "",
  );
  const key = normalize(plain);
  if (!key || !/\p{L}/u.test(key)) return;
  // A title and byline in the numbered filing system can resolve an
  // acronym, an embedded subtitle or a misspelled early-access title.
  const author = name.author && writer(name.author);
  // Reverse a catalog byline only when the filename corroborates the order.
  const reversed = e.author.replace(/^([^,]+),\s*([^,]+)$/, "$2 $1");
  const confirmed =
    author &&
    title === plain &&
    (writer(e.author) === author || writer(reversed) === author) &&
    workKey(e.id, key, author) !== e.id;
  return { key, byline: confirmed ? author : undefined };
}

// Sample seven-word phrases independently of page and section numbering.
// Compare the phrases themselves, using the hash only for sampling. Only
// ambiguous filenames take this path. Bound the amount read per edition.
const sample = Effect.fn("Editions.sample")(function* (
  sql: SqlClient.SqlClient,
  id: string,
) {
  const phrases = new Set<string>();
  let part = 0;
  for (let batch = 0; batch < 64; batch++) {
    const rows = yield* sql<{ part: number; body: string }>`
      SELECT part,substr(body,1,262144) body FROM passages
      WHERE id=${id} AND part>${part} ORDER BY part LIMIT 16`;
    for (const row of rows) {
      part = row.part;
      const words = row.body.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      for (let i = 6; i < words.length; i++) {
        const phrase = words.slice(i - 6, i + 1).join(" ");
        if (Hash.string(phrase) % 47 === 0) phrases.add(phrase);
        if (phrases.size >= 5000) return phrases;
      }
    }
    if (rows.length < 16) break;
  }
  return phrases;
});

function sameText(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const phrase of a) if (b.has(phrase)) shared++;
  // Require substantial overlap on both sides so a sample chapter, shared
  // front matter or a short companion document won't absorb a full book.
  return shared >= 24 && shared >= 0.65 * Math.max(a.size, b.size);
}

export const assignWorks = Effect.fn("Stacks.assignWorks")(function* (
  sql: SqlClient.SqlClient,
) {
  const editions = yield* sql<Edition>`
    SELECT id,title,author,work,(SELECT path FROM sources s WHERE s.id=e.id AND active
      ORDER BY cast(subject AS INTEGER),path COLLATE NOCASE LIMIT 1) path
    FROM editions e LEFT JOIN work_members USING(id) WHERE manual IS NOT 1 ORDER BY id`;
  // Keep existing metadata matches together if one of their editions also
  // matches a differently catalogued copy. Manual choices never enter the pass.
  const parents = new Map<string, string>();
  const root = (key: string) => {
    while (parents.has(key)) key = parents.get(key)!;
    return key;
  };
  const candidates = new Map<
    string,
    { id: string; key: string; byline?: string }[]
  >();
  for (const e of editions) {
    const hint = filing(e);
    if (!hint) continue;
    const group = candidates.get(hint.key) ?? [];
    group.push({
      id: e.id,
      key: workKey(e.id, e.title, e.author),
      byline: hint.byline,
    });
    candidates.set(hint.key, group);
  }
  for (const group of candidates.values()) {
    if (group.length < 2) continue;
    const phrases = yield* Effect.forEach(group, (e) =>
      Effect.cached(sample(sql, e.id)),
    );
    for (const [i, a] of group.entries()) {
      for (let j = 0; j < i; j++) {
        const b = group[j];
        const left = root(a.key);
        const right = root(b.key);
        if (left === right) continue;
        if (
          (a.byline && a.byline === b.byline) ||
          sameText(yield* phrases[i], yield* phrases[j])
        )
          parents.set(left, right);
      }
    }
  }
  for (const { id, title, author, work } of editions) {
    const key = root(workKey(id, title, author));
    if (key !== work)
      yield* sql`INSERT INTO work_members(id,work) VALUES(${id},${key})
      ON CONFLICT(id) DO UPDATE SET work=excluded.work WHERE NOT manual`;
  }
});
