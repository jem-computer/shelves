import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "three";
import { woodland } from "../ui/scenery.ts";

test("rays through the glass reach the forest even at grazing angles", () => {
  for (const width of [4, 12, 116]) {
    const forest = new T.Mesh(woodland(width), new T.MeshBasicMaterial());
    const ray = new T.Raycaster();
    for (const x of [-width / 2 + 0.001, 0, width / 2 - 0.001]) {
      for (const y of [0.01, 1.57, 5.49]) {
        ray.ray.origin.set(x, y, 0);
        for (const dx of [-100, -1, 0, 1, 100]) {
          for (const dy of [-20, 0, 20]) {
            ray.ray.direction.set(dx, dy, -1).normalize();
            const [hit] = ray.intersectObject(forest);
            assert.ok(hit, JSON.stringify({ width, x, y, dx, dy }));
            assert.ok(hit.distance < width + 30);
          }
        }
      }
    }
    forest.geometry.dispose();
    forest.material.dispose();
  }
});

test("wider rooms preserve the tree line's scale, distance and mesh budget", () => {
  const view = (width: number) => {
    const forest = new T.Mesh(woodland(width), new T.MeshBasicMaterial());
    const sample = (x: number) => {
      const ray = new T.Raycaster(
        new T.Vector3(x, 1.57, 0),
        new T.Vector3(0, 0, -1),
      );
      const [hit] = ray.intersectObject(forest);
      assert.ok(hit.uv);
      return { u: hit.uv.x, distance: hit.distance };
    };
    const a = sample(-1),
      b = sample(1);
    const count = forest.geometry.attributes.position.count;
    forest.geometry.dispose();
    forest.material.dispose();
    return { span: b.u - a.u, distance: a.distance, count };
  };
  const small = view(12);
  const large = view(116);
  assert.ok(small.span > 0 && Math.abs(large.span - small.span) < 1e-6);
  assert.ok(
    small.distance > 7 && Math.abs(small.distance - large.distance) < 1e-6,
  );
  assert.equal(small.count, large.count);
});
