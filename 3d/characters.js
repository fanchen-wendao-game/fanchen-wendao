// 程序化风格化立体卡通人物 v2（美术专项精修：衣纹滚边/发束/面部/动作平滑）
// 诚实标注：临时模型，非骨骼蒙皮正式资产；正式资产替换接口=同名visual_id登记。
import * as THREE from './vendor/three.module.js';

const _mc=new Map(); // 材质缓存共享，利于关节内合批
const mat=(c,r=0.88)=>{const k='m'+c+'/'+r;if(!_mc.has(k))_mc.set(k,new THREE.MeshStandardMaterial({color:c,roughness:r}));return _mc.get(k);};
const smooth=(c,r=0.65)=>{const k='s'+c+'/'+r;if(!_mc.has(k))_mc.set(k,new THREE.MeshStandardMaterial({color:c,roughness:r}));return _mc.get(k);};
function mesh(geo,m,x=0,y=0,z=0){const o=new THREE.Mesh(geo,m);o.position.set(x,y,z);o.castShadow=true;return o;}
const sph=(r,m,x,y,z,sx=1,sy=1,sz=1)=>{const o=mesh(new THREE.SphereGeometry(r,20,16),m,x,y,z);o.scale.set(sx,sy,sz);return o;};
const cyl=(rt,rb,h,m,x,y,z,seg=12)=>mesh(new THREE.CylinderGeometry(rt,rb,h,seg),m,x,y,z);
const box=(w,h,d,m,x,y,z)=>mesh(new THREE.BoxGeometry(w,h,d),m,x,y,z);
const cone=(r,h,m,x,y,z,seg=12)=>mesh(new THREE.ConeGeometry(r,h,seg),m,x,y,z);
// 轮廓更自然的布料体块：以截面曲线生成，不再用直筒代替躯干与衣摆
const lathe=(profile,m,x,y,z,segments=24)=>{
  const pts=profile.map(([r,h])=>new THREE.Vector2(r,h));
  return mesh(new THREE.LatheGeometry(pts,segments),m,x,y,z);
};
// 贴合肩线的披肩，作为独立布层，边缘略有起伏
const mantleGeo=()=>{
  const g=new THREE.SphereGeometry(1,28,16,0,Math.PI*2,0,Math.PI*0.58);
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++){const y=p.getY(i);p.setY(i,y*(1+0.045*Math.sin(i*1.7)));}
  g.computeVertexNormals();return g;
};

export const SPECS={
 player:{idleStyle:'calm',height:1.42,skin:0xf3c9a2,hair:0x2b2119,robe:0x38618c,inner:0xf0e6d2,belt:0x7a5a38,pants:0x4a4238,shoe:0x3a2e24,hairStyle:'topknot',build:0.88,headR:0.205,blush:true},
 person_shen_yanshu:{idleStyle:'hunter',height:1.78,skin:0xd9a678,hair:0x241c16,robe:0x4d5f3a,inner:0x8a7a5a,belt:0x4a3421,pants:0x3f3a30,shoe:0x2e2620,hairStyle:'half',build:1.18,headR:0.215,beard:'short',accessory:'bow'},
 person_a_he:{idleStyle:'gatherer',height:1.52,skin:0xf6cfae,hair:0x33231c,robe:0xd98a7a,inner:0xf6ead8,belt:0xa84a3a,pants:0x5e8a6a,shoe:0x7a4a3a,hairStyle:'double',build:0.86,headR:0.20,blush:true,accessory:'basket',skirt:true},
 person_lu_chi:{idleStyle:'restless',height:1.58,skin:0xeec39c,hair:0x1f1a16,robe:0x2f4a6e,inner:0xb8c4cc,belt:0x2e2620,pants:0x36404e,shoe:0x26221e,hairStyle:'ponytail',build:0.92,headR:0.20,accessory:'wrist'},
 person_yao_shi:{idleStyle:'scholar',height:1.70,skin:0xe4b98e,hair:0xb8b4ac,robe:0x5e7268,inner:0xe8e2d0,belt:0x5a4a34,pants:0x4c5248,shoe:0x3a342a,hairStyle:'oldbun',build:0.94,headR:0.21,beard:'long',accessory:'staff',hunch:0.10},
};

