import * as THREE from 'three';
import { FACE_DETAIL_KEYS, type Controls, type FaceDetails, type LiveExpression, type MouthPose } from '@myturn/protocol';
import type { Sculpt } from './studio.js';

const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;
const bell = (x: number, y: number) => Math.exp(-(x*x+y*y));

// Procedural iris in eye-local coordinates. The eye opening deforms while the
// iris keeps its diameter and slides behind the lids, including through blinks.
function eyeTexture() {
  const size = 256;
  const rgba = new Uint8Array(size*size*4);
  const color = new THREE.Color(), sclera = new THREE.Color('#fff8eb');
  const dark = new THREE.Color('#241b23'), amber = new THREE.Color('#b2783a');
  for(let i=0;i<size*size;i++) {
    const x=(i%size-size/2)/50, y=(Math.floor(i/size)-size/2)/50;
    const r=Math.hypot(x,y), angle=Math.atan2(y,x);
    const fiber = .09*Math.sin(41*angle+3*r)+.085*Math.sin(57*angle+8*r);
    color.copy(dark).lerp(amber,(.44-.21*y+fiber)*smooth(r,.44,.52)*(1-smooth(r,.83,1)));
    color.lerp(sclera,smooth(r,.98,1.04));
    if (r<.48) color.set('#161522');
    const light=bell((x+.29)/.17,(y-.35)/.17)+.38*bell((x-.39)/.095,(y+.39)/.095);
    color.lerp(sclera,Math.min(1,light*3)).convertLinearToSRGB();
    rgba.set([255*color.r,255*color.g,255*color.b,255],4*i);
  }
  const texture = new THREE.DataTexture(rgba,size,size);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.magFilter=THREE.LinearFilter;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

function width(y:number, studio:boolean) {
  if(!studio) return .661;
  return .59*(1-.127*smooth(-y,.18,.7)+.023*smooth(y,.1,.5));
}
function facialRelief(x:number,y:number) {
  const a = Math.abs(x);
  const ridge = .085*bell(x/.073,(y+.066)/.191);
  const nose = .162*bell(x/.09,(y+.186)/.064)+.072*bell((a-.083)/.05,(y+.206)/.053);
  const cheek = .031*bell((a-.322)/.133,(y+.122)/.122);
  const socket = -.034*bell((a-.234)/.142,(y-.012)/.099);
  const lips = .035*bell(x/.245,(y+.374)/.105);
  const chin = .043*bell(x/.173,(y+.618)/.084);
  return ridge+nose+cheek+socket+lips+chin;
}

export function makeFace(head: THREE.Group, studio: boolean, {mesh,oval,skin}: Sculpt) {
  const d = Object.fromEntries(FACE_DETAIL_KEYS.map(k=>[k,0])) as FaceDetails;
  const sy=.79, sz=studio ? .613 : .642;
  function depth(x:number,y:number) {
    const t=x/width(y,studio);
    const surface=sz*Math.sqrt(Math.max(.002,1-t*t-(y/sy)**2));
    return surface+(studio ? .166*smooth(-y,.185,.78)+facialRelief(x,y) : 0);
  }
  const skull = new THREE.SphereGeometry(1,112,88);
  const p=skull.getAttribute('position');
  const color=new THREE.BufferAttribute(new Float32Array(3*p.count),3);
  const tone=new THREE.Color(), rose=new THREE.Color('#eb715c'), beard=new THREE.Color('#735353');
  const deltas=Array.from({length:7},()=>new THREE.BufferAttribute(new Float32Array(3*p.count),3));
  for(let i=0;i<p.count;i++) {
    const y=p.getY(i)*sy, x=p.getX(i)*width(y,studio), a=Math.abs(x);
    const front=smooth(p.getZ(i),0,.29);
    const z=p.getZ(i)*sz+(studio ? .166*smooth(-y,.185,.78)+front*facialRelief(x,y) : 0);
    p.setXYZ(i,x,y,z);
    const cheek=bell((a-.366)/.16,(y+.15)/.117)*front;
    const jaw=smooth(-y,.21,.72);
    const socket=bell((a-.235)/.165,(y-.067)/.082)*front;
    const shade=smooth(y,studio ? .31 : .11,studio ? .6 : .38);
    tone.set(skin).lerp(rose,cheek*(studio ? .39 : .66))
      .lerp(beard,studio?jaw*front*.16:0)
      .multiplyScalar(1-.26*shade-.18*socket);
    color.setXYZ(i,tone.r,tone.g,tone.b);
    const puff=bell((a-.396)/.199,(y+.26)/.172)*smooth(p.getZ(i),-.1,.21);
    const sneer=bell((a-.094)/.069,(y+.203)/.064)*front;
    deltas[0]!.setXYZ(i,0,-jaw*.095,jaw*.022);
    deltas[1]!.setXYZ(i,jaw*.11,0,0);
    deltas[2]!.setXYZ(i,0,0,jaw*.093);
    deltas[3]!.setXYZ(i,Math.sign(x)*puff*.061,0,puff*.084);
    deltas[x<0?4:5]!.setXYZ(i,0,cheek*.047,cheek*.042);
    deltas[6]!.setXYZ(i,0,sneer*.034,sneer*.018);
  }
  skull.setAttribute('color',color);
  skull.computeVertexNormals();
  skull.morphAttributes.position=deltas;
  skull.morphTargetsRelative=true;
  const influence = mesh(head,skull,'#ffffff').morphTargetInfluences!;
  const nose = new THREE.Group();
  head.add(nose);
  if(!studio) {
    oval(nose,skin,0,-.079,.614,.07,.148,.07);
    oval(nose,'#dd8862',0,-.134,.66,.102,.068,.069);
  }

  // Each patch is a curved strip on the skin. Adjacent patches share the
  // same parametric boundaries so opened lids and lips have no visible seams.
  function patch(color: string, nx:number, ny=1, material?:THREE.MeshStandardMaterial) {
    const geometry = new THREE.PlaneGeometry(1,1,nx,ny);
    const part = material ? new THREE.Mesh(geometry,material) : mesh(head,geometry,color);
    if(material) head.add(part);
    part.frustumCulled=false;
    const pos=geometry.getAttribute('position'), uv=geometry.getAttribute('uv');
    return {
      part,
      point(i:number,row:number,x:number,y:number,z:number,u?:number,v?:number) {
        const idx=i+(nx+1)*row;
        pos.setXYZ(idx,x,y,z);
        if (u!==undefined && v!==undefined) uv.setXY(idx,u,v);
      },
      commit() {
        pos.needsUpdate=true;
        if (material) uv.needsUpdate=true;
        geometry.computeVertexNormals();
      },
    };
  }

  const iris = eyeTexture();
  const eyePaint=new THREE.MeshStandardMaterial({map:iris,roughness:.68});
  const eyes=([-1,1] as const).map(side=>{
    const sign=side<0?'Left':'Right';
    const cx=side*(studio ? .23 : .25);
    const cy=studio ? .002 : .012;
    const hw=studio ? .132 : .163, hh=studio ? .072 : .122;
    const radius=studio ? .071 : .101;
    const eye=patch('',24,6,eyePaint);
    const top=patch('#442528',24);
    const lower=patch(studio?'#af654e':'#b7684c',24);
    const brow=patch('#352025',24,3);
    const nostril=studio ? oval(nose,'#713e34',side*.069,-.23,depth(.069,-.23)+.007,.028,.009,.014) : null;
    if(!studio) for(let i=0;i<3;i++) {
      const x=.32+i*.05, y=-.178+.012*(i%2);
      oval(head,'#a8593e',side*x,y,depth(x,y),.013,.012,.012);
    }
    return (f:Controls,expression:LiveExpression)=>{
      // A normal smile moves the lower lid and also registers as a small
      // blink. Compress that overlap while retaining the full closure range.
      const blink=Math.pow(clamp(side<0 ? f.blinkLeft : f.blinkRight,0,1),1.58);
      const wide=d[`eyeWide${sign}`]+(expression==='surprised' ? .5 : 0);
      const squint=d[`eyeSquint${sign}`]*.34+d[`cheekSquint${sign}`]*.13;
      const opening=clamp((1-blink)*(1+.55*wide-squint-.05*f.smile),0,1.58);
      const outer=d[`browOuterUp${sign}`];
      const down=d[`browDown${sign}`];
      const inner=d.browInnerUp;
      const gazeX=(d[`eyeLookOut${sign}`]-d[`eyeLookIn${sign}`])*side;
      const gazeY=d[`eyeLookUp${sign}`]-d[`eyeLookDown${sign}`];
      const offsetX=(f.lookX*.65+gazeX*.48)*.066, offsetY=(f.lookY*.64+gazeY*.48)*.045;
      eye.part.visible=opening>.035;
      for(let i=0;i<=24;i++) {
        const u=i/12-1, towardTemple=(u*side+1)*.5;
        const x=cx+u*hw;
        const edge=Math.pow(1-u*u,studio ? .725 : .57);
        const mid=cy+side*u*.011-.026*blink*edge+.014*squint;
        const yTop=mid+hh*opening*edge;
        const yBottom=mid-hh*opening*edge*.75;
        const lift=.027*d[`cheekSquint${sign}`]+.018*d.cheekPuff;
        for(let row=0;row<=6;row++) {
          const v=row/6, y=yTop*(1-v)+yBottom*v;
          const dome=.016+(.012+.035*4*v*(1-v))*edge+lift;
          eye.point(i,row,x,y,depth(x,y)+dome,.5+(x-cx-offsetX)/radius*.195,.5+(y-cy-offsetY)/radius*.195);
        }
        const z=lift+.02+.013*edge;
        top.point(i,0,x,yTop+edge*.015,depth(x,yTop)+z);
        top.point(i,1,x,yTop-.003,depth(x,yTop)+z);
        lower.point(i,0,x,yBottom,depth(x,yBottom)+z-.003);
        lower.point(i,1,x,yBottom-.01*edge,depth(x,yBottom)+z-.003);
        const bx=cx+u*(hw+.018);
        const raise=.059*f.brows+.063*(outer*towardTemple+inner*(1-towardTemple)-down);
        const by=(studio ? .137 : .18)+raise+.035*(1-u*u)-.014*side*u
          +.035*inner*(1-towardTemple)+.03*down*side*u;
        const thickness=.029*edge*(1.4-.97*towardTemple);
        for(let row=0;row<=3;row++) {
          const y=by+(1-2*row/3)*thickness;
          brow.point(i,row,bx,y,depth(bx,y)+.013+.009*Math.sin(row*Math.PI/3)*edge);
        }
      }
      eye.commit();top.commit();lower.commit();brow.commit();
      if(nostril) {
        const wrinkle=d[`noseSneer${sign}`];
        nostril.position.y=-.23+.034*wrinkle;
        nostril.position.z=depth(.069,nostril.position.y)+.008;
        nostril.rotation.z=side*(.14+.17*wrinkle);
        nostril.scale.x=.027+.011*wrinkle;
      }
    };
  });

  const inside=patch('#521e2c',32,4);
  const upperLip=patch(studio?'#9a433e':'#ac4e3d',32,3);
  const lowerLip=patch(studio?'#c66558':'#b25744',32,3);
  const teeth=patch('#fff7e7',32);
  const tongue=patch('#db766d',32);
  function lips(f:Controls,pose:MouthPose) {
    const speaking=pose!=='rest';
    const natural=speaking?0:1;
    const jawSlide=(d.jawRight-d.jawLeft)*natural;
    const shift=(d.mouthRight-d.mouthLeft)*.089*natural;
    const scale=studio?1:.93;
    const puff=d.cheekPuff;
    const protrusion=.048*f.round+.014*d.mouthFunnel*natural;
    teeth.part.visible=pose==='teeth'||(pose!=='closed' && f.smile+f.jaw>.21 && f.round<.56);
    tongue.part.visible=pose!=='closed' && f.jaw>.27;
    for(let i=0;i<=32;i++) {
      const u=i/16-1, a=Math.abs(u);
      const edge=Math.sqrt(1-u*u);
      const blend=(left:number,right:number)=>(left+right+u*(right-left))*.5*natural;
      const grin=f.smile-.84*f.frown+.69*u*(d.mouthSmileRight-d.mouthSmileLeft-d.mouthFrownRight+d.mouthFrownLeft)*natural;
      const stretch=blend(d.mouthStretchLeft,d.mouthStretchRight);
      const dimple=blend(d.mouthDimpleLeft,d.mouthDimpleRight);
      const press=blend(d.mouthPressLeft,d.mouthPressRight);
      const lift=blend(d.mouthUpperUpLeft,d.mouthUpperUpRight);
      const lower=blend(d.mouthLowerDownLeft,d.mouthLowerDownRight);
      const width=scale*(.182+.071*f.smile-.087*f.round+.069*stretch+.042*dimple+(pose==='wide' ? .046 : 0));
      const x=shift+u*width;
      const lipLine=(studio ? -.377 : -.321)+grin*(.076*u*u-.015)+dimple*.031*u*u+.019*f.round*edge;
      const top=lipLine+edge*(.035*lift+.023*d.mouthShrugUpper*natural);
      const close=clamp(1-press*.87-d.mouthClose*natural*.94,0,1);
      const rawGap=.012+.164*f.jaw+.069*f.smile+.042*f.round+.032*lower+.016*lift;
      const gap=pose==='closed'?.004*edge:Math.max(.002,rawGap*close-.024*d.mouthShrugLower*natural)*edge;
      const cupid=1+.22*Math.exp(-((a-.24)**2)/.016)-.17*Math.exp(-u*u/.015);
      const hTop=scale*(studio ? .032 : .02)*edge*cupid*(1+.36*f.round-.69*d.mouthRollUpper*natural-.32*press);
      const hBottom=scale*(studio ? .043 : .022)*edge*(1+.2*f.round-.71*d.mouthRollLower*natural-.32*press);
      function put(part:ReturnType<typeof patch>,row:number,y:number,relief:number) {
        // Sample the same jaw deformation as the skin, preventing the corners
        // from sinking into the face during sideways motion and large vowels.
        const weight=smooth(-y,.21,.79);
        const px=x+.11*jawSlide*weight;
        const z=depth(x,y+.095*weight*f.jaw)+.022*weight*f.jaw+.093*weight*d.jawForward*natural;
        const cheek=puff*.084*bell((Math.abs(x)-.396)/.199,(y+.26)/.172);
        part.point(i,row,px,y,z+.017+protrusion+relief+cheek);
      }
      for(let row=0;row<=4;row++) put(inside,row,top-gap*row/4,0);
      for(let row=0;row<=3;row++) {
        const t=row/3;
        const relief=.008+.018*edge*Math.sin(Math.PI*t);
        put(upperLip,row,top+hTop*(1-t),relief);
        put(lowerLip,row,top-gap-hBottom*t,relief);
      }
      put(teeth,0,top,.004);
      put(teeth,1,top-Math.min(.057*edge,gap*.56),.005);
      put(tongue,0,top-gap+gap*.265*edge*edge,.004);
      put(tongue,1,top-gap,.004);
    }
    inside.commit();upperLip.commit();lowerLip.commit();teeth.commit();tongue.commit();
  }

  // A call can display the same portrait in multiple windows. Leave all of
  // the skin patches and their normals alone when only the head has moved.
  const activeControls = ['blinkLeft','blinkRight','lookX','lookY','brows','jaw','smile','round','frown'] as const;
  let previous: Controls | undefined;
  let lastExpression: LiveExpression | undefined;
  let lastMouth: MouthPose | undefined;
  return {
    update(f:Controls, raw:FaceDetails|undefined, mouth:MouthPose, expression:LiveExpression, alpha:number) {
      let changed = expression !== lastExpression || mouth !== lastMouth;
      for (const key of FACE_DETAIL_KEYS) {
        const target=raw?.[key]??0;
        const diff=target-d[key];
        if (Math.abs(diff) > .00025) {
          d[key]+=diff*alpha;
          changed=true;
        } else d[key]=target;
      }
      if (!changed && previous && activeControls.every(key=>Math.abs(previous![key]-f[key])<.00025)) return;
      previous={...f};
      lastExpression=expression;
      lastMouth=mouth;
      const allowJaw=mouth==='rest'?1:0;
      influence[0]=f.jaw;
      influence[1]=(d.jawRight-d.jawLeft)*allowJaw;
      influence[2]=d.jawForward*allowJaw;
      influence[3]=d.cheekPuff;
      influence[4]=d.cheekSquintLeft;
      influence[5]=d.cheekSquintRight;
      influence[6]=(d.noseSneerLeft+d.noseSneerRight)*.5;
      if(!studio) {
        nose.position.y=influence[6]*.035;
        nose.scale.x=1+.14*influence[6];
      }
      for(const draw of eyes) draw(f,expression);
      lips(f,mouth);
    },
    dispose() { eyePaint.dispose(); iris.dispose(); },
  };
}
