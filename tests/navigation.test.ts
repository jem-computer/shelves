import assert from "node:assert/strict";
import { test } from "node:test";
import { Book } from "../shared/library.ts";
import { navigation, caseLimit } from "../ui/navigation.ts";

const id = (i: number) => i.toString(16).padStart(64, "0");
const sibling = id(99999);
function fixture(n: number) {
  const works = Array.from({ length: n }, (_, i) => {
    const editionIds = i === n - 1 ? [id(i), sibling] : [id(i)];
    return {
      editionIds,
      book: Book.make({
        id: id(i),
        title: "Voyage " + i,
        author: "E. Marlin",
        subject: i < 28 ? "100 Oceans/110 Reefs" : "100 Oceans/120 Tides",
        editionCount: editionIds.length,
        format: "PDF",
        parts: 1,
        expected: null,
        bay: 1 + Math.floor(i / 12),
        slot: 1 + (i % 12),
        part: 1,
        cover: 1,
        coverKey: null,
        coverRatio: 0.7,
        note: "",
        sender: "",
        excerpt: "",
        readingNote: "",
        onTables: [],
      }),
    };
  });
  return navigation({ works });
}
test("walk the 28-work subject and cross 12 and 72 without jumping or changing plans", () => {
  const nav = fixture(1024);
  const { spawn } = nav.plan;
  const seen = new Set<string>();
  const target = nav.destination(id(80), 1);
  assert.equal(target.yaw, spawn.yaw);
  for (let x = spawn.x; x <= target.x; x += 0.04) {
    assert.ok(!nav.blocked(x, spawn.z));
    const { face, cases } = nav.view({ x, z: spawn.z }, spawn.yaw);
    assert.ok(cases.length <= caseLimit);
    for (const key of face?.bookIds ?? []) seen.add(key);
  }
  assert.deepEqual(
    [...seen],
    Array.from({ length: 88 }, (_, i) => id(i)),
  );
  assert.deepEqual(
    nav.directory.slice(0, 3).map((d) => d.range),
    [" · 1–12", " · 13–24", " · 25–28"],
  );
  assert.equal(nav.directory[3].section, "100 Oceans/120 Tides");
});
test("every stop is reachable from both sides, including the agent's distant sibling", () => {
  const nav = fixture(5003);
  for (const { id: key } of nav.directory) {
    const stop = nav.editions.get(key)!;
    const { x, z } = stop.shelf;
    assert.ok(nav.blocked(x, z));
    for (const aspect of [0.46, 1.6]) {
      const pose = nav.destination(key, aspect);
      assert.ok(!nav.blocked(pose.x, pose.z));
      const { cases, face } = nav.view(pose, pose.yaw);
      assert.ok(cases.length <= caseLimit);
      assert.ok(cases.includes(stop.shelf));
      assert.equal(face, stop.face);
    }
  }
  const start = nav.view(nav.plan.spawn, 0);
  const far = nav.editions.get(sibling)!;
  assert.ok(!start.cases.includes(far.shelf));
  assert.equal(far, nav.editions.get(id(5002)));
  assert.deepEqual(nav.destination(sibling, 1), nav.destination(id(5002), 1));
  assert.equal(nav.destination("missing", 1), nav.plan.spawn);
  assert.equal(fixture(0).directory.length, 0);
});
