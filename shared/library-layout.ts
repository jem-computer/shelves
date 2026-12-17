import { solveResult, type Problem } from "@manzanita/effect-cassowary";
import { Result, Schema as S } from "effect";
import { BookId, sectionFor, type Book } from "./library.ts";

export const LibraryFace = S.Struct({
  section: S.String,
  bookIds: S.Array(BookId),
});
export interface LibraryFace extends S.Schema.Type<typeof LibraryFace> {}

const pose = { x: S.Finite, z: S.Finite, yaw: S.Finite };
export const LibraryCase = S.Struct({
  ...pose,
  width: S.Finite,
  depth: S.Finite,
  front: LibraryFace,
  back: LibraryFace,
});
export interface LibraryCase extends S.Schema.Type<typeof LibraryCase> {}

export const LibraryPlan = S.Struct({
  bounds: S.Struct({
    minX: S.Finite,
    maxX: S.Finite,
    minZ: S.Finite,
    maxZ: S.Finite,
  }),
  spawn: S.Struct(pose),
  cases: S.Array(LibraryCase),
});
export interface LibraryPlan extends S.Schema.Type<typeof LibraryPlan> {}

const width = 1.9,
  depth = 0.8;
const faceCapacity = 4 * 3;
const runLength = 4;

const collator = new Intl.Collator("en", { numeric: true });
function comparePath(a: string[], b: string[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i])
      return collator.compare(a[i], b[i]) || (a[i] < b[i] ? -1 : 1);
  }
  return a.length - b.length;
}

// Sort each level separately so an entire subtree precedes its next sibling.
// Preserve the catalog's reserved order inside a leaf, including gaps.
function shelve(books: readonly Book[]) {
  const ordered = books.map((book) => ({
    book,
    path: book.subject.split("/"),
  }));
  ordered.sort(
    (a, b) =>
      comparePath(a.path, b.path) ||
      a.book.bay - b.book.bay ||
      a.book.slot - b.book.slot ||
      (a.book.id < b.book.id ? -1 : a.book.id > b.book.id ? 1 : 0),
  );
  const faces: LibraryFace[] = [];
  let ids: string[] = [];
  for (const { book } of ordered) {
    const section = sectionFor(book.subject) || "Unfiled";
    if (faces.at(-1)?.section !== section || ids.length === faceCapacity) {
      ids = [];
      faces.push({ section, bookIds: ids });
    }
    ids.push(book.id);
  }
  return faces;
}

// Solve for two repeated clearances, independent of catalog size. Spend extra
// space on the shorter axis to approach a square, within comfortable limits.
function floor(columns: number, rows: number) {
  const crossings = 2 + Math.floor((columns - 1) / runLength);
  const aisles = rows + 1;
  const minimum = { cross: 2.2, aisle: 3.2 };
  const fit = solveResult({
    required: [
      {
        label: "turning room",
        coefficients: { cross: 1 },
        relation: ">=",
        rhs: minimum.cross,
      },
      {
        label: "short crossings",
        coefficients: { cross: 1 },
        relation: "<=",
        rhs: 3.2,
      },
      {
        label: "opposing faces",
        coefficients: { aisle: 1 },
        relation: ">=",
        rhs: minimum.aisle,
      },
      {
        label: "nearby shelves",
        coefficients: { aisle: 1 },
        relation: "<=",
        rhs: 3.8,
      },
      {
        label: "width minus length",
        coefficients: { difference: 1, cross: -crossings, aisle: aisles },
        relation: "=",
        rhs: columns * width - rows * depth,
      },
    ],
    stays: [
      { variable: "difference", target: 0, weight: 2 },
      { variable: "cross", target: minimum.cross, weight: 1 },
      { variable: "aisle", target: minimum.aisle, weight: 1 },
    ],
  } satisfies Problem);
  // A failed numerical solve can always use the minima and expand the walls.
  const { cross, aisle } = Result.getOrElse(fit, () => minimum);
  const maxX = (columns * width + crossings * cross) / 2;
  const maxZ = (rows * depth + aisles * aisle) / 2;
  return { cross, aisle, bounds: { minX: -maxX, maxX, minZ: -maxZ, maxZ } };
}

/**
 * Supply one representative per work. Cases are in rows from +Z to -Z.
 * Read fronts toward +X, turn at the end, then read backs toward -X.
 * Within either face the IDs are viewer-left to right, top row first.
 */
export function planLibrary(books: readonly Book[]): LibraryPlan {
  const faces = shelve(books);
  const count = Math.ceil(faces.length / 2);
  // A row pitch is roughly 1.6 times a column pitch including crossings.
  const columns = Math.max(
    1,
    Math.min(count, Math.ceil(Math.sqrt(count * 1.6))),
  );
  const rows = Math.max(1, Math.ceil(count / columns));
  const { cross, aisle, bounds } = floor(columns, rows);
  const cases: LibraryCase[] = [];
  for (let start = 0; start < count; start += columns) {
    const n = Math.min(columns, count - start);
    const z =
      bounds.maxZ - aisle - depth / 2 - (start / columns) * (depth + aisle);
    for (let i = 0; i < n; i++) {
      const x =
        bounds.minX +
        cross * (1 + Math.floor(i / runLength)) +
        (i + 0.5) * width;
      cases.push({
        x,
        z,
        yaw: 0,
        width,
        depth,
        front: faces[2 * start + i],
        back: faces[2 * (start + n) - 1 - i] ?? { section: "", bookIds: [] },
      });
    }
  }
  const spawn = {
    x: cases[0]?.x ?? 0,
    z: count ? bounds.maxZ - aisle / 2 : 0,
    yaw: 0,
  };
  return { bounds, spawn, cases };
}
