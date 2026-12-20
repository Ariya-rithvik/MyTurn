import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { loadPortrait } from './portrait.js';
import { makeFace } from './faceRig.js';
import { bindGltfScene, type GltfRigController } from './gltfRig.js';
import { studioHair, studioSuit } from './studio.js';
import {
  expressionToControls,
  mouthPoseToControls,
  neutral,
  type AvatarStyle,
  type Controls,
  type LiveAvatarState,
  type MouthPose,
  type Pose,
} from '@myturn/protocol';

type Parent = THREE.Object3D;
const up = new THREE.Vector3(0, 1, 0);
const controls = Object.keys(neutral) as (keyof Controls)[];
const fingers = [[0,1,2,3,4],[5,6,7,8],[9,10,11,12],[13,14,15,16],[17,18,19,20]];

// Detector classifications are useful for the readout but discretizing a real
// smile or jaw into speech poses here loses most of the camera's expression.
function faceTarget(pose: Pose | null, live: LiveAvatarState | null, mouth: MouthPose): Controls {
  if (!live) return pose?.face ?? neutral;
  if (!pose) return mouthPoseToControls(mouth, live.expression);
  const face = pose.face;
  const expression = live.expression === 'neutral' ? null : expressionToControls(live.expression);
  const voiced = mouth !== 'rest' ? mouthPoseToControls(mouth, live.expression) : null;
  if (!expression && !voiced) return face;
  return {
    ...face,
    smile: expression?.smile ?? face.smile,
    frown: expression?.frown ?? face.frown,
    brows: expression?.brows ?? face.brows,
    jaw: voiced?.jaw ?? Math.max(face.jaw, expression?.jaw ?? 0),
    round: voiced?.round ?? Math.max(face.round, expression?.round ?? 0),
  };
}