function buildHead(sp){
  const head=new THREE.Group();
  const skin=smooth(sp.skin,0.6), hairM=mat(sp.hair,0.95);
  head.add(sph(sp.headR,skin,0,0,0,0.94,1.05,0.98));               // 脸
  head.add(sph(0.045,skin,0,-0.015,sp.headR*0.96));                 // 鼻
  for(const s of [-1,1]){
    head.add(sph(0.052,skin,s*sp.headR*0.95,-0.01,0,0.45,0.8,0.7)); // 耳
    const eye=sph(0.026,smooth(0x241a14,0.35),s*0.072,0.035,sp.headR*0.90,1,1.35,0.55); head.add(eye);
    head.add(sph(0.009,smooth(0xffffff,0.2),s*0.072+0.01,0.052,sp.headR*0.94)); // 高光
    const brow=box(0.075,0.016,0.02,hairM,s*0.074,0.105,sp.headR*0.90); brow.rotation.z=-s*0.12; head.add(brow);
    if(sp.blush) head.add(sph(0.038,smooth(0xe89a8a,0.9),s*0.115,-0.055,sp.headR*0.80,1,0.6,0.4));
    if(sp.hairStyle==='oldbun'){
      // 老年面部识别：眼下细纹、眼尾纹与额纹，避免仅靠白发和胡须表达年龄。
      const wrinkle=smooth(0xb88f70,0.96);
      const under=box(0.052,0.008,0.009,wrinkle,s*0.073,-0.012,sp.headR*0.91);
      under.rotation.z=s*0.08;head.add(under);
      for(let k=0;k<2;k++){
        const crease=box(0.036,0.007,0.008,wrinkle,s*(0.135+k*0.012),0.005-k*0.022,sp.headR*0.82);
        crease.rotation.z=s*(0.25+k*0.12);head.add(crease);
      }
    }
  }
  if(sp.hairStyle==='oldbun'){
    const wrinkle=smooth(0xb88f70,0.96);
    for(let k=0;k<2;k++){
      const line=box(0.105-k*0.018,0.007,0.008,wrinkle,0,0.145-k*0.026,sp.headR*0.83);
      head.add(line);
    }
  }
  const mouth=box(0.055,0.014,0.015,smooth(0xa85a4a,0.6),0,-0.105,sp.headR*0.92); head.add(mouth);
  // 发型
  const cap=sph(sp.headR*1.06,hairM,0,0.045,-0.018,0.98,0.92,1.0); head.add(cap);
  head.children[head.children.length-1].geometry=new THREE.SphereGeometry(sp.headR*1.06,20,14,0,Math.PI*2,0,Math.PI*0.58);
  // 发束层次：额前分缕+鬓角细缕（非整块头盔）
  for(let i=-2;i<=2;i++){const strand=cyl(0.02,0.011,0.16,hairM,i*0.055,sp.headR*0.78,sp.headR*0.86);
    strand.rotation.x=0.5;strand.rotation.z=i*0.14;head.add(strand);}
  for(const s of [-1,1])for(let i=0;i<2;i++){
    const lock=cyl(0.016,0.009,0.24-i*0.05,hairM,s*(sp.headR*0.9-i*0.03),-0.06-i*0.03,sp.headR*0.45);
    lock.rotation.z=s*0.06;head.add(lock);}
  if(sp.hairStyle==='topknot'){
    head.add(sph(0.075,hairM,0,sp.headR+0.075,-0.03));
    const pin=cyl(0.012,0.012,0.24,mat(0x8a6a42),0,sp.headR+0.08,-0.03); pin.rotation.z=Math.PI/2.3; head.add(pin);
    for(const s of [-1,1]){ const lock=cyl(0.022,0.014,0.30,hairM,s*sp.headR*0.92,-0.10,0.05); lock.rotation.z=s*0.08; head.add(lock); }
  } else if(sp.hairStyle==='double'){
    for(const s of [-1,1]){
      head.add(sph(0.085,hairM,s*sp.headR*0.88,sp.headR*0.82,-0.01));
      const rib=cone(0.045,0.16,mat(0xc23b2e),s*sp.headR*1.02,sp.headR*0.55,0); rib.rotation.z=s*0.5; head.add(rib);
      const lock=cyl(0.028,0.016,0.42,hairM,s*sp.headR*0.95,-0.16,-0.03); head.add(lock);
    }
    const fringe=box(sp.headR*1.5,0.07,0.03,hairM,0,sp.headR*0.72,sp.headR*0.88); head.add(fringe);
  } else if(sp.hairStyle==='ponytail'){
    head.add(sph(0.07,hairM,0,sp.headR+0.05,-0.06));
    const tail=cyl(0.045,0.02,0.55,hairM,0,sp.headR-0.18,-sp.headR-0.07); tail.rotation.x=0.22; head.add(tail);
    const band=cyl(0.05,0.05,0.05,mat(0x8a2e2e),0,sp.headR+0.02,-0.07); head.add(band);
  } else if(sp.hairStyle==='half'){
    const back=cyl(sp.headR*0.95,sp.headR*0.8,0.42,hairM,0,-0.14,-sp.headR*0.72); head.add(back);
    head.add(sph(0.07,hairM,0,sp.headR+0.04,-0.05));
  } else if(sp.hairStyle==='oldbun'){
    head.add(sph(0.08,hairM,0,sp.headR+0.07,-0.02));
    const pin=cyl(0.014,0.014,0.3,mat(0x6e5638),0,sp.headR+0.08,-0.02); pin.rotation.z=Math.PI/2; head.add(pin);
  }
  if(sp.beard==='short') head.add(sph(sp.headR*0.82,hairM,0,-sp.headR*0.72,sp.headR*0.42,0.9,0.75,0.8));
  if(sp.beard==='long'){ const b=cone(0.11,0.52,hairM,0,-sp.headR-0.20,sp.headR*0.62); b.rotation.x=Math.PI; b.scale.z=0.55; head.add(b);
    head.add(sph(sp.headR*0.7,hairM,0,-sp.headR*0.66,sp.headR*0.5,0.95,0.6,0.7)); }
  return head;
}

