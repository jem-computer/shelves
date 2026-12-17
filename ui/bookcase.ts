import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type Book, jacket } from "./data.ts";
import { bookcase, jacketMaterial } from "./materials.ts";

// Structural subset of the layout contract. Slots read left to right from
// the aisle on each side, starting at the top.
interface Face {
  readonly section: string;
  readonly bookIds: readonly string[];
}
interface Case {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly width: number;
  readonly depth: number;
  readonly front: Face;
  readonly back: Face;
}

const shelves = [1.4, 0.94, 0.48];
const columns = 4;
const capacity = columns * shelves.length;
const tileWidth = 256,
  tileHeight = 352;
const atlasWidth = columns * tileWidth;
const plateHeight = 112,
  tagSize = 80;
const coversTop = 2 * plateHeight + 2 * tagSize;

// Instanced bodies have one index per book. Merged planes have two triangles
// per jacket or label. A section plate has no associated book.
const targets = new WeakMap<T.Object3D, (Book | undefined)[]>();

/** Resolve only the nearest solid intersection, so timber blocks picks. */
export function bookAt(hit: T.Intersection): Book | undefined {
  const index = hit.instanceId ?? Math.floor((hit.faceIndex ?? -1) / 2);
  return targets.get(hit.object)?.[index];
}

function brass(p: CanvasRenderingContext2D, w: number, h: number) {
  const gradient = p.createLinearGradient(0, 0, 0, h);
  gradient.addColorStop(0, "#ffecb8");
  gradient.addColorStop(0.5, "#e4c388");
  gradient.addColorStop(1, "#bc864d");
  p.fillStyle = gradient;
  p.fillRect(0, 0, w, h);
  p.strokeStyle = p.fillStyle = "#382312";
  p.textAlign = "center";
  p.textBaseline = "middle";
}

function plate(p: CanvasRenderingContext2D, section: string) {
  brass(p, atlasWidth, plateHeight);
  p.lineWidth = 2;
  p.strokeRect(9, 9, atlasWidth - 18, plateHeight - 18);
  for (const x of [35, atlasWidth - 35]) {
    p.beginPath();
    p.arc(x, plateHeight / 2, 5, 0, Math.PI * 2);
    p.fill();
  }
  const path = section
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  const name = path.pop() ?? section;
  p.font = "bold 52px Georgia, serif";
  p.fillText(name, atlasWidth / 2, path.length ? 72 : 59, 900);
  if (path.length) {
    p.font = "bold 22px system-ui";
    p.fillText(path.join("  /  ").toUpperCase(), atlasWidth / 2, 27, 900);
  }
}

function tag(p: CanvasRenderingContext2D, count: number) {
  brass(p, tagSize, tagSize);
  p.lineWidth = 4;
  p.strokeRect(11, 23, 19, 26);
  p.beginPath();
  p.moveTo(18, 55);
  p.lineTo(37, 55);
  p.lineTo(37, 29);
  p.stroke();
  p.font = "bold 46px Georgia, serif";
  p.fillText(String(count), 56, 41, 32);
}

function placeholder(p: CanvasRenderingContext2D, title: string) {
  p.fillStyle = "#21473e";
  p.fillRect(0, 0, tileWidth, tileHeight);
  p.fillStyle = "#f8deb2";
  p.textAlign = "center";
  p.font = "24px Georgia, serif";
  const lines = title.match(/.{1,16}(?:\s|$)|.{1,16}/gu) ?? [];
  lines
    .slice(0, 8)
    .forEach((line, i) =>
      p.fillText(
        line.trim(),
        tileWidth / 2,
        186 + (i - (Math.min(8, lines.length) - 1) / 2) * 29,
        220,
      ),
    );
}

