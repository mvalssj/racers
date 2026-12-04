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
uniform vec3 zenith, horizon, ground, sunDir, sunColor, moonDir, cloudLit, cloudDark;
uniform float time, cover, night, flash, sunVis;
uniform sampler2D tNoise;
varying vec3 vDir;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
// nuvens: ruído lido de uma textura pronta (3 oitavas cada leitura) em vez de calculado por pixel. Muito mais barato.
float fbm(vec2 p) { return texture2D(tNoise, p * 0.11).r * 0.62 + texture2D(tNoise, p * 0.37 + 0.31).r * 0.38; }
float fbm3(vec2 p) { return texture2D(tNoise, p * 0.23 + 0.7).r; }
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55));
  col = mix(col, ground, smoothstep(0.0, -0.08, h));
  float sd = max(dot(d, sunDir), 0.0);
  // brilho em volta do sol (mais largo perto do horizonte, como no fim de tarde)
  col += sunColor * (pow(sd, 18.0) * 0.22 + pow(sd, 3.0) * 0.10) * sunVis * (1.0 - cover * 0.7);
  // estrelas e lua (somem com o dia e atrás das nuvens)
  float md = max(dot(d, moonDir), 0.0);
  if (night > 0.01 && h > 0.0) {
    vec3 sp = d * 420.0, cell = floor(sp);
    float r = hash3(cell);
    float star = step(0.9965, r) * smoothstep(0.5, 0.1, length(fract(sp) - 0.5));
    star *= 0.6 + 0.4 * sin(time * (2.0 + r * 9.0) + r * 60.0);
    col += vec3(0.9, 0.95, 1.0) * star * night * smoothstep(0.0, 0.25, h) * 1.4;
    col += vec3(0.85, 0.9, 1.0) * (smoothstep(0.99965, 0.99985, md) * 1.6 + pow(md, 60.0) * 0.12) * night;
  }
  // nuvens: projeta a direção num "teto" e faz ruído fractal que anda devagar; "cover" = quanto do céu cobrem
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.12) * 1.6 + vec2(time * 0.006, time * 0.002) * (1.0 + cover * 2.0);
    float lo = mix(0.56, 0.18, cover), hi = mix(0.84, 0.55, cover);
    float c = smoothstep(lo, hi, fbm(uv));
    if (c > 0.0) {   // céu limpo não paga o sombreado
      float shade = smoothstep(0.35, 0.9, fbm3(uv * 1.7 + 3.1));
      vec3 cc = mix(cloudDark, cloudLit, 0.55 + 0.45 * shade) + sunColor * pow(sd, 6.0) * 0.25 * sunVis;
      // borda iluminada por baixo no nascer/pôr do sol
      cc += sunColor * (1.0 - shade) * pow(max(1.0 - h, 0.0), 6.0) * 0.5 * sunVis;
      col = mix(col, cc, c * smoothstep(0.0, 0.18, h) * mix(0.9, 1.0, cover));
    }
  }
  // disco do sol por cima de tudo, menos onde a nuvem cobre muito
  col += sunColor * pow(sd, 900.0) * 6.0 * sunVis * (1.0 - cover * 0.85);
  col += vec3(0.75, 0.8, 1.0) * flash * (0.4 + 0.6 * smoothstep(-0.1, 0.4, h));   // relâmpago
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Domo do céu que acompanha a câmera. Devolve { mesh, horizon, u (uniforms), day: {zenith, horizon} }.
 *  horizon é a mesma cor usada na névoa e no fundo: mudar ela muda as três coisas juntas. */
export function makeSky(skyHex, sunDir) {
  const base = new THREE.Color(skyHex);
  const hsl = {}; base.getHSL(hsl);
  const zenith = new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 0.95 + 0.1), Math.max(0.28, hsl.l * 0.72));
  const horizon = new THREE.Color().setHSL(hsl.h, hsl.s * 0.45, Math.min(0.92, hsl.l * 1.12 + 0.05));
  const u = {
    zenith: { value: zenith.clone() }, horizon: { value: horizon.clone() }, ground: { value: horizon.clone().multiplyScalar(0.85) },
    sunDir: { value: sunDir.clone().normalize() }, sunColor: { value: new THREE.Color(1.0, 0.93, 0.8) }, time: { value: 0 },
    moonDir: { value: new THREE.Vector3(0, 1, 0) }, cloudLit: { value: new THREE.Color(1, 0.99, 0.97) },
    cloudDark: { value: new THREE.Color(0.8, 0.8, 0.8) }, cover: { value: 0 }, night: { value: 0 }, flash: { value: 0 }, sunVis: { value: 1 },
    tNoise: { value: detailTexture() },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, uniforms: u,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.onBeforeRender = (r, s, cam) => { mesh.position.copy(cam.position); mesh.scale.setScalar(cam.far * 0.9); };
  // horizon (retornado) fica ligado à névoa/fundo; u.horizon é a cópia do shader
  return { mesh, horizon, u, day: { zenith, horizon: horizon.clone() }, tick: (t) => { u.time.value = t; } };
}

