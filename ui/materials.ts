import * as T from "three";
import type { WindowBounds } from "./scenery.ts";

// The pendants and the small reading lamp have a hot core behind opal glass.
// Keep the radiance above 1 so they light the bloom buffer at a distance.
export function glass() {
  const material = new T.MeshBasicMaterial();
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      "varying vec3 bulbNormal; varying float latitude;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
      bulbNormal=normalize(normalMatrix*normal);
      latitude=uv.y;`,
      );
    shader.fragmentShader =
      "varying vec3 bulbNormal; varying float latitude;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `float core=pow(abs(bulbNormal.z),1.6)*sin(latitude*3.14159);
      outgoingLight=mix(vec3(2.3,.82,.185),vec3(10.,5.2,1.83),core);
      #include <opaque_fragment>`,
      );
  };
  return material;
}

export function forestLight(forest: T.Texture, sun: T.DirectionalLight) {
  const material = new T.MeshBasicMaterial({ map: forest });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.sunDir = {
      value: sun.position.clone().sub(sun.target.position).normalize(),
    };
    shader.vertexShader =
      "varying vec3 eyeRay;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
       eyeRay=(modelMatrix*vec4(position,1.)).xyz-cameraPosition;`,
      );
    shader.fragmentShader =
      "varying vec3 eyeRay; uniform vec3 sunDir;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `vec3 dir=normalize(eyeRay);
       float sunAngle=max(0.,dot(dir,sunDir));
       float aureole=pow(sunAngle,28.);
       vec3 pine=pow(max(outgoingLight,vec3(0.)),vec3(1.65))*vec3(.80,1.18,1.08);
       outgoingLight=pine*(.88+vec3(2.25,1.34,.51)*aureole)+vec3(.015,.036,.044);
       outgoingLight+=vec3(1.,.75,.34)*pow(sunAngle,240.)*3.;
       #include <opaque_fragment>`,
      );
  };
  return material;
}

// A shadow-only canopy outside the glass. The same branches break up the
// sunlight on the floor and the light passing through the air.
export function canopy(sun: T.DirectionalLight, width: number) {
  const mask = document.createElement("canvas");
  mask.width = 1536;
  mask.height = 864;
  const pen = mask.getContext("2d");
  if (!pen) throw Error("No canvas for canopy");
  let seed = 703;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const branch = (
    x: number,
    y: number,
    length: number,
    angle: number,
    depth: number,
  ) => {
    const endX = x + length * Math.cos(angle),
      endY = y + length * Math.sin(angle);
    pen.beginPath();
    pen.moveTo(x, y);
    pen.quadraticCurveTo(
      (x + endX) * 0.5,
      (y + endY) * 0.5 + length * 0.08,
      endX,
      endY,
    );
    pen.lineWidth = length * (depth > 3 ? 0.09 : 0.048);
    pen.lineCap = "round";
    pen.stroke();
    if (depth) {
      for (const k of [-1, 0, 1]) {
        branch(
          endX,
          endY,
          length * (0.53 + 0.23 * rand()),
          angle + k * (0.28 + rand() * 0.64) + rand() * 0.35 - 0.167,
          depth - 1,
        );
      }
    } else {
      for (let i = 0; i < 18; i++) {
        pen.beginPath();
        pen.ellipse(
          endX + (rand() - 0.5) * 55,
          endY + (rand() - 0.5) * 62,
          3 + rand() * 4,
          6 + rand() * 12,
          rand() * 3.14,
          0,
          Math.PI * 2,
        );
        pen.fill();
      }
    }
  };
  branch(30, 590, 222, -0.15, 5);
  branch(1230, 768, 198, -2.56, 5);
  branch(1350, 70, 211, 2.95, 5);
  branch(280, -30, 158, 0.93, 4);
  const map = new T.CanvasTexture(mask);
  map.wrapS = T.MirroredRepeatWrapping;
  map.repeat.x = (width + 1) / 13;
  const mesh = new T.Mesh(
    new T.PlaneGeometry(width + 1, 7.3125),
    new T.MeshBasicMaterial({
      map,
      side: T.DoubleSide,
      alphaTest: 0.5,
    }),
  );
  mesh.position.set(0, 3.45, -1.3);
  mesh.castShadow = true;
  mesh.layers.set(1);
  sun.shadow.camera.layers.enable(1);
  return mesh;
}

// A window reflected on the waxed planks. Trace the reflected view vector
// to the window plane and broaden the panes with roughness and distance.
export function floorFinish(wood: T.Texture, bounds: WindowBounds) {
  const material = new T.MeshStandardMaterial({ map: wood, roughness: 0.47 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.glazing = {
      value: new T.Vector3(bounds.minX, bounds.maxX, bounds.minZ),
    };
    shader.vertexShader =
      "varying vec2 plankUv; varying vec3 point;\n" +
      shader.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        plankUv=uv; point=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz;
        vMapUv=vec2(uv.x,uv.y*.18+fract(instanceMatrix[3].z*3.57)*.81);`,
      );
    shader.fragmentShader =
      "uniform vec3 glazing; varying vec2 plankUv; varying vec3 point;\n" +
      shader.fragmentShader
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
        float grain=texture2D(map,vMapUv).g;
        float seam=min(min(plankUv.x,1.-plankUv.x)*19.,min(plankUv.y,1.-plankUv.y));
        diffuseColor.rgb*= (.64+1.7*grain)*mix(.55,1.,smoothstep(.0,.035,seam));`,
        )
        .replace(
          "#include <opaque_fragment>",
          `
        vec3 ray=reflect(normalize(point-cameraPosition),vec3(0.,1.,0.));
        vec2 pane=point.xy+ray.xy*(point.z-glazing.z)/max(-ray.z,.001);
        float rough=clamp(.3+grain*2.,.25,.95);
        float edge=min(pane.x-glazing.x,glazing.y-pane.x);
        float visible=smoothstep(0.,1.5,edge)*(1.-smoothstep(3.7,5.5,pane.y));
        float frame=sin(3.14159*(pane.x-glazing.x))*sin(3.14159*pane.y/.915);
        float fresnel=pow(1.-ray.y,3.);
        outgoingLight+=vec3(.08,.118,.134)*visible*(.6+abs(frame)*.5)*rough*(.21+fresnel)*smoothstep(0.,.45,-ray.z);
        #include <opaque_fragment>`,
        );
  };
  return material;
}

