import { anchorNeck, bindBody } from './portraitBody.js';
import * as THREE from 'three';
import { FACE_DETAIL_KEYS, type Controls, type FaceDetails, type LiveExpression, type MouthPose } from '@myturn/protocol';

const unit = (x:number) => Math.min(1, Math.max(0,x));
const empty = () => Object.fromEntries(FACE_DETAIL_KEYS.map(k => [k,0])) as FaceDetails;

// The model and the controls use mirrored coordinates. Each brow, lid and
// corner of the mouth has its own target. Never average away asymmetry.
export function portraitWeights(
  f: Controls, raw: FaceDetails | undefined, mouth: MouthPose, expression: LiveExpression,
  speaking: boolean, out: FaceDetails = empty(),
) {
  const voiced = speaking || mouth !== 'rest';
  const manual = expression !== 'neutral' && expression !== 'speaking';
  for (const key of FACE_DETAIL_KEYS) {
    out[key] = voiced && (key.startsWith('mouth') || key.startsWith('jaw')) ? 0 : raw?.[key] ?? 0;
  }
  out.jawOpen = voiced ? .72*f.jaw : raw ? unit(raw.jawOpen*1.26) : f.jaw*.78;
  if (!raw || voiced || expression === 'surprised') {
    out.mouthPucker = f.round*.52;
    out.mouthFunnel = f.round*.55;
  }
  if (manual && !voiced) out.jawOpen = Math.max(out.jawOpen, f.jaw*.7);
  if (mouth === 'closed') {
    out.jawOpen = 0;
    out.mouthPucker = out.mouthFunnel = 0;
  }
  // Keep opposing shapes from pulling shut lips through the lower teeth.
  out.mouthClose = Math.min(out.mouthClose, out.jawOpen*1.15);
  for (const side of ['Left','Right'] as const) {
    const blink = side === 'Left' ? f.blinkLeft : f.blinkRight;
    // The MakeHuman down-gaze and squint shapes each move the upper lid.
    // Ease partial closure so a smile plus a downward glance doesn't look
    // like two shut eyes. Preserve the end of an intentional blink or wink.
    const lid = blink * (.32 + .68 * blink);
    out[`eyeBlink${side}`] = lid;
    const wide = expression === 'surprised' ? .46 : out[`eyeWide${side}`];
    out[`eyeWide${side}`] = (.18 + .82*wide)*(1-blink)*(1-out[`eyeSquint${side}`]);
    const gaze = side === 'Left' ? -f.lookX : f.lookX;
    out[`eyeLookIn${side}`] = unit(-gaze*1.5);
    out[`eyeLookOut${side}`] = unit(gaze*1.5);
    out[`eyeLookUp${side}`] = unit(f.lookY*1.35);
    out[`eyeLookDown${side}`] = unit(-f.lookY*(.33 + .56*Math.abs(f.lookY)));
    if (!raw || manual) {
      out.browInnerUp = unit(f.brows*.73);
      out[`browOuterUp${side}`] = unit(f.brows*.72);
      out[`browDown${side}`] = unit(-f.brows*.8);
    }
    const smile = (manual || !raw ? f.smile : raw[`mouthSmile${side}`])*(1-.82*f.round);
    out[`mouthSmile${side}`] = smile*.97;
    out[`mouthFrown${side}`] = (manual || !raw ? f.frown : raw[`mouthFrown${side}`])*.82;
    if (!raw || manual) out[`cheekSquint${side}`] = smile*.39;
    out[`eyeSquint${side}`] *= (1-blink)*.35;
    if (voiced) {
      out[`mouthStretch${side}`] = mouth === 'wide' ? .38 : 0;
      out[`mouthUpperUp${side}`] = mouth === 'teeth' ? .34 : mouth === 'wide' ? .13 : smile*.12;
      out[`mouthLowerDown${side}`] = mouth === 'teeth' ? .06 : .14*out.jawOpen;
      out[`mouthPress${side}`] = mouth === 'closed' ? .25 : 0;
    }
  }
  // The face mesh has a pronounced inward brow slope even at rest.
  out.browInnerUp = unit(out.browInnerUp + .18*(1-out.browInnerUp)*(1-Math.max(out.browDownLeft,out.browDownRight)));
  return out;
}

let source: Promise<ArrayBuffer> | undefined;
async function model() {
  source ??= fetch('/studio-head.glb').then(r => {
    if (!r.ok) throw new Error('Studio model unavailable');
    return r.arrayBuffer();
  }).catch(error => { source = undefined; throw error; });
  const [{GLTFLoader}, bytes] = await Promise.all([import('three/examples/jsm/loaders/GLTFLoader.js'),source]);
  // Each canvas needs independent uniforms and materials. Only bytes are shared.
  const scene = (await new GLTFLoader().parseAsync(bytes,'')).scene;
  return scene;
}

