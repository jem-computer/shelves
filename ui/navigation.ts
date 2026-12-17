import {
  planLibrary,
  type LibraryCase,
  type LibraryFace,
} from "../shared/library-layout.ts";
import type { RoomCatalog } from "../shared/room-catalog.ts";

interface Stop {
  shelf: LibraryCase;
  face: LibraryFace;
  yaw: number;
}
type Point = { x: number; z: number };
export const caseLimit = 5;
const cell = (x: number, z: number) =>
  Math.floor(x / 6) + "," + Math.floor(z / 6);

export function navigation({ works }: RoomCatalog) {
  const byId = new Map(works.map((w) => [w.book.id, w]));
  const plan = planLibrary(works.map((w) => w.book));
  const rows = new Map<number, LibraryCase[]>();
  const cells = new Map<string, LibraryCase[]>();
  for (const shelf of plan.cases) {
    const key = cell(shelf.x, shelf.z);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key)!.push(shelf);
    if (!rows.has(shelf.z)) rows.set(shelf.z, []);
    rows.get(shelf.z)!.push(shelf);
  }

  const stops: Stop[] = [];
  const editions = new Map<string, Stop>();
  function add(shelf: LibraryCase, face: LibraryFace, yaw: number) {
    if (!face.bookIds.length) return;
    const stop = { shelf, face, yaw };
    stops.push(stop);
    for (const id of face.bookIds)
      for (const edition of byId.get(id)!.editionIds)
        editions.set(edition, stop);
  }
  for (const row of rows.values()) {
    for (const shelf of row) add(shelf, shelf.front, shelf.yaw);
    for (const shelf of row.reverse())
      add(shelf, shelf.back, shelf.yaw + Math.PI);
  }

  const counts = new Map<string, number>();
  for (const { face } of stops)
    counts.set(
      face.section,
      (counts.get(face.section) ?? 0) + face.bookIds.length,
    );
  const offsets = new Map<string, number>();
  const directory = stops.map(({ face: { section, bookIds } }) => {
    const start = offsets.get(section) ?? 0;
    const end = start + bookIds.length;
    offsets.set(section, end);
    const range =
      counts.get(section)! > bookIds.length
        ? " · " + (start + 1) + "–" + end
        : "";
    return { id: bookIds[0], section, range };
  });
  function destination(id: string, aspect: number) {
    const stop = editions.get(id);
    if (!stop) return plan.spawn;
    const { shelf, yaw } = stop;
    const distance =
      shelf.depth / 2 + Math.min(2.65, Math.max(1.85, 1.75 / aspect));
    return {
      x: shelf.x + Math.sin(yaw) * distance,
      z: shelf.z + Math.cos(yaw) * distance,
      yaw,
    };
  }

  // Limit collision and streaming queries to the surrounding grid cells.
  function nearby(p: Point) {
    const result: LibraryCase[] = [];
    for (const dx of [-6, 0, 6])
      for (const dz of [-6, 0, 6]) {
        const bucket = cells.get(cell(p.x + dx, p.z + dz));
        if (bucket) result.push(...bucket);
      }
    return result;
  }

  function blocked(x: number, z: number) {
    return nearby({ x, z }).some((s) => {
      const dx = x - s.x,
        dz = z - s.z;
      const c = Math.cos(s.yaw),
        t = Math.sin(s.yaw);
      return (
        Math.abs(dx * c - dz * t) < s.width / 2 + 0.22 &&
        Math.abs(dx * t + dz * c) < s.depth / 2 + 0.22
      );
    });
  }

  function view(p: Point, yaw: number) {
    const dx = Math.sin(yaw),
      dz = Math.cos(yaw);
    const candidates = nearby(p)
      .map((shelf) => {
        const x = p.x - shelf.x,
          z = p.z - shelf.z;
        const distance = Math.hypot(x, z);
        const ahead = x * dx + z * dz;
        const side = x * Math.sin(shelf.yaw) + z * Math.cos(shelf.yaw);
        const face = side > 0 ? shelf.front : shelf.back;
        return {
          shelf,
          face,
          distance,
          ahead,
          side,
          score: distance + Math.abs(x * dz - z * dx) * 0.6 - ahead * 0.45,
        };
      })
      .filter((c) => c.distance < 5.8 && c.ahead > -1.1)
      .sort((a, b) => a.score - b.score)
      .slice(0, caseLimit);
    const current = candidates.find(
      (c) =>
        c.ahead > 0 &&
        Math.abs(c.side) > c.shelf.depth / 2 &&
        c.face.bookIds.length,
    );
    return {
      cases: candidates.map((c) => c.shelf),
      face: current?.face,
      visible: candidates.filter(
        (c) =>
          c.ahead > 0 &&
          c.distance < 4.6 &&
          Math.abs(c.side) > c.shelf.depth / 2,
      ),
    };
  }
  return { plan, byId, directory, editions, destination, blocked, view };
}
