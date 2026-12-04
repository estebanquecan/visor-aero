import * as THREE from "three";
import type rhino3dmFactory from "rhino3dm";

/**
 * Respaldo para Breps sin malla de render.
 *
 * El Rhino3dmLoader solo dibuja Breps que traen malla de render guardada en el
 * archivo (rhino3dm no puede mallar Breps por si mismo). Cuando un .3dm se
 * guarda sin esas mallas -p. ej. textos planos de etiquetas/codigos- esos
 * objetos quedan invisibles. Aqui se triangulan a partir de sus curvas de
 * borde: se encadenan las aristas en lazos cerrados, se separan contornos
 * exteriores de huecos y se rellenan en el plano de la cara.
 *
 * Solo cubre Breps de una sola cara (plana o casi plana), que es el caso de
 * texto/planos de guia. Los demas se omiten.
 */

type RhinoModule = Awaited<ReturnType<typeof rhino3dmFactory>>;
type V3 = [number, number, number];

const RHINO_LIBRARY_PATH = "/rhino3dm/";
const CURVE_SAMPLES = 24;
const WELD_TOLERANCE = 1e-3;

let rhinoPromise: Promise<RhinoModule> | null = null;

/** Carga rhino3dm en el hilo principal (el loader oficial lo usa solo en su worker). */
function loadRhino(): Promise<RhinoModule> {
  rhinoPromise ??= new Promise<RhinoModule>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${RHINO_LIBRARY_PATH}rhino3dm.js`;
    script.onload = () => {
      const factory = (window as unknown as Record<string, unknown>).rhino3dm as (opts: {
        locateFile: (file: string) => string;
      }) => Promise<RhinoModule>;
      factory({ locateFile: (file) => RHINO_LIBRARY_PATH + file }).then(resolve, reject);
    };
    script.onerror = () => reject(new Error("No se pudo cargar rhino3dm"));
    document.head.appendChild(script);
  });
  return rhinoPromise;
}

const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Encadena aristas (polilineas 3D) en lazos cerrados por coincidencia de extremos. */
function chainLoops(edges: V3[][]): V3[][] {
  const remaining = edges.filter((e) => e.length >= 2);
  const loops: V3[][] = [];

  while (remaining.length) {
    const loop = [...remaining.shift()!];
    let extended = true;
    while (extended && dist(loop[0], loop[loop.length - 1]) > WELD_TOLERANCE) {
      extended = false;
      const end = loop[loop.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const e = remaining[i];
        if (dist(e[0], end) <= WELD_TOLERANCE) {
          loop.push(...e.slice(1));
        } else if (dist(e[e.length - 1], end) <= WELD_TOLERANCE) {
          loop.push(...[...e].reverse().slice(1));
        } else {
          continue;
        }
        remaining.splice(i, 1);
        extended = true;
        break;
      }
    }
    // Quita el punto de cierre duplicado.
    if (loop.length > 2 && dist(loop[0], loop[loop.length - 1]) <= WELD_TOLERANCE) loop.pop();
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

function signedArea(poly: THREE.Vector2[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function containsPoint(poly: THREE.Vector2[], p: THREE.Vector2): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Triangula un conjunto de lazos 3D coplanares (contornos y huecos) en una geometria. */
function triangulateLoops(loops3d: V3[][]): THREE.BufferGeometry | null {
  // Normal del plano por el metodo de Newell sobre el lazo mas grande.
  const largest = loops3d.reduce((a, b) => (b.length > a.length ? b : a));
  const normal = new THREE.Vector3();
  for (let i = 0; i < largest.length; i++) {
    const a = largest[i];
    const b = largest[(i + 1) % largest.length];
    normal.x += (a[1] - b[1]) * (a[2] + b[2]);
    normal.y += (a[2] - b[2]) * (a[0] + b[0]);
    normal.z += (a[0] - b[0]) * (a[1] + b[1]);
  }
  if (normal.lengthSq() < 1e-18) return null;
  normal.normalize();

  const origin = new THREE.Vector3(...largest[0]);
  const u = new THREE.Vector3()
    .crossVectors(normal, Math.abs(normal.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0))
    .normalize();
  const v = new THREE.Vector3().crossVectors(normal, u);

  const polys = loops3d.map((loop) =>
    loop.map((p) => {
      const d = new THREE.Vector3(p[0], p[1], p[2]).sub(origin);
      return new THREE.Vector2(d.dot(u), d.dot(v));
    }),
  );

  // Profundidad de anidamiento: par = contorno exterior, impar = hueco.
  const depth = polys.map((poly, i) =>
    polys.reduce((n, other, j) => (j !== i && containsPoint(other, poly[0]) ? n + 1 : n), 0),
  );

  const positions: number[] = [];
  const indices: number[] = [];

  polys.forEach((outer, i) => {
    if (depth[i] % 2 !== 0) return;
    const holeIdx = polys
      .map((_, j) => j)
      .filter((j) => {
        if (depth[j] !== depth[i] + 1) return false;
        return containsPoint(outer, polys[j][0]);
      });

    const contour = signedArea(outer) < 0 ? [...outer].reverse() : outer;
    const contour3d = signedArea(outer) < 0 ? [...loops3d[i]].reverse() : loops3d[i];
    const holes = holeIdx.map((j) => (signedArea(polys[j]) > 0 ? [...polys[j]].reverse() : polys[j]));
    const holes3d = holeIdx.map((j) =>
      signedArea(polys[j]) > 0 ? [...loops3d[j]].reverse() : loops3d[j],
    );

    const base = positions.length / 3;
    [contour3d, ...holes3d].forEach((ring) => ring.forEach((p) => positions.push(p[0], p[1], p[2])));
    THREE.ShapeUtils.triangulateShape(contour, holes).forEach((tri) =>
      indices.push(base + tri[0], base + tri[1], base + tri[2]),
    );
  });

  if (!indices.length) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Construye mallas para los Breps de una sola cara que no traen malla de render.
 * Cada malla lleva `userData.attributes` ({ id, layerIndex }) como las del loader,
 * para que seleccion y capas funcionen igual.
 *
 * @param buffer copia del .3dm (el loader consume el original)
 */
export async function buildMissingBrepMeshes(buffer: ArrayBuffer): Promise<THREE.Mesh[]> {
  const rhino = await loadRhino();
  const doc = rhino.File3dm.fromByteArray(new Uint8Array(buffer));
  const meshes: THREE.Mesh[] = [];

  try {
    const objects = doc.objects();
    for (let i = 0; i < objects.count; i++) {
      const obj = objects.get(i);
      const geometry = obj.geometry();
      if (geometry.constructor.name !== "Brep") continue;

      const brep = geometry as InstanceType<RhinoModule["Brep"]>;
      const faces = brep.faces();
      if (faces.count !== 1) continue;
      if (faces.get(0).getMesh(rhino.MeshType.Any)) continue; // el loader ya la dibuja

      const edgeList = brep.edges();
      const edges: V3[][] = [];
      for (let e = 0; e < edgeList.count; e++) {
        const edge = edgeList.get(e);
        const [t0, t1] = edge.domain;
        // En runtime isLinear exige una tolerancia (los typings no la declaran).
        const isLinear = (edge.isLinear as unknown as (tolerance: number) => boolean).call(edge, 1e-6);
        const steps = isLinear ? 1 : CURVE_SAMPLES;
        const pts: V3[] = [];
        for (let s = 0; s <= steps; s++) {
          pts.push(edge.pointAt(t0 + ((t1 - t0) * s) / steps) as V3);
        }
        edges.push(pts);
      }

      const loops = chainLoops(edges);
      if (!loops.length) continue;
      const bufferGeometry = triangulateLoops(loops);
      if (!bufferGeometry) continue;

      const attributes = obj.attributes();
      const mesh = new THREE.Mesh(bufferGeometry, new THREE.MeshStandardMaterial());
      mesh.userData.attributes = { id: attributes.id, layerIndex: attributes.layerIndex };
      meshes.push(mesh);
    }
  } finally {
    // Libera la memoria WASM (embind expone delete(), ausente en los typings).
    (doc as unknown as { delete: () => void }).delete();
  }

  return meshes;
}
