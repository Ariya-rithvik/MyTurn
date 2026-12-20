import {
  FACE_DETAIL_KEYS,
  mouthPoseToControls,
  neutral,
  type Controls,
  type FaceDetailKey,
  type LiveExpression,
  type MouthPose,
  type Pose,
} from '@myturn/protocol';
import * as THREE from 'three';

export interface GltfRigReport {
  matchedMorphCount: number;
  matchedMorphs: readonly FaceDetailKey[];
  missingMorphs: readonly FaceDetailKey[];
  hasHeadBone: boolean;
  hasNeckBone: boolean;
  hasEyeBones: boolean;
  hasHandBones: boolean;
}

export interface GltfRigController {
  report: GltfRigReport;
  update: (pose: Pose | null, live: { mouthPose: MouthPose; expression: LiveExpression; speaking: boolean } | null, alpha: number) => void;
  dispose: () => void;
}

interface MorphBinding {
  influences: number[];
  dictionary: Record<string, number>;
}

const EYE_MORPH_FALLBACK: Partial<Record<FaceDetailKey, readonly string[]>> = {
  jawOpen: ['jawOpen', 'mouthOpen', 'Jaw_Open'],
  mouthSmileLeft: ['mouthSmileLeft', 'mouthSmile_L', 'smileLeft'],
  mouthSmileRight: ['mouthSmileRight', 'mouthSmile_R', 'smileRight'],
};

function findBone(root: THREE.Object3D, candidates: readonly string[]): THREE.Object3D | null {
  const lowered = new Set(candidates.map((c) => c.toLowerCase()));
  let match: THREE.Object3D | null = null;
  root.traverse((obj) => {
    if (!match && lowered.has(obj.name.toLowerCase())) {
      match = obj;
    }
  });
  return match;
}

