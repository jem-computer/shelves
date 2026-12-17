import { test } from "node:test";
import assert from "node:assert/strict";
import { filmLut } from "../ui/cinema.ts";

test("the film LUT preserves a smooth grey ramp from cool black to warm white", () => {
  const grade = filmLut();
  const { width: n, height, depth, data } = grade.image;
  assert.equal(height, n);
  assert.equal(depth, n);
  assert.ok(data);
  assert.equal(data.length, n * n * n * 4);
  const sample = (r: number, g: number, b: number) => {
    const i = (r + n * (g + b * n)) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const black = sample(0, 0, 0);
  const white = sample(n - 1, n - 1, n - 1);
  assert.ok(black[2] > black[0] && black[2] < 20);
  assert.ok(white[0] > white[2] && white[2] > 230);
  let last = black;
  for (let i = 1; i < n; i++) {
    const value = sample(i, i, i);
    for (let channel = 0; channel < 3; channel++)
      assert.ok(
        value[channel] >= last[channel] && value[channel] - last[channel] < 20,
      );
    last = value;
  }
  for (let channel = 0; channel < 3; channel++) {
    const color = [0, 0, 0];
    color[channel] = Math.floor(n * 0.44);
    const rgb = sample(color[0], color[1], color[2]);
    assert.equal(rgb.indexOf(Math.max(...rgb)), channel);
  }
  grade.dispose();
});