function makeRig(
  canvas: HTMLCanvasElement,
  studio: boolean,
  onDraw: () => void,
  readState: () => { pose: Pose | null; live: LiveAvatarState | null },
) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-2.35, 2.35, 1.73, -1.63, .1, 25);
  camera.position.z = 8;
  const resize = new ResizeObserver(() => {
    if (!canvas.clientHeight || !canvas.clientWidth) return;
    const aspect = canvas.clientWidth / canvas.clientHeight;
    camera.right = Math.max(studio ? 2.16 : 2.27, aspect * (studio ? 1.62 : 1.71));
    camera.left = -camera.right;
    camera.top = camera.right / aspect + (studio ? -.055 : .05);
    camera.bottom = -camera.right / aspect + (studio ? -.055 : .05);
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  });
  resize.observe(canvas);
  scene.add(new THREE.HemisphereLight(0xfff6e7, 0xe6d3ed, 1.66));
  const key = new THREE.DirectionalLight(0xffefd6, 2.15);
  key.position.set(-3,5,5);
  const rim = new THREE.DirectionalLight(0xffd596, 3.2);
  rim.position.set(3,2,-3);
  scene.add(key, rim);
  if (studio) {
    const fill = new THREE.DirectionalLight(0xd0e7ff,.85);
    fill.position.set(3,1,4);
    key.intensity=1.84;
    rim.intensity=3.7;
    scene.add(fill);
  }
  const sphere = new THREE.SphereGeometry(1, 32, 24);
  const joint = new THREE.SphereGeometry(1, 12, 10);
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 16);
  const tapered = new THREE.CylinderGeometry(.82, 1, 1, 12);
  const paints = new Map<string, THREE.MeshStandardMaterial>();
  const skin = '#ce845c', hair = '#2c1920', ivory = '#fff2d5', red = '#c02c40', teal = studio ? '#233554' : '#117274';
  function mesh(parent: Parent, geometry: THREE.BufferGeometry, color: string) {
    const vertexColors = geometry.hasAttribute('color');
    const id = vertexColors ? color + '/gradient' : color;
    if (!paints.has(id)) paints.set(id, new THREE.MeshStandardMaterial({ color, vertexColors, roughness: .79 }));
    const part = new THREE.Mesh(geometry, paints.get(id)!);
    parent.add(part);
    return part;
  }
  function oval(parent: Parent, color: string, x: number, y: number, z: number,
    w: number, h: number, d: number, geometry: THREE.BufferGeometry = sphere) {
    const part = mesh(parent, geometry, color);
    part.scale.set(w,h,d);
    part.position.set(x,y,z);
    return part;
  }
  function link(color: string, parent: Parent = scene, taper = false) {
    const segment = mesh(parent, taper ? tapered : cylinder, color);
    const axis = new THREE.Vector3();
    return (a: THREE.Vector3, b: THREE.Vector3, radius: number) => {
      axis.subVectors(b,a);
      segment.position.lerpVectors(a,b,.5);
      const length = axis.length();
      segment.visible = length > .001;
      if (!segment.visible) return;
      segment.scale.set(radius, length, radius);
      segment.quaternion.setFromUnitVectors(up, axis.normalize());
    };
  }

  // Batch the small repeated pieces of yarn into one draw call per trim.
  function trim(parent: Parent, color: string, count: number, place: (part: THREE.Object3D, i: number) => void) {
    const yarn = new THREE.InstancedMesh(joint,paints.get(color)!,count);
    const part = new THREE.Object3D();
    for (let i=0;i<count;i++) {
      place(part,i);
      part.updateMatrix();
      yarn.setMatrixAt(i,part.matrix);
    }
    parent.add(yarn);
  }

  const head = new THREE.Group();
  const fallback = new THREE.Group();
  head.add(fallback);
  const body = new THREE.Group();
  const headHeight = studio ? .28 : .18;
  head.position.set(0,headHeight,.07);
  const procedural = new THREE.Group();
  procedural.add(body);
  scene.add(head,procedural);
  const sculpt = { mesh, oval, skin, jacket: teal };
  if (studio) {
    body.position.y=.125;
    studioSuit(body,sculpt);
    studioHair(fallback,sculpt);
  } else {
    // Shoulders, ribbed wool scarf and a knitted winter cap.
    oval(scene, teal, 0,-1.59,-.08,.98,.88,.52);
    oval(scene, skin, 0,-.62,0,.32,.51,.32);
    for (let i=0;i<3;i++) {
      const scarf = oval(scene, i===1 ? '#e4a330' : red, 0,-.69-i*.115,.035,.66,.185,.59);
      scarf.rotation.z = -.09;
    }
    oval(scene, red, .45,-1.27,.45,.18,.52,.08).rotation.z = .24;
    for (const y of [-1.36,-1.45]) {
      oval(scene,'#f9bf55',.45-(y+1.27)*.24,y,.523,.169,.029,.019,joint).rotation.z=.24;
    }
    for (let i=0;i<3;i++) oval(scene, ivory, -.04,-1.14-i*.22,.43,.045,.045,.025);
    oval(head,hair,0,.24,-.13,.714,.73,.64);
    for (const sign of [-1,1]) {
      oval(head,skin,sign*.644,-.065,0,.125,.174,.105);
      oval(head,'#9f4c3e',sign*.668,-.061,.079,.068,.106,.037);
      oval(head,hair,sign*.597,.249,.131,.102,.286,.208).rotation.z=sign*.16;
    }
    const hat = new THREE.Group();
    head.add(hat);
    hat.rotation.z = -.135;
    oval(hat,red,0,.676,0,.771,.566,.749);
    oval(hat,ivory,.1,1.282,0,.218,.21,.217);
    trim(hat,ivory,24,(part,i)=>{
      const t = i*Math.PI/12;
      part.position.set(.1+.163*Math.sin(t),1.28+.166*Math.cos(t),.053);
      part.scale.set(.076,.076,.11);
    });
    oval(hat,'#a82137',0,.554,0,.802,.234,.785);
    trim(hat,red,44,(part,i)=>{
      const t = i*Math.PI/22;
      part.position.set(-.743*Math.cos(t),.56,.73*Math.sin(t));
      part.scale.set(.079,.163,.077);
      part.rotation.z=-.06;
    });
    const pin = new THREE.Group();
    pin.position.set(.368,.56,.706);
    pin.rotation.y=.47;
    hat.add(pin);
    oval(pin,'#ffcb5f',0,0,0,.122,.122,.044);
    oval(pin,'#a82137',0,0,.022,.099,.099,.031);
    for (let i=0;i<3;i++) oval(pin,ivory,0,0,.055,.014,.079,.008,joint).rotation.z=i*Math.PI/3;
    for (let i=0; i<6;i++) {
      const t = (i-2.5)/3;
      oval(head,hair,.612*Math.sin(t),.375+.052*Math.cos(i*2),.58*Math.cos(t),.181,.106,.104).rotation.z=.32;
    }
  }
  const face = makeFace(studio ? fallback : head,studio,sculpt);
  const portrait = studio ? loadPortrait(head,fallback,procedural,canvas) : null;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const arms=[-1,1].map(side=>{
    const shoulder=new THREE.Vector3(side*(studio ? .962 : .72),studio ? -1.118 : -1.205,0);
    if (!studio) oval(scene, teal, shoulder.x, shoulder.y, 0, .22, .225, .24);
    const elbow=new THREE.Vector3();
    const reach=new THREE.Vector3(), bend=new THREE.Vector3();
    const upper=link(teal,procedural,true);
    const lower=link(teal,procedural,true);
    const cuff=link(studio?'#f5efdc':'#f8c458',procedural,true);
    const cuffEnd = new THREE.Vector3();
    const wrist = new THREE.Vector3();
    const elbowCap=oval(procedural,teal,0,0,0,.17,.17,.17,joint);
    const group=new THREE.Group();
    procedural.add(group);
    const points = Array.from({length:21},()=>oval(group,skin,0,0,0,.05,.05,.05,joint));
    const joints=points.map(p=>p.position);
    const palm=oval(group,skin,0,0,0,.18,.25,.072);
    const across=new THREE.Vector3(), axis=new THREE.Vector3(), normal=new THREE.Vector3();
    const rotation = new THREE.Matrix4();
    const fingerBones=fingers.flatMap(chain=>chain.slice(1).map((b,i)=>{
      const a=chain[i]!;
      const draw=link(skin,group,true);
      return { a, b, draw };
    }));
    // The volume around the thumb and the metacarpals moves with the palm.
    const thumbPad = oval(group,skin,0,0,0,.1,.15,.08,joint);
    const knuckles = oval(group,skin,0,0,0,.18,.085,.07,joint);
    const palmPoint = new THREE.Vector3();
    const indexBase=points[5]!.position, littleBase=points[17]!.position;
    let visible=false;
    return (hand: number[]|undefined, alpha:number) => {
      if (hand) {
        points.forEach((part,i)=>{
          const target=palmPoint.set(hand[3*i]!,hand[3*i+1]!+headHeight,hand[3*i+2]!+.99);
          part.position.lerp(target,visible ? alpha : 1);
        });
        wrist.copy(points[0]!.position);
        if (!procedural.visible) {
          visible=true;
          return joints;
        }
        const base=points[9]!.position;
        axis.subVectors(base,wrist);
        across.subVectors(indexBase,littleBase);
        const width=across.length(), length=axis.length();
        const size=THREE.MathUtils.clamp((length+width)/.87,.55,1.18);
        palm.scale.set(width*.48+.05*size, length*.59, .09*size);
        normal.crossVectors(across,axis);
        if (normal.lengthSq() > 1e-6) {
          normal.normalize();
          across.crossVectors(axis,normal).normalize();
          rotation.makeBasis(across,axis.normalize(),normal);
          palm.quaternion.setFromRotationMatrix(rotation);
        }
        palm.position.lerpVectors(wrist,base,.55);
        thumbPad.position.lerpVectors(points[1]!.position,palm.position,.49);
        thumbPad.scale.set(.115*size,.158*size,.092*size);
        thumbPad.quaternion.copy(palm.quaternion);
        knuckles.position.lerpVectors(indexBase,littleBase,.5).lerp(wrist,.06);
        knuckles.scale.set(width*.5+.052*size,.099*size,.07*size);
        knuckles.quaternion.copy(palm.quaternion);
        points.forEach((part,i)=>{
          const radius = i <= 1 ? .103 : i < 5 ? .068 : i >= 17 ? .047 : .056;
          const taper = i <= 1 ? 1 : 1 - .085*((i-1)%4);
          part.scale.setScalar(radius*taper*size);
        });
        for(const bone of fingerBones) {
          const a=points[bone.a]!, b=points[bone.b]!;
          bone.draw(a.position,b.position,a.scale.x);
        }
      } else wrist.set(side*1.13,-2.45,.36);
      visible=group.visible=!!hand;
      // Solve a two-link arm in the shoulder-to-wrist plane. Bend outward and
      // down so crossing the body doesn't move the elbow through the chest.
      if (hand) {
        reach.subVectors(wrist,shoulder);
        const halfDistance=reach.length()*.5;
        reach.normalize();
        bend.set(side,-1,-.3);
        bend.addScaledVector(reach,-bend.dot(reach)).normalize();
        const offset=Math.sqrt(Math.max(.04,1.04-halfDistance*halfDistance));
        elbow.lerpVectors(shoulder,wrist,.5).addScaledVector(bend,offset);
      } else {
        elbow.set(side*(studio ? 1.147 : 1.025),-1.9,.05);
      }
      elbowCap.position.copy(elbow);
      cuffEnd.lerpVectors(wrist,elbow,.16);
      upper(shoulder,elbow,.207);
      lower(elbow,cuffEnd,.17);
      cuff(cuffEnd,wrist,.151);
      return hand ? joints : undefined;
    };
  });
  const current = {...neutral};
  let last=performance.now();
  let lastPose: Pose | null = null;
  renderer.setAnimationLoop(now=>{
    const { pose, live } = readState();
    // Draw new captures on the next paint. Limit redraws of the same
    // pose on fast displays so inference has time to run between them.
    if (pose === lastPose && now-last < 31 && !live?.speaking) return;
    lastPose=pose;
    const frameMs = THREE.MathUtils.clamp(now-last,0,120);
    const alpha = 1-Math.exp(-frameMs/48);
    const blinkAlpha = 1-Math.exp(-frameMs/19);
    last=now;
    const activeMouthPose = pose && live?.inputSource === 'camera' ? 'rest' : live?.mouthPose ?? 'rest';
    let target = faceTarget(pose,live,activeMouthPose);

    // Add gentle natural breathing sway and blinking when camera is off
    if (!pose && !reduceMotion.matches) {
      const t = now * 0.001;
      const blinkCycle = t % 3.9;
      const naturalBlink = blinkCycle > 3.74 ? Math.sin(((blinkCycle - 3.74) / 0.16) * Math.PI) : 0;
      const talkNod = live?.speaking ? Math.sin(t * 5.2) * 0.035 : 0;
      target = {
        ...target,
        yaw: Math.sin(t * 0.72) * 0.055,
        pitch: Math.sin(t * 1.15) * 0.03 + talkNod,
        roll: Math.cos(t * 0.88) * 0.025,
        blinkLeft: naturalBlink,
        blinkRight: naturalBlink,
      };
    }

    for (const k of controls) {
      const follow = k === 'blinkLeft' || k === 'blinkRight' ? blinkAlpha : alpha;
      current[k]+=(target[k]-current[k])*follow;
    }
    head.rotation.set(current.pitch*.92,current.yaw*.97,current.roll,'YXZ');
    const expression=live?.expression ?? 'neutral';
    if (fallback.visible) face.update(current,pose?.details,activeMouthPose,expression,alpha);
    const hands=pose?.hands ?? [];
    const sides=pose?.handSides;
    const singleLeft=hands.length===1 && hands[0]![0]!<0;
    const left = arms[0]!(sides ? hands[sides.indexOf('left')] : hands.length===2 || singleLeft ? hands[0] : undefined,alpha);
    const right = arms[1]!(sides ? hands[sides.indexOf('right')] : hands.length===2 ? hands[1] : singleLeft ? undefined : hands[0],alpha);
    portrait?.update(current,pose?.details,activeMouthPose,expression,!!live?.speaking,alpha,left,right);
    renderer.render(scene,camera);
    onDraw();
  });
  return () => {
    resize.disconnect();
    portrait?.dispose();
    face.dispose();
    renderer.setAnimationLoop(null);
    const geometries=new Set<THREE.BufferGeometry>();
    scene.traverse(object=>{
      if(object instanceof THREE.Mesh) geometries.add(object.geometry);
      if(object instanceof THREE.InstancedMesh) object.dispose();
    });
    geometries.forEach(g=>g.dispose());
    paints.forEach(material=>material.dispose());
    renderer.dispose();
  };
}

