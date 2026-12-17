import * as T from "three";
import type { LibraryCase, LibraryFace } from "../shared/library-layout.ts";
import type { RoomCatalog, RoomWork } from "../shared/room-catalog.ts";
import { navigation } from "./navigation.ts";
import { makeBookcase, bookAt } from "./bookcase.ts";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

import { scenery } from "./scenery.ts";
import { cinema } from "./cinema.ts";
import { glass, floorFinish, foliage } from "./materials.ts";

const clamp = T.MathUtils.clamp;

export function enter(
  canvas: HTMLCanvasElement,
  catalog: RoomCatalog,
  pick: (work: RoomWork) => void,
  here: (works: readonly RoomWork[]) => void,
) {
  const nav = navigation(catalog);
  const { plan, byId, directory } = nav;
  const books = new Map(catalog.works.map((w) => [w.book.id, w.book]));
  // Keep the window seats outside the planner's clear walking aisles.
  const bounds = { ...plan.bounds, minZ: plan.bounds.minZ - 2.6 };
  const { minX, maxX, minZ, maxZ } = bounds;
  const width = maxX - minX,
    depth = maxZ - minZ,
    centerZ = (minZ + maxZ) / 2;
  const diagonal = Math.hypot(width, depth);
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "low-power",
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const scene = new T.Scene();
  scene.background = new T.Color(0xd8decc);
  const camera = new T.PerspectiveCamera(62, 1, 0.04, diagonal + 40);
  camera.rotation.order = "YXZ";

  let seed = 919;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const loader = new T.TextureLoader();
  let disposed = false,
    dirty = true;
  const texture = (url: string) => {
    const t = loader.load(url, () => {
      dirty = true;
    });
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  const wood = texture("/walnut.jpg");
  const forest = texture("/forest.jpg");
  const world = new T.Group();
  scene.add(world);
  const group = (x: number, y: number, z: number, angle = 0) => {
    const g = new T.Group();
    g.position.set(x, y, z);
    g.rotation.y = angle;
    world.add(g);
    return g;
  };
  // Batch the fixed timber and trim by material.
  const batch = new Map<T.Material, Array<[T.Matrix4, T.Color]>>();
  const timber = new T.MeshStandardMaterial({ map: wood, roughness: 0.7 });
  const paint = new T.MeshStandardMaterial({ roughness: 0.85 });
  const box = (
    g: T.Group,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    mat: T.Material = paint,
    roll = 0,
  ) => {
    const o = new T.Object3D();
    o.position.set(x, y, z);
    o.scale.set(w, h, d);
    o.rotation.z = roll;
    g.updateMatrix();
    o.updateMatrix();
    const list = batch.get(mat) ?? [];
    list.push([o.matrix.premultiply(g.matrix), new T.Color(color)]);
    batch.set(mat, list);
  };
  const place = (
    g: T.Group,
    mesh: T.Mesh,
    x: number,
    y: number,
    z: number,
    shadow = true,
  ) => {
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = shadow;
    g.add(mesh);
    return mesh;
  };
  const metal = new T.MeshStandardMaterial({
    color: 0xc69854,
    roughness: 0.35,
    metalness: 0.6,
  });
  const opal = glass();
  function pole(
    g: T.Group,
    x: number,
    y: number,
    z: number,
    r: number,
    h: number,
    top = r,
    material: T.Material = metal,
  ) {
    return place(
      g,
      new T.Mesh(new T.CylinderGeometry(top, r, h, 24), material),
      x,
      y,
      z,
    );
  }
  const shade = document.createElement("canvas");
  shade.width = shade.height = 128;
  const ctx = shade.getContext("2d");
  if (!ctx) throw Error("No 2D canvas");
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(24,9,2,.82)");
  gradient.addColorStop(0.55, "rgba(22,7,1,.37)");
  gradient.addColorStop(1, "rgba(14,2,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const shadowMat = new T.MeshBasicMaterial({
    map: new T.CanvasTexture(shade),
    transparent: true,
    depthWrite: false,
  });
  const shadow = (
    g: T.Group,
    x: number,
    z: number,
    w: number,
    d: number,
    y = 0.006,
  ) => {
    place(
      g,
      new T.Mesh(new T.PlaneGeometry(w, d), shadowMat),
      x,
      y,
      z,
      false,
    ).rotation.x = -Math.PI / 2;
  };
  const iron = 0x241f1a,
    oak = 0xe6ac78;
  const sun = new T.DirectionalLight(0xffe0af, 8.5);
  const radius = diagonal / 2 + 4;
  sun.target.position.set(0, 1.5, centerZ);
  sun.position
    .set(-3.4, 4.2, -9.6)
    .normalize()
    .multiplyScalar(radius + 5)
    .add(sun.target.position);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, {
    left: -radius,
    right: radius,
    top: radius,
    bottom: -radius,
    near: 0.1,
    far: 2 * radius + 10,
  });
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 2.45;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.008;
  scene.add(sun, sun.target, new T.HemisphereLight(0xd0e8ff, 0xffc290, 0.65));
  const fill = new T.DirectionalLight(0xffe6c4, 0.36);
  fill.position.set(2, 5, 5);
  scene.add(fill);
  const bounce = new T.PointLight(0xbae3ff, 16, 10, 2);
  bounce.position.set(0, 3.4, minZ - 1.73);
  scene.add(bounce);

  scene.add(scenery(bounds, forest, sun));
  const film = cinema(renderer, camera, sun, bounds);
  const floor = floorFinish(wood, bounds);
  // A double-height glazed reading bay.
  for (let i = 0; i <= Math.ceil(depth / 0.225); i++) {
    const z = minZ + i * 0.225;
    for (let j = -Math.ceil(maxX / 4.4) - 1; j <= Math.ceil(maxX / 4.4); j++) {
      const c = [0xffc787, 0xf4c690, 0xe4b17c, 0xf5bd86][
        Math.floor(random() * 4)
      ];
      box(
        world,
        (j + 0.5) * 4.4 + ((i % 3) - 1) * 1.36,
        -0.048,
        z,
        4.397,
        0.094,
        0.222,
        c,
        floor,
      );
    }
  }
  box(world, 0, -0.13, centerZ, width, 0.13, depth, iron);
  box(world, 0, 5.59, centerZ, width + 0.4, 0.16, depth + 0.3, oak, timber);
  box(world, 0, 2.75, maxZ, width, 5.6, 0.14, 0xd6c6a4);
  for (let i = 0; i < width; i++) {
    const x = minX + i;
    box(world, x, 2.75, minZ, 0.048, 5.5, 0.092, iron);
    if (i % 3 === 0) {
      box(world, x, 2.75, minZ + 0.19, 0.29, 5.5, 0.36, oak, timber);
      box(world, x, 5.3, centerZ, 0.28, 0.42, depth, oak, timber);
    }
  }
  for (let i = 0; i < 7; i++)
    box(world, 0, i * 0.915, minZ, width, 0.05, 0.1, iron);
  for (let i = 0; i < depth; i++)
    box(world, 0, 5.44, minZ + i, width, 0.14, 0.12, oak, timber);
  for (const side of [-1, 1]) {
    box(world, maxX * side, 2.75, centerZ, 0.25, 5.6, depth + 0.2, 0xc1a680);
    for (let i = 0; i < 4; i++) {
      const x = side * width * 0.21,
        z = minZ + ((i + 0.5) * depth) / 4;
      const pendant = new T.PointLight(0xffb45f, 3.6, 4.4);
      pendant.position.set(x, 3.74, z);
      scene.add(pendant);
      box(world, x, 4.72, z, 0.03, 1.6, 0.03, iron);
      pole(world, x, 3.97, z, 0.14, 0.1);
      const globe = place(
        world,
        new T.Mesh(new T.SphereGeometry(0.285, 30, 20), opal),
        x,
        3.76,
        z,
        false,
      );
      globe.scale.y = 0.82;
      pole(world, x, 3.76, z, 0.29, 0.017);
      pole(world, x, 3.53, z, 0.065, 0.042);
    }
  }

  const blockers: Array<(x: number, z: number) => boolean> = [];
  const block = (g: T.Group, w: number, d: number) => {
    const v = new T.Vector3();
    g.updateMatrix();
    const transform = g.matrix.clone().invert();
    blockers.push((x, z) => {
      v.set(x, 0, z).applyMatrix4(transform);
      return Math.abs(v.x) < w / 2 + 0.21 && Math.abs(v.z) < d / 2 + 0.21;
    });
  };
  const leather = new T.MeshStandardMaterial({
    color: 0x305344,
    roughness: 0.42,
  });
  const chairWood = new T.MeshStandardMaterial({ map: wood, color: oak });
  function chair(x: number, z: number, angle: number) {
    const g = group(x, 0, z, angle);
    shadow(g, 0, 0, 1.74, 1.48);
    block(g, 0.83, 0.8);
    for (const s of [-1, 1]) {
      for (const end of [-1, 1]) {
        shadow(g, s * 0.345, end * 0.292, 0.36, 0.29);
        pole(g, s * 0.345, 0.028, end * 0.292, 0.052, 0.054, 0.051);
        box(
          g,
          s * 0.365,
          0.225,
          end * 0.292,
          0.065,
          0.45,
          0.07,
          oak,
          timber,
          s * -0.09,
        );
      }
      place(
        g,
        new T.Mesh(
          new RoundedBoxGeometry(0.09, 0.08, 0.92, 2, 0.035),
          chairWood,
        ),
        s * 0.39,
        0.61,
        0,
      );
      box(g, s * 0.38, 0.42, 0.29, 0.06, 0.4, 0.09, oak, timber);
      box(g, s * 0.38, 0.52, -0.3, 0.08, 0.5, 0.09, oak, timber);
    }
    box(g, 0, 0.34, 0, 0.81, 0.086, 0.81, oak, timber);
    place(
      g,
      new T.Mesh(new RoundedBoxGeometry(0.714, 0.135, 0.76, 3, 0.058), leather),
      0,
      0.44,
      0,
    );
    place(
      g,
      new T.Mesh(new RoundedBoxGeometry(0.738, 0.81, 0.141, 3, 0.066), leather),
      0,
      0.785,
      -0.356,
    ).rotation.x = -0.22;

    for (let i = -2; i <= 2; i++) {
      place(
        g,
        new T.Mesh(
          new RoundedBoxGeometry(0.148, 0.748, 0.107, 3, 0.052),
          leather,
        ),
        i * 0.14,
        0.802,
        -0.309,
      ).rotation.x = -0.22;
    }
    box(g, 0, 0.67, -0.478, 0.752, 0.08, 0.09, oak, timber);
  }
  const nook = minZ + 1.34;
  chair(-1.16, nook, 0.78);
  chair(1.16, nook, -0.78);
  const table = group(0, 0, nook + 0.28);
  block(table, 0.9, 0.9);
  shadow(table, 0, 0, 1.75, 1.48);
  pole(table, 0, 0.018, 0, 0.314, 0.037, 0.316);
  pole(table, 0, 0.591, 0, 0.471, 0.031, 0.476);
  pole(table, 0, 0.076, 0, 0.32, 0.1, 0.275, chairWood);
  pole(table, 0, 0.33, 0, 0.12, 0.53, 0.08, chairWood);
  pole(table, 0, 0.64, 0, 0.5, 0.08, 0.5, chairWood);
  box(table, -0.19, 0.717, 0.086, 0.267, 0.064, 0.364, 0x87351f);
  box(table, -0.2, 0.714, 0.093, 0.266, 0.043, 0.357, 0xffe4ad);
  pole(table, 0.09, 0.701, -0.12, 0.114, 0.043);
  pole(table, 0.09, 0.935, -0.12, 0.013, 0.448);
  pole(table, 0.09, 1.167, -0.12, 0.218, 0.225, 0.155, opal);
  pole(table, 0.09, 1.055, -0.12, 0.22, 0.012);
  pole(table, 0.09, 1.28, -0.12, 0.16, 0.009);
  const lamp = new T.PointLight(0xffb45c, 2.35, 2.65);
  lamp.position.set(0.09, 1.04, nook + 0.16);
  scene.add(lamp);
  for (const s of [-1, 1]) {
    const plant = group(s * Math.min(maxX - 0.63, 2.59), 0, minZ + 0.83);
    block(plant, 0.68, 0.68);
    shadow(plant, 0, 0, 1.3, 1.1);
    pole(
      plant,
      0,
      0.254,
      0,
      0.2,
      0.508,
      0.33,
      new T.MeshStandardMaterial({ color: 0xaf5941 }),
    );

    pole(
      plant,
      0,
      0.49,
      0,
      0.344,
      0.069,
      0.344,
      new T.MeshStandardMaterial({ color: 0xb66042 }),
    );
    pole(
      plant,
      0,
      0.525,
      0,
      0.302,
      0.006,
      0.302,
      new T.MeshStandardMaterial({ color: 0x25130a }),
    );
    place(plant, foliage(random), 0, 0, 0);
  }
  for (const [material, boxes] of batch) {
    const mesh = new T.InstancedMesh(
      new T.BoxGeometry(),
      material,
      boxes.length,
    );
    boxes.forEach(([matrix, color], i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, color);
    });
    mesh.castShadow = mesh.receiveShadow = true;
    world.add(mesh);
  }
  batch.clear();
  // A reading light follows the most recent MCP reference on these shelves.
  const guide = new T.Group();
  guide.visible = false;

  scene.add(guide);
  const pageLight = new T.PointLight(0xffb640, 0.32, 0.62);
  const glow = new T.Sprite(
    new T.SpriteMaterial({
      map: shadowMat.map,
      color: 0xffaa42,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const spark = new T.Mesh(
    new T.OctahedronGeometry(0.024),
    new T.MeshBasicMaterial({ color: new T.Color(12, 6, 1.2) }),
  );
  guide.add(pageLight, spark, glow);
  const startPoint = new T.Vector3(),
    endPoint = new T.Vector3();
  glow.scale.setScalar(0.3);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let began = 0;
  const mounted = new Map<LibraryCase, ReturnType<typeof makeBookcase>>();
  // One cheap solid per distant case keeps sight lines and shadows intact.
  const distant = new T.InstancedMesh(
    new T.BoxGeometry(),
    new T.MeshStandardMaterial({ map: wood, color: 0x955833 }),
    plan.cases.length,
  );
  const indices = new Map(plan.cases.map((s, i) => [s, i]));
  function proxy(s: LibraryCase, show: boolean) {
    const matrix = new T.Matrix4().makeRotationY(s.yaw);
    matrix.scale(new T.Vector3(s.width, show ? 2.08 : 0, s.depth));
    matrix.setPosition(s.x, show ? 1.04 : -1, s.z);
    distant.setMatrixAt(indices.get(s)!, matrix);
    distant.instanceMatrix.needsUpdate = true;
    renderer.shadowMap.needsUpdate = true;
  }
  plan.cases.forEach((s) => proxy(s, true));
  distant.castShadow = distant.receiveShadow = true;
  world.add(distant);
  let following = "";
  let anchor: T.Object3D | undefined;
  function follow(id = "") {
    following = id;
    const stop = nav.editions.get(id);
    const representative = stop?.face.bookIds.find((key) =>
      byId.get(key)!.editionIds.includes(id),
    );
    const obj =
      stop && representative
        ? mounted.get(stop.shelf)?.anchors.get(representative)
        : undefined;
    if (obj === anchor) return;
    anchor = obj;
    guide.visible = !!obj;
    dirty = true;
    if (!obj) return;
    startPoint.copy(guide.position);
    obj.localToWorld(endPoint.set(0.14, 0.09, 0.08));
    if (still || startPoint.distanceTo(endPoint) > 3) startPoint.copy(endPoint);
    guide.position.copy(startPoint);
    began = performance.now();
  }
  let current: LibraryFace | undefined;
  function refresh() {
    const { cases, face, visible } = nav.view(camera.position, yaw);
    for (const [s, c] of mounted)
      if (!cases.includes(s)) {
        c.dispose();
        mounted.delete(s);
        proxy(s, true);
      }
    for (const s of cases)
      if (!mounted.has(s)) {
        const c = makeBookcase(s, books, wood, () => {
          dirty = true;
        });
        mounted.set(s, c);
        world.add(c.group);
        proxy(s, false);
      }
    for (const c of visible) mounted.get(c.shelf)?.reveal(c.face);
    if (face !== current) {
      current = face;
      here(face?.bookIds.map((id) => byId.get(id)!) ?? []);
    }
    follow(following);
  }
  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    // Bound the multisampled HDR and postprocess buffers on large Retina displays.
    const ratio = Math.min(
      devicePixelRatio,
      1.5,
      Math.sqrt(2_400_000 / (w * h)),
    );
    renderer.setDrawingBufferSize(w, h, ratio);
    film.resize();
    camera.aspect = w / h;
    camera.fov = Math.max(
      62,
      (2 * Math.atan(0.56 / camera.aspect) * 180) / Math.PI,
    );
    camera.updateProjectionMatrix();
    dirty = true;
  });
  resize.observe(canvas);
  const keys = new Set<string>();
  const input = new AbortController();
  const opts = { signal: input.signal };
  let yaw = 0,
    pitch = 0.046,
    roll = 0,
    last = performance.now(),
    frame = 0;
  let drag: { x: number; y: number; yaw: number; pitch: number } | undefined;
  let hold: number | undefined;
  function focus(id: string) {
    stopWalking();
    drag = undefined;
    keys.clear();
    const pose = nav.destination(
      id,
      canvas.clientWidth / (canvas.clientHeight || 1),
    );
    camera.position.set(pose.x, 1.42, pose.z);
    yaw = pose.yaw;
    pitch = -0.115;
    roll = 0;
    refresh();
    dirty = true;
  }
  function stopWalking() {
    if (hold !== undefined) window.clearTimeout(hold);
    hold = undefined;
    keys.delete("Hold");
  }
  const ray = new T.Raycaster();
  function target(event: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(
      new T.Vector2(
        (2 * (event.clientX - r.left)) / r.width - 1,
        1 - (2 * (event.clientY - r.top)) / r.height,
      ),
      camera,
    );
    ray.far = 6;
    const hit = ray
      .intersectObjects(world.children, true)
      .find(
        (h) => h.object instanceof T.Mesh && h.object.material !== shadowMat,
      );
    return hit && bookAt(hit);
  }
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      canvas.focus();
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, yaw, pitch };
      if (e.pointerType === "touch") {
        stopWalking();
        hold = window.setTimeout(() => keys.add("Hold"), 400);
      }
    },
    opts,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!drag) {
        canvas.style.cursor = target(e) ? "pointer" : "grab";
        return;
      }
      yaw = drag.yaw + (e.clientX - drag.x) * 0.0042;
      if (
        !keys.has("Hold") &&
        Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6
      )
        stopWalking();
      pitch = clamp(drag.pitch + (e.clientY - drag.y) * 0.0042, -1.36, 1.36);
      dirty = true;
    },
    opts,
  );
  canvas.addEventListener(
    "pointerup",
    (e) => {
      const walking = keys.has("Hold");
      stopWalking();
      if (
        !walking &&
        drag &&
        Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6
      ) {
        const b = target(e);
        if (b) {
          keys.clear();
          pick(byId.get(b.id)!);
        }
      }
      drag = undefined;
    },
    opts,
  );
  canvas.addEventListener(
    "pointercancel",
    () => {
      stopWalking();
      drag = undefined;
    },
    opts,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        document.querySelector("dialog") ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (
        [
          "KeyW",
          "KeyA",
          "KeyS",
          "KeyD",
          "KeyQ",
          "KeyE",
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
        ].includes(e.code)
      ) {
        e.preventDefault();
        keys.add(e.code);
      }
    },
    opts,
  );
  window.addEventListener("keyup", (e) => keys.delete(e.code), opts);
  window.addEventListener(
    "blur",
    () => {
      stopWalking();
      keys.clear();
    },
    opts,
  );
  const key = (k: string) => Number(keys.has(k));
  const valid = (x: number, z: number) =>
    x > minX + 0.36 &&
    x < maxX - 0.36 &&
    z > minZ + 0.62 &&
    z < maxZ - 0.32 &&
    !nav.blocked(x, z) &&
    !blockers.some((block) => block(x, z));
  let lastYaw = yaw;
  function tick(now: number) {
    if (disposed) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (guide.visible && !still) {
      const t = clamp((now - began) / 1250, 0, 1);
      const arc = Math.sin(t * Math.PI);
      guide.position.lerpVectors(startPoint, endPoint, t * t * (3 - 2 * t));
      guide.position.y += arc * 0.44 + 0.029 * Math.sin(now * 0.004);
      guide.position.z += arc * 1.18;
      spark.rotation.y = now * 0.002;
      glow.scale.setScalar(0.32 + 0.04 * Math.cos(now * 0.004));
      dirty = true;
    }
    if (keys.size || Math.abs(roll) > 0.0005) {
      const ahead =
          key("KeyW") -
          key("KeyS") +
          key("ArrowUp") -
          key("ArrowDown") +
          key("Hold"),
        right = key("KeyD") - key("KeyA");
      const speed = (dt * 2.2) / Math.max(1, Math.hypot(ahead, right));
      yaw += dt * 1.65 * (key("ArrowLeft") - key("ArrowRight"));
      roll = T.MathUtils.damp(roll, (key("KeyQ") - key("KeyE")) * 0.51, 7, dt);
      const p = camera.position;
      const x = p.x + speed * (right * Math.cos(yaw) - ahead * Math.sin(yaw));
      const z = p.z - speed * (ahead * Math.cos(yaw) + right * Math.sin(yaw));
      if (valid(x, p.z)) p.x = x;
      if (valid(p.x, z)) p.z = z;
      dirty = true;
    }
    if (dirty) {
      if (lastYaw !== yaw || keys.size) refresh();
      lastYaw = yaw;
      camera.rotation.set(pitch, yaw, roll);
      film.render(scene);
      dirty = false;
    }
    frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopWalking();
    cancelAnimationFrame(frame);
    input.abort();
    resize.disconnect();
    for (const c of mounted.values()) c.dispose();
    mounted.clear();
    scene.traverse((o) => {
      if (o instanceof T.Sprite) o.material.dispose();
      if (o instanceof T.Mesh) {
        o.geometry.dispose();
        o.material.map?.dispose();
        o.material.dispose();
        if (o instanceof T.InstancedMesh) o.dispose();
      }
    });
    sun.shadow.dispose();
    film.dispose();
    // Clear texture unpack flags before another renderer reuses this canvas.
    renderer.resetState();
    renderer.dispose();
    // Three keeps four fallback textures for the lifetime of the GL context.
    // Retire it when the mount was removed, but permit same-canvas reuse.
    queueMicrotask(() => {
      if (!canvas.isConnected) renderer.forceContextLoss();
    });
  };
  return { directory, follow, focus, dispose };
}
