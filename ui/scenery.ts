import * as T from "three";
import { canopy, forestLight } from "./materials.ts";

export interface WindowBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
}

// The panorama runs along the glass at a fixed scale. Bend the undergrowth
// underfoot and the crown overhead. Quarter circles close both ends, even
// when looking almost parallel to the window from the last bay.
const ground = -0.24;
const radius = 14;
const profile = [
  // distance from glass, elevation, latitude in Misty Pines
  [0, ground, 0.17],
  [7, ground, 0.26],
  [13, -0.46, 0.315],
  [14, -0.55, 0.33],
  [14, 0.12, 0.45],
  [14, 1.57, 0.54],
  [14, 5, 0.62],
  [14, 10, 0.71],
  [13, 15, 0.76],
  [10, 18, 0.8],
  [5, 20, 0.84],
  [0, 20, 0.9],
];

export function woodland(width: number) {
  const turns = 16;
  const steps = turns * 2 + 1;
  const mesh = new T.PlaneGeometry(1, 1, steps, profile.length - 1);
  const { position, uv } = mesh.attributes;
  for (let i = 0; i <= steps; i++) {
    const side = i <= turns ? -1 : 1;
    const angle = ((Math.min(i, steps - i) / turns - 1) * -Math.PI) / 2;
    const arc = side * (width / 2 + angle * radius);
    profile.forEach(([distance, height, latitude], row) => {
      const index = (profile.length - 1 - row) * (steps + 1) + i;
      position.setXYZ(
        index,
        side * (width / 2 + distance * Math.sin(angle)),
        height,
        -distance * Math.cos(angle),
      );
      uv.setXY(index, 0.052 + arc / (2 * Math.PI * radius), latitude);
    });
  }
  return mesh;
}

// Wrap a narrow strip from the central pine around tapered, flared trunks.
// Keep the texture seam on the far side and bury the roots in the terrain.
function pine() {
  const rings = [20.5, 15, 10, 5, 2, 0.6, 0.19, 0.06, -0.06];
  const sides = 16;
  const mesh = new T.CylinderGeometry(
    1,
    1,
    1,
    sides,
    rings.length - 1,
    true,
    Math.PI,
  );
  const { position, uv } = mesh.attributes;
  const colors = [];
  for (let i = 0; i < position.count; i++) {
    const h = rings[Math.floor(i / (sides + 1))];
    const x = position.getX(i),
      z = position.getZ(i);
    const foot = Math.max(0, 1 - h / 0.65);
    const r =
      1 -
      h * 0.036 +
      foot ** 3 * (0.45 + 0.27 * Math.sin(6 * Math.atan2(x, z)));
    position.setXYZ(i, x * r + Math.sin(h) * 0.055, h, z * r);
    uv.setXY(
      i,
      0.46 + uv.getX(i) * 0.009,
      0.356 + Math.log(1 + h * 0.42) * 0.174,
    );
    const light = (1.38 - x * 0.72 - z * 0.16) * (1 - 0.56 * foot);
    // Let the upper trunks disappear into the mist below the canopy.
    colors.push(
      light * 0.75,
      light * 1.14,
      light * 1.23,
      1 - T.MathUtils.smoothstep(h, 5, 16),
    );
  }
  mesh.setAttribute("color", new T.Float32BufferAttribute(colors, 4));
  return mesh;
}

export function scenery(
  bounds: WindowBounds,
  forest: T.Texture,
  sun: T.DirectionalLight,
) {
  const width = bounds.maxX - bounds.minX;
  const group = new T.Group();
  group.position.set(bounds.minX + width / 2, 0, bounds.minZ);
  forest.wrapS = T.RepeatWrapping;
  group.add(
    new T.Mesh(woodland(width), forestLight(forest, sun)),
    canopy(sun, width),
  );

  const material = new T.MeshBasicMaterial({
    map: forest,
    vertexColors: true,
    transparent: true,
  });
  const count = Math.ceil(width / 3);
  const trees = new T.InstancedMesh(pine(), material, count);
  trees.castShadow = true;
  // A soft contact patch anchors each foot even outside the sun shadow map.
  const disk = new T.CircleGeometry(1, 16).rotateX(-Math.PI / 2);
  const shade = new Float32Array(disk.attributes.position.count * 4);
  shade[3] = 0.92;
  disk.setAttribute("color", new T.BufferAttribute(shade, 4));
  const shadows = new T.InstancedMesh(
    disk,
    new T.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
    }),
    count,
  );
  const tree = new T.Object3D();
  let seed = 4529;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < count; i++) {
    const x = ((i + 0.17 + random() * 0.66) / count - 0.5) * width;
    const depth = (i % 2 ? 4.6 : 1.7) + random() * 1.5;
    const size = 0.12 + random() * 0.12;
    tree.position.set(x, ground, -depth);
    tree.scale.set(size, 1, size);
    tree.rotation.z = (random() - 0.5) * 0.04;
    tree.updateMatrix();
    trees.setMatrixAt(i, tree.matrix);
    tree.position.y += 0.006;
    tree.rotation.z = 0;
    tree.scale.set(size * 4, 1, size * 4);
    tree.updateMatrix();
    shadows.setMatrixAt(i, tree.matrix);
  }
  group.add(trees, shadows);
  return group;
}
