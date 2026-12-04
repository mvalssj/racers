// Acabamento visual: céu com nuvens, fachadas com janelas/telhas, chão com detalhe, água com reflexo.
// Tudo procedural, sem texturas baixadas. Os padrões usam a posição no mundo (não precisam de UV).
import * as THREE from 'three';
import { rng } from './util.js';

// ------------------------------------------------------------------ céu
const SKY_VS = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);   // desenhado primeiro, sem teste de profundidade
}`;
const SKY_FS = /* glsl */`
uniform vec3 zenith, horizon, ground, sunDir, sunColor;
uniform float time;
varying vec3 vDir;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
// versão curta (3 oitavas) para o sombreado das nuvens: o detalhe fino já vem do fbm principal
float fbm3(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s / 0.875; }
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55));
  col = mix(col, ground, smoothstep(0.0, -0.08, h));
  float sd = max(dot(d, sunDir), 0.0);
  col += sunColor * (pow(sd, 900.0) * 6.0 + pow(sd, 18.0) * 0.18 + pow(sd, 3.0) * 0.06);
  // nuvens: projeta a direção num "teto" e faz ruído fractal que anda devagar
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.12) * 1.6 + vec2(time * 0.006, time * 0.002);
    float c = smoothstep(0.52, 0.82, fbm(uv));
    if (c > 0.0) {   // céu limpo não paga o sombreado
      float shade = 0.82 + 0.18 * smoothstep(0.4, 0.9, fbm3(uv * 1.7 + 3.1));
      col = mix(col, vec3(1.0, 0.99, 0.97) * shade + sunColor * pow(sd, 6.0) * 0.15, c * smoothstep(0.0, 0.18, h) * 0.9);
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Domo do céu que acompanha a câmera. Devolve { mesh, horizon } (horizon serve de cor da névoa). */
export function makeSky(skyHex, sunDir) {
  const base = new THREE.Color(skyHex);
  const hsl = {}; base.getHSL(hsl);
  const zenith = new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 0.95 + 0.1), Math.max(0.28, hsl.l * 0.72));
  const horizon = new THREE.Color().setHSL(hsl.h, hsl.s * 0.45, Math.min(0.92, hsl.l * 1.12 + 0.05));
  const mat = new THREE.ShaderMaterial({
    vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: {
      zenith: { value: zenith }, horizon: { value: horizon }, ground: { value: horizon.clone().multiplyScalar(0.85) },
      sunDir: { value: sunDir.clone().normalize() }, sunColor: { value: new THREE.Color(1.0, 0.93, 0.8) }, time: { value: 0 },
    },
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.onBeforeRender = (r, s, cam) => { mesh.position.copy(cam.position); mesh.scale.setScalar(cam.far * 0.9); };
  return { mesh, horizon, tick: (t) => { mat.uniforms.time.value = t; } };
}

// ------------------------------------------------------------------ ruído compartilhado (textura repetível)
let _detail = null;
export function detailTexture() {
  if (_detail) return _detail;
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d'), im = ctx.createImageData(N, N), r = rng(77);
  // ruído de valor em 3 oitavas, periódico (sem emenda ao repetir)
  const oct = [8, 32, 128].map(f => { const g = new Float32Array(f * f); for (let i = 0; i < g.length; i++) g[i] = r(); return [f, g]; });
  const smp = (f, g, x, y) => {
    const fx = x * f / N, fy = y * f / N, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    const a = g[(j % f) * f + i % f], b = g[(j % f) * f + (i + 1) % f], cc = g[((j + 1) % f) * f + i % f], d = g[((j + 1) % f) * f + (i + 1) % f];
    const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
    return (a * (1 - su) + b * su) * (1 - sv) + (cc * (1 - su) + d * su) * sv;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = smp(...oct[0], x, y) * 0.5 + smp(...oct[1], x, y) * 0.3 + smp(...oct[2], x, y) * 0.2;
    const k = (y * N + x) * 4;
    im.data[k] = im.data[k + 1] = im.data[k + 2] = v * 255;
    im.data[k + 3] = r() * 255;   // canal A: grão fino
  }
  ctx.putImageData(im, 0, 0);
  _detail = new THREE.CanvasTexture(c);
  _detail.wrapS = _detail.wrapT = THREE.RepeatWrapping;
  _detail.anisotropy = 8;
  return _detail;
}

/** Injeta código no shader de um material Lambert/Phong, com posição e normal no mundo. */
function patch(mat, key, { uniforms = {}, decl = '', frag }) {
  mat.customProgramCacheKey = () => key + (mat.vertexColors ? '-vc' : '');
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNor;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 wp_ = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wp_ = instanceMatrix * wp_;
        #endif
        vWPos = (modelMatrix * wp_).xyz;
        vec3 wn_ = objectNormal;
        #ifdef USE_INSTANCING
          wn_ = mat3(instanceMatrix) * wn_;
        #endif
        vWNor = normalize(mat3(modelMatrix) * wn_);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNor;\n' + decl)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + frag);
  };
  return mat;
}

/** Chão (grama, terra, área de escape): manchas grandes + grão fino, quebra o aspecto "borrado". */
export function groundDetail(mat, strength = 1) {
  return patch(mat, 'ground-detail', {
    uniforms: { tDetail: { value: detailTexture() }, dStr: { value: strength } },
    decl: 'uniform sampler2D tDetail; uniform float dStr;',
    frag: `{
      float big = texture2D(tDetail, vWPos.xz / 97.0).r;
      float mid = texture2D(tDetail, vWPos.xz / 13.0).g;
      float fine = texture2D(tDetail, vWPos.xz / 2.3).a;
      diffuseColor.rgb *= 1.0 + dStr * ((big - 0.5) * 0.34 + (mid - 0.5) * 0.22 + (fine - 0.5) * 0.12);
    }`,
  });
}

