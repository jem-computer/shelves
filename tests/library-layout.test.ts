import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema } from "effect";
import {
  type LibraryCase,
  LibraryPlan,
  planLibrary,
} from "../shared/library-layout.ts";
import type { Book } from "../shared/library.ts";

const reef = "100 Ocean/110 Reefs";
function book(i: number, subject = reef): Book {
  return {
    id: i.toString(16).padStart(64, "0"),
    title: "Log " + i,
    author: "A. Diver",
    subject,
    bay: Math.floor(i / 12) + 1,
    slot: (i % 12) + 1,
    editionCount: 1,
    format: "PDF",
    parts: 1,
    part: 1,
    expected: null,
    cover: 0,
    coverKey: null,
    coverRatio: 0.7,
    note: "",
    sender: "",
    excerpt: "",
    readingNote: "",
    onTables: [],
  };
}
const catalog = (n: number) => Array.from({ length: n }, (_, i) => book(i));

function rowsByZ(cases: readonly LibraryCase[]) {
  const rows = new Map<number, LibraryCase[]>();
  for (const c of cases) {
    const row = rows.get(c.z);
    if (row) row.push(c);
    else rows.set(c.z, [c]);
  }
  return rows;
}

// Follow the physical reading route independently of the array order.
function walk({ cases }: LibraryPlan) {
  const rows = rowsByZ(cases);
  return [...rows.keys()]
    .sort((a, b) => b - a)
    .flatMap((z) => {
      const row = rows.get(z)!.sort((a, b) => a.x - b.x);
      return [...row.map((c) => c.front), ...row.reverse().map((c) => c.back)];
    });
}

test("empty room, one grouped work, and exact face and case boundaries", () => {
  for (const n of [0, 1, 11, 12, 13, 23, 24, 25, 71, 72, 73]) {
    const books = catalog(n);
    const plan = planLibrary(books);
    assert.ok(Schema.is(LibraryPlan)(plan));
    assert.equal(plan.cases.length, Math.ceil(n / 24));
    const faces = walk(plan);
    assert.deepEqual(
      faces.flatMap((f) => f.bookIds),
      books.map((b) => b.id),
    );
    assert.ok(faces.every((f) => f.bookIds.length <= 12));
    assert.ok(
      plan.bounds.minX < plan.spawn.x && plan.spawn.x < plan.bounds.maxX,
    );
    assert.ok(
      plan.bounds.minZ < plan.spawn.z && plan.spawn.z < plan.bounds.maxZ,
    );
  }
  const [{ front, back }] = planLibrary([
    { ...book(1), editionCount: 5 },
  ]).cases;
  assert.deepEqual(front, { section: reef, bookIds: [book(1).id] });
  assert.deepEqual(back, { section: "", bookIds: [] });
});

test("28 works continue across neighboring fronts and around the end", () => {
  const books = catalog(28);
  const plan = planLibrary(books);
  const [left, right] = plan.cases;
  assert.equal(left.z, right.z);
  assert.ok(Math.abs(right.x - left.x - left.width) < 1e-8);
  assert.equal(plan.spawn.x, left.x);
  assert.ok(plan.spawn.z > left.z + left.depth / 2);
  assert.equal(plan.spawn.yaw, 0);
  assert.deepEqual(
    walk(plan).map((f) => f.bookIds.length),
    [12, 12, 4, 0],
  );
  assert.deepEqual(
    walk(plan).flatMap((f) => f.bookIds),
    books.map((b) => b.id),
  );
  // The shorter axis has gained space beyond the minimum via the solver.
  assert.ok(Math.abs(plan.bounds.maxX - plan.bounds.maxZ) < 1e-8);
});

