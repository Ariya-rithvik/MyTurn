import * as THREE from 'three';

// Each non-wrist joint names the bone that ends at it. The five chains
// include the metacarpals, so the palm can cup as well as rotate.
const parent = (joint: number) => joint % 4 === 1 ? 0 : joint - 1;
const influences = 5;

function bindSurface(geometry: THREE.BufferGeometry, rest: THREE.Vector3[]) {
  const position = geometry.getAttribute('position');
  // Weld only for the weight calculation. Keep the original UVs and split
  // normals on the render mesh, but give every copy of a seam the same motion.
  const vertex = new Uint32Array(position.count);
  const ids = new Map<string, number>();
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < position.count; i++) {
    const point = new THREE.Vector3().fromBufferAttribute(position, i);
    const key = point.toArray().join(',');
    let id = ids.get(key);
    if (id === undefined) {
      id = points.length;
      ids.set(key, id);
      points.push(point);
    }
    vertex[i] = id;
  }
  const neighbors = points.map(() => new Set<number>());
  const index = geometry.index;
  for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = vertex[index?.getX(i + j) ?? i + j]!;
      const k = i + (j + 1) % 3;
      const b = vertex[index?.getX(k) ?? k]!;
      neighbors[a]!.add(b);
      neighbors[b]!.add(a);
    }
  }

  const segments = rest.map((tip, joint) => joint === 0 ? null : new THREE.Line3(rest[parent(joint)]!, tip));
  const size = rest[9]!.distanceTo(rest[0]!);
  const falloff = (size * 0.06) ** 2;
  const closest = new THREE.Vector3();
  let weights = new Float32Array(points.length * 21);
  let buffer = new Float32Array(weights.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const base = i * 21;
    let min = Infinity;
    for (let j = 1; j <= 20; j++) {
      const d2 = segments[j]!.closestPointToPoint(p, true, closest).distanceToSquared(p);
      weights[base + j] = d2;
      min = Math.min(min, d2);
    }
    let total = 0;
    for (let j = 1; j <= 20; j++) {
      const w = Math.exp((min - weights[base + j]!) / falloff);
      weights[base + j] = w;
      total += w;
    }
    for (let j = 1; j <= 20; j++) weights[base + j] = weights[base + j]! / total;
  }
  // Diffuse over triangles, never through the gap between neighboring digits.
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < points.length; i++) {
      const adjacent = neighbors[i]!;
      const base = i * 21;
      for (let j = 1; j <= 20; j++) {
        let sum = 0;
        for (const other of adjacent) sum += weights[other * 21 + j]!;
        const w = weights[base + j]!;
        buffer[base + j] = adjacent.size ? 0.35 * w + 0.65 * sum / adjacent.size : w;
      }
    }
    [buffer, weights] = [weights, buffer];
  }

  // Bind each point relative to a weighted center on the rest skeleton.
  // Reconstruct this center from the tracked joints, then rotate the residual
  // as one vector. Averaging rotated positions would flatten curled knuckles.
  const bones = new Uint8Array(points.length * influences);
  const mix = new Float32Array(bones.length);
  const along = new Float32Array(bones.length);
  const order = Array.from({ length: 20 }, (_, i) => i + 1);
  const offset = points.map((p, i) => {
    const base = i * 21;
    order.sort((a, b) => weights[base + b]! - weights[base + a]!);
    let total = 0;
    for (let j = 0; j < influences; j++) {
      const joint = order[j]!;
      const w = weights[base + joint]!;
      if (w < 0.015) break;
      const k = i * influences + j;
      bones[k] = joint;
      mix[k] = w;
      along[k] = segments[joint]!.closestPointToPointParameter(p, true);
      total += w;
    }
    const delta = p.clone();
    for (let j = 0; j < influences; j++) {
      const k = i * influences + j;
      const joint = bones[k]!;
      if (!joint) break;
      mix[k] = mix[k]! / total;
      delta.addScaledVector(segments[joint]!.at(along[k]!, closest), -mix[k]!);
    }
    return delta;
  });
  return { vertex, bones, mix, along, offset };
}