export interface RigAssetLicense {
  modification: boolean;
  redistribution: boolean;
  meetingUse: boolean;
  textureRightsVerified: boolean;
  attribution: string;
}

export interface ExternalRigConfig {
  url: string;
  license: RigAssetLicense;
  load?: (url: string, signal: AbortSignal) => Promise<boolean>;
}

function makeGltfRig(
  canvas: HTMLCanvasElement,
  sceneRoot: THREE.Object3D,
  controller: GltfRigController,
  readState: () => { pose: Pose | null; live: LiveAvatarState | null },
) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, Math.max(0.5, canvas.clientWidth / Math.max(1, canvas.clientHeight)), 0.1, 40);
  // Imported models may use centimetres, metres or an arbitrary origin.
  const bounds = new THREE.Box3().setFromObject(sceneRoot, true);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const head = sceneRoot.getObjectByName('Head') ?? sceneRoot.getObjectByName('mixamorigHead');
  if (head) center.y = head.getWorldPosition(new THREE.Vector3()).y - size.y*.08;
  const span = Math.max(.001, size.y*(head ? .52 : 1.1), size.z*.8);
  camera.near = span*.01;
  camera.far = span*50;
  camera.position.copy(center);
  camera.position.z += span*2;
  camera.updateProjectionMatrix();
  scene.add(new THREE.HemisphereLight(0xfff6e7, 0xd4e4f4, 1.4));
  const key = new THREE.DirectionalLight(0xfff3de, 2.0);
  key.position.set(-2, 3, 4);
  scene.add(key);
  scene.add(sceneRoot);

  const resize = new ResizeObserver(() => {
    if (!canvas.clientHeight || !canvas.clientWidth) return;
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  });
  resize.observe(canvas);

  let prev = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    const alpha = 1 - Math.exp(-26 * dt);
    const { pose, live } = readState();
    controller.update(
      pose,
      live ? { mouthPose: live.mouthPose ?? 'rest', expression: live.expression ?? 'neutral', speaking: Boolean(live.speaking) } : null,
      alpha,
    );
    renderer.render(scene, camera);
  });

  return () => {
    resize.disconnect();
    renderer.setAnimationLoop(null);
    controller.dispose();
    renderer.dispose();
  };
}