test("numeric path order, nested material, reserved slots and ID ties survive shuffling", () => {
  const books = [
    book(5, "100 Ocean/120 Tides"),
    book(9, reef + "/Dive 10"),
    book(4, reef + "/Dive 2"),
    book(3, "100 Ocean/110 Reefs East"),
    book(0, "1000 Orbit"),
    { ...book(2), slot: 1 },
    { ...book(1), slot: 1 },
    book(6, "200 Wind"),
    book(7, "100 Ocean"),
  ];
  const plan = planLibrary(Object.freeze(books));
  assert.deepEqual(planLibrary(books.toReversed()), plan);
  assert.deepEqual(
    planLibrary(
      books.map((b) => ({
        ...b,
        title: "Revised",
        editionCount: 3,
        onTables: ["Desk"],
      })),
    ),
    plan,
  );
  const faces = walk(plan);
  assert.deepEqual(
    faces.map((f) => f.section),
    [
      "100 Ocean",
      reef,
      reef + " East",
      "100 Ocean/120 Tides",
      "200 Wind",
      "1000 Orbit",
    ],
  );
  assert.deepEqual(
    faces.flatMap((f) => f.bookIds),
    [7, 1, 2, 4, 9, 3, 5, 6, 0].map((i) => book(i).id),
  );
});

test("a walker can reach both sides of every case through connected aisles", () => {
  const books = Array.from({ length: 1379 }, (_, i) =>
    book(i, "Dunes/Survey " + (i % 47)),
  );
  const { bounds: b, spawn, cases } = planLibrary(books);
  // Flood a 25 cm grid, reserving 30 cm for the walker at walls and shelves.
  const step = 0.25,
    radius = 0.3;
  const cols = Math.floor((b.maxX - b.minX) / step) + 1;
  const rows = Math.floor((b.maxZ - b.minZ) / step) + 1;
  const index = (x: number, z: number) =>
    Math.round((z - b.minZ) / step) * cols + Math.round((x - b.minX) / step);
  const free = new Set<number>();
  for (let i = 0; i < cols * rows; i++) {
    const x = b.minX + (i % cols) * step,
      z = b.minZ + Math.floor(i / cols) * step;
    if (Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z) < radius)
      continue;
    if (
      cases.every(
        (c) =>
          Math.abs(x - c.x) > c.width / 2 + radius ||
          Math.abs(z - c.z) > c.depth / 2 + radius,
      )
    )
      free.add(i);
  }
  const start = index(spawn.x, spawn.z);
  assert.ok(free.has(start));
  const reached = new Set([start]);
  for (const i of reached) {
    for (const j of [i - 1, i + 1, i - cols, i + cols])
      if (free.has(j)) reached.add(j);
  }
  for (const c of cases) {
    for (const side of [-1, 1]) {
      assert.ok(reached.has(index(c.x, c.z + side * (c.depth / 2 + 1.5))));
    }
  }
});

test("100,003 works fit once, with bounded runs, clear crossings and no overlaps", () => {
  const books = catalog(100003);
  const plan = planLibrary(books.toReversed());
  assert.deepEqual(
    walk(plan).flatMap((f) => f.bookIds),
    books.map((b) => b.id),
  );
  const { bounds: b, cases } = plan;
  assert.ok(b.maxX > 50 && b.maxZ > 50);
  const epsilon = 1e-8;
  let previousZ = b.maxZ;
  for (const [z, row] of rowsByZ(cases)) {
    assert.ok(previousZ - z - row[0].depth / 2 >= 3.2 - epsilon);
    previousZ = z - row[0].depth / 2;
    let right = b.minX,
      run = 0;
    for (const c of row) {
      assert.equal(c.yaw, 0);
      assert.equal(c.depth, 0.8);
      assert.equal(c.width, 1.9);
      const gap = c.x - c.width / 2 - right;
      assert.ok(gap >= -epsilon);
      if (gap > epsilon || run === 0) {
        assert.ok(gap >= 2.2 - epsilon);
        run = 0;
      }
      assert.ok(++run <= 4);
      right = c.x + c.width / 2;
    }
    assert.ok(b.maxX - right >= 2.2 - epsilon);
  }
  assert.ok(previousZ - b.minZ >= 3.2 - epsilon);
});