export function bindHand(mesh: THREE.Mesh, side: 'left' | 'right'): (positions: readonly THREE.Vector3[]) => void {
  const rest = (mesh.userData.joints as number[][]).map(v => new THREE.Vector3().fromArray(v));
  if (rest.length !== 21 || rest[0]!.distanceToSquared(rest[9]!) < 1e-10) {
    throw new Error('The hand mesh needs 21 wrist and finger joints.');
  }
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const restNormals = normal.clone();
  const { vertex, bones, mix, along, offset } = bindSurface(geometry, rest);
  position.setUsage(THREE.DynamicDrawUsage);
  normal.setUsage(THREE.DynamicDrawUsage);
  const bounds = geometry.boundingSphere ??= new THREE.Sphere();

  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  function palmFrame(points: readonly THREE.Vector3[], q: THREE.Quaternion) {
    y.copy(points[5]!).add(points[9]!).add(points[13]!).add(points[17]!)
      .multiplyScalar(0.25).sub(points[0]!);
    x.subVectors(points[5]!, points[17]!).multiplyScalar(side === 'left' ? 1 : -1);
    const length = y.length();
    if (length < 1e-6) return 0;
    y.normalize();
    z.crossVectors(x, y);
    // An edge-on detection can lose its width. Keep the previous twist
    // instead of flipping the palm on the strength of a noisy cross product.
    if (z.length() > 0.1 * length) {
      z.normalize();
      x.crossVectors(y, z);
      q.setFromRotationMatrix(basis.makeBasis(x, y, z));
    }
    return length;
  }
  const palm = new THREE.Quaternion();
  const length = palmFrame(rest, palm);
  const inverse = palm.clone().invert();
  const directions = rest.map((p, j) => j ? p.clone().sub(rest[parent(j)]!).normalize() : new THREE.Vector3());
  const rotations = rest.map(() => new THREE.Quaternion());
  const blend = new THREE.Quaternion();
  const center = new THREE.Vector3(), v = new THREE.Vector3();

  return points => {
    if (points.length !== 21) return;
    for (const p of points) if (!p || !Number.isFinite(p.x + p.y + p.z)) return;
    const scale = palmFrame(points, palm) / length;
    if (!scale) return;
    rotations[0]!.multiplyQuaternions(palm, inverse);
    for (let j = 1; j <= 20; j++) {
      // Transport the parent's twist along each finger. A fixed world-up
      // axis would invert the nails as fingers curl toward the camera.
      const i = parent(j);
      const parentRotation = rotations[i]!;
      x.copy(directions[j]!).applyQuaternion(parentRotation);
      y.subVectors(points[j]!, points[i]!);
      if (y.lengthSq() < 1e-10) rotations[j]!.copy(parentRotation);
      else rotations[j]!.setFromUnitVectors(x, y.normalize()).multiply(parentRotation);
    }
    bounds.center.copy(points[0]!);
    let radiusSq = 0;
    geometry.boundingBox?.makeEmpty();
    for (let i = 0; i < position.count; i++) {
      const id = vertex[i]!;
      const base = id * influences;
      const ref = rotations[bones[base]!]!;
      center.set(0, 0, 0);
      blend.set(0, 0, 0, 0);
      for (let k = base; k < base + influences; k++) {
        const j = bones[k]!;
        if (!j) break;
        const w = mix[k]!, t = along[k]!;
        center.addScaledVector(points[parent(j)]!, w * (1 - t)).addScaledVector(points[j]!, w * t);
        const q = rotations[j]!;
        const signed = q.dot(ref) < 0 ? -w : w;
        blend.x += q.x * signed;
        blend.y += q.y * signed;
        blend.z += q.z * signed;
        blend.w += q.w * signed;
      }
      blend.normalize();
      v.copy(offset[id]!).applyQuaternion(blend).multiplyScalar(scale).add(center);
      position.setXYZ(i, v.x, v.y, v.z);
      radiusSq = Math.max(radiusSq, bounds.center.distanceToSquared(v));
      geometry.boundingBox?.expandByPoint(v);
      v.fromBufferAttribute(restNormals, i).applyQuaternion(blend).normalize();
      normal.setXYZ(i, v.x, v.y, v.z);
    }
    bounds.radius = Math.sqrt(radiusSq);
    position.needsUpdate = normal.needsUpdate = true;
  };
}
