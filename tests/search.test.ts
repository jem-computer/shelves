import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema as S } from "effect";
import { HttpSearch, pageSize } from "../shared/library.ts";
import { blank, catalogQuery, search } from "../ui/data.ts";

const request = (key: string) =>
  S.decodeUnknownSync(HttpSearch)(Object.fromEntries(new URLSearchParams(key)));

test("primary search drops browse filters until cleared, including on later pages", () => {
  for (const from of [
    { ...blank, subject: "Horticulture", offset: pageSize },
    { ...blank, subject: "Horticulture/Orchards" },
    { ...blank, table: "Reading table" },
    { ...blank, table: "For agents" },
  ]) {
    const first = search(from, "journal");
    assert.equal(first.subject, "");
    assert.equal(first.table, "");
    assert.deepEqual(request(catalogQuery(first)), {
      q: "journal",
      table: "",
      subject: "",
      offset: 0,
      limit: pageSize + 1,
    });

    const next = { ...first, offset: pageSize };
    assert.notEqual(catalogQuery(next), catalogQuery(first));
    assert.deepEqual(request(catalogQuery(next)), {
      ...request(catalogQuery(first)),
      offset: pageSize,
    });
    const changed = search(next, "stars & moons");
    assert.equal(changed.offset, 0);
    assert.equal(request(catalogQuery(changed)).q, "stars & moons");
    assert.deepEqual(search(changed, ""), from);
    assert.equal(catalogQuery(search(next, "   ")), catalogQuery(from));
  }
});

test("browsing retains the requested folder or table and distinguishes it from search", () => {
  const topic = {
    ...blank,
    subject: "Horticulture/Orchards",
    offset: pageSize,
  };
  const table = { ...blank, table: "Reading table" };
  assert.equal(request(catalogQuery(topic)).folder, topic.subject);
  assert.equal(request(catalogQuery(table)).table, table.table);
  assert.deepEqual(search(topic, ""), topic);
  const key = catalogQuery(search(topic, "Polaris"));
  assert.equal(key, catalogQuery(search(table, "Polaris")));
  assert.notEqual(key, catalogQuery(topic));
  assert.notEqual(key, catalogQuery(search(topic, "Ferns")));
});