export function bindGltfScene(scene: THREE.Object3D): GltfRigController {
  const morphMeshes: MorphBinding[] = [];
  const availableKeys = new Set<string>();

  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
      morphMeshes.push({
        dictionary: mesh.morphTargetDictionary,
        influences: mesh.morphTargetInfluences,
      });
      for (const key of Object.keys(mesh.morphTargetDictionary)) {
        availableKeys.add(key);
      }
    }
  });

  const headBone = findBone(scene, ['Head', 'mixamorigHead', 'head', 'DEF-spine.006']);
  const neckBone = findBone(scene, ['Neck', 'mixamorigNeck', 'neck', 'DEF-spine.005']);
  const leftEyeBone = findBone(scene, ['LeftEye', 'Eye_L', 'eye_L', 'DEF-eye.L']);
  const rightEyeBone = findBone(scene, ['RightEye', 'Eye_R', 'eye_R', 'DEF-eye.R']);
  const leftHandBone = findBone(scene, ['LeftHand', 'mixamorigLeftHand', 'hand.L', 'DEF-hand.L']);
  const rightHandBone = findBone(scene, ['RightHand', 'mixamorigRightHand', 'hand.R', 'DEF-hand.R']);

  const keyToMorphNames = new Map<FaceDetailKey, string>();
  const matchedMorphs: FaceDetailKey[] = [];
  const missingMorphs: FaceDetailKey[] = [];

  for (const key of FACE_DETAIL_KEYS) {
    if (availableKeys.has(key)) {
      keyToMorphNames.set(key, key);
      matchedMorphs.push(key);
    } else {
      const alias = EYE_MORPH_FALLBACK[key]?.find((name) => availableKeys.has(name));
      if (alias) {
        keyToMorphNames.set(key, alias);
        matchedMorphs.push(key);
      } else {
        missingMorphs.push(key);
      }
    }
  }

  const currentControls: Controls = { ...neutral };

  const report: GltfRigReport = {
    matchedMorphCount: matchedMorphs.length,
    matchedMorphs,
    missingMorphs,
    hasHeadBone: Boolean(headBone),
    hasNeckBone: Boolean(neckBone),
    hasEyeBones: Boolean(leftEyeBone && rightEyeBone),
    hasHandBones: Boolean(leftHandBone && rightHandBone),
  };

  return {
    report,
    update(pose, live, alpha) {
      const targetFace = pose?.face ?? neutral;
      const mouthOverlay = live?.speaking ? mouthPoseToControls(live.mouthPose, live.expression) : null;

      for (const k of Object.keys(currentControls) as (keyof Controls)[]) {
        const goal = k === 'jaw' && mouthOverlay?.jaw !== undefined
          ? mouthOverlay.jaw
          : k === 'round' && mouthOverlay?.round !== undefined
            ? mouthOverlay.round
            : k === 'smile' && mouthOverlay?.smile !== undefined
              ? mouthOverlay.smile
              : targetFace[k];
        currentControls[k] += (goal - currentControls[k]) * alpha;
      }

      if (neckBone) {
        neckBone.rotation.set(currentControls.pitch * 0.35, currentControls.yaw * 0.35, currentControls.roll * 0.35, 'YXZ');
      }
      if (headBone) {
        const headFactor = neckBone ? 0.62 : 0.95;
        headBone.rotation.set(
          currentControls.pitch * headFactor,
          currentControls.yaw * headFactor,
          currentControls.roll * headFactor,
          'YXZ',
        );
      }
      for (const eye of [leftEyeBone, rightEyeBone]) {
        if (eye) {
          eye.rotation.set(-currentControls.lookY * 0.32, currentControls.lookX * 0.38, 0, 'YXZ');
        }
      }

      const details = pose?.details;
      for (const binding of morphMeshes) {
        for (const key of matchedMorphs) {
          const morphName = keyToMorphNames.get(key)!;
          const idx = binding.dictionary[morphName];
          if (idx === undefined) continue;
          let targetVal = details ? details[key] : 0;
          if (mouthOverlay && (key.startsWith('jaw') || key.startsWith('mouth'))) {
            if (!key.startsWith('mouthSmile') && !key.startsWith('mouthFrown')) targetVal = 0;
            if (key.startsWith('mouthStretch') && live?.mouthPose === 'wide') targetVal = .45;
            if (key.startsWith('mouthUpperUp') && live?.mouthPose === 'teeth') targetVal = .35;
          }
          if (key === 'jawOpen') targetVal = mouthOverlay ? mouthOverlay.jaw*.72 : Math.max(targetVal, currentControls.jaw * 0.72);
          if (key === 'eyeBlinkLeft') targetVal = Math.max(targetVal, currentControls.blinkLeft);
          if (key === 'eyeBlinkRight') targetVal = Math.max(targetVal, currentControls.blinkRight);
          if (key === 'mouthPucker') targetVal = Math.max(targetVal, currentControls.round * 0.65);
          binding.influences[idx] = (binding.influences[idx] ?? 0) + (targetVal - (binding.influences[idx] ?? 0)) * alpha;
        }
      }

      const hands = pose?.hands ?? [];
      const sides = pose?.handSides;
      const leftIdx = sides ? sides.indexOf('left') : -1;
      const rightIdx = sides ? sides.indexOf('right') : -1;
      if (leftHandBone) {
        const handArr = leftIdx >= 0 ? hands[leftIdx] : undefined;
        leftHandBone.rotation.z = handArr && handArr.length >= 63 ? Math.max(-0.8, Math.min(0.8, handArr[1] ?? 0)) : 0;
      }
      if (rightHandBone) {
        const handArr = rightIdx >= 0 ? hands[rightIdx] : undefined;
        rightHandBone.rotation.z = handArr && handArr.length >= 63 ? -Math.max(-0.8, Math.min(0.8, handArr[1] ?? 0)) : 0;
      }
    },
    dispose() {
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry?.dispose?.();
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of materials) {
            for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
            mat?.dispose?.();
          }
        }
      });
    },
  };
}
