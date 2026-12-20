import * as THREE from 'three';

export type Sculpt = {
  mesh: (parent: THREE.Object3D, geometry: THREE.BufferGeometry, color: string) => THREE.Mesh;
  oval: (parent: THREE.Object3D, color: string, x: number, y: number, z: number,
    width: number, height: number, depth: number, geometry?: THREE.BufferGeometry) => THREE.Mesh;
  skin: string;
  jacket: string;
};

const hair = '#291e25';
const satin = '#324566';
const linen = '#f4f3e9';

// Elliptical rings define the skull, collar and jacket without visible seams.
type Ring = [y: number, width: number, depth: number, z: number];
function profile(rows: Ring[]) {
  const steps = 64;
  const shape = new THREE.PlaneGeometry(1,1,steps,rows.length-1);
  const p = shape.getAttribute('position');
  rows.forEach(([y,w,d,z],row) => {
    for(let i=0;i<=steps;i++) {
      const t = (i/steps-.5)*Math.PI*2;
      p.setXYZ(row*(steps+1)+i,w*Math.sin(t),y,z+d*Math.cos(t));
    }
  });
  shape.computeVertexNormals();
  return shape;
}

// Swept tapered locks. Local cross-sections follow the comb direction so each
// highlight belongs to a sculpted volume even when the head turns in profile.
type Point = [number, number, number];
function lock(points: Point[], width: number, depth: number) {
  const path = new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));
  const shape = new THREE.PlaneGeometry(1,1,16,28);
  const pos = shape.getAttribute('position');
  const binormal = new THREE.Vector3(0,0,1);
  const normal = new THREE.Vector3(), at = new THREE.Vector3();
  for(let row=0;row<=28;row++) {
    const t = row/28;
    const tangent = path.getTangent(t);
    const center = path.getPoint(t);
    normal.crossVectors(tangent,binormal).normalize();
    binormal.crossVectors(normal,tangent).normalize();
    const taper = .025 + Math.pow(Math.sin(Math.PI*t),.58)*(1.24-.55*t);
    for(let i=0;i<=16;i++) {
      const angle = i*Math.PI/8;
      at.copy(center)
        .addScaledVector(normal,-Math.sin(angle)*width*taper)
        .addScaledVector(binormal,Math.cos(angle)*depth*taper);
      pos.setXYZ(row*17+i,at.x,at.y,at.z);
    }
  }
  shape.computeVertexNormals();
  return shape;
}

export function studioHair(head: THREE.Group, { oval, mesh }: Sculpt) {
  const cap = new THREE.PlaneGeometry(1,1,84,26);
  const p = cap.getAttribute('position');
  for(let i=0;i<p.count;i++) {
    const angle = (i%85/84-.5)*2*Math.PI;
    const f = Math.cos(angle);
    const front = THREE.MathUtils.smoothstep(f,-.25,.8);
    const boundary = -.41 + front*.91 + .055*Math.sin(angle*4)*front;
    const phi = Math.acos((boundary-.105)/.835)*Math.floor(i/85)/26;
    const radius = Math.sin(phi);
    p.setXYZ(i,.633*radius*Math.sin(angle)-.022,.105+.835*Math.cos(phi),.695*radius*f-.061);
  }
  cap.computeVertexNormals();
  mesh(head,cap,hair);
  for (const s of [-1,1]) {
    oval(head,hair,s*.542,.225,.075,.091,.293,.18).rotation.z=s*.075;
    oval(head,hair,s*.533,.152,.192,.056,.209,.089).rotation.z=s*.19;
  }
  const curl = (color: string, width: number, depth: number, ...points: Point[]) =>
    mesh(head,lock(points,width,depth),color);
  curl('#312127',.187,.204,[.29,.59,.32],[.07,.786,.32],[-.32,.787,.236],[-.537,.56,.095],[-.539,.368,.04]);
  curl('#3c282b',.154,.175,[.318,.53,.431],[.102,.712,.449],[-.243,.706,.396],[-.498,.533,.28],[-.568,.365,.162]);
  curl('#332126',.117,.123,[.342,.5,.403],[.105,.58,.522],[-.201,.558,.513],[-.478,.479,.336],[-.528,.28,.259]);
  curl('#271a20',.071,.081,[.283,.497,.484],[.062,.481,.535],[-.211,.437,.531],[-.464,.373,.381]);
  curl('#362429',.119,.15,[.276,.536,.427],[.386,.665,.318],[.537,.535,.183],[.591,.322,.085]);
  curl('#412d30',.083,.123,[.301,.503,.427],[.422,.561,.412],[.538,.421,.258],[.547,.201,.165]);
  curl('#503438',.019,.036,[.265,.564,.493],[.056,.65,.607],[-.218,.638,.553],[-.457,.519,.392]);
  curl('#593b39',.012,.021,[.196,.521,.575],[-.036,.522,.601],[-.249,.486,.575],[-.455,.412,.421]);
  curl('#523436',.014,.026,[.351,.546,.49],[.447,.585,.474],[.541,.445,.338],[.571,.333,.235]);
  curl('#3b272a',.026,.039,[-.381,.489,.439],[-.49,.397,.37],[-.478,.303,.361],[-.419,.263,.422]);
  for(const side of [-1,1]) {
    const ear = new THREE.Group();
    ear.position.set(side*.583,-.072,.013);
    ear.rotation.z=-side*.18;
    ear.rotation.y=side*.41;
    head.add(ear);
    oval(ear,'#c77e5a',0,0,0,.102,.178,.061);
    oval(ear,'#a65846',0,.006,.034,.065,.126,.035);
    oval(ear,'#db8f65',side*.019,.012,.055,.022,.092,.018);
    oval(ear,'#b36d50',-side*.024,-.022,.062,.04,.054,.021);
    oval(ear,'#d0805b',0,-.113,.022,.064,.067,.052);
  }
}