export function makeBookcase(
  plan: Case,
  books: ReadonlyMap<string, Book>,
  wood: T.Texture,
  invalidate: () => void,
) {
  const { width, depth, front, back } = plan;
  const group = new T.Group();
  group.position.set(plan.x, 0, plan.z);
  group.rotation.y = plan.yaw;
  const anchors = new Map<string, T.Object3D>();
  const deferred = new Map<Face, Array<() => void>>();
  const pending = new Set<HTMLImageElement>();
  const canvas = document.createElement("canvas");
  canvas.width = atlasWidth;
  const slots =
    Math.min(capacity, front.bookIds.length) +
    Math.min(capacity, back.bookIds.length);
  canvas.height = coversTop + tileHeight * Math.ceil(slots / columns);
  const p = canvas.getContext("2d");
  if (!p) throw Error("No canvas for bookcase");
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  // Keep UV0 local to each cover for the jacket shader.
  map.channel = 1;

  type Box = { matrix: T.Matrix4; color: T.Color; book?: Book };
  type Panel = { geometry: T.PlaneGeometry; book?: Book };
  const boards: Box[] = [],
    bodies: Box[] = [];
  const covers: Panel[] = [],
    labels: Panel[] = [];
  const meshes: T.Mesh<T.BufferGeometry, T.Material>[] = [];
  const pitch = (width - 0.14) / columns;
  const edge = depth / 2 - 0.004;
  const oak = 0xe6ac78;
  for (const [side, face] of [front, back].entries()) {
    const jackets: Array<() => void> = [];
    deferred.set(face, jackets);
    // Rotate the entire coordinate system, including the wood shader's grain.
    const turn = new T.Matrix4().makeRotationY(side * Math.PI);
    function box(
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      color: number,
      book?: Book,
    ) {
      const matrix = new T.Matrix4()
        .makeScale(w, h, d)
        .setPosition(x, y, z)
        .premultiply(turn);
      (book ? bodies : boards).push({
        matrix,
        color: new T.Color(color),
        book,
      });
    }
    function panel(
      batch: Panel[],
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      u: number,
      v: number,
      tw: number,
      th: number,
      book?: Book,
    ) {
      const geometry = new T.PlaneGeometry(w, h)
        .translate(x, y, z)
        .applyMatrix4(turn);
      const uv = geometry.getAttribute("uv").clone();
      // Inset samples to keep adjacent tiles out of the filtering footprint.
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(
          i,
          (u + 2 + uv.getX(i) * (tw - 4)) / atlasWidth,
          1 - (v + 2 + (1 - uv.getY(i)) * (th - 4)) / canvas.height,
        );
      }
      geometry.setAttribute("uv1", uv);
      batch.push({ geometry, book });
    }

    box(0, 1, 0.015, width - 0.14, 2, 0.03, 0x754128);
    for (const sign of [-1, 1]) {
      box(
        (sign * (width - 0.07)) / 2,
        1,
        (edge - 0.02) / 2,
        0.07,
        2,
        edge - 0.02,
        0xce905e,
      );
    }
    box(0, 0.21, (edge - 0.04) / 2, width - 0.14, 0.42, edge - 0.04, 0xa56742);
    box(0, 0.045, edge / 2, width, 0.09, edge, 0x935939);
    box(0, 1.94, (edge - 0.015) / 2, width, 0.2, edge - 0.015, 0xae7047);
    box(0, 2.06, edge / 2, width, 0.04, edge, oak);
    for (const y of shelves) {
      box(0, y - 0.03, edge / 2, width - 0.1, 0.06, edge, oak);
      box(0, y - 0.049, edge - 0.001, width - 0.1, 0.005, 0.006, 0xffc880);
    }
    if (face.section && face.bookIds.length) {
      const v = side * plateHeight;
      p.save();
      p.translate(0, v);
      plate(p, face.section);
      p.restore();
      panel(
        labels,
        0,
        1.94,
        edge - 0.012,
        width * 0.78,
        0.16,
        0,
        v,
        atlasWidth,
        plateHeight,
      );
    }

    for (const [slot, id] of face.bookIds.slice(0, capacity).entries()) {
      const book = books.get(id);
      if (!book || anchors.has(id)) continue;
      const ratio =
        book.coverRatio > 0 && Number.isFinite(book.coverRatio)
          ? book.coverRatio
          : 256 / 370;
      const h = Math.min(0.376, (pitch - 0.06) / ratio);
      const w = h * ratio;
      const x = ((slot % columns) - 1.5) * pitch;
      const floor = shelves[Math.floor(slot / columns)];
      const y = floor + h / 2;
      const z = edge - 0.064;
      box(x, y, z - 0.024, w, h, 0.046, 0x3b2c21, book);
      const anchor = new T.Object3D();
      anchor.position.set(x, y, z);
      anchor.applyMatrix4(turn);
      group.add(anchor);
      anchors.set(id, anchor);

      const u = (covers.length % columns) * tileWidth;
      const v = coversTop + Math.floor(covers.length / columns) * tileHeight;
      panel(covers, x, y, z, w, h, u, v, tileWidth, tileHeight, book);
      p.save();
      p.translate(u, v);
      placeholder(p, book.title);
      p.restore();
      if (book.cover)
        jackets.push(() => {
          const image = new Image();
          pending.add(image);
          image.onload = () => {
            if (!pending.delete(image)) return;
            p.drawImage(image, u + 2, v + 2, tileWidth - 4, tileHeight - 4);
            map.needsUpdate = true;
            invalidate();
          };
          image.onerror = () => pending.delete(image);
          image.src = jacket(book);
        });
      if (book.editionCount > 1) {
        const left = slot * tagSize,
          top = 2 * plateHeight + side * tagSize;
        p.save();
        p.translate(left, top);
        tag(p, book.editionCount);
        p.restore();
        panel(
          labels,
          x,
          floor - 0.03,
          edge + 0.003,
          0.078,
          0.054,
          left,
          top,
          tagSize,
          tagSize,
          book,
        );
      }
    }
  }

  function batchBoxes(boxes: Box[], material: T.Material) {
    const mesh = new T.InstancedMesh(
      new T.BoxGeometry(),
      material,
      boxes.length,
    );
    boxes.forEach(({ matrix, color }, i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color);
    });
    mesh.castShadow = mesh.receiveShadow = true;
    if (boxes === bodies)
      targets.set(
        mesh,
        boxes.map((b) => b.book),
      );
    meshes.push(mesh);
  }
  function batchPanels(panels: Panel[], material: T.Material) {
    const mesh = new T.Mesh(
      mergeGeometries(panels.map((p) => p.geometry)),
      material,
    );
    targets.set(
      mesh,
      panels.map((p) => p.book),
    );
    meshes.push(mesh);
  }
  batchBoxes(boards, bookcase(wood));
  if (bodies.length) batchBoxes(bodies, new T.MeshStandardMaterial());
  if (covers.length) batchPanels(covers, jacketMaterial(map));
  if (labels.length) batchPanels(labels, new T.MeshBasicMaterial({ map }));
  group.add(...meshes);

  // Draw placeholders on both sides, request images only on approach.
  function reveal(face: Face) {
    const jackets = deferred.get(face);
    if (!jackets) return;
    deferred.delete(face);
    for (const load of jackets) load();
  }
  function dispose() {
    deferred.clear();
    if (!meshes.length) return;
    group.removeFromParent();
    group.clear();
    anchors.clear();
    for (const image of pending) {
      image.onload = image.onerror = null;
      image.removeAttribute("src");
    }
    pending.clear();
    for (const mesh of meshes) {
      targets.delete(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      if (mesh instanceof T.InstancedMesh) mesh.dispose();
    }
    meshes.length = 0;
    map.dispose();
    canvas.width = canvas.height = 0;
  }
  return { group, anchors, reveal, dispose };
}