// Cloth spine, flyleaf groove and a warm light under the board above.
export function jacketMaterial(map: T.Texture) {
  const material = new T.MeshStandardMaterial({ map, roughness: 0.53 });
  material.defines = { ...material.defines, USE_UV: "" };
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
      vec2 q=clamp(vUv,0.,1.);
      float groove=exp(-abs(q.x-.048)*194.);
      float ridge=exp(-abs(q.x-.022)*124.);
      float contact=smoothstep(0.,.21,q.y)*smoothstep(.0,.03,min(q.x,1.-q.x));
      float falloff=.46+.65*contact;
      float edge=smoothstep(.945,1.,q.y);
      vec3 warm=vec3(.69,.443,.246)*(.22+pow(q.y,2.4));
      // Keep printed titles readable on the window-facing side under the
      // room's strong directional sun. Retain the ambient and shelf fill.
      outgoingLight-=.75*reflectedLight.directDiffuse;
      outgoingLight+=diffuseColor.rgb*(vec3(.085,.095,.104)+warm);
      outgoingLight*=falloff*(1.-.47*groove+.23*ridge-.25*edge);
      outgoingLight+=vec3(1.,.8,.58)*(.095*ridge+.013*q.y);
      #include <opaque_fragment>`,
    );
  };
  return material;
}

export function bookcase(wood: T.Texture) {
  const material = new T.MeshStandardMaterial({ map: wood, roughness: 0.43 });
  material.onBeforeCompile = (shader) => {
    const vary =
      "varying vec3 panel; varying float board; varying vec3 side;\n";
    shader.vertexShader =
      vary +
      shader.vertexShader.replace(
        "#include <uv_vertex>",
        `
      #include <uv_vertex>
      panel=position+.5;
      side=normal;
      vec3 dimensions=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));
      board=step(dimensions.y,.12);
      vec2 grain=dimensions.y>dimensions.x?uv.yx:uv;
      vMapUv=vec2(grain.x,grain.y*clamp(min(dimensions.x,dimensions.y),.055,.75)
        +fract(float(gl_InstanceID)*.765)*.24);`,
      );
    shader.fragmentShader =
      vary +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `
      if(board>.5){
        if(side.z>.5){
          outgoingLight+=vec3(.15,.081,.034)*pow(clamp(panel.y,0.,1.),5.);
          outgoingLight*=.63+.4*smoothstep(0.,.4,panel.y);
        }else{
          outgoingLight*=mix(.18,1.,smoothstep(.66,1.,panel.z));
          if(side.y>.5)outgoingLight+=vec3(.06,.028,.008)*smoothstep(.74,1.,panel.z);
        }
      }else{
        outgoingLight*=mix(.19,1.,smoothstep(.38,1.,panel.z));
      }
      #include <opaque_fragment>`,
      );
  };
  return material;
}

// Broad, folded leaves in one mesh per pot. A pale central vein and bright
// backlit tips keep the silhouette visible against the window.
export function foliage(random: () => number) {
  const vertices: number[] = [],
    colors: number[] = [],
    triangles: number[] = [];
  const rows = 12;
  for (let i = 0; i < 32; i++) {
    const angle = i * 2.4;
    const height = 0.42 + 1.07 * random();
    const reach = (1.7 - height) * 0.48 + 0.19;
    const width = 0.06 + 0.094 * random();
    const tip = 0.27 + random() * 0.22;
    const green = new T.Color().setHSL(
      0.219 + 0.068 * random(),
      0.4 + 0.3 * random(),
      0.062 + random() * 0.079,
    );
    const start = vertices.length / 3;
    for (let row = 0; row <= rows; row++) {
      const t = row / rows;
      const radius = 0.055 + reach * t ** 1.46;
      const half = width * (Math.sin(Math.PI * t ** 1.38) ** 0.74 + 0.01);
      for (let col = 0; col <= 4; col++) {
        const s = (col - 2) / 2;
        const d = s * half;
        const y =
          0.454 +
          height * t * (1 + tip - tip * t ** 4) -
          Math.abs(d) * 0.34 +
          d * Math.sin(angle + 3 * t) * 0.8;
        vertices.push(
          radius * Math.cos(angle) + d * Math.sin(angle),
          y,
          radius * Math.sin(angle) - d * Math.cos(angle),
        );
        const f = (0.24 + 0.76 * t) * (col === 2 ? 1.65 : 0.74 + col * 0.065);
        colors.push(green.r * f, green.g * f, green.b * f);
        if (row && col) {
          const k = start + row * 5 + col;
          triangles.push(k - 6, k - 5, k, k - 6, k, k - 1);
        }
      }
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  const material = new T.MeshStandardMaterial({
    side: T.DoubleSide,
    vertexColors: true,
    roughness: 0.59,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
      outgoingLight+=diffuseColor.rgb*vec3(.38,.44,.17);
      #include <opaque_fragment>`,
    );
  };
  return new T.Mesh(geometry, material);
}