export function makeCharacter(id){
  const sp=SPECS[id]||SPECS.player, H=sp.height, u=H/1.7, b=sp.build;
  const robe=mat(sp.robe), inner=mat(sp.inner), beltM=mat(sp.belt), pants=mat(sp.pants), skin=smooth(sp.skin,0.6);
  const root=new THREE.Group();
  const hips=new THREE.Group(); hips.position.y=H*0.52; root.add(hips);
  // 下摆/裙
  if(sp.skirt){
    const sk=lathe([[0.17*u*b,-0.48*u],[0.20*u*b,-0.38*u],[0.25*u*b,-0.20*u],[0.34*u,-0.02*u],[0.31*u,0.05*u]],mat(sp.pants),0,0,0,24);hips.add(sk);
    // 外层裙片形成前后错落的衣料层次
    for(let i=0;i<4;i++){const panel=box(0.105*u,0.39*u,0.018*u,robe,(i-1.5)*0.105*u,-0.22*u,0.235*u);panel.rotation.z=(i-1.5)*0.09;hips.add(panel);}
  } else {
    const hem=lathe([[0.16*u*b,-0.34*u],[0.19*u*b,-0.25*u],[0.23*u*b,-0.08*u],[0.29*u*b,0.08*u],[0.28*u*b,0.13*u]],robe,0,0,0,24);hips.add(hem);
  }
  hips.add(cyl(0.20*u*b,0.22*u*b,0.13*u,beltM,0,0.10*u,0,14));       // 腰带
  const knot=box(0.09*u,0.16*u,0.04,beltM,0.10*u*b,0.02*u,0.20*u*b); knot.rotation.z=0.15; hips.add(knot);
  const pouch=box(0.13*u,0.16*u,0.07,mat(0x9a7a4e),-0.24*u*b,0.0,0.06*u); hips.add(pouch); // 荷包
  const spine=new THREE.Group(); spine.position.y=0.14*u; spine.rotation.x=sp.hunch||0; hips.add(spine);
  const chest=lathe([[0.12*u*b,0.00*u],[0.16*u*b,0.07*u],[0.19*u*b,0.22*u],[0.205*u*b,0.38*u],[0.16*u*b,0.48*u],[0.10*u*b,0.52*u]],robe,0,0.02*u,0,24);chest.scale.z=0.82;spine.add(chest);
  // 肩披与衣领外层：强调人物轮廓、衣料厚度和身份感
  const trim=mat(new THREE.Color(sp.robe).multiplyScalar(0.72).getHex());
  const mantle=mesh(mantleGeo(),mat(new THREE.Color(sp.robe).multiplyScalar(0.82).getHex()),0,0.43*u,-0.005*u);
  mantle.scale.set(0.235*u*b,0.17*u,0.19*u);spine.add(mantle);
  const shoulderTrim=cyl(0.205*u*b,0.225*u*b,0.035*u,trim,0,0.40*u,0,24);shoulderTrim.scale.z=0.82;spine.add(shoulderTrim);
  const collar=cone(0.15*u*b,0.20*u,inner,0,0.50*u,0.045*u,12); collar.rotation.x=Math.PI; collar.scale.z=0.7; spine.add(collar); // 交领内衬
  for(const s of [-1,1]){ const lapel=box(0.05*u,0.34*u,0.02,inner,s*0.07*u*b,0.34*u,0.165*u*b); lapel.rotation.z=s*0.35; spine.add(lapel);
    const edge=box(0.022*u,0.36*u,0.024,trim,s*0.105*u*b,0.335*u,0.168*u*b); edge.rotation.z=s*0.35; spine.add(edge); } // 衣襟滚边
  // 衣纹褶皱（胸腹斜纹+下摆垂纹）
  for(let i=0;i<3;i++){const fold=box(0.016*u,0.3*u,0.012,trim,(i-1)*0.09*u*b,0.16*u,0.175*u*b);
    fold.rotation.z=(i-1)*0.18;spine.add(fold);}
  const hemTrim=cyl(0.272*u*b,0.282*u*b,0.045*u,trim,0,-0.27*u,0,16); if(!sp.skirt)hips.add(hemTrim); // 下摆滚边
  // 腰带垂绦
  for(const s of [-1,1]){const sash=box(0.045*u,0.3*u,0.016,mat(sp.belt),s*0.05*u,-0.12*u,0.21*u*b);
    sash.rotation.z=s*0.1;hips.add(sash);}
  if(sp.accessory==='bow'){ const sh=sph(0.17*u,mat(0x6e5638),-0.20*u*b,0.44*u,0,1,0.55,1); spine.add(sh); // 兽皮护肩
    const bow=new THREE.Group(); const arc=mesh(new THREE.TorusGeometry(0.42*u,0.025*u,8,20,Math.PI*1.15),mat(0x5a4028)); bow.add(arc);
    bow.position.set(0.05*u,0.30*u,-0.24*u*b); bow.rotation.set(0.2,0,2.2); spine.add(bow); }
  if(sp.accessory==='basket'){ const bk=cyl(0.20*u,0.15*u,0.34*u,mat(0xb08d57),0,0.22*u,-0.30*u,12); spine.add(bk);
    for(let i=0;i<5;i++) spine.add(sph(0.07*u,mat(0x6fae52),(i-2)*0.07*u,0.44*u,-0.30*u)); }
  if(sp.accessory==='wrist'){
    // 村中行脚人：护腕、腰侧卷轴筒与布带，强化行旅身份。
    const wrap=mat(0x8a6547),cord=mat(0xc2a06b);
    for(const side of [-1,1]){
      const cuff=cyl(0.071*u,0.071*u,0.075*u,wrap,side*0.23*u*b,-0.28*u,0,12);
      cuff.rotation.z=Math.PI/2;spine.add(cuff);
      const stitch=cyl(0.073*u,0.073*u,0.018*u,cord,side*0.23*u*b,-0.28*u,0,12);
      stitch.rotation.z=Math.PI/2;spine.add(stitch);
    }
    const tube=cyl(0.055*u,0.055*u,0.48*u,mat(0x9c7951),-0.27*u*b,0.17*u,-0.16*u,10);
    tube.rotation.z=Math.PI/2.8;spine.add(tube);
    for(const z of [-0.22,0.22]){
      const cap=cyl(0.062*u,0.062*u,0.035*u,cord,-0.27*u*b,0.17*u+z*u,-0.16*u,10);
      cap.rotation.z=Math.PI/2.8;spine.add(cap);
    }
    const strap=box(0.035*u,0.34*u,0.025*u,wrap,-0.22*u*b,0.20*u,-0.02*u);
    strap.rotation.z=-0.32;spine.add(strap);
  }
  const neck=new THREE.Group(); neck.position.y=0.56*u; spine.add(neck);
  neck.add(cyl(0.055*u,0.065*u,0.12*u,skin,0,0.02*u,0));
  const head=buildHead(sp); head.position.y=0.13*u+sp.headR*0.85; neck.add(head);
  const joints={hips,spine,neck,head};
  for(const s of [-1,1]){
    const side=s<0?'L':'R';
    const shoulder=new THREE.Group(); shoulder.position.set(s*0.23*u*b,0.44*u,0); spine.add(shoulder);
    shoulder.add(sph(0.105*u*b,robe,0,0,0));                            // 肩/袖头
    const upper=lathe([[0.075*u*b,-0.37*u],[0.09*u*b,-0.32*u],[0.115*u*b,-0.24*u],[0.13*u*b,-0.13*u],[0.12*u*b,-0.04*u],[0.095*u*b,0.07*u],[0.075*u*b,0.11*u]],robe,0,-0.12*u,0,24);shoulder.add(upper); // 肩部饱满、肘部收束、袖口自然外展
    shoulder.add(cyl(0.118*u*b,0.122*u*b,0.05*u,trim,0,-0.33*u,0)); // 袖口滚边
    const elbow=new THREE.Group(); elbow.position.y=-0.36*u; shoulder.add(elbow);
    elbow.add(lathe([[0.052*u,-0.31*u],[0.058*u,-0.25*u],[0.066*u,-0.13*u],[0.061*u,-0.04*u],[0.052*u,0.02*u]],sp.accessory==='wrist'?mat(0x5a6e7e):inner,0,-0.02*u,0,16));
    const hand=sph(0.062*u,skin,0,-0.33*u,0,0.85,1.15,0.9); elbow.add(hand);
    const hip=new THREE.Group(); hip.position.set(s*0.11*u*b,-0.06*u,0); hips.add(hip);
    hip.add(lathe([[0.068*u,-0.42*u],[0.074*u,-0.34*u],[0.088*u,-0.20*u],[0.092*u,-0.08*u],[0.082*u,0.02*u]],pants,0,-0.18*u,0,18));
    const knee=new THREE.Group(); knee.position.y=-0.42*u; hip.add(knee);
    knee.add(lathe([[0.047*u,-0.38*u],[0.052*u,-0.29*u],[0.061*u,-0.14*u],[0.064*u,-0.04*u],[0.055*u,0.02*u]],pants,0,-0.17*u,0,18));
    const shoe=box(0.11*u,0.07*u,0.24*u,mat(sp.shoe),0,-0.40*u,0.05*u); knee.add(shoe);
    const toe=cone(0.055*u,0.12*u,mat(sp.shoe),0,-0.40*u,0.20*u); toe.rotation.x=Math.PI/2; knee.add(toe);
    joints['shoulder'+side]=shoulder; joints['elbow'+side]=elbow;
    joints['hip'+side]=hip; joints['knee'+side]=knee;
  }
  if(sp.accessory==='staff'){
    // 药师专属药囊、葫芦与药签，和普通行脚人物形成清晰职业差异。
    const leather=mat(0x73543a),brass=mat(0xb18b4d),jade=mat(0x668c78,0.42);
    const satchel=new THREE.Group();
    satchel.position.set(-0.24*u*b,0.08*u,0.18*u);satchel.rotation.z=-0.12;
    satchel.add(mesh(new THREE.SphereGeometry(0.15*u,16,12),leather,0,0,0));
    satchel.scale.set(1.0,0.78,0.62);hips.add(satchel);
    const flap=box(0.19*u,0.10*u,0.025*u,mat(0x98734c),-0.24*u*b,0.18*u,0.275*u);
    flap.rotation.z=-0.12;hips.add(flap);
    const clasp=sph(0.025*u,brass,-0.24*u*b,0.16*u,0.294*u);hips.add(clasp);
    const gourd=new THREE.Group();
    gourd.position.set(0.22*u*b,0.18*u,0.20*u);gourd.rotation.z=-0.16;
    gourd.add(sph(0.075*u,mat(0x9b7040),0,0,0,1,1.12,0.9));
    gourd.add(sph(0.038*u,mat(0x9b7040),0,0.075*u,0,0.82,1.1,0.82));
    gourd.add(cyl(0.023*u,0.026*u,0.045*u,brass,0,0.12*u,0,10));
    gourd.add(cyl(0.013*u,0.013*u,0.06*u,leather,0,0.17*u,0,8));
    hips.add(gourd);
    for(let k=0;k<3;k++){
      const tag=box(0.045*u,0.13*u,0.012*u,mat(0xd8c69a),0.10*u+k*0.045*u,0.02*u,0.19*u);
      tag.rotation.z=(k-1)*0.12;hips.add(tag);
    }
    const st=cyl(0.025,0.03,H*0.95,mat(0x6e5638),0.34*u*b,H*0.47,0.08*u);root.add(st);
    root.add(sph(0.05,jade,0.34*u*b,H*0.96,0.08*u));
    const ferrule=cyl(0.033,0.033,0.07,brass,0.34*u*b,H*0.91,0.08*u,10);root.add(ferrule);
  }
  root.traverse(o=>{ if(o.isMesh) o.castShadow=true; });
  const seed=String(id).split('').reduce((a,ch)=>(a*31+ch.charCodeAt(0))>>>0,17);
  return { group:root, joints, spec:sp, phase:(seed%6283)/1000, talk:0, idlePhase:((seed>>>3)%6283)/1000 };
}

