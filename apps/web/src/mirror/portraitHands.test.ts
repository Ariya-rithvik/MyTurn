// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bindHand } from './portraitHands.js';

// Read just the actual hand geometry. No browser image decoder or WebGL needed.
function loadHand(side: 'left' | 'right') {
  const file = readFileSync(new URL('../../public/studio-head.glb', import.meta.url));
  const end = 20 + file.readUInt32LE(12);
  const model = JSON.parse(file.toString('utf8', 20, end));
  const node = model.nodes.find((n: { name: string }) => n.name === (side === 'left' ? 'LeftHand' : 'RightHand'));
  const { indices, attributes } = model.meshes[node.mesh].primitives[0];
  function attr(id: number) {
    const accessor = model.accessors[id];
    const view = model.bufferViews[accessor.bufferView];
    const byte = file.byteOffset + end + 8 + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return accessor.componentType === 5126
      ? new THREE.Float32BufferAttribute(new Float32Array(file.buffer, byte, accessor.count * 3), 3)
      : new THREE.Uint16BufferAttribute(new Uint16Array(file.buffer, byte, accessor.count), 1);
  }
  const position = attr(attributes.POSITION);
  const normal = attr(attributes.NORMAL);
  const geometry = new THREE.BufferGeometry().setIndex(attr(indices))
    .setAttribute('position', position).setAttribute('normal', normal);
  const mesh = new THREE.Mesh(geometry);
  mesh.userData = node.extras;
  const rest = (node.extras.joints as number[][]).map(j => new THREE.Vector3().fromArray(j));
  const update = bindHand(mesh, side);
  return { rest, geometry, update, position, normal };
}

describe('Studio hand skinning', () => {
  it.each(['left', 'right'] as const)('preserves all %s hand vertices and normals under twist and scaling', side => {
    const { rest, update, position, normal } = loadHand(side);
    const base = position.clone(), normals = normal.clone();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 2.9, -0.86));
    const transform = (p: THREE.Vector3) => p.applyQuaternion(q).multiplyScalar(0.61).addScalar(0.83);
    update(rest.map(p => transform(p.clone())));
    let deviation = 0;
    for (let i = 0; i < position.count; i++) {
      const expected = transform(new THREE.Vector3().fromBufferAttribute(base, i));
      const n = new THREE.Vector3().fromBufferAttribute(normals, i).applyQuaternion(q).normalize();
      deviation = Math.max(deviation,
        expected.distanceTo(new THREE.Vector3().fromBufferAttribute(position, i)),
        n.distanceTo(new THREE.Vector3().fromBufferAttribute(normal, i)));
    }
    expect(deviation).toBeLessThan(1e-5);
  });

  it('curls the index fingertip independently, keeps seams closed and returns to the original pose', () => {
    const { rest, update, position, normal } = loadHand('left');
    const base = position.clone();
    const target = rest.map(p => p.clone());
    const axis = rest[5]!.clone().sub(rest[17]!).normalize();
    for (const knuckle of [5, 6, 7]) {
      for (let j = knuckle + 1; j <= 8; j++) {
        target[j]!.sub(target[knuckle]!).applyAxisAngle(axis, 0.7).add(target[knuckle]!);
      }
    }
    update(target);
    const seams = new Map<string, THREE.Vector3>();
    let seamCount = 0;
    let moved = 0;
    let still = 0;
    for (let i = 0; i < position.count; i++) {
      const src = new THREE.Vector3().fromBufferAttribute(base, i);
      const dst = new THREE.Vector3().fromBufferAttribute(position, i);
      const key = src.toArray().join(',');
      if (seams.has(key)) {
        expect(dst.equals(seams.get(key)!)).toBe(true);
        seamCount++;
      } else seams.set(key, dst);
      if (src.distanceTo(rest[8]!) < 0.06) {
        expect(dst.distanceTo(target[8]!)).toBeLessThan(0.075);
        moved++;
      }
      if (src.distanceTo(rest[12]!) < 0.06) {
        expect(dst.distanceTo(src)).toBeLessThan(0.001);
        still++;
      }
    }
    expect(Math.min(moved, still, seamCount)).toBeGreaterThan(0);
    const collapsed = target.map(p => p.clone());
    collapsed[6]!.copy(collapsed[5]!);
    update(collapsed);
    expect(position.array.every(Number.isFinite)).toBe(true);
    expect(normal.array.every(Number.isFinite)).toBe(true);
    update(rest);
    expect(position.array.every((x, i) => Math.abs(x - base.array[i]!) < 1e-5)).toBe(true);
  });
});