function release(root: THREE.Object3D) {
  root.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials as THREE.MeshStandardMaterial[]) {
      material.map?.dispose();
      material.map?.image?.close?.();
      material.dispose();
    }
  });
}

// Bake sparse runs into a dynamic position/normal pair per mesh. Sending
// 51 dense target layers to the GPU is expensive on integrated graphics.
function channel(mesh: THREE.Mesh, name:'position'|'normal') {
  const geometry = mesh.geometry as THREE.BufferGeometry;
  const target = geometry.getAttribute(name) as THREE.BufferAttribute;
  const base = target.array.slice() as Float32Array;
  const runs = FACE_DETAIL_KEYS.flatMap(key => {
    const id = mesh.morphTargetDictionary?.[key];
    const data = id === undefined ? null : geometry.morphAttributes[name]?.[id]?.array;
    if (!data) return [];
    const indexes:number[] = [], values:number[] = [];
    for (let i=0; i<data.length; i++) {
      if (data[i] !== 0) { indexes.push(i); values.push(data[i]!); }
    }
    return [{key, indexes: new Uint32Array(indexes), values: new Float32Array(values)}];
  });
  target.setUsage(THREE.DynamicDrawUsage);
  return (weights:FaceDetails) => {
    const dst = target.array;
    dst.set(base);
    for (const {key,indexes,values} of runs) {
      const w = weights[key];
      if (w < .0001) continue;
      for (let j=0; j<indexes.length; j++) {
        const i=indexes[j]!;
        dst[i] = dst[i]! + w*values[j]!;
      }
    }
    target.needsUpdate=true;
  };
}

export function loadPortrait(head:THREE.Group, fallback:THREE.Group, procedural:THREE.Group, canvas:HTMLCanvasElement) {
  let closed=false;
  let loaded: THREE.Group | undefined;
  let body:ReturnType<typeof bindBody>|undefined;
  let neck:ReturnType<typeof anchorNeck>|undefined;
  const draw: ((weights:FaceDetails) => void)[] = [];
  const current = empty(), target = empty();
  canvas.dataset.portrait = 'loading';
  void model().then(root => {
    if (closed) { release(root); return; }
    loaded = root;
    const face = root.getObjectByName('Face') as THREE.Mesh | undefined;
    if (!face || !FACE_DETAIL_KEYS.every(k=>face.morphTargetDictionary?.[k] !== undefined)) {
      throw new Error('Incomplete Studio model');
    }
    root.traverse(part=>{
      if (!(part instanceof THREE.Mesh)) return;
      const mat = part.material as THREE.MeshStandardMaterial;
      if (part.name === 'Face') mat.color.set('#f4e6df');
      if (part.name === 'Suit') mat.color.set('#c4d5fc');
      if (part.name === 'Hair') mat.color.set('#8c756c');
      if (part.name === 'Brows') mat.color.set('#715952');
      // These surfaces sit inside the mouth, shaded from the studio lights.
      if (part.name === 'Teeth') mat.color.set('#bcb1a7');
      if (part.name === 'Tongue') mat.color.set('#652f32');
      if (part.name === 'Eyes') mat.roughness = .36;
      if (mat.alphaTest) mat.alphaToCoverage = true;
      if (!part.morphTargetDictionary) return;
      draw.push(channel(part,'position'),channel(part,'normal'));
      part.geometry.morphAttributes = {};
      part.frustumCulled = false;
    });
    neck = anchorNeck(face);
    body = bindBody(head.parent!,root,head);
    head.add(root);
    procedural.visible = false;
    fallback.visible = false;
    canvas.dataset.portrait = 'ready';
  }).catch(()=>{
    if (closed) return;
    if (loaded) release(loaded);
    loaded=undefined;
    source=undefined;
    canvas.dataset.portrait = 'fallback';
  });
  return {
    update(f:Controls, raw:FaceDetails|undefined, mouth:MouthPose, expression:LiveExpression, speaking:boolean, alpha:number,
      left:readonly THREE.Vector3[]|undefined, right:readonly THREE.Vector3[]|undefined) {
      if (!loaded) return;
      portraitWeights(f,raw,mouth,expression,speaking,target);
      body?.update(left,right);
      let changed=false;
      for (const key of FACE_DETAIL_KEYS) {
        const diff=target[key]-current[key];
        if (Math.abs(diff)<.0001) continue;
        const immediate = key.startsWith('eyeBlink') || key.startsWith('eyeLook') ||
          (speaking && key === 'jawOpen');
        current[key] += diff * (immediate ? 1 : alpha);
        changed=true;
      }
      // Start the neck from model space each time, never the previous pose.
      for (let i=0;i<draw.length;i++) if (i<2 || changed) draw[i]!(current);
      neck?.(head.quaternion);
    },
    dispose() {
      closed=true;
      body?.detach();
      if (loaded) { head.remove(loaded); release(loaded); }
      delete canvas.dataset.portrait;
    },
  };
}
