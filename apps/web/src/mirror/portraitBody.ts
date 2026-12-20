import * as THREE from 'three';
import { bindHand } from './portraitHands.js';

const smooth = THREE.MathUtils.smoothstep;
const vec = () => new THREE.Vector3();

// Transform the lower part of the neck back into torso space. The jaw and
// the top of the neck still follow the head, even during a sideways nod.
export function anchorNeck(face:THREE.Mesh) {
  const geo = face.geometry;
  const pos = geo.getAttribute('position');
  const normal = geo.getAttribute('normal');
  const neck: Array<{i:number; w:number}> = [];
  for (let i=0; i<pos.count; i++) {
    const w = smooth(-pos.getY(i),.48,.94)*(1-smooth(pos.getZ(i),.03,.31));
    if (w > 0) neck.push({i,w});
  }
  const inverse = new THREE.Quaternion(), v = vec(), local = vec();
  return (orientation:THREE.Quaternion) => {
    inverse.copy(orientation).invert();
    for (const {i,w} of neck) {
      v.fromBufferAttribute(pos,i);
      v.lerp(local.copy(v).applyQuaternion(inverse),w);
      pos.setXYZ(i,v.x,v.y,v.z);
      v.fromBufferAttribute(normal,i);
      v.lerp(local.copy(v).applyQuaternion(inverse),w).normalize();
      normal.setXYZ(i,v.x,v.y,v.z);
    }
    pos.needsUpdate=normal.needsUpdate=true;
  };
}

function sleeve(anchors:number[][], side:number) {
  const [shoulder,elbow,wrist] = anchors.map(a=>vec().fromArray(a)) as [THREE.Vector3,THREE.Vector3,THREE.Vector3];
  const upper = vec().subVectors(elbow,shoulder), lower=vec().subVectors(wrist,elbow);
  const length = (upper.length()+lower.length())/2;
  upper.normalize(); lower.normalize();
  const end=vec(), mid=vec(), axis=vec(), bend=vec(), aim=vec();
  const a=new THREE.Quaternion(), b=new THREE.Quaternion();
  const v=vec(), u=vec(), t=vec(), n=vec();
  return {
    position(wristWorld:THREE.Vector3|undefined, offset:THREE.Vector3) {
      if (wristWorld) end.subVectors(wristWorld,offset);
      else end.set(side*1.44,-4.06,.71);
      axis.subVectors(end,shoulder);
      const half = axis.length()*.5;
      axis.normalize();
      // The elbow pole stays below the hand and on its own side of the body.
      bend.set(side*.45,-1,-.18);
      bend.addScaledVector(axis,-bend.dot(axis)).normalize();
      mid.lerpVectors(shoulder,end,.5).addScaledVector(bend,Math.sqrt(Math.max(.012,length*length-half*half)));
      a.setFromUnitVectors(upper,aim.subVectors(mid,shoulder).normalize());
      b.setFromUnitVectors(lower,aim.subVectors(end,mid).normalize());
    },
    deform(p:THREE.Vector3, normal:THREE.Vector3, weight:number, forearm:number) {
      v.subVectors(p,shoulder).applyQuaternion(a).add(shoulder);
      // Blend in the forearm about the elbow, pulling the cuff to the wrist.
      const s = smooth(t.subVectors(p,elbow).dot(lower),0,length);
      u.subVectors(p,elbow).applyQuaternion(b).add(mid);
      u.lerp(t.subVectors(p,wrist).applyQuaternion(b).add(end),s);
      p.lerp(v.lerp(u,forearm),weight);
      t.copy(normal).applyQuaternion(a);
      n.copy(normal).applyQuaternion(b);
      normal.lerp(t.lerp(n,forearm),weight).normalize();
    }
  };
}

export function bindBody(scene:THREE.Object3D, root:THREE.Group, head:THREE.Group) {
  const jacket = root.getObjectByName('Suit') as THREE.Mesh;
  const anchors = jacket.userData.joints as number[][];
  const sleeves = [sleeve(anchors.slice(0,3),-1),sleeve(anchors.slice(3),1)];
  const left = root.getObjectByName('LeftHand') as THREE.Mesh;
  const right = root.getObjectByName('RightHand') as THREE.Mesh;
  const hands = [left,right];
  const applyHands = [bindHand(left,'left'),bindHand(right,'right')];
  jacket.position.copy(head.position);
  scene.add(jacket,left,right);
  const positions = jacket.geometry.getAttribute('position');
  const normals = jacket.geometry.getAttribute('normal');
  jacket.frustumCulled = left.frustumCulled = right.frustumCulled = false;
  const vertices: Array<{i:number; point:THREE.Vector3; normal:THREE.Vector3;
    weight:number; forearm:number; side:number}> = [];
  for(let i=0;i<positions.count;i++) {
    const point=vec().fromBufferAttribute(positions,i);
    const x=Math.abs(point.x);
    const weight=smooth(x,1.08,1.63)*smooth(-point.y,.96,1.42);
    if (!weight) continue;
    const forearm = smooth(x+.75*(-point.y)+.65*point.z,3.52,4.69);
    vertices.push({i,point,normal:vec().fromBufferAttribute(normals,i),weight,forearm,side:point.x<0 ? 0 : 1});
  }
  let resting=false;
  const p=vec(), n=vec();
  return {
    update(leftPoints:readonly THREE.Vector3[]|undefined, rightPoints:readonly THREE.Vector3[]|undefined) {
      if (resting && !leftPoints && !rightPoints) return;
      resting = !leftPoints && !rightPoints;
      for (let i=0;i<2;i++) {
        const points=i===0 ? leftPoints : rightPoints;
        hands[i]!.visible=!!points;
        if (points) applyHands[i]!(points);
        sleeves[i]!.position(points?.[0],head.position);
      }
      for (const vertex of vertices) {
        const {i,point,normal,weight,forearm,side}=vertex;
        sleeves[side]!.deform(p.copy(point),n.copy(normal),weight,forearm);
        positions.setXYZ(i,p.x,p.y,p.z);
        normals.setXYZ(i,n.x,n.y,n.z);
      }
      positions.needsUpdate=normals.needsUpdate=true;
    },
    detach() { root.add(jacket,left,right); },
  };
}
