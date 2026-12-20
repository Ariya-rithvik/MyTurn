// Auto-AVSR's four MediaPipe alignment targets, derived from the reference
// in mpc001/auto_avsr/preparation/detectors/mediapipe/20words_mean_face.npy.
// Use the existing face mesh. No source frames leave this camera worker.
const reference = [[102.074,94.272],[156.361,93.578],[129.004,135.903],[129.313,157.823]] as const;
type Point={x:number;y:number};

export function mouthTransform(points:Point[]) {
  const x=points.reduce((s,p)=>s+p.x,0)/4;
  const y=points.reduce((s,p)=>s+p.y,0)/4;
  let c=0,s=0,n=0;
  for(const [i,[u,v]] of reference.entries()) {
    const dx=points[i]!.x-x,dy=points[i]!.y-y;
    c+=dx*u+dy*v;
    s+=dx*v-dy*u;
    n+=dx*dx+dy*dy;
  }
  if(n<1 || !Number.isFinite(c+s+n)) return null;
  return {a:c/n,b:s/n,x:points[3]!.x,y:points[3]!.y};
}

export class MouthCrop {
  private ctx:OffscreenCanvasRenderingContext2D|null=null;
  private history:ReturnType<typeof mouthTransform>[]=[];
  reset() {
    this.history=[];
    this.ctx?.clearRect(0,0,88,88);
  }
  get(frame:ImageBitmap,mesh:Point[]) {
    const mean=(...ids:number[])=>({
      x:ids.reduce((sum,id)=>sum+mesh[id]!.x,0)*frame.width/ids.length,
      y:ids.reduce((sum,id)=>sum+mesh[id]!.y,0)*frame.height/ids.length,
    });
    const t=mouthTransform([mean(33,133,159,145),mean(263,362,386,374),mean(1,2,98,327),mean(61,291,13,14)]);
    if(!t || Math.hypot(t.a,t.b)>1.7 || !self.OffscreenCanvas) return null;
    const ctx=this.ctx??=new OffscreenCanvas(88,88).getContext('2d',{willReadFrequently:true});
    if(!ctx) return null;
    // Causal smoothing of scale and rotation. Recenter on this frame's mouth.
    this.history.push(t);
    if(this.history.length>7) this.history.shift();
    const a=this.history.reduce((v,p)=>v+p!.a,0)/this.history.length;
    const b=this.history.reduce((v,p)=>v+p!.b,0)/this.history.length;
    ctx.setTransform(a,b,-b,a,44-a*t.x+b*t.y,44-b*t.x-a*t.y);
    ctx.drawImage(frame,0,0);
    ctx.resetTransform();
    const rgba=ctx.getImageData(0,0,88,88).data;
    ctx.clearRect(0,0,88,88);
    const gray=new Uint8Array(88*88);
    for(let i=0;i<gray.length;i++){
      gray[i]=Math.round(.299*rgba[i*4]!+.587*rgba[i*4+1]!+.114*rgba[i*4+2]!);
    }
    return gray;
  }
}
