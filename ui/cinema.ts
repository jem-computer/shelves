import * as T from "three";
import type { WindowBounds } from "./scenery.ts";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

// Sample a logarithmic exposure range so that the darkest shelves and the
// brightest bulbs both have room in the same, trilinearly filtered 3D LUT.
const size = 48;
export function filmLut() {
  const cube = new Uint8Array(size ** 3 * 4);
  const values = Array.from(
    { length: size },
    (_, i) => (2 ** ((11 * i) / (size - 1)) - 1) / 96,
  );
  const curve = (x: number) =>
    Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
  const srgb = (x: number) =>
    x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  const byte = (x: number) => Math.round(T.MathUtils.clamp(x, 0, 1) * 255);
  let at = 0;
  for (const b of values)
    for (const g of values)
      for (const r of values) {
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        // Compress very saturated highlights toward paper white.
        const mix = 0.035 + (0.125 * y) / (1 + y);
        const red = srgb(curve((1 - mix) * r + mix * y));
        const green = srgb(curve((1 - mix) * g + mix * y));
        const blue = srgb(curve((1 - mix) * b + mix * y));
        const l = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        const toe = (1 - l) ** 3;
        const mid = 4 * l * (1 - l);
        // Cool shadow detail, warm mids, ivory highlights, restrained greens.
        cube[at++] = byte(0.97 * red + 0.03 * l + 0.018 * toe + 0.012 * mid);
        cube[at++] = byte(
          0.965 * green + 0.035 * l + 0.036 * toe + 0.009 * mid - 0.011 * l * l,
        );
        cube[at++] = byte(
          0.93 * blue + 0.07 * l + 0.05 * toe - 0.013 * mid - 0.044 * l * l,
        );
        cube[at++] = 255;
      }
  const lut = new T.Data3DTexture(cube, size, size, size);
  lut.magFilter = lut.minFilter = T.LinearFilter;
  lut.needsUpdate = true;
  return lut;
}

