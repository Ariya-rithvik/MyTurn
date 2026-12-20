import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FACE_DETAIL_KEYS, neutral, type FaceDetails, type Pose } from '@myturn/protocol';
import { bindGltfScene } from './gltfRig.js';

describe('bindGltfScene ARKit-51 and articulated skeleton mapping', () => {
  it('binds all 51 FACE_DETAIL_KEYS, neck/head, eyes, and articulated hands when present', () => {
    const root = new THREE.Group();
    const headMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    headMesh.morphTargetDictionary = Object.fromEntries(FACE_DETAIL_KEYS.map((k, i) => [k, i]));
    headMesh.morphTargetInfluences = Array(FACE_DETAIL_KEYS.length).fill(0);

    const neck = new THREE.Object3D();
    neck.name = 'Neck';
    const head = new THREE.Object3D();
    head.name = 'Head';
    const leftEye = new THREE.Object3D();
    leftEye.name = 'LeftEye';
    const rightEye = new THREE.Object3D();
    rightEye.name = 'RightEye';
    const leftHand = new THREE.Object3D();
    leftHand.name = 'LeftHand';
    const rightHand = new THREE.Object3D();
    rightHand.name = 'RightHand';

    root.add(headMesh, neck, head, leftEye, rightEye, leftHand, rightHand);
    const controller = bindGltfScene(root);

    expect(controller.report.matchedMorphCount).toBe(51);
    expect(controller.report.missingMorphs).toEqual([]);
    expect(controller.report.hasHeadBone).toBe(true);
    expect(controller.report.hasNeckBone).toBe(true);
    expect(controller.report.hasEyeBones).toBe(true);
    expect(controller.report.hasHandBones).toBe(true);

    const details = Object.fromEntries(FACE_DETAIL_KEYS.map((k) => [k, 0])) as FaceDetails;
    details.browInnerUp = 0.8;
    details.jawOpen = 0.6;
    const pose: Pose = {
      face: { ...neutral, yaw: 0.4, pitch: -0.2, lookX: 0.5, jaw: 0.5 },
      details,
      hands: [Array(63).fill(0.3), Array(63).fill(-0.3)],
      handSides: ['left', 'right'],
    };

    controller.update(pose, { mouthPose: 'open', expression: 'speaking', speaking: true }, 1);
    const browIdx = headMesh.morphTargetDictionary['browInnerUp']!;
    expect(headMesh.morphTargetInfluences[browIdx]).toBeCloseTo(0.8, 3);
    expect(head.rotation.y).toBeCloseTo(0.4 * 0.62, 3);
    expect(neck.rotation.y).toBeCloseTo(0.4 * 0.35, 3);
    expect(leftEye.rotation.y).toBeCloseTo(0.5 * 0.38, 3);

    controller.dispose();
  });

  it('reports combined/missing shapes cleanly when a partial glTF model omits some keys', () => {
    const partial = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    partial.morphTargetDictionary = { jawOpen: 0, eyeBlinkLeft: 1, eyeBlinkRight: 2 };
    partial.morphTargetInfluences = [0, 0, 0];

    const controller = bindGltfScene(partial);
    expect(controller.report.matchedMorphCount).toBe(3);
    expect(controller.report.missingMorphs).toContain('browInnerUp');
    expect(controller.report.hasHandBones).toBe(false);
    controller.dispose();
  });
});