export function studioSuit(body: THREE.Group, { mesh, oval, skin, jacket }: Sculpt) {
  mesh(body,profile([
    [-.23,.287,.25,-.08],[-.62,.293,.27,-.055],[-.785,.313,.29,-.036],
    [-.907,.429,.345,-.03],[-1.1,.596,.406,-.035],
  ]),skin);
  mesh(body,profile([
    [-.792,.28,.241,-.095],[-.837,.448,.321,-.093],[-.946,.765,.385,-.074],
    [-1.03,.988,.411,-.046],[-1.116,1.105,.47,-.044],[-1.28,1.174,.514,-.033],
    [-1.53,1.187,.56,-.021],[-1.98,1.128,.572,-.031],[-2.7,1.044,.568,-.04],
  ]),jacket);

  // Build the folded lapels and open shirt as raised panels. Winding is
  // corrected per side, so cloth catches the key light equally on both sides.
  type Seam = [x: number, y: number];
  const front = (x:number,y:number) => .351 + .34*(-y-.79) - .12*x;
  function panel(color: string, side: number, layer: number, ...points: Seam[]) {
    const shape = new THREE.BufferGeometry();
    const verts = points.map(([x,y])=>new THREE.Vector3(x*side,y,front(x,y)+layer));
    const indexes = THREE.ShapeUtils.triangulateShape(verts.map(v=>new THREE.Vector2(v.x,v.y)),[]);
    shape.setFromPoints(verts);
    shape.setIndex(indexes.flat());
    shape.computeVertexNormals();
    mesh(body,shape,color);
  }
  for(const s of [-1,1]) {
    panel(skin,s,0,[0,-.814],[.29,-.808],[.24,-.99],[0,-1.138]);
    panel('#f0eee9',s,.018,[.265,-.875],[.455,-1.142],[.112,-1.93],[0,-2.03],[0,-1.119]);
    panel('#243452',s,.033,[.318,-.751],[.668,-1.083],[.529,-1.125],[.168,-1.732],[.348,-1.091]);
    panel(satin,s,.051,[.316,-.752],[.666,-1.079],[.53,-1.111],[.743,-1.22],[.047,-2.06],[.339,-1.142]);
    panel('#465b79',s,.057,[.649,-1.084],[.532,-1.109],[.385,-1.125],[.515,-1.095]);
    panel('#c7d7de',s,.064,[.298,-.716],[.421,-1.103],[.25,-1.271],[.049,-1.121],[.251,-.912]);
    panel(linen,s,.071,[.302,-.701],[.426,-1.061],[.265,-1.216],[.05,-1.094],[.261,-.882]);
  }
  for(const y of [-1.284,-1.565,-1.846]) {
    const z=front(0,y)+.028;
    oval(body,'#9aaaae',0,y,z,.029,.029,.013);
    oval(body,'#fffef3',0,y,z+.008,.023,.023,.011);
  }
  panel('#fcf8e9',1,.049,[.621,-1.533],[.817,-1.416],[.911,-1.497]);
  panel(satin,1,.054,[.541,-1.54],[.979,-1.495],[.983,-1.56],[.533,-1.604]);
  const pin=front(.527,-1.246)+.064;
  oval(body,'#f8c779',.527,-1.246,pin,.048,.048,.022);
  oval(body,'#34877d',.527,-1.246,pin+.018,.032,.032,.01);
}