/** Asfalto: grão de agregado e remendos escuros, em cima da textura das faixas. */
export function asphaltDetail(mat) {
  return patch(mat, 'asphalt-detail', {
    uniforms: { tDetail: { value: detailTexture() } },
    decl: 'uniform sampler2D tDetail;',
    frag: `{
      float patchy = texture2D(tDetail, vWPos.xz / 41.0).r;
      float fine = texture2D(tDetail, vWPos.xz / 0.9).a;
      diffuseColor.rgb *= 0.9 + (patchy - 0.5) * 0.22 + (fine - 0.5) * 0.16;
    }`,
  });
}

/**
 * Prédios (geometria mesclada com atributo aKind): 0 = casa/prédio com janelas, 1 = galpão de chapa.
 * Paredes ganham janelas por andar ou chapa ondulada; telhados ganham variação.
 */
export function facadeMaterial(vertexColors = true) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors });
  patch(mat, 'facade', {
    uniforms: { tDetail: { value: detailTexture() } },
    decl: 'uniform sampler2D tDetail; varying float vKind;',
    frag: `{
      vec3 n = normalize(vWNor);
      float dirt = texture2D(tDetail, vWPos.xz / 31.0 + vWPos.y / 23.0).r;
      if (abs(n.y) < 0.5) {
        vec2 t = normalize(vec2(-n.z, n.x));
        float u = dot(vWPos.xz, t), y = vWPos.y;
        float aa = max(fwidth(u), fwidth(y));
        if (vKind < 0.5) {
          // janelas: 1 por 2,8 m na horizontal, andares de 3 m, térreo mais alto
          float fu = fract(u / 2.8), fy = fract((y - 0.6) / 3.0);
          float wx = smoothstep(0.18, 0.18 + aa, fu) * (1.0 - smoothstep(0.78 - aa, 0.78, fu));
          float wy = smoothstep(0.30, 0.30 + aa, fy) * (1.0 - smoothstep(0.82 - aa, 0.82, fy));
          float win = wx * wy * step(2.2, y) * (1.0 - smoothstep(0.6, 1.4, aa * 3.0));
          float lit = step(0.82, fract(sin(dot(floor(vec2(u / 2.8, (y - 0.6) / 3.0)), vec2(12.9898, 78.233))) * 43758.5453));
          vec3 glass = mix(vec3(0.13, 0.17, 0.22), vec3(0.32, 0.40, 0.48), clamp(y / 40.0, 0.0, 1.0)) + lit * vec3(0.12, 0.10, 0.06);
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.92);
          // marquise/peitoril: faixa levemente mais escura sob cada janela
          diffuseColor.rgb *= 1.0 - 0.06 * step(0.84, fy) * (1.0 - step(0.95, fy));
        } else {
          // chapa trapezoidal: nervuras a cada 0,25 m (somem de longe para não serrilhar)
          float rib = abs(fract(u / 0.25) - 0.5) * 2.0;
          float fade = 1.0 - smoothstep(0.08, 0.25, aa);
          diffuseColor.rgb *= 1.0 - fade * 0.10 * smoothstep(0.55, 0.95, rib);
          // faixa de concreto embaixo e de translúcidas no alto
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.61, 0.58), step(y, 1.1));
        }
        // sujeira escorrida e base mais escura
        diffuseColor.rgb *= (0.9 + dirt * 0.16) * (0.84 + 0.16 * smoothstep(0.0, 1.6, y));
      } else {
        float tile = texture2D(tDetail, vWPos.xz / 5.0).g;
        diffuseColor.rgb *= 0.86 + dirt * 0.18 + (tile - 0.5) * 0.1;
      }
    }`,
  });
  const ob = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh) => {
    ob(sh);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aKind;\nvarying float vKind;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvKind = aKind;');
  };
  return mat;
}

/** Marca a geometria com o tipo de fachada (0 casa, 1 galpão). */
export function setKind(g, kind) {
  g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(kind), 1));
  return g;
}

/** Água com ondinhas que refletem o sol (animada por tick). */
export function waterMaterial(color) {
  const mat = new THREE.MeshPhongMaterial({ color, specular: 0x9aa4ad, shininess: 90 });
  const time = { value: 0 };
  mat.customProgramCacheKey = () => 'water';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.time = time;
    sh.uniforms.tDetail = { value: detailTexture() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform float time;\nuniform sampler2D tDetail;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 p = vWPos.xz;
          float a = texture2D(tDetail, p / 23.0 + vec2(time * 0.011, time * 0.007)).g;
          float b = texture2D(tDetail, p / 9.0 - vec2(time * 0.017, -time * 0.009)).g;
          float c = texture2D(tDetail, p / 23.0 + vec2(time * 0.011 + 0.02, time * 0.007)).g;
          float d = texture2D(tDetail, p / 9.0 - vec2(time * 0.017, -time * 0.009) + vec2(0.0, 0.02)).g;
          vec3 wn = normalize(vec3((a - c) * 2.2 + (b - d) * 1.2, 1.0, (b - d) * 2.2 - (a - c) * 1.0));
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= 0.92 + texture2D(tDetail, vWPos.xz / 61.0 + time * 0.003).r * 0.16;`);
  };
  mat.userData.tick = (t) => { time.value = t; };
  return mat;
}