export function hasDocumentedRigRights(license: RigAssetLicense | null | undefined): boolean {
  if (!license) return false;
  return Boolean(
    license.modification
    && license.redistribution
    && license.meetingUse
    && license.textureRightsVerified
    && license.attribution.trim().length > 0,
  );
}

export function resolveRigStyle(
  requestedStyle: AvatarStyle | undefined,
  externalRig: ExternalRigConfig | null | undefined,
  assetFallback: boolean,
): { style: AvatarStyle; fallbackReason: 'none' | 'rights' | 'load' } {
  if (externalRig && !hasDocumentedRigRights(externalRig.license)) {
    return { style: 'studio', fallbackReason: 'rights' };
  }
  if (externalRig && assetFallback) {
    return { style: 'studio', fallbackReason: 'load' };
  }
  return { style: requestedStyle === 'studio' ? 'studio' : 'winter', fallbackReason: 'none' };
}

export default function HumanAvatar({
  onDraw,
  pose,
  live = null,
  externalRig = null,
}: {
  pose: Pose | null;
  live?: LiveAvatarState | null;
  onDraw?: (()=>void) | undefined;
  externalRig?: ExternalRigConfig | null;
}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const latestDraw = useRef(onDraw);
  latestDraw.current = onDraw;
  const latestPose=useRef(pose);
  latestPose.current=pose;
  const latestLive=useRef<LiveAvatarState | null>(live);
  latestLive.current=live;
  const [failed,setFailed]=useState(false);
  const [assetFallback, setAssetFallback] = useState(false);
  const loadedGltfRef = useRef<{ scene: THREE.Object3D; controller: GltfRigController } | null>(null);
  const [gltfVersion, setGltfVersion] = useState(0);

  useEffect(() => {
    loadedGltfRef.current?.controller.dispose();
    loadedGltfRef.current = null;
    if (!externalRig || !hasDocumentedRigRights(externalRig.license)) {
      setAssetFallback(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setAssetFallback(false);
    const runLoad = async () => {
      if (externalRig.load) {
        const ok = await externalRig.load(externalRig.url, controller.signal);
        if (!cancelled && !ok) setAssetFallback(true);
        return;
      }
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const res = await fetch(externalRig.url, { signal: controller.signal });
      if (!res.ok) {
        if (!cancelled) setAssetFallback(true);
        return;
      }
      const bytes = await res.arrayBuffer();
      const manager = new THREE.LoadingManager();
      if (externalRig.url.startsWith('blob:')) manager.setURLModifier(url=>{
        if (!url.startsWith('blob:')) throw new Error('Expected an embedded texture');
        return url;
      });
      const loader = new GLTFLoader(manager);
      const gltf = await loader.parseAsync(bytes, '');
      const bound = bindGltfScene(gltf.scene);
      if (cancelled) { bound.dispose(); return; }
      if (bound.report.matchedMorphCount === 0) {
        bound.dispose();
        setAssetFallback(true);
        return;
      }
      loadedGltfRef.current = { scene: gltf.scene, controller: bound };
      setGltfVersion((v) => v + 1);
    };
    void runLoad().catch(() => {
      if (!cancelled) setAssetFallback(true);
    });
    return () => {
      cancelled = true;
      controller.abort();
      loadedGltfRef.current?.controller.dispose();
      loadedGltfRef.current = null;
    };
  }, [externalRig]);

  const resolved = resolveRigStyle(live?.style, externalRig, assetFallback);
  const studio = resolved.style === 'studio';
  useEffect(()=>{
    const loaded = loadedGltfRef.current;
    try {
      if (loaded && !assetFallback && externalRig && hasDocumentedRigRights(externalRig.license)) {
        return makeGltfRig(canvas.current!, loaded.scene, loaded.controller, () => ({ pose: latestPose.current, live: latestLive.current }));
      }
      return makeRig(canvas.current!,studio,()=>latestDraw.current?.(),()=>({ pose: latestPose.current, live: latestLive.current }));
    }
    catch { setFailed(true); }
  },[studio, gltfVersion, assetFallback, externalRig]);
  return failed ? <p role="alert">3D rendering is unavailable. Try Chrome with WebGL 2.</p>
    : <canvas
        data-personal={externalRig ? assetFallback ? 'failed' : gltfVersion ? 'ready' : 'loading' : undefined}
        ref={canvas}
        className="human-avatar"
        role="img"
        aria-label={studio ? '3D studio avatar' : '3D winter avatar'}
        data-avatar-style={studio ? 'studio' : 'winter'}
        data-rig-fallback={resolved.fallbackReason !== 'none' ? resolved.fallbackReason : undefined}
        data-mouth-pose={live?.mouthPose ?? (pose && pose.face.jaw > 0.25 ? 'open' : 'rest')}
        data-expression={live?.expression ?? 'neutral'}
      />;
}