// 动画：待机呼吸/转头、行走、奔跑、转向倾斜、交谈手势。speed=米/秒，turnRate=角速度
export function animateCharacter(c,speed,dt,t,opts={}){
  const j=c.joints, moving=speed>0.15, run=speed>5.2;
  c.phase+=dt*(moving?speed*2.1:1.7);
  // 振幅平滑过渡（起步/停步/走跑切换不跳变）
  const targetAmp=moving?(run?0.95:0.62):0.035;
  c.amp=(c.amp===undefined?targetAmp:c.amp+(targetAmp-c.amp)*Math.min(1,dt*7));
  const ph=c.phase, amp=c.amp, s=Math.sin(ph)*amp, idle=(c.idlePhase||0)+t;
  const lerpRot=(o,v,k=14)=>{o.rotation.x+=(v-o.rotation.x)*Math.min(1,dt*k);};
  const lerpAxis=(o,axis,v,k=8)=>{o.rotation[axis]+=(v-o.rotation[axis])*Math.min(1,dt*k);};
  lerpRot(j.hipL,s); lerpRot(j.hipR,-s);
  lerpRot(j.kneeL,moving?Math.max(0,-Math.sin(ph))*(run?1.25:0.8):0.03);
  lerpRot(j.kneeR,moving?Math.max(0,Math.sin(ph))*(run?1.25:0.8):0.03);
  const talk=opts.talking?1:0; c.talk+=(talk-c.talk)*Math.min(1,dt*6);
  const idleWeight=moving?0:1, style=c.spec.idleStyle||'calm';
  const breathe=Math.sin(idle*1.35), sway=Math.sin(idle*0.72), glance=Math.sin(idle*0.43+1.1);
  const idleArmL=style==='hunter'?-0.12:style==='gatherer'?0.12:style==='restless'?-0.20:style==='scholar'?0.16:0;
  const idleArmR=style==='hunter'?0.08:style==='gatherer'?-0.10:style==='restless'?0.18:style==='scholar'?0.10:0;
  const idleLean=style==='hunter'?0.012:style==='gatherer'?0.018:style==='restless'?0.035:style==='scholar'?0.008:0.012;
  j.shoulderL.rotation.x=-s*0.85+c.talk*(0.55+Math.sin(t*3.1)*0.22)+idleArmL*idleWeight;
  j.shoulderR.rotation.x=s*0.85+c.talk*(0.35+Math.cos(t*2.6)*0.20)+idleArmR*idleWeight;
  j.shoulderL.rotation.z=0.10+c.talk*0.25+(style==='gatherer'?Math.sin(idle*0.9)*0.035*idleWeight:0);
  j.shoulderR.rotation.z=-0.10-c.talk*0.25+(style==='scholar'?0.04*idleWeight:0);
  j.elbowL.rotation.x=-0.25-(moving?Math.abs(s)*0.5:0)-c.talk*0.7+(style==='hunter'?Math.sin(idle*0.55)*0.06*idleWeight:0);
  j.elbowR.rotation.x=-0.25-(moving?Math.abs(s)*0.5:0)-c.talk*0.55+(style==='gatherer'?Math.sin(idle*0.8)*0.08*idleWeight:0);
  j.hips.position.y=c.spec.height*0.52+(moving?Math.abs(Math.cos(ph))*(run?0.075:0.04):breathe*0.008);
  j.spine.rotation.x=(c.spec.hunch||0)+(run?0.16:moving?0.05:breathe*0.015);
  j.spine.rotation.y=moving?Math.sin(ph)*0.10:(style==='restless'?sway*0.035:style==='hunter'?Math.sin(idle*0.52)*0.018:0);
  lerpAxis(j.spine,'z',moving?0:(style==='restless'?sway*idleLean:style==='gatherer'?sway*idleLean*0.55:0),7);
  j.hips.rotation.z=THREE.MathUtils.clamp(-(opts.turnRate||0)*0.10,-0.22,0.22);
  const look=opts.lookYaw||0;
  const idleLook=style==='hunter'?glance*0.18:style==='gatherer'?Math.sin(idle*0.31)*0.08:style==='restless'?Math.sin(idle*1.1)*0.12:style==='scholar'?Math.sin(idle*0.24)*0.05:Math.sin(idle*0.4)*0.035;
  j.neck.rotation.y+=(THREE.MathUtils.clamp(look+idleLook*idleWeight,-0.9,0.9)-j.neck.rotation.y)*Math.min(1,dt*5);
  const neckX=moving&&run?0.08:Math.sin(t*0.9)*0.03+(style==='scholar'?-0.025:0);
  j.neck.rotation.x+=(neckX-j.neck.rotation.x)*Math.min(1,dt*5);
  // 战斗姿态叠加在基础待机/移动动画之上；只负责视觉表现。
  const combat = opts.combatAction;
  if (combat === 'attack') {
    const swing = Math.sin(Math.min(1, (opts.combatProgress ?? 0.5)) * Math.PI);
    lerpAxis(j.shoulderR,'x',-1.35,22);
    lerpAxis(j.shoulderR,'z',-0.48,22);
    lerpAxis(j.elbowR,'x',-0.95,22);
    lerpAxis(j.spine,'x',(c.spec.hunch||0)-0.16,18);
    lerpAxis(j.spine,'y',-0.12*swing,18);
  } else if (combat === 'hit') {
    lerpAxis(j.spine,'x',(c.spec.hunch||0)+0.34,16);
    lerpAxis(j.shoulderL,'x',0.62,16);
    lerpAxis(j.shoulderR,'x',0.48,16);
    lerpAxis(j.neck,'x',-0.18,16);
  } else if (combat === 'death') {
    lerpAxis(j.spine,'x',0.72,5);
    lerpAxis(j.shoulderL,'x',0.9,5);
    lerpAxis(j.shoulderR,'x',0.9,5);
    lerpAxis(j.neck,'x',0.38,5);
  }
}