function shader(uniforms: Record<string, T.IUniform>, fragment: string) {
  return new T.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: `varying vec2 st;
      void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: `varying vec2 st;
      float noise(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));}
      ${fragment}`,
  });
}

// Each step doubles the glow radius. Only select highlights at the first
// level, so light can spread into darkness without lighting up the whole frame.
const blur = /* glsl */ `
  uniform sampler2D source;
  uniform bool first;
  void main(){
    vec2 s=1./vec2(textureSize(source,0));
    vec3 c=texture(source,st).rgb*4.;
    c+=texture(source,st+s).rgb+texture(source,st-s).rgb;
    c+=texture(source,st+vec2(s.x,-s.y)).rgb+texture(source,st+vec2(-s.x,s.y)).rgb;
    c=clamp(c*.125,0.,20.);
    if(any(isnan(c)))c=vec3(0.);
    if(first){
      float peak=max(c.r,max(c.g,c.b));
      c*=smoothstep(.34,1.15,peak);
    }
    gl_FragColor=vec4(c,1.);
  }`;

// A half-resolution march through the sun's real shadow map. Stop at the
// visible surface or the glass, so the shafts stay put as the reader moves.
const air = /* glsl */ `
  uniform sampler2D depth;
  uniform sampler2DShadow lightDepth;
  uniform mat4 lightMatrix,projectionInverse,world;
  uniform vec3 sunVector;
  uniform float windowZ;
  // Depth differences on opposing sides cancel on a sloped, flat surface.
  // Reject distant neighbours so background objects don't outline the books.
  float horizon(vec2 coord, float z, float radius){
    float d=2.*texture(depth,coord).r-1.;
    float other=1./(projectionInverse[2].w*d+projectionInverse[3].w);
    float rise=(z-other)/radius;
    return rise*inversesqrt(1.+rise*rise)*(1.-smoothstep(1.2,3.8,abs(rise)));
  }
  float contact(float z){
    if(z>16.)return 1.;
    vec2 scale=vec2(1./projectionInverse[0].x,1./projectionInverse[1].y)*(.5/z);
    vec2 axis=vec2(.92,.392);
    float occlusion=0.;
    for(int i=0;i<6;i++){
      float radius=.018+.021*float(i);
      vec2 stepUV=scale*axis*radius;
      float pair=horizon(st+stepUV,z,radius)+horizon(st-stepUV,z,radius);
      occlusion+=clamp(pair-.09,0.,1.);
      axis=mat2(.5,.866,-.866,.5)*axis;
    }
    return 1.-occlusion*.115;
  }
  void main(){
    vec4 eye=projectionInverse*vec4(st*2.-1.,texture(depth,st).r*2.-1.,1.);
    vec3 ray=mat3(world)*(eye.xyz/eye.w);
    vec3 from=world[3].xyz;
    float lengthInside=min(length(ray),15.);
    ray=normalize(ray);
    if(ray.z<-.0001)lengthInside=min(lengthInside,(from.z-windowZ)/(-ray.z));
    const int steps=28;
    vec3 start=(lightMatrix*vec4(from,1.)).xyz;
    vec3 stride=mat3(lightMatrix)*ray*(lengthInside/float(steps));
    vec3 pos=start+stride*noise(gl_FragCoord.xy);
    float lit=0.;
    for(int i=0;i<steps;i++){
      lit+=texture(lightDepth,pos);
      pos+=stride;
    }
    float facing=max(dot(ray,sunVector),0.);
    float beam=(.001+.062*pow(facing,19.))*lit*lengthInside/float(steps);
    gl_FragColor=vec4(beam*vec3(1.,.676,.344)+vec3(.00044,.00068,.00076)*lengthInside,contact(-eye.z/eye.w));
  }`;

const finish = /* glsl */ `
  uniform sampler2D source,scatter,bloom0,bloom1,bloom2,bloom3,bloom4,bloom5;
  uniform sampler3D grade;
  vec3 soften(sampler2D tex){
    vec2 s=.73/vec2(textureSize(tex,0));
    return (texture(tex,st+vec2(s.x,0.)).rgb+texture(tex,st-vec2(s.x,0.)).rgb+
      texture(tex,st+vec2(0.,s.y)).rgb+texture(tex,st-vec2(0.,s.y)).rgb)*.25;
  }
  void main(){
    vec3 hdr=texture(source,st).rgb*texture(scatter,st).a;
    vec3 glow=.024*soften(bloom0)+.026*soften(bloom1)+.032*soften(bloom2)
             +.044*soften(bloom3)+.056*soften(bloom4)+.054*soften(bloom5);
    hdr+=glow*vec3(1.,.94,.81)+soften(scatter);
    vec2 offset=(st-.5)*vec2(1.,.89);
    hdr*=.89*(1.-.50*smoothstep(.035,.49,dot(offset,offset)));
    vec3 code=log2(1.+max(hdr,vec3(0.))*96.)/11.;
    float n=float(textureSize(grade,0).x);
    vec3 film=texture(grade,(code*(n-1.)+.5)/n).rgb;
    // Static fine grain, so a stationary reading room needs no redraws.
    film+=(noise(gl_FragCoord.xy)-.5)*.019;
    gl_FragColor=vec4(film,1.);
  }`;

export function cinema(
  renderer: T.WebGLRenderer,
  camera: T.PerspectiveCamera,
  sun: T.DirectionalLight,
  bounds: WindowBounds,
) {
  // Some WebKit configurations only expose normalized colour attachments.
  if (
    !renderer.extensions.has("EXT_color_buffer_float") &&
    !renderer.extensions.has("EXT_color_buffer_half_float")
  ) {
    renderer.toneMapping = T.ACESFilmicToneMapping;
    return {
      resize: () => {},
      render: (scene: T.Scene) => renderer.render(scene, camera),
      dispose: () => {},
    };
  }
  // MAX_SAMPLES alone doesn't tell us whether RGBA16F supports multisampling.
  const gl = renderer.getContext();
  const counts: Int32Array | null =
    gl instanceof WebGL2RenderingContext
      ? gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES)
      : null;
  const hdr = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    depthTexture: new T.DepthTexture(1, 1),
    samples: counts?.find((count) => count <= 4) ?? 0,
  });
  const target = () =>
    new T.WebGLRenderTarget(1, 1, {
      type: T.HalfFloatType,
      depthBuffer: false,
    });
  const glow = Array.from({ length: 6 }, target);
  const haze = target();
  const lut = filmLut();
  const down = shader(
    { source: { value: null }, first: { value: true } },
    blur,
  );
  const volume = shader(
    {
      depth: { value: hdr.depthTexture },
      lightDepth: { value: null },
      lightMatrix: { value: sun.shadow.matrix },
      projectionInverse: { value: camera.projectionMatrixInverse },
      world: { value: camera.matrixWorld },
      windowZ: { value: bounds.minZ },
      sunVector: {
        value: sun.position.clone().sub(sun.target.position).normalize(),
      },
    },
    air,
  );
  const resolve = shader(
    {
      source: { value: hdr.texture },
      scatter: { value: haze.texture },
      grade: { value: lut },
      ...Object.fromEntries(
        glow.map((t, i) => ["bloom" + i, { value: t.texture }]),
      ),
    },
    finish,
  );
  const quad = new FullScreenQuad(resolve);
  const pass = (
    material: T.ShaderMaterial,
    output: T.WebGLRenderTarget | null,
  ) => {
    quad.material = material;
    renderer.setRenderTarget(output);
    quad.render(renderer);
  };
  return {
    resize() {
      const { x: w, y: h } = renderer.getDrawingBufferSize(new T.Vector2());
      hdr.setSize(w, h);
      const half = (dest: T.WebGLRenderTarget, power: number) =>
        dest.setSize(Math.max(1, w >> power), Math.max(1, h >> power));
      half(haze, 1);
      glow.forEach((dest, i) => half(dest, i + 1));
    },
    render(scene: T.Scene) {
      renderer.setRenderTarget(hdr);
      renderer.render(scene, camera);
      volume.uniforms.lightDepth.value = sun.shadow.map?.depthTexture;
      pass(volume, haze);
      glow.forEach((dest, i) => {
        down.uniforms.source.value = i ? glow[i - 1].texture : hdr.texture;
        down.uniforms.first.value = i === 0;
        pass(down, dest);
      });
      pass(resolve, null);
    },
    dispose() {
      quad.dispose();
      for (const item of [hdr, haze, ...glow, lut, down, volume, resolve])
        item.dispose();
    },
  };
}
