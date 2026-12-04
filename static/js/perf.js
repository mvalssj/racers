// Otimizações de desenho que não mudam o visual:
// 1) Objetos repetidos (árvores, contêineres, carros do pátio) eram um único bloco gigante: o three.js não
//    conseguia descartar nada fora da câmera, e a sombra redesenhava TODAS as árvores do mapa a cada quadro.
//    Aqui cada bloco vira pedaços de ~240 m; o que está fora da tela (ou fora da área da sombra) é pulado.
// 2) Copas de árvore longe da câmera usam uma versão com menos faces (já está dentro da névoa: não se nota).
// 3) Pedaços além da névoa (invisíveis de qualquer jeito) nem são enviados para a placa de vídeo.
import * as THREE from 'three';

const CELL = 240;          // tamanho do pedaço (m): equilíbrio entre descartar bem e poucas chamadas de desenho
const LOD_DIST = 150;      // a partir daqui a copa fica mais simples (a árvore já tem poucos pixels)
const TRUNK_DIST = 230;    // troncos (finos) somem antes: de longe a copa esconde

export class Chunker {
  constructor() { this.chunks = []; this.tick = 0; this.lowCache = new Map(); }

  /** Quebra os InstancedMesh grandes de root em pedaços espaciais. */
  split(root, minCount = 120) {
    const list = [];
    root.traverse((o) => { if (o.isInstancedMesh && o.count >= minCount) list.push(o); });
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), col = new THREE.Color();
    for (const im of list) {
      im.updateMatrixWorld(true);
      const cells = new Map();
      for (let i = 0; i < im.count; i++) {
        im.getMatrixAt(i, m); p.setFromMatrixPosition(m);
        const k = Math.floor(p.x / CELL) + ',' + Math.floor(p.z / CELL);
        let a = cells.get(k); if (!a) cells.set(k, (a = []));
        a.push(i);
      }
      if (cells.size < 2) continue;
      const kind = this.kindOf(im.geometry);
      const lo = kind === 'crown' ? this.lowPoly(im.geometry) : null;
      for (const idx of cells.values()) {
        const c = new THREE.InstancedMesh(im.geometry, im.material, idx.length);
        idx.forEach((i, j) => {
          im.getMatrixAt(i, m); c.setMatrixAt(j, m);
          if (im.instanceColor) { im.getColorAt(i, col); c.setColorAt(j, col); }
        });
        c.position.copy(im.position); c.quaternion.copy(im.quaternion); c.scale.copy(im.scale);
        Object.assign(c, { castShadow: im.castShadow, receiveShadow: im.receiveShadow, name: im.name, renderOrder: im.renderOrder });
        c.computeBoundingSphere();
        im.parent.add(c);
        c.updateMatrixWorld(true);
        const center = c.boundingSphere.center.clone().applyMatrix4(c.matrixWorld);
        this.chunks.push({ mesh: c, center, r: c.boundingSphere.radius, kind, hi: im.geometry, lo });
      }
      im.parent.remove(im);
    }
    return this;
  }

  kindOf(g) {
    if (g.type === 'IcosahedronGeometry' && g.parameters.detail >= 1) return 'crown';
    if (g.type === 'CylinderGeometry' && g.parameters.radiusTop < 0.6) return 'trunk';
    return 'other';
  }

  lowPoly(g) {
    const key = g.uuid;
    if (!this.lowCache.has(key)) this.lowCache.set(key, new THREE.IcosahedronGeometry(g.parameters.radius, 0));
    return this.lowCache.get(key);
  }

  /** Chamar a cada quadro (o trabalho de verdade roda a cada 6 quadros). */
  update(camPos, viewDist) {
    if (++this.tick % 6) return;
    for (const c of this.chunks) {
      const d = Math.max(0, camPos.distanceTo(c.center) - c.r);
      c.mesh.visible = d < viewDist + 30 && (c.kind !== 'trunk' || d < TRUNK_DIST);
      if (c.lo) c.mesh.geometry = d > LOD_DIST ? c.lo : c.hi;
    }
  }
}

/** Celular/tablet: tela de toque sem mouse. */
export const MOBILE = matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