// ------------------------------------------------------------------ luzes da atmosfera (compartilhadas por todos os materiais)
// Postes e faróis são luzes "falsas": calculadas no shader dos materiais do cenário (chão, asfalto, prédios,
// carros), sem sombra. Muito mais barato que luzes reais do three.js, então dá para ter dezenas na pista.
export const MAX_LAMPS = 16, MAX_CONES = 8;
export const ATMO = {
  uLamp: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector4()) },     // xyz + intensidade
  uCone: { value: Array.from({ length: MAX_CONES }, () => new THREE.Vector4()) },     // faróis: posição + intensidade
  uConeDir: { value: Array.from({ length: MAX_CONES }, () => new THREE.Vector3(0, 0, 1)) },
  uLampCol: { value: new THREE.Color(1.0, 0.82, 0.58) },
  uConeCol: { value: new THREE.Color(1.0, 0.96, 0.88) },
  uLightsOn: { value: 0 },
  uWet: { value: 0 }, uNight: { value: 0 },
  uSkyRefl: { value: new THREE.Color(0.5, 0.6, 0.7) },
  uSunDirW: { value: new THREE.Vector3(0, 1, 0) }, uSunColW: { value: new THREE.Color(1, 1, 1) },
};
const ATMO_GLSL = `
uniform vec4 uLamp[${MAX_LAMPS}]; uniform vec4 uCone[${MAX_CONES}]; uniform vec3 uConeDir[${MAX_CONES}];
uniform vec3 uLampCol, uConeCol, uSkyRefl, uSunDirW, uSunColW; uniform float uLightsOn, uWet, uNight;
vec3 gSpec; float gWin = 0.0;
vec3 fakeLights(vec3 p, vec3 n, vec3 V, float wetSpec) {
  vec3 acc = vec3(0.0); gSpec = vec3(0.0);
  if (uLightsOn < 0.5) return acc;
  vec3 R = reflect(-V, n);
  for (int i = 0; i < ${MAX_LAMPS}; i++) {
    vec4 L = uLamp[i];
    if (L.w <= 0.0) continue;
    vec3 d = L.xyz - p; float r2 = dot(d, d);
    float att = L.w / (1.0 + r2 * 0.014) * (1.0 - smoothstep(600.0, 1500.0, r2));
    vec3 l = d * inversesqrt(r2);
    acc += uLampCol * att * max(dot(n, l), 0.0);
    gSpec += uLampCol * att * pow(max(dot(R, l), 0.0), 28.0) * wetSpec * 5.0;
  }
  for (int i = 0; i < ${MAX_CONES}; i++) {
    vec4 C = uCone[i];
    if (C.w <= 0.0) continue;
    vec3 d = p - C.xyz; float r2 = dot(d, d);
    vec3 l = d * inversesqrt(r2);
    float spot = smoothstep(0.78, 0.95, dot(l, uConeDir[i]));
    float att = C.w * spot / (1.0 + r2 * 0.0035) * (1.0 - smoothstep(3000.0, 6000.0, r2));
    // "wrap": o chão é atingido de raspão pelos faróis, então não usa só o cosseno (ficaria apagado)
    acc += uConeCol * att * clamp(dot(n, -l) * 4.0 + 0.12, 0.0, 1.0);
    gSpec += uConeCol * att * pow(max(dot(R, -l), 0.0), 20.0) * wetSpec * 3.0;
  }
  return acc;
}`;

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

/** Injeta código no shader de um material Lambert/Phong/Standard, com posição e normal no mundo.
 *  Todo material passado aqui também recebe as luzes da atmosfera (postes, faróis, chão molhado).
 *  wet: 0 = não molha · 0,25 = escurece (grama) · 1 = asfalto (escurece e reflete céu e luzes). */
function patch(mat, key, { uniforms = {}, decl = '', frag = '', post = '', wet = 0 } = {}) {
  mat.customProgramCacheKey = () => key + (mat.vertexColors ? '-vc' : '');
  mat.userData.atmo = true;
  const wetCode = wet >= 1 ? `
      float puddle_ = smoothstep(0.42, 0.62, texture2D(tDetail, vWPos.xz / 23.0).r);
      float w_ = uWet * (0.5 + 0.5 * puddle_);
      float fr_ = 0.04 + 0.96 * pow(1.0 - max(V_.y, 0.0), 5.0);
      vec3 R_ = reflect(-V_, vec3(0.0, 1.0, 0.0));
      outgoingLight *= 1.0 - 0.5 * w_;
      outgoingLight += w_ * fr_ * uSkyRefl * 0.85;
      outgoingLight += w_ * uSunColW * pow(max(dot(R_, uSunDirW), 0.0), 140.0) * 2.5;
      wsp_ = w_;` : wet > 0 ? `outgoingLight *= 1.0 - ${wet.toFixed(2)} * uWet;` : '';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, ATMO, uniforms);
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
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNor;\n' + decl + ATMO_GLSL)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + frag)
      .replace('#include <opaque_fragment>', `{
        vec3 n_ = normalize(vWNor); vec3 V_ = normalize(cameraPosition - vWPos); float wsp_ = 0.0;
        ${wetCode}
        ${post}
        vec3 fl_ = fakeLights(vWPos, n_, V_, wsp_);
        outgoingLight += diffuseColor.rgb * fl_ + gSpec;
      }
      #include <opaque_fragment>`);
  };
  return mat;
}

/** Luzes da atmosfera em todos os materiais comuns de um objeto (árvores, muros, carros...). */
export function addLights(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m || m.userData.atmo || !(m.isMeshLambertMaterial || m.isMeshStandardMaterial || m.isMeshPhongMaterial)) continue;
      if (Object.prototype.hasOwnProperty.call(m, 'onBeforeCompile')) continue;   // já tem shader próprio
      patch(m, 'lit');
      m.needsUpdate = true;
    }
  });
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
    wet: 0.22,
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
    wet: 1,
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
    post: 'outgoingLight += gWin * vec3(1.0, 0.74, 0.42) * uNight * 0.85;',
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
          // à noite, parte das janelas acende (luz quente, umas mais fortes que outras)
          float hn = fract(sin(dot(floor(vec2(u / 2.8, (y - 0.6) / 3.0)) + 7.0, vec2(39.35, 11.13))) * 24634.63);
          gWin = win * step(0.45, hn) * (0.6 + 0.4 * fract(hn * 13.7));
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
