import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "three";
import { Book } from "../shared/library.ts";
import { makeBookcase, bookAt } from "../ui/bookcase.ts";

const books = Array.from({ length: 24 }, (_, i) =>
  Book.make({
    id: i.toString(16).padStart(64, "0"),
    title: "Island " + i,
    author: "P. Quill",
    subject: "Nature/Islands",
    editionCount: i % 4 === 0 ? 3 : 1,
    format: i % 2 ? "EPUB" : "PDF",
    parts: 1,
    expected: null,
    bay: 1,
    slot: i + 1,
    part: 1,
    cover: 1,
    coverKey: null,
    coverRatio: [0.6, 1.8, 1, 0][i % 4],
    note: "",
    sender: "",
    excerpt: "",
    readingNote: "",
    onTables: [],
  }),
);
const ids = books.map((b) => b.id);
const byId = new Map(books.map((b) => [b.id, b]));
const plan = {
  x: 3,
  z: -2,
  yaw: Math.PI / 2,
  width: 1.9,
  depth: 0.8,
  front: { section: "Nature/Islands", bookIds: ids.slice(0, 12) },
  back: { section: "Travel/Maps", bookIds: ids.slice(12) },
};

// Only the raster surface and image delivery are stubbed. Use Three's real
// transforms, geometry, triangle indices, instance IDs and disposal events.
const noop = () => {};
const pen = {
  fillRect: noop,
  strokeRect: noop,
  save: noop,
  restore: noop,
  translate: noop,
  fillText: noop,
  beginPath: noop,
  arc: noop,
  fill: noop,
  moveTo: noop,
  lineTo: noop,
  stroke: noop,
  drawImage: noop,
  createLinearGradient: () => ({ addColorStop: noop }),
};
const images: Array<{ onload: (() => void) | null }> = [];
Object.assign(globalThis, {
  document: { createElement: () => ({ getContext: () => pen }) },
  Image: class {
    onload = null;
    constructor() {
      images.push(this);
    }
    removeAttribute() {}
  },
});

function ray(group: T.Group, side: number, x: number, y: number) {
  const from = group.localToWorld(new T.Vector3(side * x, y, 2 * side));
  const direction = new T.Vector3(0, 0, -side).transformDirection(
    group.matrixWorld,
  );
  return new T.Raycaster(from, direction).intersectObject(group);
}

test("24 outward-facing covers in four batches, in aisle order on both sides", () => {
  const c = makeBookcase(plan, byId, new T.Texture(), noop);
  c.group.updateMatrixWorld();
  assert.equal(c.group.children.filter((o) => o instanceof T.Mesh).length, 4);
  assert.equal(c.anchors.size, 24);
  books.forEach((book, i) => {
    const side = i < 12 ? 1 : -1;
    const x = ((i % 4) - 1.5) * 0.44;
    const floor = 1.4 - Math.floor((i % 12) / 4) * 0.46;
    const center = c.anchors.get(book.id)!.position;
    assert.ok(Math.abs(center.x - x * side) < 1e-6 && center.z * side > 0);
    const [hit] = ray(c.group, side, x, center.y);
    assert.equal(bookAt(hit), book);
    assert.ok(
      hit.object instanceof T.Mesh && !(hit.object instanceof T.InstancedMesh),
    );
    const { position, uv1 } = hit.object.geometry.attributes;
    const k = i * 4;
    const width = Math.abs(position.getX(k + 1) - position.getX(k));
    const height = position.getY(k) - position.getY(k + 2);
    assert.ok(Math.abs(width / height - (book.coverRatio || 256 / 370)) < 1e-6);
    assert.ok(width < 0.44 && height < 0.4);
    assert.ok(Math.abs(position.getY(k + 2) - floor) < 1e-6);
    assert.ok(uv1.getX(k + 1) > uv1.getX(k) && uv1.getY(k) > uv1.getY(k + 2));
    const [lip] = ray(c.group, side, x, floor - 0.03);
    assert.equal(bookAt(lip), book.editionCount > 1 ? book : undefined);
  });
  c.dispose();
});

test("holes stay empty, duplicate IDs are skipped, wood blocks the next case", () => {
  const c = makeBookcase(
    {
      ...plan,
      front: { section: "Reefs", bookIds: [ids[0], "missing", ids[0]] },
      back: { section: "", bookIds: [] },
    },
    byId,
    new T.Texture(),
    noop,
  );
  const other = makeBookcase({ ...plan, x: 0 }, byId, new T.Texture(), noop);
  const run = new T.Group().add(c.group, other.group);
  run.updateMatrixWorld();
  assert.equal(c.anchors.size, 1);
  const hits = ray(c.group, 1, 0.22, 1.55);
  assert.equal(bookAt(hits[0]), undefined);
  const all = new T.Raycaster(
    new T.Vector3(5, 1.55, -2.22),
    new T.Vector3(-1, 0, 0),
  ).intersectObject(run);
  assert.equal(bookAt(all[0]), undefined);
  assert.ok(all.some((h) => bookAt(h) === books[2]));
  assert.equal(bookAt(ray(c.group, -1, 0.66, 1.55)[0]), undefined);
  c.dispose();
  other.dispose();
});

test("unmount cancels jacket delivery and releases case resources exactly once", () => {
  images.length = 0;
  let changes = 0,
    released = 0;
  const wood = new T.Texture();
  wood.addEventListener("dispose", () =>
    assert.fail("wood belongs to the room"),
  );
  const c = makeBookcase(plan, byId, wood, () => changes++);
  const run = new T.Group().add(c.group);
  run.updateMatrixWorld();
  const [hit] = ray(c.group, 1, -0.66, 1.6);
  assert.ok(hit.object instanceof T.Mesh);
  hit.object.material.map.addEventListener("dispose", () => released++);
  for (const child of c.group.children)
    if (child instanceof T.Mesh) {
      child.geometry.addEventListener("dispose", () => released++);
      child.material.addEventListener("dispose", () => released++);
      if (child instanceof T.InstancedMesh)
        child.addEventListener("dispose", () => released++);
    }
  assert.equal(images.length, 0);
  c.reveal(plan.front);
  c.reveal(plan.front);
  assert.equal(images.length, 12);
  images[0].onload!();
  const late = images[1].onload!;
  c.dispose();
  c.dispose();
  c.reveal(plan.back);
  assert.equal(images.length, 12);
  late();
  assert.equal(changes, 1);
  assert.equal(released, 11);
  assert.equal(bookAt(hit), undefined);
  assert.equal(c.anchors.size, 0);
  assert.equal(run.children.length, 0);
  assert.equal(images[1].onload, null);
});
