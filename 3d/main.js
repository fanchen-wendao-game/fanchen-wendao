// 石溪村3D客户端第二步：人物/NPC/碰撞交互/场景完善（Three.js）
// 模型现状：程序化风格化立体卡通模型v2（关节层级+面部发型服装层次），非生成式正式资产，如实标注。
import * as THREE from './vendor/three.module.js';
import { SCENE, heightAt, roadFactor, scatter, stepMovement, cameraPos, DIALOGUES, interactionState } from './scene-core.js';
import { makeCharacter, animateCharacter } from './characters.js';
import { TravelController } from './nav-core.js';
import { browserApiConfig, classifyFetchError } from './api-config.js';
import { makeMonster, animateMonster } from './monsters.js';
import { assetPipeline } from './asset-loader.js';
import { getAssetReadiness, CHARACTER_ASSET_SPECS } from './assets/manifest.js';
import { attachCharacterAsset, updateCharacterAssetAnimations, setCharacterAssetState, getCharacterAssetState } from './character-asset-bridge.js';
const API_CFG = browserApiConfig(window); // 统一基址：config>?api=>localStorage>cloud>同源（禁散落硬编码）

const app=document.getElementById('app');
// 正式/调试模式分离：默认正式（隐藏建筑大字/NPC头顶名/坐标帧率/调试面板，NPC名只在接近交互提示显示）
// 调试开关：URL ?debug=1 或按 ` 键切换
let DEBUG=new URLSearchParams(location.search).has('debug');
const debugLabels=[];
function applyDebugMode(){
  for(const l of debugLabels)l.visible=DEBUG;
  for(const id of ['title','hud','status','help'])
    document.getElementById(id).style.display=DEBUG?'':'none';
}
addEventListener('keydown',e=>{if(e.code==='Backquote'){DEBUG=!DEBUG;applyDebugMode();}});
function createMobileSafeRenderer(){
  const attempts=[
    {antialias:false,powerPreference:'low-power',failIfMajorPerformanceCaveat:false,depth:true,stencil:false,preserveDrawingBuffer:false},
    {antialias:false,powerPreference:'default',failIfMajorPerformanceCaveat:false,depth:true,stencil:false,preserveDrawingBuffer:false},
    {antialias:false,powerPreference:'high-performance',failIfMajorPerformanceCaveat:false,depth:true,stencil:false,preserveDrawingBuffer:false}
  ];
  const errors=[];
  for(const options of attempts){
    const canvas=document.createElement('canvas');
    try{
      const context=canvas.getContext('webgl2',options);
      if(!context){errors.push('WebGL2 context unavailable');continue;}
      return new THREE.WebGLRenderer({canvas,context, ...options});
    }catch(error){errors.push(error?.message||String(error));}
  }
  const reason=errors.filter(Boolean).join('；')||'当前浏览器无法创建WebGL2图形上下文';
  const panel=document.createElement('div');
  panel.id='graphicsBootError';
  panel.innerHTML='<strong>3D画面无法启动</strong><p>当前浏览器没有提供可用的WebGL2图形环境。请复制游戏链接，使用最新版Chrome或系统浏览器打开；如果已在系统浏览器中，请开启硬件加速后重试。</p><p class="graphics-detail"></p><button type="button">重新加载</button>';
  panel.querySelector('.graphics-detail').textContent=reason;
  panel.querySelector('button').addEventListener('click',()=>location.reload());
  document.body.appendChild(panel);
  document.documentElement.classList.add('graphics-unavailable');
  throw new Error('WebGL2 initialization failed: '+reason);
}
let renderer;
try{renderer=createMobileSafeRenderer();}
catch(error){console.error('[凡尘问道] 3D renderer startup failed',error);throw error;}
renderer.setPixelRatio(Math.min(devicePixelRatio,1.75)); // 性能：像素比封顶1.75，手机高分屏减填充压力，画质影响极小
renderer.shadowMap.enabled=true; renderer.shadowMap.type=THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate=false; // 阴影按需更新（移动时每帧，静止降频）
renderer.outputColorSpace=THREE.SRGBColorSpace; renderer.toneMapping=THREE.ACESFilmicToneMapping; renderer.toneMappingExposure=1.08;
app.appendChild(renderer.domElement);
const scene=new THREE.Scene();
scene.background=new THREE.Color(0xa8c8dd); scene.fog=new THREE.Fog(0xbcd2de,80,240);
const camera=new THREE.PerspectiveCamera(55,1,0.1,600);
// 光照：统一主光（东南上方暖阳）+ 天空/地面环境光，不泛光不过曝
scene.add(new THREE.HemisphereLight(0xdceef8,0x7d8f5e,0.85));
const sun=new THREE.DirectionalLight(0xffe9c4,2.35);
sun.castShadow=true; sun.shadow.mapSize.set(2048,2048);
Object.assign(sun.shadow.camera,{left:-46,right:46,top:46,bottom:-46,near:10,far:220}); // 阴影范围收紧跟随玩家：同2048图更锐利+少投射者
sun.shadow.bias=-0.0004; sun.shadow.normalBias=0.03; scene.add(sun); scene.add(sun.target);
const fill=new THREE.DirectionalLight(0xbcd6e8,0.35); fill.position.set(-60,40,-50); scene.add(fill);
const _matCache=new Map();
const mat=(c,r=0.9)=>{const k=c+'/'+r;if(!_matCache.has(k))_matCache.set(k,new THREE.MeshStandardMaterial({color:c,roughness:r,flatShading:true}));return _matCache.get(k);}; // 材质缓存：同色共享，利于合批
// ---- 程序化纹理（canvas生成，256px，瓦/墙/木/石/土/草，避免纯色塑料感）----
function canvasTex(size,draw,rx=1,ry=1){
  const c=document.createElement('canvas');c.width=c.height=size;
  draw(c.getContext('2d'),size);
  const t=new THREE.CanvasTexture(c);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(rx,ry);
  t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;return t;
}
let _seed=7; const rnd=()=>{_seed=(_seed*1664525+1013904223)>>>0;return _seed/4294967296;};
function speckle(ctx,s,n,colors,rMin,rMax,aMax=0.25){
  for(let i=0;i<n;i++){ctx.globalAlpha=0.08+rnd()*aMax;ctx.fillStyle=colors[(rnd()*colors.length)|0];
    const r=rMin+rnd()*(rMax-rMin);ctx.beginPath();ctx.ellipse(rnd()*s,rnd()*s,r,r*0.7,rnd()*3,0,7);ctx.fill();}
  ctx.globalAlpha=1;
}
const TEX={
  plaster:canvasTex(256,(x,s)=>{x.fillStyle='#f3ead6';x.fillRect(0,0,s,s);
    speckle(x,s,900,['#e8dcc2','#f8f1de','#ded0b2','#e2d4b8'],2,9,0.2);
    for(let i=0;i<26;i++){x.globalAlpha=0.05+rnd()*0.06;x.fillStyle='#c9b992';
      x.fillRect(rnd()*s,rnd()*s*0.7,2+rnd()*3,20+rnd()*60);} x.globalAlpha=1;},2,1),
  tiles:canvasTex(256,(x,s)=>{x.fillStyle='#5b6a72';x.fillRect(0,0,s,s);
    const row=32,col=32;
    for(let ry=0;ry<s/row;ry++)for(let cx=-1;cx<s/col+1;cx++){
      const ox=cx*col+(ry%2?col/2:0),oy=ry*row;
      const g=x.createLinearGradient(ox,oy,ox+col,oy);
      g.addColorStop(0,'#46545e');g.addColorStop(0.45,'#71828c');g.addColorStop(0.62,'#7e909a');g.addColorStop(1,'#3f4d56');
      x.fillStyle=g;x.beginPath();x.moveTo(ox+1,oy+row);x.quadraticCurveTo(ox+col/2,oy-6,ox+col-1,oy+row);x.fill();
      x.strokeStyle='rgba(30,40,46,0.55)';x.stroke();}
    speckle(x,s,260,['#5e7268','#7a8a80','#4c5c64'],1,5,0.16);},6,3),
  wood:canvasTex(256,(x,s)=>{x.fillStyle='#7a5638';x.fillRect(0,0,s,s);
    for(let p=0;p<4;p++){const px=p*64;x.fillStyle=['#7f5c3c','#74522f','#83603e','#6e4e30'][p];x.fillRect(px,0,64,s);
      for(let i=0;i<34;i++){x.globalAlpha=0.10+rnd()*0.16;x.strokeStyle=rnd()<0.5?'#5d4026':'#96703f';
        x.beginPath();const gx=px+4+rnd()*56;x.moveTo(gx,0);
        x.bezierCurveTo(gx+3,s*0.33,gx-3,s*0.66,gx+2,s);x.stroke();}
      x.globalAlpha=0.8;x.fillStyle='#4e3520';x.fillRect(px,0,2,s);}
    x.globalAlpha=1;},1,1),
  stone:canvasTex(256,(x,s)=>{x.fillStyle='#8f948f';x.fillRect(0,0,s,s);
    const bh=42;
    for(let ry=0;ry<s/bh+1;ry++)for(let cx=-1;cx<4;cx++){
      const bw=86,ox=cx*bw+(ry%2?bw/2:0),oy=ry*bh;
      x.fillStyle=['#979c94','#8a908a','#a0a49a','#848b84'][(rnd()*4)|0];
      x.beginPath();x.roundRect(ox+3,oy+3,bw-6,bh-6,9);x.fill();}
    speckle(x,s,700,['#7c8478','#a8aca0','#6e7a68','#989e92'],1,6,0.2);},3,1),
  dirt:canvasTex(256,(x,s)=>{x.fillStyle='#c2a878';x.fillRect(0,0,s,s);
    speckle(x,s,1600,['#b09668','#d0ba8c','#a68a5c','#cbb488','#97835e'],1,5,0.3);
    for(let i=0;i<90;i++){x.globalAlpha=0.35;x.fillStyle='#9a8f7a';
      x.beginPath();x.ellipse(rnd()*s,rnd()*s,2+rnd()*4,1.5+rnd()*3,rnd()*3,0,7);x.fill();}x.globalAlpha=1;},8,8),
  grass:canvasTex(256,(x,s)=>{x.fillStyle='#ffffff';x.fillRect(0,0,s,s);
    for(let i=0;i<2600;i++){x.globalAlpha=0.10+rnd()*0.22;
      x.strokeStyle=['#cfd8c2','#b9c8a4','#e2e8d4','#a8bc90'][(rnd()*4)|0];
      const gx=rnd()*s,gy=rnd()*s;x.beginPath();x.moveTo(gx,gy);x.lineTo(gx+(rnd()-0.5)*4,gy-3-rnd()*6);x.stroke();}
    x.globalAlpha=1;},46,46),
};
const _texMatCache=new Map();
const texMat=(tex,c=0xffffff,r=0.92)=>{const k=tex.uuid+'/'+c+'/'+r;if(!_texMatCache.has(k))_texMatCache.set(k,new THREE.MeshStandardMaterial({map:tex,color:c,roughness:r}));return _texMatCache.get(k);};
// 接触阴影（AO假阴影：建筑/树下柔和暗斑，避免漂浮）
const blobTex=canvasTex(128,(x,s)=>{const g=x.createRadialGradient(s/2,s/2,4,s/2,s/2,s/2);
  g.addColorStop(0,'rgba(28,38,24,0.42)');g.addColorStop(0.65,'rgba(28,38,24,0.20)');g.addColorStop(1,'rgba(28,38,24,0)');
  x.fillStyle=g;x.fillRect(0,0,s,s);});
const _blobList=[];let _blobCollect=true; // 静态接触阴影先收集，后实例化为1个drawcall（原每树/屋一个透明面）
function blobShadow(x,z,rx,rz,y){
  const yy=(y!==undefined?y:heightAt(x,z))+0.06;
  if(_blobCollect){_blobList.push({x,z,rx,rz,y:yy});return null;}
  const m=new THREE.Mesh(new THREE.PlaneGeometry(rx*2,rz*2),
    new THREE.MeshBasicMaterial({map:blobTex,transparent:true,depthWrite:false}));
  m.rotation.x=-Math.PI/2;m.position.set(x,yy,z);m.renderOrder=1;scene.add(m);return m;
}
function finalizeBlobShadows(){
  _blobCollect=false;
  const im=new THREE.InstancedMesh(new THREE.PlaneGeometry(2,2),
    new THREE.MeshBasicMaterial({map:blobTex,transparent:true,depthWrite:false}),_blobList.length);
  const d=new THREE.Object3D();
  _blobList.forEach((b,i)=>{d.position.set(b.x,b.y,b.z);d.rotation.set(-Math.PI/2,0,0);
    d.scale.set(b.rx,b.rz,1);d.updateMatrix();im.setMatrixAt(i,d.matrix);});
  im.renderOrder=1;im.frustumCulled=false;scene.add(im);
}
// ---- 天空穹顶渐变 + 云 + 远山树线（近中远景纵深，大气透视）----
{
  const skyGeo=new THREE.SphereGeometry(420,24,14);
  const skyMat=new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,fog:false,
    uniforms:{top:{value:new THREE.Color(0x6fa8cf)},mid:{value:new THREE.Color(0xbcd8e8)},bot:{value:new THREE.Color(0xe8e4d2)}},
    vertexShader:'varying vec3 vP;void main(){vP=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader:'uniform vec3 top;uniform vec3 mid;uniform vec3 bot;varying vec3 vP;'+
      'void main(){float h=normalize(vP).y;vec3 c=h>0.18?mix(mid,top,smoothstep(0.18,0.65,h)):mix(bot,mid,smoothstep(-0.08,0.18,h));gl_FragColor=vec4(c,1.0);}'});
  scene.add(new THREE.Mesh(skyGeo,skyMat));
  const cloudTex=canvasTex(256,(x,s)=>{x.clearRect(0,0,s,s);
    for(let i=0;i<26;i++){const cx=s/2+(rnd()-0.5)*s*0.62,cy=s/2+(rnd()-0.5)*s*0.3,r=18+rnd()*42;
      const g=x.createRadialGradient(cx,cy,2,cx,cy,r);
      g.addColorStop(0,'rgba(255,252,246,0.55)');g.addColorStop(1,'rgba(255,252,246,0)');
      x.fillStyle=g;x.beginPath();x.arc(cx,cy,r,0,7);x.fill();}});
  cloudTex.wrapS=cloudTex.wrapT=THREE.ClampToEdgeWrapping;
  for(let i=0;i<14;i++){const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:cloudTex,transparent:true,opacity:0.75,depthWrite:false,fog:false}));
    const a=rnd()*Math.PI*2,d=240+rnd()*130;
    sp.position.set(Math.cos(a)*d,72+rnd()*55,Math.sin(a)*d);
    sp.scale.set(90+rnd()*90,26+rnd()*20,1);scene.add(sp);}
  // 远山两层（蓝灰剪影+雾化）与树线
  const ridge=(radius,hBase,hVar,color,seed)=>{
    _seed=seed;const pts=[];const N=72;
    for(let i=0;i<=N;i++){const a=i/N*Math.PI*2;
      pts.push([Math.cos(a)*radius,0,Math.sin(a)*radius]);
      pts.push([Math.cos(a)*radius,hBase+Math.abs(Math.sin(a*3.1+seed))*hVar+rnd()*hVar*0.5,Math.sin(a)*radius]);}
    const posArr=[];for(let i=0;i<N;i++){const a=pts[i*2],b=pts[i*2+1],c=pts[i*2+2],d=pts[i*2+3];
      posArr.push(...a,...b,...c,...b,...d,...c);}
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(posArr,3));g.computeVertexNormals();
    const m=new THREE.Mesh(g,new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide}));
    scene.add(m);};
  // 三层远景山脊：远层低对比、中层青灰、近层林线，增强山谷空间尺度。
  ridge(390,30,42,0xa9c2ce,1731);
  ridge(320,20,34,0x8fb0c2,991);
  ridge(235,9,18,0x7fa08c,517);
  // 山谷薄雾：沿远景分布的低透明软雾，不遮挡可玩区域。
  for(let i=0;i<9;i++){
    const a=(i/9)*Math.PI*2+0.18,d=178+(i%3)*24;
    const mist=new THREE.Sprite(new THREE.SpriteMaterial({
      map:cloudTex,color:0xe6f0ec,transparent:true,opacity:0.16+(i%3)*0.025,
      depthWrite:false,fog:false
    }));
    mist.position.set(Math.cos(a)*d,12+(i%3)*3,Math.sin(a)*d);
    mist.scale.set(76+(i%2)*28,18+(i%3)*4,1);
    scene.add(mist);
  }
}
const box=(w,h,d,m,x=0,y=0,z=0)=>{const o=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);o.position.set(x,y,z);o.castShadow=o.receiveShadow=true;return o;};

// ---- 地形/水/桥 ----
let waterMesh;
{
  const SIZE=170,SEG=170,geo=new THREE.PlaneGeometry(SIZE,SIZE,SEG,SEG); geo.rotateX(-Math.PI/2);
  const pos=geo.attributes.position,colors=[];
  // 自然深浅绿（非荧光）+ 泥土/沙岸/岩/田，噪声斑驳过渡
  const grass=new THREE.Color(0x74985a),grass2=new THREE.Color(0x5d8348),grassDry=new THREE.Color(0x93a55e),
        road=new THREE.Color(0xbaa27a),sand=new THREE.Color(0xcdbb96),rock=new THREE.Color(0x868c8a),
        field=new THREE.Color(0x8a9a52),soil=new THREE.Color(0x7d6444),tmp=new THREE.Color();
  const noise=(x,z)=>0.5+0.5*Math.sin(x*0.55+z*0.37)*Math.sin(x*0.13-z*0.21+1.7);
  for(let i=0;i<pos.count;i++){const x=pos.getX(i),z=pos.getZ(i),h=heightAt(x,z);pos.setY(i,h);
    tmp.copy(grass).lerp(grass2,noise(x,z));
    tmp.lerp(grassDry,Math.max(0,noise(x*0.4+9,z*0.4)-0.62)*1.4);
    if(h>6)tmp.lerp(rock,Math.min(1,(h-6)/9));
    for(const f of SCENE.fields)if(Math.abs(x-f.x)<f.w/2&&Math.abs(z-f.z)<f.d/2)
      tmp.copy(field).lerp(soil,0.35+0.3*Math.sin(z*2.2));
    const dxr=Math.abs(x-SCENE.river.x);
    if(dxr<SCENE.river.halfWidth+3)tmp.lerp(sand,Math.max(0,1-(dxr-SCENE.river.halfWidth)/3)*0.85);
    for(const b of SCENE.buildings){const d=Math.max(Math.abs(x-b.x)-b.w/2,Math.abs(z-b.z)-b.d/2);
      if(d<3.2)tmp.lerp(road,Math.max(0,1-Math.max(0,d)/3.2)*0.55);} // 屋前夯土
    const rf=roadFactor(x,z); if(rf>0.03)tmp.lerp(road,Math.min(1,Math.pow(rf,1.7)*1.05)); // 道路收窄：中心实、边缘渐隐入草
    colors.push(tmp.r,tmp.g,tmp.b);}
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3)); geo.computeVertexNormals();
  const ground=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({map:TEX.grass,vertexColors:true,roughness:1}));
  ground.receiveShadow=true; scene.add(ground);
  // 远景山脉：两层环形山脊置于可玩地形之外，形成村庄纵深；不参与导航/碰撞。
  function addDistantRidge(radius,thickness,baseY,peak,seed,palette){
    const segments=192,positions=[],colors=[],indices=[];
    const c0=new THREE.Color(palette[0]),c1=new THREE.Color(palette[1]),c2=new THREE.Color(palette[2]);
    const wave=(a)=>0.5+0.22*Math.sin(a*7+seed)+0.16*Math.sin(a*13-seed*0.7)+0.09*Math.sin(a*29+seed*1.4);
    for(let i=0;i<=segments;i++){
      const a=i/segments*Math.PI*2,shape=wave(a);
      const r=radius+Math.sin(a*5+seed)*3+Math.sin(a*11-seed)*1.4;
      const top=baseY+peak*(0.42+shape*0.92);
      const ridgeColor=c0.clone().lerp(c1,0.28+shape*0.38);
      const summit=ridgeColor.clone().lerp(c2,Math.max(0,(shape-0.55)*0.9));
      for(const side of [0,1]){
        const rr=r+(side?thickness:0),x=Math.sin(a)*rr,z=Math.cos(a)*rr;
        positions.push(x,baseY,z,x,top,z);
        colors.push(ridgeColor.r,ridgeColor.g,ridgeColor.b,summit.r,summit.g,summit.b);
      }
    }
    for(let i=0;i<segments;i++){
      const q=i*4;
      indices.push(q,q+1,q+5,q,q+5,q+4,q+2,q+6,q+7,q+2,q+7,q+3);
      indices.push(q,q+4,q+6,q,q+6,q+2,q+1,q+3,q+7,q+1,q+7,q+5);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    g.setIndex(indices);g.computeVertexNormals();
    const m=new THREE.Mesh(g,new THREE.MeshStandardMaterial({vertexColors:true,roughness:1,side:THREE.DoubleSide,fog:true}));
    m.frustumCulled=true;m.castShadow=false;m.receiveShadow=false;scene.add(m);
  }
  addDistantRidge(112,12,-5,22,1.7,[0x657f80,0x829b91,0xb2b8a4]);
  addDistantRidge(145,14,-9,29,4.2,[0x718a9b,0x91a7ad,0xc0c6c0]);
  // 水面：蓝绿半透+流动波纹纹理+日光高光（非镜面塑料）
  const waterTex=canvasTex(256,(x,s)=>{x.fillStyle='#7fb2c4';x.fillRect(0,0,s,s);
    for(let i=0;i<130;i++){x.globalAlpha=0.10+rnd()*0.22;x.strokeStyle=rnd()<0.6?'#e8f4f6':'#5d94ac';
      x.lineWidth=1+rnd()*2;const wy=rnd()*s;x.beginPath();x.moveTo(rnd()*s*0.5,wy);
      x.quadraticCurveTo(s*0.5,wy+4-rnd()*8,s*(0.55+rnd()*0.45),wy);x.stroke();}
    x.globalAlpha=1;},1,16);
  const waterGeo=new THREE.PlaneGeometry(SCENE.river.halfWidth*2,170,48,120);
  const waterMat=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,
    uniforms:{uTime:{value:0},uDeep:{value:new THREE.Color(0x397d91)},uShallow:{value:new THREE.Color(0x8bc2c9)},uFoam:{value:new THREE.Color(0xd7ece0)}},
    vertexShader:`uniform float uTime; varying vec2 vUv; varying float vWave;
      void main(){
        vUv=uv;
        vec3 p=position;
        float a=sin(p.x*1.45+p.y*0.24+uTime*1.15);
        float b=sin(p.x*2.7-p.y*0.13-uTime*0.82);
        float c=sin(p.y*1.05+uTime*0.55);
        p.z+=a*0.035+b*0.012+c*0.018;
        vWave=(a+b*0.45+c*0.3)*0.5+0.5;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);
      }`,
    fragmentShader:`uniform float uTime; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uFoam;
      varying vec2 vUv; varying float vWave;
      void main(){
        float bands=sin(vUv.y*210.0+sin(vUv.x*26.0+uTime*0.35)*2.4-uTime*1.7);
        float glint=smoothstep(0.72,0.98,bands)*0.24;
        float ripple=smoothstep(0.35,0.95,vWave);
        vec3 col=mix(uDeep,uShallow,0.28+ripple*0.48);
        col=mix(col,uFoam,glint);
        float edge=0.86+0.10*sin(vUv.y*18.0+uTime*0.4);
        gl_FragColor=vec4(col,edge);
      }`
  });
  waterMesh=new THREE.Mesh(waterGeo,waterMat);
  waterMesh.rotation.x=-Math.PI/2;waterMesh.position.set(SCENE.river.x,-1.15,0);scene.add(waterMesh);
  waterMesh.userData.tex=waterTex;waterMesh.userData.shader=waterMat;
  // 岸边石块与草丛（自然过渡）
  for(let i=0;i<46;i++){const side=i%2?1:-1,z=-72+rnd()*144;
    if(z>12&&z<32)continue;
    const x=SCENE.river.x+side*(SCENE.river.halfWidth+0.4+rnd()*1.6);
    const st=new THREE.Mesh(new THREE.DodecahedronGeometry(0.28+rnd()*0.5,0),texMat(TEX.stone,0xb8bcb2));
    st.position.set(x,heightAt(x,z)+0.12,z);st.rotation.set(rnd(),rnd()*3,rnd());
    st.castShadow=st.receiveShadow=true;scene.add(st);}
  // 石桥：桥面板石+拱+护栏（护栏与碰撞线段一致 z=18.9/25.1）
  const bridge=new THREE.Group(), stone=texMat(TEX.stone,0xc4c8c0), stoneD=texMat(TEX.stone,0xa9aea6);
  for(let i=-3;i<=3;i++){const slab=box(2.1,0.42,6.4,i%2?stone:stoneD,SCENE.river.x+i*2.1,0.42-Math.abs(i)*0.05,22);bridge.add(slab);
    // 板石接缝与苔痕
    bridge.add(box(0.07,0.44,6.4,mat(0x6e7a68),SCENE.river.x+i*2.1+1.02,0.42-Math.abs(i)*0.05,22));}
  const arch=new THREE.Mesh(new THREE.TorusGeometry(4.6,0.62,9,20,Math.PI),stoneD);
  arch.position.set(SCENE.river.x,-0.6,22); arch.rotation.y=Math.PI/2; arch.castShadow=true; bridge.add(arch);
  for(const sx of [-1,1]){const pier=box(1.6,2.6,5.6,stoneD,SCENE.river.x+sx*6.4,-0.7,22);bridge.add(pier);} // 桥墩入水
  for(const dz of [-3.1,3.1]){ for(let i=-3;i<=3;i++){bridge.add(box(0.32,1.05,0.32,stoneD,SCENE.river.x+i*2.1,1.1,22+dz));
      const cap=new THREE.Mesh(new THREE.SphereGeometry(0.24,10,8),stone);
      cap.position.set(SCENE.river.x+i*2.1,1.72,22+dz);cap.castShadow=true;bridge.add(cap);}
    bridge.add(box(14.6,0.2,0.36,stone,SCENE.river.x,1.62,22+dz)); bridge.add(box(14.6,0.14,0.22,stoneD,SCENE.river.x,1.12,22+dz)); }
  scene.add(bridge); blobShadow(SCENE.river.x,22,9,4.6,-0.95);
  // 田垄与作物行
  const cropList=[];
  for(const f of SCENE.fields){ for(let i=0;i<7;i++){ const z=f.z-f.d/2+1.5+i*(f.d-3)/6;
    const row=box(f.w-1,0.3,0.95,texMat(TEX.dirt,0x9a7c58),f.x,heightAt(f.x,z)+0.14,z); scene.add(row); // 泥垄
    for(let j=0;j<11;j++){ const x=f.x-f.w/2+2+j*(f.w-4)/10+(rnd()-0.5)*0.5;
      cropList.push({x,z:z+(rnd()-0.5)*0.3,h:0.9+rnd()*0.4,c:(rnd()*4)|0});} }
    // 稻草人（生活痕迹）
    const sx=f.x+f.w/4,sz=f.z,sg=new THREE.Group();
    sg.add(box(0.12,2.2,0.12,texMat(TEX.wood),0,1.1,0));
    sg.add(box(1.5,0.1,0.1,texMat(TEX.wood),0,1.65,0));
    const hat=new THREE.Mesh(new THREE.ConeGeometry(0.52,0.34,10),mat(0xc8a85e));
    hat.position.y=2.32;hat.castShadow=true;sg.add(hat);
    sg.add(box(0.62,0.85,0.3,mat(0x8a7a5e),0,1.28,0));
    sg.position.set(sx,heightAt(sx,sz),sz);sg.rotation.y=rnd()*3;scene.add(sg); }
  // 村道石板路（样板段：主道石板+边缘碎石，实例化控drawcall，不改导航）
  const slabM=texMat(TEX.stone,0xcac4b4);
  const slabList=[],edgeList=[];
  for(let z=-46;z<=46;z+=2.3){ if(Math.abs(z-22)<2)continue;
    for(const dx of [-1.15,1.15])slabList.push({x:dx,z,ry:(rnd()-0.5)*0.04}); }
  for(let x=-30;x<=34;x+=2.3){ if(Math.abs(x-SCENE.river.x)<8.5)continue;
    for(const dz of [20.85,23.15])slabList.push({x,z:dz,ry:(rnd()-0.5)*0.04}); }
  for(let i=0;i<70;i++){const z=-48+rnd()*96,side=i%2?1:-1;
    edgeList.push({x:side*(2.9+rnd()*0.9),z,s:0.16+rnd()*0.24,rot:rnd()*3});}
  {const dummy=new THREE.Object3D(),col=new THREE.Color();
   const im=new THREE.InstancedMesh(new THREE.BoxGeometry(2.1,0.14,2.05),slabM,slabList.length);
   slabList.forEach((t,i)=>{dummy.position.set(t.x,heightAt(t.x,t.z)+0.09,t.z);
     dummy.rotation.set(0,t.ry,0);dummy.scale.setScalar(1);dummy.updateMatrix();
     im.setMatrixAt(i,dummy.matrix);im.setColorAt(i,col.set(i%2?0xffffff:0xd8d2c2));});
   im.receiveShadow=true;scene.add(im);
   const em=new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1,0),slabM,edgeList.length);
   edgeList.forEach((t,i)=>{dummy.position.set(t.x,heightAt(t.x,t.z)+0.08,t.z);
     dummy.rotation.set(t.rot,t.rot*2,0);dummy.scale.setScalar(t.s);dummy.updateMatrix();
     em.setMatrixAt(i,dummy.matrix);});
   em.castShadow=em.receiveShadow=true;scene.add(em);}
  {const dummy=new THREE.Object3D(),col=new THREE.Color();
   const im=new THREE.InstancedMesh(new THREE.ConeGeometry(0.34,1,7),mat(0xffffff),cropList.length);
   cropList.forEach((t,i)=>{dummy.position.set(t.x,heightAt(t.x,t.z)+0.6,t.z);
     dummy.scale.set(1,t.h,1);dummy.rotation.set(0,t.x,0);dummy.updateMatrix();
     im.setMatrixAt(i,dummy.matrix);im.setColorAt(i,col.set([0x6d9a4c,0x7fa856,0x5d8a44,0x8fae54][t.c]));});
   im.castShadow=true;scene.add(im);}
  // 路边石灯/路标
  for(const [x,z] of [[3.6,14],[-3.6,-2],[3.6,-24],[-24,25.6]]){
    const g=new THREE.Group(),y=heightAt(x,z);
    g.add(box(0.34,1.5,0.34,mat(0x8d9299),0,0.75,0)); g.add(box(0.62,0.5,0.62,mat(0xa8adb2),0,1.72,0));
    const lamp=box(0.4,0.34,0.4,new THREE.MeshStandardMaterial({color:0xffd98a,emissive:0xffb84d,emissiveIntensity:0.55}),0,1.72,0); g.add(lamp);
    const cap=new THREE.Mesh(new THREE.ConeGeometry(0.62,0.42,4),mat(0x5d6a72)); cap.position.y=2.18; cap.rotation.y=Math.PI/4; cap.castShadow=true; g.add(cap);
    g.position.set(x,y,z); scene.add(g); }
}
// ---- 建筑：双坡青瓦顶（瓦片纹理+屋脊+檐口）/暖白墙/木构/门窗格栅/生活痕迹 ----
// 双坡屋顶几何：两坡面+两山墙三角，带出檐；UV按坡面展开供瓦纹理
function gableRoof(w,d,h,over=0.85){
  // 加密屋面网格并抬升檐角：保留山墙结构，同时让屋脊到檐口有连续曲面过渡。
  const hw=w/2+over,hd=d/2+over,segmentsX=16,segmentsZ=18;
  const positions=[],uvs=[],indices=[];
  for(const side of [-1,1]){
    const base=positions.length/3;
    for(let iz=0;iz<=segmentsZ;iz++){
      const t=iz/segmentsZ;
      for(let ix=0;ix<=segmentsX;ix++){
        const u=ix/segmentsX,x=-hw+2*hw*u;
        const ridge=h*(1-Math.pow(t,0.92));
        const eaveLift=h*0.12*Math.pow(t,5)*(0.65+0.35*Math.pow(Math.abs(x)/hw,2));
        const gentleBow=h*0.025*Math.sin(Math.PI*t)*(1-Math.pow(Math.abs(x)/hw,2));
        positions.push(x,ridge+eaveLift+gentleBow,side*hd*t);
        uvs.push(u,t);
      }
    }
    for(let iz=0;iz<segmentsZ;iz++)for(let ix=0;ix<segmentsX;ix++){
      const a=base+iz*(segmentsX+1)+ix,b=a+1,c=a+segmentsX+1,d=c+1;
      if(side===1)indices.push(a,c,b,b,c,d);else indices.push(a,b,c,b,d,c);
    }
  }
  // 两端山墙封边，屋脊线与两坡连续相接。
  const addTri=(a,b,c)=>{const n=positions.length/3;positions.push(...a,...b,...c);uvs.push(0,0,1,0,0.5,1);indices.push(n,n+1,n+2);};
  for(const side of [-1,1]){
    addTri([-hw,0,side*hd],[hw,0,side*hd],[0,h,0]);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  g.setIndex(indices);g.computeVertexNormals();return g;
}
const _eaveShadeM=new THREE.MeshBasicMaterial({color:0x3a3628,transparent:true,opacity:0.20,depthWrite:false});
const _windowM=new THREE.MeshStandardMaterial({color:0xf6e8c8,roughness:0.55,emissive:0xffca7a,emissiveIntensity:0.14});
const _lanternM=new THREE.MeshStandardMaterial({color:0xc84a34,roughness:0.6,emissive:0xa8321e,emissiveIntensity:0.35});
for(const b of SCENE.buildings){
  const archetype=b.archetype||'family';
  const g=new THREE.Group(),y=heightAt(b.x,b.z);
  const wood=texMat(TEX.wood,0xb99a7c),woodD=texMat(TEX.wood,0x8a6f52);
  const wallM=texMat(TEX.plaster,b.wall),stoneM=texMat(TEX.stone,0xbdb8aa);
  // 关键建筑采用独立门廊结构，形成猎户屋与药师堂不同的入口轮廓。
  if(b.id==='house_shen'||b.id==='house_yaoshi'){
    const porchW=b.id==='house_yaoshi'?5.2:4.4,porchD=1.9;
    const porchZ=b.d/2+porchD*0.52;
    g.add(box(porchW,0.22,porchD,stoneM,0,0.34,porchZ));
    g.add(box(porchW+0.3,0.12,porchD+0.25,woodD,0,0.49,porchZ));
    for(const x of [-1,1]){
      const px=x*(porchW/2-0.22);
      g.add(box(0.22,2.75,0.22,wood,px,1.85,b.d/2+porchD));
      g.add(box(0.38,0.16,0.38,woodD,px,3.24,b.d/2+porchD));
      g.add(box(0.34,0.16,0.34,woodD,px,0.48,b.d/2+porchD));
    }
    const porchRoofM=texMat(TEX.tiles,b.roof===0x6b5548?0xb99f8a:0xaebbc2,0.94);porchRoofM.side=THREE.DoubleSide;
    const canopy=new THREE.Mesh(gableRoof(porchW,porchD,0.62,0.34),porchRoofM);
    canopy.position.set(0,3.15,b.d/2+porchD*0.52);
    canopy.scale.set(1,0.78,1.06);canopy.castShadow=canopy.receiveShadow=true;g.add(canopy);
    g.add(box(porchW+0.4,0.14,0.2,woodD,0,3.22,b.d/2+porchD+0.06));
    // 门廊两侧短栏杆与台阶，入口保持中间畅通。
    for(const side of [-1,1]){
      g.add(box(0.12,0.52,0.72,woodD,side*(porchW/2-0.12),0.82,porchZ+0.35));
      g.add(box(0.9,0.14,0.48,stoneM,side*(porchW/2-0.62),0.20,b.d/2+porchD+0.34));
    }
  }
  // 墙面分区：下部石墙裙、上部灰泥、局部木骨架与外露梁枋，打破整面白盒。
  const wallBand=box(b.w+0.035,0.48,b.d+0.035,texMat(TEX.plaster,0xd4c7aa),0,0.94,0);
  g.add(wallBand);
  for(const side of [-1,1]){
    g.add(box(b.w+0.2,0.12,0.16,woodD,0,b.h*0.62+0.18,side*(b.d/2+0.12)));
    g.add(box(0.12,b.h*0.42,0.12,woodD,-b.w/2+0.42,b.h*0.37,side*(b.d/2+0.1)));
    g.add(box(0.12,b.h*0.42,0.12,woodD,b.w/2-0.42,b.h*0.37,side*(b.d/2+0.1)));
  }
  g.add(box(b.w+0.9,0.45,b.d+0.9,stoneM,0,0.22,0));                            // 石基
  g.add(box(b.w,b.h*0.62,b.d,wallM,0,b.h*0.31+0.32,0));                        // 暖白墙
  g.add(box(b.w+0.12,0.5,b.d+0.12,stoneM,0,0.62,0));                           // 墙裙石脚
  for(const sx of [-1,1])for(const sz of [-1,1])
    g.add(box(0.36,b.h*0.62,0.36,wood,sx*(b.w/2-0.16),b.h*0.31+0.32,sz*(b.d/2-0.16))); // 木柱
  g.add(box(b.w+0.34,0.3,b.d+0.34,wood,0,b.h*0.62+0.36,0));                    // 檐梁
  // 檐下暗部（AO条）
  const eaveShade=box(b.w+0.5,0.34,b.d+0.5,_eaveShadeM,0,b.h*0.62+0.18,0);
  eaveShade.castShadow=false;g.add(eaveShade);
  const roofH=b.h*0.44,roofY=b.h*0.62+0.5;
  const roofM=texMat(TEX.tiles,b.roof===0x6b5548?0xb99f8a:0xaebbc2,0.94);roofM.side=THREE.DoubleSide;
  const roof=new THREE.Mesh(gableRoof(b.w,b.d,roofH),roofM);
  roof.position.y=roofY;roof.castShadow=roof.receiveShadow=true;g.add(roof);
  // 屋面细节：分层瓦垄、檐口木椽与角部挑檐，避免整片纯色屋顶的低模观感。
  const tileRibM=mat(0x53636b,0.88),rafterM=texMat(TEX.wood,0x8b7155);
  const roofHalf=b.d/2+0.85,roofRise=roofH;
  for(const side of [-1,1]){
    for(let row=1;row<=5;row++){
      const z=side*(roofHalf-row*(roofHalf/6));
      const t=Math.abs(z)/roofHalf,yy=roofY+roofRise*(1-t)+0.035;
      const rib=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.055,b.w+1.45,7),tileRibM);
      rib.rotation.z=Math.PI/2;rib.position.set(0,yy,z);rib.castShadow=true;g.add(rib);
    }
    for(let col=-3;col<=3;col++){
      const x=col*(b.w/7),len=Math.sqrt(roofHalf*roofHalf+roofRise*roofRise);
      const beam=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.06,len,7),rafterM);
      beam.position.set(x,roofY+roofRise/2,side*roofHalf/2);
      beam.rotation.x=side*Math.atan2(roofRise,roofHalf);beam.castShadow=true;g.add(beam);
    }
  }
  // 檐下斗拱短托木与外露椽头
  for(const side of [-1,1])for(let x=-b.w/2+0.8;x<=b.w/2-0.5;x+=1.6){
    const bracket=box(0.22,0.34,0.42,woodD,x,b.h*0.62+0.12,side*(b.d/2+0.22));
    bracket.rotation.x=side*0.12;g.add(bracket);
  }
  // 屋脊+脊端瓦当+檐口瓦当排
  g.add(box(b.w+1.5,0.2,0.42,mat(0x46545e),0,roofY+roofH+0.05,0));
  for(const s of [-1,1]){const end=box(0.34,0.42,0.5,mat(0x3e4c56),s*(b.w/2+0.72),roofY+roofH+0.16,0);
    end.rotation.z=-s*0.35;g.add(end);}
  for(const sz of [-1,1]){const eave=box(b.w+1.2,0.16,0.22,mat(0x5d6e78),0,roofY+0.02,sz*(b.d/2+0.82));g.add(eave);} // 檐口瓦当条
  // 四角上翘翼角：用弧形分段木构梁表达中式屋檐轮廓，避免普通盒状屋顶。
  for(const sx of [-1,1])for(const sz of [-1,1]){
    const curve=new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(sx*(b.w/2+0.25),roofY+0.02,sz*(b.d/2+0.35)),
      new THREE.Vector3(sx*(b.w/2+0.78),roofY+0.12,sz*(b.d/2+0.72)),
      new THREE.Vector3(sx*(b.w/2+1.08),roofY+0.72,sz*(b.d/2+1.05)));
    const wing=new THREE.Mesh(new THREE.TubeGeometry(curve,9,0.105,7,false),woodD);
    wing.castShadow=true;g.add(wing);
    const tip=new THREE.Mesh(new THREE.SphereGeometry(0.13,9,7),mat(0x46545e));
    tip.position.copy(curve.getPoint(1));g.add(tip);
  }
  // 檐口下连续椽头，木色与瓦面形成真实明暗节奏。
  for(const side of [-1,1])for(let x=-b.w/2+0.55;x<=b.w/2-0.3;x+=0.85){
    const rafter=box(0.12,0.12,0.72,rafterM,x,roofY-0.06,side*(b.d/2+0.55));
    rafter.rotation.x=side*0.08;g.add(rafter);
  }
  // 烟囱
  g.add(box(0.55,1.1,0.55,stoneM,b.w/4,roofY+roofH*0.72,-b.d/6));
  // 职业建筑专属外部设施：药师堂晾药架、猎户屋猎具架，避免仅靠招牌区分用途。
  if(b.id==='house_yaoshi'){
    const rackX=-b.w/2-0.72,rackZ=-0.15;
    for(const z of [-1.25,1.25]){
      g.add(box(0.13,2.25,0.13,woodD,rackX,1.18,z));
      g.add(box(0.13,2.25,0.13,woodD,rackX,1.18,z+0.3));
    }
    for(const yRack of [0.62,1.55,2.2]){
      g.add(box(0.16,0.12,3.0,wood,rackX,yRack,0));
    }
    // 悬挂药束：不同高度与色泽，作为远距离可识别的药材轮廓。
    const herbColors=[0x66894e,0x8b9b55,0x9b7848,0x557d68];
    for(let n=0;n<9;n++){
      const z=-1.15+n*0.29,h=0.42+(n%3)*0.12;
      const stem=new THREE.Mesh(new THREE.CylinderGeometry(0.018,0.025,h,6),mat(herbColors[n%herbColors.length]));
      stem.position.set(rackX-0.08,1.42-h*0.35,z);stem.rotation.z=(n%2?0.12:-0.12);g.add(stem);
      for(let k=0;k<3;k++){
        const leaf=new THREE.Mesh(new THREE.SphereGeometry(0.075,8,6),mat(herbColors[(n+k)%herbColors.length]));
        leaf.scale.set(0.55,1.45,0.55);leaf.position.set(rackX-0.08+(k-1)*0.055,1.28-k*0.11,z+(k-1)*0.07);g.add(leaf);
      }
    }
    for(let n=0;n<3;n++){
      const jar=new THREE.Mesh(new THREE.CylinderGeometry(0.22,0.27,0.48,12),mat(0x8b765e,0.82));
      jar.position.set(-b.w/2-0.55,0.48,-1.1+n*0.72);jar.castShadow=true;g.add(jar);
      const rim=new THREE.Mesh(new THREE.TorusGeometry(0.20,0.035,7,14),woodD);
      rim.rotation.x=Math.PI/2;rim.position.set(jar.position.x,0.72,jar.position.z);g.add(rim);
    }
  }
  if(b.id==='house_shen'){
    const rackZ=-b.d/2-0.68,rackX=b.w/2+0.58;
    for(const x of [-0.78,0.78]){
      g.add(box(0.13,1.85,0.13,woodD,rackX+x,1.0,rackZ));
      g.add(box(0.13,1.85,0.13,woodD,rackX+x,1.0,rackZ+0.35));
    }
    g.add(box(1.8,0.12,0.15,wood,rackX,1.82,rackZ+0.16));
    // 竖挂猎弓与箭筒，造型简洁但与药材架有明显区别。
    const bow=new THREE.Mesh(new THREE.TorusGeometry(0.43,0.035,8,24,Math.PI*1.2),woodD);
    bow.position.set(rackX,1.05,rackZ+0.12);bow.rotation.z=Math.PI/2;g.add(bow);
    const quiver=new THREE.Mesh(new THREE.CylinderGeometry(0.13,0.17,0.72,10),mat(0x7a5638));
    quiver.position.set(rackX+0.48,0.75,rackZ+0.18);quiver.rotation.z=-0.12;g.add(quiver);
    for(let a=0;a<5;a++){
      const arrow=new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.012,0.82,5),woodD);
      arrow.position.set(rackX+0.43+(a-2)*0.045,1.28,rackZ+0.18);arrow.rotation.z=(a-2)*0.025;g.add(arrow);
    }
  }
  // 住户职业生活设施：把身份差异落到院落用途，不只依赖屋顶颜色和门头符号。
  const yardSide=b.w/2+1.05, yardFront=b.d/2+1.0;
  if(archetype==='gatherer'){
    // 采药人：竹编背篓、药草晾席与小药圃。
    for(let n=0;n<2;n++){
      const basket=new THREE.Mesh(new THREE.CylinderGeometry(0.26,0.18,0.62,9,1,true),texMat(TEX.wood,0x98764b));
      basket.position.set(yardSide+0.18,0.38,-0.65+n*0.72);basket.rotation.z=-0.12;g.add(basket);
      for(let k=0;k<4;k++){const herb=new THREE.Mesh(new THREE.SphereGeometry(0.10,7,6),mat([0x64884c,0x819b54,0x9b8750][k%3]));herb.scale.set(0.55,1.7,0.55);herb.position.set(yardSide+0.18+(k-1.5)*0.12,0.78,-0.65+n*0.72);g.add(herb);}
    }
    const matG=new THREE.Mesh(new THREE.BoxGeometry(2.1,0.08,1.35),texMat(TEX.wood,0xa78b63));matG.position.set(-yardSide,0.06,yardFront);g.add(matG);
    for(let n=0;n<7;n++){const leaf=new THREE.Mesh(new THREE.SphereGeometry(0.13,7,6),mat(n%2?0x789b50:0x5f8548));leaf.scale.set(0.55,1.7,0.65);leaf.position.set(-yardSide-0.75+(n%4)*0.48,0.22,yardFront-0.35+Math.floor(n/4)*0.55);g.add(leaf);}
  } else if(archetype==='youth'){
    // 少年住户：练习木桩、木剑和磨损的练习垫。
    const post=new THREE.Mesh(new THREE.CylinderGeometry(0.17,0.22,1.75,9),woodD);post.position.set(yardSide,0.9,-0.45);g.add(post);
    for(const y of [0.55,1.0,1.45]){const wrap=box(0.46,0.10,0.42,mat(0x9b805e),yardSide,y,-0.45);g.add(wrap);}
    const sword=box(0.09,1.35,0.12,woodD,-yardSide,0.72,yardFront);sword.rotation.z=-0.16;g.add(sword);
    const guard=box(0.55,0.09,0.16,mat(0x9a8054),-yardSide,0.92,yardFront);guard.rotation.z=-0.16;g.add(guard);
    const matG=new THREE.Mesh(new THREE.CylinderGeometry(0.9,0.9,0.035,16),mat(0x887c63));matG.scale.set(1,1,0.72);matG.position.set(yardSide,0.025,1.05);g.add(matG);
  } else if(archetype==='weaver'){
    // 织工：小型木织机、经线与布卷。
    const loomX=yardSide,loomZ=-0.25;
    for(const x of [-0.62,0.62])g.add(box(0.12,1.8,0.14,woodD,loomX+x,0.9,loomZ));
    for(const y of [0.18,1.52])g.add(box(1.42,0.12,0.16,wood,loomX,y,loomZ));
    for(let n=0;n<9;n++)g.add(box(0.035,1.18,0.035,mat(n%3===0?0x9a6b54:0xc2a879),loomX-0.48+n*0.12,0.86,loomZ+0.10));
    const cloth=box(0.82,0.72,0.055,mat(0xb78c78),-yardSide,0.82,yardFront);g.add(cloth);
    for(let n=0;n<3;n++){const roll=new THREE.Mesh(new THREE.CylinderGeometry(0.13,0.13,0.58,10),mat([0x8a6e91,0xb58b71,0x6e8c83][n]));roll.rotation.z=Math.PI/2;roll.position.set(-yardSide+n*0.2,0.2,yardFront+0.28);g.add(roll);}
  } else if(archetype==='woodworker'){
    // 木匠：厚重工作台、木料与未完成木轮。
    g.add(box(1.8,0.18,0.95,wood, yardSide,0.92,-0.2));
    for(const x of [-0.72,0.72])for(const z of [-0.32,0.32])g.add(box(0.13,0.82,0.13,woodD,yardSide+x,0.42,-0.2+z));
    for(let n=0;n<4;n++){const plank=box(1.65,0.12,0.18,texMat(TEX.wood,0xa17c52),-yardSide,0.22+n*0.16,yardFront-0.5+n*0.08);plank.rotation.y=(n-1.5)*0.05;g.add(plank);}
    const wheel=new THREE.Mesh(new THREE.TorusGeometry(0.52,0.065,8,20),woodD);wheel.position.set(-yardSide,0.8,yardFront+0.35);wheel.rotation.y=Math.PI/2;g.add(wheel);
    const hub=new THREE.Mesh(new THREE.CylinderGeometry(0.12,0.12,0.22,9),wood);hub.rotation.x=Math.PI/2;hub.position.copy(wheel.position);g.add(hub);
  } else if(archetype==='farmer'){
    // 农户：谷物筐、木耙与成捆秸秆。
    for(let n=0;n<3;n++){const sack=new THREE.Mesh(new THREE.CylinderGeometry(0.32,0.25,0.55,9),texMat(TEX.wood,0xb59a6a));sack.position.set(yardSide,0.3,-0.65+n*0.65);sack.rotation.z=(n-1)*0.12;g.add(sack);}
    const rake=box(0.10,1.65,0.10,woodD,-yardSide,0.82,yardFront);rake.rotation.z=-0.18;g.add(rake);
    const head=box(0.95,0.12,0.13,wood,-yardSide,1.28,yardFront);head.rotation.z=-0.18;g.add(head);
    for(let n=0;n<5;n++){const straw=box(1.0,0.12,0.18,mat(0xb69a5d),yardSide,0.18+n*0.12,yardFront+0.3+(n%2)*0.12);straw.rotation.y=(n-2)*0.08;g.add(straw);}
  } else if(archetype==='family'){
    // 普通住户：柴垛、陶缸和生活晾绳。
    for(let n=0;n<5;n++){const log=new THREE.Mesh(new THREE.CylinderGeometry(0.10,0.12,1.05,7),texMat(TEX.wood,0x98734e));log.rotation.z=Math.PI/2;log.position.set(yardSide,0.18+n*0.13,-0.55+(n%2)*0.16);g.add(log);}
    for(let n=0;n<2;n++){const jar=new THREE.Mesh(new THREE.CylinderGeometry(0.24,0.29,0.58,11),mat(0x8e7860));jar.position.set(-yardSide+n*0.62,0.3,yardFront);g.add(jar);}
    const line=new THREE.Mesh(new THREE.CylinderGeometry(0.025,0.025,2.2,6),woodD);line.rotation.z=Math.PI/2;line.position.set(0,2.2,yardFront+0.7);g.add(line);
    for(let n=0;n<3;n++){const cloth=box(0.42,0.58,0.035,mat([0xb8a58a,0x8e9c91,0xb68c7d][n]),-0.58+n*0.58,1.88,yardFront+0.7);g.add(cloth);}
  }
  // 建筑身份轮廓系统：按 archetype 生成不同山墙构件、檐下装饰和屋脊端饰。
  const crestPalette={hunter:0x6b5139,herbalist:0x718b68,gatherer:0x8b7650,youth:0x55758b,weaver:0x9b6f62,woodworker:0x86613f,family:0x88745c,farmer:0x71804b};
  const crestM=mat(crestPalette[archetype]||0x88745c,0.82);
  const frontZ=b.d/2+0.17, gableY=roofY+roofH*0.62;
  if(archetype==='hunter'||archetype==='herbalist'||archetype==='woodworker'){
    const frameW=archetype==='herbalist'?1.45:1.12,frameH=0.72;
    g.add(box(frameW,0.09,0.10,woodD,0,gableY,frontZ));
    g.add(box(frameW,0.09,0.10,woodD,0,gableY+frameH,frontZ));
    for(const x of [-frameW/2,frameW/2])g.add(box(0.09,frameH,0.10,woodD,x,gableY+frameH/2,frontZ));
    if(archetype==='herbalist'){
      const med=new THREE.Mesh(new THREE.OctahedronGeometry(0.23,1),crestM);
      med.position.set(0,gableY+frameH/2,frontZ+0.08);med.scale.set(1,1.35,0.55);g.add(med);
      for(const side of [-1,1]){
        const leaf=new THREE.Mesh(new THREE.SphereGeometry(0.11,9,7),mat(0x718b4c,0.95));
        leaf.position.set(side*0.36,gableY+frameH/2,frontZ+0.1);leaf.scale.set(0.55,1.5,0.5);leaf.rotation.z=side*0.45;g.add(leaf);
      }
    } else {
      const cross=box(frameW*0.88,0.07,0.12,crestM,0,gableY+frameH/2,frontZ+0.08);
      cross.rotation.z=archetype==='hunter'?0.55:0.78;g.add(cross);
      const cross2=box(frameW*0.88,0.07,0.12,crestM,0,gableY+frameH/2,frontZ+0.08);
      cross2.rotation.z=-cross.rotation.z;g.add(cross2);
    }
  } else {
    const vent=new THREE.Mesh(archetype==='youth'?new THREE.OctahedronGeometry(0.28,0):new THREE.CircleGeometry(0.24,12),crestM);
    vent.position.set(0,gableY+0.34,frontZ+0.06);vent.scale.y=1.25;g.add(vent);
    if(archetype==='weaver'||archetype==='gatherer'){
      for(const side of [-1,1]){
        const petal=new THREE.Mesh(new THREE.SphereGeometry(0.095,8,6),crestM);
        petal.position.set(side*0.29,gableY+0.34,frontZ+0.08);petal.scale.set(0.65,1.2,0.55);g.add(petal);
      }
    }
  }
  if(archetype==='herbalist'){
    const gourd=new THREE.Group();gourd.position.set(0,roofY+roofH+0.30,0);
    gourd.add(new THREE.Mesh(new THREE.SphereGeometry(0.18,10,8),crestM));
    const neck=new THREE.Mesh(new THREE.CylinderGeometry(0.075,0.09,0.18,8),crestM);neck.position.y=0.22;gourd.add(neck);g.add(gourd);
  } else if(archetype==='hunter'||archetype==='woodworker'){
    for(const side of [-1,1]){
      const fin=new THREE.Mesh(new THREE.ConeGeometry(0.15,0.42,7),crestM);
      fin.position.set(side*(b.w/2+0.7),roofY+roofH+0.22,0);fin.rotation.z=side*-0.35;g.add(fin);
    }
  } else {
    const ridgeBead=new THREE.Mesh(new THREE.SphereGeometry(0.11,8,6),crestM);
    ridgeBead.position.set(0,roofY+roofH+0.18,0);g.add(ridgeBead);
  }
  // 门（双扇木板纹理+门环+石台阶+门楣牌匾，入口南侧与interactables一致）
  g.add(box(1.86,2.66,0.18,woodD,0,1.62,b.d/2+0.04));
  for(const s of [-1,1]){ g.add(box(0.8,2.44,0.1,wood,s*0.41,1.58,b.d/2+0.13));
    g.add(box(0.8,0.14,0.12,woodD,s*0.41,2.45,b.d/2+0.14));
    g.add(box(0.8,0.14,0.12,woodD,s*0.41,0.72,b.d/2+0.14));
    const ring=new THREE.Mesh(new THREE.TorusGeometry(0.12,0.028,8,18),mat(0x9a843e,0.38));
    ring.position.set(s*0.15,1.6,b.d/2+0.24); g.add(ring); }
  g.add(box(2.3,0.2,0.95,stoneM,0,0.3,b.d/2+0.58));
  g.add(box(2.7,0.15,1.35,stoneM,0,0.11,b.d/2+0.8));
  const plaque=box(2.0,0.46,0.09,woodD,0,3.14,b.d/2+0.15); g.add(plaque);
  // 门旁灯笼
  for(const s of [-1,1]){const lg=new THREE.Group();
    lg.add(box(0.05,0.34,0.05,woodD,0,0.28,0));
    const lamp=new THREE.Mesh(new THREE.SphereGeometry(0.21,12,10),
      _lanternM);
    lamp.scale.y=0.85;lamp.castShadow=true;lg.add(lamp);
    lg.add(box(0.2,0.06,0.2,woodD,0,0.2,0));lg.add(box(0.16,0.05,0.16,woodD,0,-0.2,0));
    lg.position.set(s*1.45,2.62,b.d/2+0.42);g.add(lg);}
  // 窗（木框+窗纸微光+细格栅，南北两面）
  for(const sz of [1,-1])for(const dx of [-b.w/4-0.45,b.w/4+0.45]){
    g.add(box(1.3,1.3,0.12,wood,dx,b.h*0.42,sz*(b.d/2+0.05)));
    g.add(box(1.1,1.1,0.13,_windowM,dx,b.h*0.42,sz*(b.d/2+0.06)));
    for(const gx of [-0.28,0,0.28])g.add(box(0.055,1.1,0.15,woodD,dx+gx,b.h*0.42,sz*(b.d/2+0.07)));
    for(const gy of [-0.28,0.28])g.add(box(1.1,0.055,0.15,woodD,dx,b.h*0.42+gy,sz*(b.d/2+0.07)));
    g.add(box(1.44,0.12,0.3,woodD,dx,b.h*0.42+0.72,sz*(b.d/2+0.12))); // 窗楣
    // 外挑窗台、承托牛腿与雨檐：给窗户增加真实厚度和投影层次。
    g.add(box(1.52,0.16,0.42,stoneM,dx,b.h*0.42-0.72,sz*(b.d/2+0.16)));
    for(const bx of [-0.48,0.48]){
      const support=box(0.14,0.32,0.24,woodD,dx+bx,b.h*0.42-0.88,sz*(b.d/2+0.18));
      support.rotation.z=bx<0?-0.18:0.18;g.add(support);
    }
    const hood=box(1.58,0.12,0.62,woodD,dx,b.h*0.42+0.84,sz*(b.d/2+0.22));
    hood.rotation.x=sz*0.08;g.add(hood);
    // 窗格内增加细分横档，避免远看成为单一发光方块。
    for(const gy of [-0.12,0.12])g.add(box(1.08,0.035,0.17,woodD,dx,b.h*0.42+gy,sz*(b.d/2+0.08)));
  }
  // 生活痕迹：柴堆/陶罐/竹筐（贴墙摆放，不挡入口与碰撞外扩）
  const side=b.id.length%2?1:-1;
  for(let i=0;i<6;i++){const log=new THREE.Mesh(new THREE.CylinderGeometry(0.11,0.11,1.15,8),texMat(TEX.wood,0xc0a888));
    log.rotation.z=Math.PI/2;log.position.set(side*(b.w/2-1.1),0.55+(i>3?0.24:0),b.d/2+0.62+((i%4)-1.5)*0.24);
    log.castShadow=true;g.add(log);}
  for(let i=0;i<3;i++){const jar=new THREE.Mesh(new THREE.SphereGeometry(0.3-i*0.05,12,10),mat(i?0x9a6a4e:0x7d6a58,0.75));
    jar.scale.y=0.92;jar.position.set(-side*(b.w/2-0.8-i*0.55),0.72,b.d/2+0.6);jar.castShadow=true;g.add(jar);
    const mouth=new THREE.Mesh(new THREE.CylinderGeometry(0.15,0.18,0.14,10),mat(0x6e5844,0.8));
    mouth.position.set(jar.position.x,1.02-i*0.04,b.d/2+0.6);g.add(mouth);}
  // 院落生活设施：按住户身份配置不同生产/生活物件，打破九栋房屋共用同一套柴堆陶罐的重复感。
  const yardWood=texMat(TEX.wood,0x92704e),yardCloth=texMat(TEX.plaster,0xd8c9a9);
  const yardStone=texMat(TEX.stone,0x9e9b8d),yardGreen=mat(0x718b4c,0.95);
  const front=b.d/2+2.25;
  if(b.id==='house_ahe'){
    // 采药女家：竹编晒药席、药草簸箕与小竹篮。
    const matFrame=box(2.25,0.10,1.45,yardWood,-b.w/2-1.25,0.55,front);
    matFrame.rotation.y=-0.12;g.add(matFrame);
    for(let k=0;k<7;k++){
      const herb=box(0.12,0.055,1.16,mat([0x77904d,0x8e9a58,0x9a8050][k%3]),-b.w/2-2.05+k*0.24,0.64,front);
      herb.rotation.y=(k%2?0.05:-0.05);g.add(herb);
    }
    for(let k=0;k<2;k++){
      const basket=new THREE.Mesh(new THREE.CylinderGeometry(0.22,0.16,0.36,10),mat(0xa9895a));
      basket.position.set(-b.w/2-0.45+k*0.52,0.48,front+0.45);g.add(basket);
    }
  } else if(b.id==='house_luchi'){
    // 少年住户：木桩练习架与落地木刀，形成生活/成长线索。
    const post=box(0.18,2.0,0.18,yardWood,b.w/2+1.25,1.05,front);
    g.add(post);
    g.add(box(1.25,0.14,0.14,yardWood,b.w/2+1.25,1.72,front));
    for(const side of [-1,1]){
      const brace=box(0.10,0.75,0.10,yardWood,b.w/2+1.25+side*0.42,1.28,front);
      brace.rotation.z=side*0.28;g.add(brace);
    }
    const practiceBlade=box(0.10,0.88,0.045,mat(0x8d795d),b.w/2+2.15,0.62,front+0.22);
    practiceBlade.rotation.z=-0.08;g.add(practiceBlade);
    g.add(box(0.22,0.08,0.12,yardWood,b.w/2+2.15,0.22,front+0.22));
  } else if(b.id==='house_1'||b.id==='house_3'){
    // 普通住户：晾衣竹竿与布衣，两个家庭使用不同配色和高度。
    const lineX=b.id==='house_1'?b.w/2+1.25:-b.w/2-1.25;
    for(const z of [front-0.65,front+0.65]){
      g.add(box(0.13,2.15,0.13,yardWood,lineX,1.12,z));
      g.add(box(0.13,2.15,0.13,yardWood,lineX+1.8,1.12,z));
      g.add(box(2.05,0.08,0.08,yardWood,lineX+0.9,2.12,z));
      for(let k=0;k<3;k++){
        const cloth=new THREE.Mesh(new THREE.PlaneGeometry(0.48,0.68),yardCloth.clone());
        cloth.material.color.setHex((k+(b.id==='house_3'?1:0))%2?0xb9c8c2:0xc9a58b);
        cloth.position.set(lineX+0.28+k*0.65,1.68,z);cloth.rotation.y=Math.PI/2;g.add(cloth);
      }
    }
  } else if(b.id==='house_2'){
    // 木匠/柴户：劈柴墩、木料与手斧。
    const stump=new THREE.Mesh(new THREE.CylinderGeometry(0.38,0.43,0.62,12),yardWood);
    stump.position.set(b.w/2+1.15,0.42,front);g.add(stump);
    for(let k=0;k<4;k++){
      const log=new THREE.Mesh(new THREE.CylinderGeometry(0.09,0.10,1.25,8),yardWood);
      log.rotation.z=Math.PI/2;log.position.set(b.w/2+1.8,0.22+k*0.18,front+0.55+k*0.12);g.add(log);
    }
    const axeHandle=new THREE.Mesh(new THREE.CylinderGeometry(0.025,0.03,0.72,8),yardWood);
    axeHandle.position.set(b.w/2+1.12,0.82,front+0.12);axeHandle.rotation.z=0.32;g.add(axeHandle);
    const axeHead=box(0.28,0.18,0.08,mat(0x777d80),b.w/2+1.25,1.12,front+0.12);g.add(axeHead);
  } else if(b.id==='house_4'||b.id==='house_5'){
    // 村民农户：谷筐、菜篓与石磨/水缸，形成农耕生活的视觉差异。
    const sideX=b.id==='house_4'?-1:1;
    for(let k=0;k<3;k++){
      const basket=new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.20,0.48,12),mat(0xa9895a));
      basket.position.set(sideX*(b.w/2+0.8+k*0.48),0.48,front+0.2);g.add(basket);
      for(let n=0;n<4;n++){
        const produce=new THREE.Mesh(new THREE.SphereGeometry(0.09,8,6),yardGreen);
        produce.position.set(sideX*(b.w/2+0.8+k*0.48)+(n-1.5)*0.09,0.78,front+0.2);
        produce.scale.set(1,0.7,0.8);g.add(produce);
      }
    }
    const vat=new THREE.Mesh(new THREE.CylinderGeometry(0.42,0.34,0.68,14),mat(0x7b8d91,0.55));
    vat.position.set(-sideX*(b.w/2+1.15),0.52,front+0.25);g.add(vat);
    const water=new THREE.Mesh(new THREE.CircleGeometry(0.34,16),mat(0x668f9a,0.3));
    water.rotation.x=-Math.PI/2;water.position.set(vat.position.x,0.88,vat.position.z);g.add(water);
  }
  const sign=makeLabel(b.name); sign.position.y=b.h+1.6; g.add(sign); debugLabels.push(sign);
  g.position.set(b.x,y,b.z); g.rotation.y=b.rot||0; scene.add(g);
  blobShadow(b.x,b.z,b.w*0.72,b.d*0.78,y+0.05);
}
// 篱笆（与碰撞线段同坐标）
{
  // 竹篱：疏密高低竹竿实例化+双横杆（与碰撞线段同坐标）
  const posts=[],dummy=new THREE.Object3D(),col=new THREE.Color();
  for(const f of SCENE.fences){
    const len=Math.hypot(f.x2-f.x1,f.z2-f.z1),ang=Math.atan2(f.x2-f.x1,f.z2-f.z1),n=Math.max(3,Math.round(len/0.42));
    for(let i=0;i<=n;i++){const t=i/n,x=f.x1+(f.x2-f.x1)*t,z=f.z1+(f.z2-f.z1)*t;
      posts.push({x,z,h:0.92+Math.sin(i*2.7)*0.1+rnd()*0.08,c:i%3});}
    for(const h of [0.4,0.8]){const rail=box(0.07,0.08,len,texMat(TEX.wood,0xc8b090),(f.x1+f.x2)/2,heightAt((f.x1+f.x2)/2,(f.z1+f.z2)/2)+h,(f.z1+f.z2)/2);
      rail.rotation.y=ang; scene.add(rail);}
  }
  const im=new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045,0.055,1,7),mat(0xffffff),posts.length);
  posts.forEach((t,i)=>{dummy.position.set(t.x,heightAt(t.x,t.z)+t.h/2,t.z);
    dummy.scale.set(1,t.h,1);dummy.rotation.set(0,0,0);dummy.updateMatrix();
    im.setMatrixAt(i,dummy.matrix);im.setColorAt(i,col.set([0x9a8a5c,0x8a7c50,0xa89468][t.c]));});
  im.castShadow=true;scene.add(im);
}
// ---- 植被/岩石 ----
const windMaterials=[];
{
  const {trees,rocks}=scatter();
  // 松：弯曲主干+三层错落树冠（实例色差）；竹：竿+叶簇；岩石：石纹+苔色差
  // 有机树冠：替代标准圆锥堆叠，形成不规则枝叶团块轮廓。
  function organicCanopy(radius,height,seed,detail=2){
    const geo=new THREE.IcosahedronGeometry(1,detail),p=geo.attributes.position;
    for(let i=0;i<p.count;i++){
      const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
      const n=1+0.10*Math.sin(x*8+seed)*Math.cos(z*7-seed*0.7)+0.055*Math.sin(y*13+seed*2);
      const taper=0.86+0.14*(y+1)*0.5;
      p.setXYZ(i,x*radius*n*taper,y*height*0.5*n,z*radius*n*taper);
    }
    geo.computeVertexNormals();return geo;
  }
  function windMaterial(color){
    const material=mat(color);
    material.onBeforeCompile=shader=>{
      shader.uniforms.uBreezeTime={value:0};
      shader.vertexShader=shader.vertexShader.replace(
        '#include <common>',
        '#include <common>\\nuniform float uBreezeTime;'
      );
      shader.vertexShader=shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
          float windHeight=max(0.0,position.y);
          float windPhase=uBreezeTime*1.15+position.x*0.7+position.z*0.45;
          #ifdef USE_INSTANCING
            windPhase+=instanceMatrix[3].x*0.19+instanceMatrix[3].z*0.13;
          #endif
          transformed.x+=sin(windPhase)*0.055*windHeight;
          transformed.z+=cos(windPhase*0.83)*0.026*windHeight;
        `
      );
      material.userData.windUniform=shader.uniforms.uBreezeTime;
    };
    material.customProgramCacheKey=()=> 'fc-wind-v1';
    windMaterials.push(material);
    return material;
  }
  function irregularRockGeometry(radius,seed){
    const geo=new THREE.IcosahedronGeometry(radius,2),p=geo.attributes.position;
    for(let i=0;i<p.count;i++){
      const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
      const n=1+0.17*Math.sin(x*7+seed)*Math.cos(z*5-seed)+0.08*Math.sin(y*11+seed*1.7);
      p.setXYZ(i,x*n,y*n*0.78,z*n*0.92);
    }
    geo.computeVertexNormals();return geo;
  }
  const trunkG=new THREE.CylinderGeometry(0.17,0.43,3.2,10,4),trunkM=texMat(TEX.wood,0x9a7c62);
  const pineG=organicCanopy(2.05,3.65,1.7),pineM=mat(0xffffff);
  const pine2G=organicCanopy(1.55,2.95,3.1);
  const pine3G=organicCanopy(1.12,2.35,5.4);
  const bamG=new THREE.CylinderGeometry(0.075,0.14,6.2,9,5),bamM=mat(0x6d9a5c);
  const leafG=organicCanopy(0.95,1.55,8.2,2);
  const pines=trees.filter(t=>t.kind==='pine'),bams=trees.filter(t=>t.kind==='bamboo'),broadleaf=trees.filter(t=>t.kind==='broadleaf');
  const dummy=new THREE.Object3D(),col=new THREE.Color();
  const mk=(geo,m,list,fn,colors)=>{const im=new THREE.InstancedMesh(geo,m,list.length);
    list.forEach((t,i)=>{fn(t);dummy.updateMatrix();im.setMatrixAt(i,dummy.matrix);
      if(colors)im.setColorAt(i,col.set(colors[i%colors.length]).offsetHSL(0,0,(rnd()-0.5)*0.05));});
    im.castShadow=true;if(im.instanceColor)im.instanceColor.needsUpdate=true;scene.add(im);return im;};
  const pineCols=[0x3d6b3e,0x47784a,0x35603a,0x527f4c];
  mk(trunkG,trunkM,pines,t=>{dummy.position.set(t.x,heightAt(t.x,t.z)+1.35*t.s,t.z);
    dummy.scale.setScalar(t.s);dummy.rotation.set(Math.sin(t.x)*0.05,0,Math.cos(t.z)*0.05);});
  mk(pineG,pineM,pines,t=>{dummy.position.set(t.x+Math.sin(t.z)*0.3*t.s,heightAt(t.x,t.z)+3.9*t.s,t.z);
    dummy.scale.set(t.s,t.s*0.92,t.s);dummy.rotation.set(0,t.x,0);},pineCols);
  mk(pine2G,pineM,pines,t=>{dummy.position.set(t.x-Math.cos(t.x)*0.25*t.s,heightAt(t.x,t.z)+5.5*t.s,t.z+0.2*t.s);
    dummy.scale.setScalar(t.s);dummy.rotation.set(0,t.z,0);},pineCols.slice().reverse());
  mk(pine3G,pineM,pines,t=>{dummy.position.set(t.x,heightAt(t.x,t.z)+7.0*t.s,t.z);
    dummy.scale.setScalar(t.s);dummy.rotation.set(0,t.x+t.z,0);},pineCols);
  const broad=pines.filter((t,i)=>i%3===0);
  const broadList=[];for(const t of broad){broadList.push({...t,dx:0,dy:5.2,r:1.5});
    broadList.push({...t,dx:0.9,dy:4.4,r:1.05});broadList.push({...t,dx:-0.9,dy:4.6,r:1.1});}
  mk(leafG,windMaterial(0xffffff),broadList,t=>{dummy.position.set(t.x+t.dx*t.s,heightAt(t.x,t.z)+t.dy*t.s,t.z);
    dummy.scale.set(t.s*t.r,t.s*t.r*0.78,t.s*t.r);dummy.rotation.set(0,t.x,0);},
    [0x5d8a4c,0x6d9a54,0x527e44,0x7aa85e]);
  mk(bamG,windMaterial(0x6d9a5c),bams,t=>{dummy.position.set(t.x,heightAt(t.x,t.z)+3.1*t.s,t.z);
    dummy.scale.setScalar(t.s);dummy.rotation.set(0.04,0,0.03);});
  // 阔叶乔木：独立于松林与竹丛，分叉树干、横向枝冠和不对称叶团，打破全图重复针叶轮廓。
  const broadTrunkG=new THREE.CylinderGeometry(0.20,0.48,3.8,11,5),broadTrunkM=texMat(TEX.wood,0x806044);
  const broadCrownG=organicCanopy(1.75,2.75,12.7,3),broadLeafG=organicCanopy(1.05,1.48,16.3,2);
  mk(broadTrunkG,broadTrunkM,broadleaf,t=>{dummy.position.set(t.x,heightAt(t.x,t.z)+1.65*t.s,t.z);dummy.scale.set(t.s,t.s*1.08,t.s);dummy.rotation.set(0.035*Math.sin(t.x),t.x*0.13,0.035*Math.cos(t.z));});
  const crownList=[];for(const t of broadleaf){crownList.push({...t,dx:0,dy:4.25,r:1.25});crownList.push({...t,dx:0.92,dy:3.95,r:0.82});crownList.push({...t,dx:-0.88,dy:4.12,r:0.88});crownList.push({...t,dx:0.18,dy:5.0,r:0.68});}
  mk(broadCrownG,windMaterial(0xffffff),crownList,t=>{dummy.position.set(t.x+t.dx*t.s,heightAt(t.x,t.z)+t.dy*t.s,t.z+Math.sin(t.dx*2)*0.28*t.s);dummy.scale.set(t.s*t.r,t.s*t.r*0.86,t.s*t.r);dummy.rotation.set(0,t.x*0.17+t.dx,0);},[0x648d4d,0x789d55,0x557b43,0x8aa95e,0x6f914b]);
  const branchList=[];for(const t of broadleaf)for(const side of [-1,1])branchList.push({...t,side});
  const branchG=new THREE.CylinderGeometry(0.075,0.12,1.65,7,2),branchM=texMat(TEX.wood,0x8d6b49);
  mk(branchG,branchM,branchList,t=>{dummy.position.set(t.x+t.side*0.56*t.s,heightAt(t.x,t.z)+3.25*t.s,t.z);dummy.scale.set(t.s,t.s,t.s);dummy.rotation.set(0,0,t.side*-0.78);});
  // 竹叶簇（每竿两簇，错落）
  const leafList=[];for(const t of bams){leafList.push({...t,dy:5.6,dx:0.3});leafList.push({...t,dy:4.6,dx:-0.35});}
  mk(leafG,windMaterial(0xffffff),leafList,t=>{dummy.position.set(t.x+t.dx*t.s,heightAt(t.x,t.z)+t.dy*t.s,t.z);
    dummy.scale.set(t.s*1.15,t.s*0.62,t.s*1.15);dummy.rotation.set(0,t.x*2,0);},[0x5d8f4e,0x6d9c58,0x527f46]);
  mk(irregularRockGeometry(0.9,4.6),texMat(TEX.stone,0xc2c6bc),rocks,t=>{
    dummy.position.set(t.x,heightAt(t.x,t.z)+0.32*t.s,t.z);
    dummy.scale.set(t.s,t.s*0.72,t.s*0.88);dummy.rotation.set(t.rot*0.3,t.rot,t.rot*0.2);},
    [0xb8bcb2,0xa8b09e,0xc4c2b4,0x9aa894]); // 苔色差
  for(const t of trees)blobShadow(t.x,t.z,2.1*t.s,2.1*t.s);
  // 近景草丛/野花点缀（村内道路两侧，实例化低成本）
  const tuftG=organicCanopy(0.3,0.62,2.4,1),tufts=[];
  for(let i=0;i<220;i++){const x=-58+rnd()*116,z=-58+rnd()*116;
    if(roadFactor(x,z)>0.35||Math.abs(x-SCENE.river.x)<7)continue;
    if(SCENE.buildings.some(b=>Math.abs(x-b.x)<b.w/2+1.4&&Math.abs(z-b.z)<b.d/2+1.4))continue;
    tufts.push({x,z,s:0.7+rnd()*0.9});}
  mk(tuftG,mat(0xffffff),tufts,t=>{dummy.position.set(t.x,heightAt(t.x,t.z)+0.24*t.s,t.z);
    dummy.scale.setScalar(t.s);dummy.rotation.set((rnd()-0.5)*0.2,rnd()*3,(rnd()-0.5)*0.2);},
    [0x6d9a52,0x7fa85e,0x5d8a48,0x93b468]);
  const flowerG=new THREE.SphereGeometry(0.09,7,6),flowers=[];
  for(let i=0;i<70;i++){const t=tufts[(rnd()*tufts.length)|0];if(t)flowers.push(t);}
  mk(flowerG,mat(0xffffff,0.6),flowers,t=>{dummy.position.set(t.x+0.2,heightAt(t.x,t.z)+0.52*t.s,t.z+0.15);
    dummy.scale.setScalar(1);dummy.rotation.set(0,0,0);},[0xe8c8d8,0xf2e2a0,0xd88a9a,0xf6f0e0]);

  // 灌木群落：圆叶灌丛、低矮铺展灌木、直立蕨丛三种轮廓；全部实例化以控制移动端绘制开销。
  const shrubSets=[[],[],[]];
  for(let i=0;i<150;i++){
    const x=-66+rnd()*132,z=-66+rnd()*132;
    if(roadFactor(x,z)>0.22||Math.abs(x-SCENE.river.x)<7.5)continue;
    if(SCENE.buildings.some(b=>Math.abs(x-b.x)<b.w/2+2.2&&Math.abs(z-b.z)<b.d/2+2.2))continue;
    if(SCENE.fields.some(f=>Math.abs(x-f.x)<f.w/2+1.5&&Math.abs(z-f.z)<f.d/2+1.5))continue;
    const kind=(rnd()*3)|0;
    shrubSets[kind].push({x,z,s:0.65+rnd()*0.8,rot:rnd()*Math.PI*2});
  }
  const shrubRoundG=organicCanopy(0.82,1.0,23.1,2);
  const shrubSpreadG=organicCanopy(1.0,0.62,29.4,2);
  const fernLeafG=organicCanopy(0.34,1.22,34.8,1);
  const shrubColors=[0x527c43,0x648c4b,0x769b52,0x456f3d,0x83a85b];
  mk(shrubRoundG,windMaterial(0xffffff),shrubSets[0],t=>{
    dummy.position.set(t.x,heightAt(t.x,t.z)+0.48*t.s,t.z);dummy.scale.set(t.s,t.s*0.9,t.s);
    dummy.rotation.set(0,t.rot,0);
  },shrubColors);
  mk(shrubSpreadG,windMaterial(0xffffff),shrubSets[1],t=>{
    dummy.position.set(t.x,heightAt(t.x,t.z)+0.28*t.s,t.z);dummy.scale.set(t.s*1.25,t.s*0.72,t.s);
    dummy.rotation.set(0,t.rot,0);
  },[0x5a8145,0x6f9650,0x789e57,0x4a713d]);
  // 蕨丛由多片倾斜叶片组成，形成不同于球形灌木的放射状剪影。
  const fernInstances=[];
  for(const t of shrubSets[2])for(let k=0;k<5;k++)fernInstances.push({...t,k});
  mk(fernLeafG,windMaterial(0xffffff),fernInstances,t=>{
    const a=t.rot+t.k*Math.PI*2/5;
    dummy.position.set(t.x+Math.cos(a)*0.22*t.s,heightAt(t.x,t.z)+0.52*t.s,t.z+Math.sin(a)*0.22*t.s);
    dummy.scale.set(t.s*0.62,t.s*0.82,t.s*0.5);dummy.rotation.set(Math.sin(a)*0.42,a,-Math.cos(a)*0.42);
  },[0x648c4c,0x789f59,0x527d43,0x83a85b]);
  // 少量浆果/野花色点只附着于灌木群落，避免大面积均匀撒点的塑料感。
  const berryG=new THREE.SphereGeometry(0.075,7,6),berries=[];
  for(const set of shrubSets)for(const t of set)if(rnd()<0.16)berries.push({...t,dx:(rnd()-0.5)*0.7,dy:0.55+rnd()*0.35,dz:(rnd()-0.5)*0.7});
  mk(berryG,mat(0xffffff,0.65),berries,t=>{
    dummy.position.set(t.x+t.dx*t.s,heightAt(t.x,t.z)+t.dy*t.s,t.z+t.dz*t.s);
    dummy.scale.set(1,1.25,1);dummy.rotation.set(0,0,0);
  },[0xb45c45,0xd19a54,0x8c9e52]);
}
// 静态几何合批：同父级同材质网格合并为1个drawcall（视觉不变，碰撞/导航数据独立不受影响）
function mergeStatic(group){
  for(const child of [...group.children]) if(child.isGroup) mergeStatic(child);
  const byKey=new Map();
  for(const child of [...group.children]){
    if(!child.isMesh||child.isInstancedMesh) continue;
    const k=child.material.uuid+'/'+child.castShadow+'/'+child.receiveShadow+'/'+child.renderOrder;
    if(!byKey.has(k))byKey.set(k,[]);
    byKey.get(k).push(child);
  }
  for(const meshes of byKey.values()){
    if(meshes.length<2) continue;
    const pos=[],nor=[],uv=[];
    for(const m of meshes){
      m.updateMatrix();
      let g=m.geometry.index?m.geometry.toNonIndexed():m.geometry.clone();
      g.applyMatrix4(m.matrix);
      const pa=g.attributes.position,na=g.attributes.normal,ua=g.attributes.uv;
      for(let i=0;i<pa.count;i++){
        pos.push(pa.getX(i),pa.getY(i),pa.getZ(i));
        nor.push(na?na.getX(i):0,na?na.getY(i):1,na?na.getZ(i):0);
        uv.push(ua?ua.getX(i):0,ua?ua.getY(i):0);
      }
      group.remove(m);
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    geo.setAttribute('normal',new THREE.Float32BufferAttribute(nor,3));
    geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    geo.computeBoundingSphere();
    const merged=new THREE.Mesh(geo,meshes[0].material);
    merged.castShadow=meshes[0].castShadow;merged.receiveShadow=meshes[0].receiveShadow;
    merged.renderOrder=meshes[0].renderOrder;
    group.add(merged);
  }
}
function escapeHtml(value){
  return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
// 命中特效只呈现已由服务端确认的结果，不参与任何战斗数值计算。
function spawnCombatImpact(kind, x, z){
  const color = kind === 'artifact' ? 0x83d9ff : 0xf4d18a;
  const group = new THREE.Group();
  group.position.set(x, heightAt(x,z) + 0.9, z);
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.28,0.045,6,24),
    new THREE.MeshBasicMaterial({color,transparent:true,opacity:0.9,depthWrite:false})
  );
  ring.rotation.x = Math.PI/2; group.add(ring);
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(0.16,8,6),
    new THREE.MeshBasicMaterial({color,transparent:true,opacity:0.85,depthWrite:false})
  );
  group.add(core); scene.add(group);
  const started = performance.now(), duration = 520;
  const tick = now => {
    const p = Math.min(1,(now-started)/duration);
    ring.scale.setScalar(0.8 + p*2.4);
    ring.material.opacity = 0.9*(1-p);
    core.scale.setScalar(1 + p*1.8);
    core.material.opacity = 0.85*(1-p);
    group.position.y += 0.001;
    if(p < 1) requestAnimationFrame(tick);
    else {
      scene.remove(group);
      ring.geometry.dispose(); ring.material.dispose();
      core.geometry.dispose(); core.material.dispose();
    }
  };
  requestAnimationFrame(tick);
}
function spawnCombatDamageNumber(amount, x, z, critical=false, target='monster') {
  const value = Math.max(0, Math.round(Number(amount) || 0));
  if (!value) return;
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 112;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 66px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 9; ctx.strokeStyle = 'rgba(30,20,16,.82)';
  ctx.fillStyle = target === 'player' ? '#ff9b8c' : critical ? '#ffe18a' : '#fff2dc';
  ctx.strokeText('-' + value, 128, 56); ctx.fillText('-' + value, 128, 56);
  const texture = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false}));
  sprite.position.set(x, heightAt(x,z) + 2.15, z);
  sprite.scale.set(1.7, 0.74, 1); scene.add(sprite);
  const start = performance.now(), duration = 850;
  const tick = now => {
    const p = Math.min(1, (now-start)/duration);
    sprite.position.y = heightAt(x,z) + 2.15 + p*1.05;
    sprite.material.opacity = p < 0.68 ? 1 : (1-p)/0.32;
    sprite.scale.set(1.7 + p*0.22, 0.74 + p*0.1, 1);
    if (p < 1) requestAnimationFrame(tick);
    else { scene.remove(sprite); texture.dispose(); sprite.material.dispose(); }
  };
  requestAnimationFrame(tick);
}
function makeNpcQuestMarker(){
  const c=document.createElement('canvas');c.width=256;c.height=72;
  const ctx=c.getContext('2d');
  const texture=new THREE.CanvasTexture(c);
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false}));
  sprite.scale.set(2.35,0.66,1);sprite.position.y=0;
  sprite.userData.setState=(label,tone)=>{
    ctx.clearRect(0,0,256,72);
    const palette={main:['rgba(113,65,32,.94)','#ffe8ad'],ready:['rgba(39,104,75,.94)','#e1ffed'],side:['rgba(53,79,111,.92)','#e4f0ff'],done:['rgba(75,75,75,.82)','#eeeeee']};
    const p=palette[tone]||palette.side;
    ctx.fillStyle='rgba(15,20,18,.28)';ctx.beginPath();ctx.roundRect(12,8,232,56,22);ctx.fill();
    ctx.fillStyle=p[0];ctx.beginPath();ctx.roundRect(8,4,232,56,22);ctx.fill();
    ctx.strokeStyle='rgba(255,244,216,.5)';ctx.lineWidth=2;ctx.stroke();
    ctx.fillStyle=p[1];ctx.font='bold 28px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(label,124,33,210);
    texture.needsUpdate=true;sprite.visible=!!label;
  };
  sprite.userData.setState('', 'side');
  return sprite;
}
function makeLabel(text){
  const c=document.createElement('canvas');c.width=256;c.height=64;
  const ctx=c.getContext('2d');ctx.font='bold 32px sans-serif';ctx.textAlign='center';
  ctx.fillStyle='rgba(24,36,28,0.55)';const w=ctx.measureText(text).width+28;
  ctx.beginPath();ctx.roundRect((256-w)/2,8,w,48,12);ctx.fill();
  ctx.fillStyle='#fff8e8';ctx.fillText(text,128,44);
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(c),transparent:true,depthTest:false}));
  sp.scale.set(4.2,1.05,1);return sp;
}
// ---- 人物 ----
finalizeBlobShadows();
mergeStatic(scene); // 全场景静态合批（建筑/桥/篱笆横杆/岸石/石灯/稻草人等）
const playerMesh=makeCharacter('player');
// 有正式资产配置时不合批临时人物：避免异步替换前 mergeStatic 已移除原始网格，导致回退或隐藏失效。
if(CHARACTER_ASSET_SPECS.player.url) attachCharacterAsset(playerMesh,CHARACTER_ASSET_SPECS.player,assetPipeline);
else mergeStatic(playerMesh.group);
scene.add(playerMesh.group);
const playerBlob=blobShadow(SCENE.spawn.x,SCENE.spawn.z,0.62,0.62); // 角色接触阴影随行
const npcMeshes=SCENE.npcs.map(n=>{
  const p=makeCharacter(n.person_id);
  const assetSpec=CHARACTER_ASSET_SPECS[n.person_id]||CHARACTER_ASSET_SPECS.villager;
  if(assetSpec?.url) attachCharacterAsset(p,assetSpec,assetPipeline);
  else mergeStatic(p.group);
  p.group.position.set(n.x,heightAt(n.x,n.z),n.z); p.group.rotation.y=n.heading;
  const label=makeLabel(n.name); label.position.y=p.spec.height+0.55; label.scale.set(2.6,0.65,1);
  const questMarker=makeNpcQuestMarker();questMarker.position.y=p.spec.height+1.35;p.group.add(questMarker);
  p.group.add(label); debugLabels.push(label); scene.add(p.group);
  return {...p,def:n,questMarker};
});

// ---- 状态与输入（手机摇杆为主：左半屏触摸唤出液态玻璃小摇杆，松手隐藏；默认奔跑无奔跑键）----
const player={x:SCENE.spawn.x,z:SCENE.spawn.z,y:0,heading:SCENE.spawn.heading,speed:0,moving:false,running:false};
player.y=heightAt(player.x,player.z);

/* ---- 渡劫3D演出：轻量程序化雷云/雷环/闪电，不改变服务端结算 ---- */
const tribFx = { active:false, time:0, flash:0, strike:0, intensity:1, group:new THREE.Group(), bolts:[], cloud:[], rings:[], glow:null, palette:0x78bce8, layers:3 };
const TRIB_PALETTES = {
  1:{sky:0x718b9c,fog:0x829eaa,cloud:0x354b56,bolt:0x9ceaff,ring:0x8de7f5},
  2:{sky:0x65778b,fog:0x718398,cloud:0x263447,bolt:0xa9e5ff,ring:0x78bce8},
  3:{sky:0x625d83,fog:0x77709a,cloud:0x302b50,bolt:0xb8a4ff,ring:0xa99aff},
  4:{sky:0x554b70,fog:0x6c5e87,cloud:0x29233f,bolt:0xe0a8ff,ring:0xd19bff},
  5:{sky:0x65434c,fog:0x80545c,cloud:0x3e2735,bolt:0xffc1a0,ring:0xffa47f},
  6:{sky:0x394e69,fog:0x526d8c,cloud:0x1c304b,bolt:0x91c9ff,ring:0x7bb7ff},
  7:{sky:0x665b39,fog:0x88764b,cloud:0x40361e,bolt:0xffdf8a,ring:0xffd36e},
  8:{sky:0x493c68,fog:0x625185,cloud:0x29213f,bolt:0xd3b0ff,ring:0xb79aff},
  9:{sky:0x3d4c62,fog:0x5d7188,cloud:0x202b3b,bolt:0xffffff,ring:0xd7edff}
};
function initTribulationVisuals() {
  if (tribFx.group.parent) return;
  scene.add(tribFx.group);
  tribFx.glow=new THREE.PointLight(0x80cfff,0,28,2);tribFx.glow.position.set(0,4,0);tribFx.group.add(tribFx.glow);
  tribFx.group.visible=false;
}
function configureTribulationVisual(presentation={},target=2) {
  initTribulationVisuals();
  const palette=TRIB_PALETTES[Math.max(1,Math.min(9,Number(target)||2))]||TRIB_PALETTES[2];
  tribFx.palette=palette;
  const cloudLayers=Math.max(2,Math.min(8,Number(presentation.cloudLayers)||3));
  const ringCount=Math.max(1,Math.min(7,Number(presentation.rings)||1));
  while(tribFx.cloud.length<cloudLayers*3){
    const m=new THREE.Mesh(new THREE.IcosahedronGeometry(1,1),new THREE.MeshStandardMaterial({color:palette.cloud,roughness:1,transparent:true,opacity:0.82,flatShading:true}));
    tribFx.group.add(m);tribFx.cloud.push(m);
  }
  tribFx.cloud.forEach((m,i)=>{
    const layer=Math.floor(i/3),slot=i%3,a=(slot/3)*Math.PI*2+layer*0.22;
    m.visible=layer<cloudLayers;
    m.scale.set(2.1+(slot%2)*0.55+layer*0.35,0.52+layer*0.1,1.25+layer*0.25);
    m.position.set(Math.cos(a)*(3.0+layer*0.85),6.7+layer*0.95+Math.sin(i*1.7)*0.28,Math.sin(a)*(3.0+layer*0.85));
    m.material.color.setHex(palette.cloud);
  });
  while(tribFx.rings.length<ringCount){
    const idx=tribFx.rings.length;
    const ring=new THREE.Mesh(new THREE.TorusGeometry(2.65+idx*0.92,0.055+idx*0.006,8,64),new THREE.MeshBasicMaterial({color:palette.ring,transparent:true,opacity:0.65-idx*0.035}));
    ring.rotation.x=Math.PI/2;ring.position.y=0.1+idx*0.025;tribFx.group.add(ring);tribFx.rings.push(ring);
  }
  tribFx.rings.forEach((r,i)=>{r.visible=i<ringCount;r.material.color.setHex(palette.ring);});
  tribFx.layers=cloudLayers;
}
function startTribulationVisual(intensityPct=100,presentation={},target=2) {
  initTribulationVisuals();configureTribulationVisual(presentation,target);
  tribFx.active=true;tribFx.time=0;tribFx.flash=0;tribFx.strike=0;
  tribFx.intensity=Math.max(0.75,Math.min(1.25,(Number(intensityPct)||100)/100));
  tribFx.group.visible=true;tribFx.group.position.set(player.x,player.y,player.z);
  scene.background=new THREE.Color(tribFx.palette.sky);
  scene.fog.color.set(tribFx.palette.fog);scene.fog.near=36;scene.fog.far=125+tribFx.layers*7;
  tribFx.glow.color.setHex(tribFx.palette.bolt);tribFx.glow.intensity=0.35;
}
function strikeTribulationVisual(critical=false) {
  initTribulationVisuals();
  tribFx.active=true;tribFx.group.visible=true;tribFx.strike=0.42;tribFx.flash=critical?1.9:1.25;
  tribFx.group.position.set(player.x,player.y,player.z);
  for(const old of tribFx.bolts){tribFx.group.remove(old);old.geometry.dispose();old.material.dispose();}
  tribFx.bolts=[];
  const pts=[];let x=(Math.random()-0.5)*1.8,z=(Math.random()-0.5)*1.8;
  pts.push(new THREE.Vector3(x,10+tribFx.layers*0.45,z));
  for(let i=0;i<6+Math.floor(tribFx.layers/2);i++){x+=(Math.random()-0.5)*1.35;z+=(Math.random()-0.5)*1.35;pts.push(new THREE.Vector3(x,9+tribFx.layers*0.45-i*1.45,z));}
  const bolt=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:critical?0xffffff:tribFx.palette.bolt,transparent:true,opacity:1}));
  tribFx.group.add(bolt);tribFx.bolts.push(bolt);
  const branchPts=[pts[2],new THREE.Vector3(pts[2].x+1.5,pts[2].y-1.0,pts[2].z+0.8),new THREE.Vector3(pts[2].x+2.0,pts[2].y-2.3,pts[2].z+0.2)];
  const branch=new THREE.Line(new THREE.BufferGeometry().setFromPoints(branchPts),new THREE.LineBasicMaterial({color:tribFx.palette.ring,transparent:true,opacity:0.9}));
  tribFx.group.add(branch);tribFx.bolts.push(branch);
}
function endTribulationVisual() {
  tribFx.active=false;tribFx.flash=0;tribFx.strike=0;
  if(tribFx.group)tribFx.group.visible=false;
  scene.background=new THREE.Color(0xa8c8dd);scene.fog.color.set(0xbcd2de);scene.fog.near=80;scene.fog.far=240;
}
function updateTribulationVisual(dt,now) {
  if(!tribFx.active)return;
  tribFx.time+=dt;tribFx.group.position.set(player.x,player.y,player.z);
  tribFx.group.rotation.y=Math.sin(tribFx.time*0.18)*0.06;
  for(let i=0;i<tribFx.cloud.length;i++){const m=tribFx.cloud[i];if(m.visible){const layer=Math.floor(i/3);m.position.y=6.7+layer*0.95+Math.sin(tribFx.time*0.7+i)*0.28;}}
  for(let i=0;i<tribFx.rings.length;i++){const r=tribFx.rings[i];if(r.visible){r.rotation.z=tribFx.time*(i%2? -0.2:0.28);r.material.opacity=0.4+Math.sin(tribFx.time*2+i)*0.12;}}
  tribFx.flash=Math.max(0,tribFx.flash-dt*5.5);tribFx.strike=Math.max(0,tribFx.strike-dt);
  if(tribFx.glow)tribFx.glow.intensity=tribFx.flash*2.2;
  for(const b of tribFx.bolts)b.material.opacity=Math.max(0,tribFx.strike*2.4);
  if(!tribFx.strike){for(const b of tribFx.bolts){tribFx.group.remove(b);b.geometry.dispose();b.material.dispose();}tribFx.bolts=[];}
}

let camYaw=0,camPitch=0.42,camDist=8.5,prevHeading=player.heading;
const keys={};
addEventListener('keydown',e=>{
  if(e.code==='Backquote')return;
  if(e.code==='Space')e.preventDefault();
  if(e.repeat && (e.code==='KeyE'||e.code==='Enter'||e.code==='Escape'))return;
  if(e.code==='Escape'){closeDialogue();return;}
  if(dialogueOpen || battleState){keys[e.code]=false;return;}
  keys[e.code]=true;
  if(e.code==='KeyE'||e.code==='Enter')tryInteract();
});
addEventListener('keyup',e=>keys[e.code]=false);
const joy={x:0,y:0,mag:0,active:false,id:null,ox:0,oy:0};
const dirInput={x:0,y:0};
const joyEl=document.getElementById('joy'),knob=document.getElementById('knob');
const JOY_R=48;
function joyUpdate(e){
  if(!joy.active||e.pointerId!==joy.id)return;
  let dx=(e.clientX-joy.ox)/JOY_R,dy=(e.clientY-joy.oy)/JOY_R;
  const l=Math.hypot(dx,dy);if(l>1){dx/=l;dy/=l;}
  joy.x=dx;joy.y=dy;joy.mag=Math.min(1,l);
  knob.style.transform=`translate(calc(-50% + ${dx*36}px),calc(-50% + ${dy*36}px))`;
}
function joyEnd(e){
  if(!joy.active||e.pointerId!==joy.id)return;
  joy.active=false;joy.id=null;joy.x=joy.y=joy.mag=0;
  knob.style.transform='translate(-50%,-50%)';
}
joyEl.addEventListener('pointerdown',e=>{
  if(dialogueOpen)return;
  e.preventDefault();e.stopPropagation();joy.active=true;joy.id=e.pointerId;
  const r=joyEl.getBoundingClientRect();joy.ox=r.left+r.width/2;joy.oy=r.top+r.height/2;
  joyUpdate(e);joyEl.setPointerCapture?.(e.pointerId);
});
addEventListener('pointermove',joyUpdate);
addEventListener('pointerup',joyEnd);addEventListener('pointercancel',joyEnd);
const dirButtons=[...document.querySelectorAll('#directionPad button')];
const activeDirs=new Map();
function refreshDir(){
  dirInput.x=0;dirInput.y=0;
  for(const v of activeDirs.values()){dirInput.x+=v.x;dirInput.y+=v.y;}
  const n=Math.hypot(dirInput.x,dirInput.y);if(n>1){dirInput.x/=n;dirInput.y/=n;}
}
dirButtons.forEach(btn=>{
  const press=e=>{e.preventDefault();e.stopPropagation();btn.classList.add('active');
    activeDirs.set(e.pointerId,{x:+btn.dataset.x,y:+btn.dataset.y});refreshDir();btn.setPointerCapture?.(e.pointerId);};
  const release=e=>{activeDirs.delete(e.pointerId);btn.classList.remove('active');refreshDir();};
  btn.addEventListener('pointerdown',press);btn.addEventListener('pointerup',release);
  btn.addEventListener('pointercancel',release);btn.addEventListener('lostpointercapture',release);
});
let drag=null;
renderer.domElement.addEventListener('pointerdown',e=>{
  if(dialogueOpen)return;
  if(e.pointerType==='mouse'||e.target===renderer.domElement)drag={x:e.clientX,y:e.clientY,id:e.pointerId};
});
addEventListener('pointermove',e=>{
  if(drag&&e.pointerId===drag.id){
    // 右滑时镜头向右转，画面跟随手指方向，不再反向
    camYaw+=(e.clientX-drag.x)*0.005;
    camPitch+=(e.clientY-drag.y)*0.004;
    camPitch=Math.max(-0.15,Math.min(1.15,camPitch));drag={x:e.clientX,y:e.clientY,id:e.pointerId};
  }
});
const endDrag=e=>{if(drag&&e.pointerId===drag.id)drag=null;};
addEventListener('pointerup',endDrag);addEventListener('pointercancel',endDrag);
addEventListener('wheel',e=>{camDist=Math.max(3.5,Math.min(16,camDist+e.deltaY*0.01));},{passive:true});

// ---- NPC交互弹窗（东方幻想风格，关闭回场景；远距明示原因）----
let dialogueOpen=false,talkingId=null;
const promptEl=document.getElementById('prompt'),dlgEl=document.getElementById('dialogue');
function tryInteract(){
  if(dialogueOpen){closeDialogue();return;}
  const st=interactionState(player);
  if(!st.canInteract){ showToast(st.reason); return; }
  const t=st.target;
  if(t.kind==='npc' && storyState){ const task=storyState.tasks.find(v=>['active','ready','available'].includes(v.state)&&v.objective?.target?.person_id===t.id);
    if(task){ pendingArrivalTask=task.task_id; confirmArrivalInteract(); return; } }
  if(t.kind==='npc' && token && characterId){ openNpcTopicMenu(t.id,t.name); return; }
  const d=t.kind==='npc'?DIALOGUES[t.id]:t.dialogue;
  resetWorldInput(); dialogueOpen=true; talkingId=t.kind==='npc'?t.id:null;
  document.getElementById('dlgTitle').textContent=d.title;
  document.getElementById('dlgBody').innerHTML=d.lines.map(l=>`<p>「${escapeHtml(l)}」</p>`).join('')+`<p class="note">${escapeHtml(d.note)}</p>`;
  dlgEl.classList.add('show'); promptEl.classList.remove('show');
}
function resetWorldInput(){
  for (const k of Object.keys(keys)) keys[k]=false;
  joy.active=false; joy.id=null; joy.x=joy.y=joy.mag=0;
  knob.style.transform='translate(-50%,-50%)';
  activeDirs.clear(); dirInput.x=dirInput.y=0;
  dirButtons.forEach(btn=>btn.classList.remove('active'));
  drag=null;
}
function closeDialogue(){ if(!dialogueOpen)return; dialogueOpen=false;talkingId=null;dlgEl.classList.remove('show'); resetWorldInput(); }
document.getElementById('dlgClose').addEventListener('click',closeDialogue);
promptEl.addEventListener('click',()=>{ if (nearestMonster && nearestMonster.data.dist < 7 && !battleState) showEncounter(nearestMonster.data); else if (pendingArrivalTask) confirmArrivalInteract(); else tryInteract(); });
let toastTimer=0;
function showToast(msg){const el=document.getElementById('toast');el.textContent=msg;el.classList.add('show');
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),2200);}


// ---- 第三步：任务栏/自动赶路/途中事件/到达确认/阿禾分支 ----
const travel = new TravelController();
let storyState = null, storyMeta = null, checkpointIndex = 0, travelId = null, pendingArrivalTask = null;
const taskListEl = document.getElementById('taskList'), travelBarEl = document.getElementById('travelbar');
const CAT = { mainline:'主线', side:'支线', commission:'委托' };
async function api(path, body) {
  let r;
  try {
    r = await fetch(API_CFG.apiUrl(path), { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type':'application/json',
        ...(API_CFG.publishableKey ? { apikey: API_CFG.publishableKey } : {}),
        ...(token ? { Authorization:'Bearer '+token } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    const c = classifyFetchError(e);
    return { status: 0, j: { ok:false, error:c.message, errorKind:c.kind } };
  }
  return { status: r.status, j: await r.json().catch(() => ({})) };
}
async function openNpcTopicMenu(personId, npcName) {
  if (!token || !characterId) { showToast('请先登录并选择角色'); return; }
  const result = await api('/dialogue', { characterId, npc:personId, op:'topics' });
  if (!result.j?.ok || !Array.isArray(result.j.topics)) {
    showToast(result.j?.error || '人物话题读取失败');
    return;
  }
  const topics = result.j.topics;
  const available = topics.filter(topic => topic.available);
  const locked = topics.filter(topic => !topic.available);
  const lockedHtml = locked.length
    ? '<details class="topic-locked"><summary>尚未解锁的话题（' + locked.length + '）</summary><ul>' +
      locked.map(topic => '<li>' + escapeHtml(topic.title) + '：' + escapeHtml(topic.reason || '条件未满足') + '</li>').join('') +
      '</ul></details>'
    : '';
  const relation = escapeHtml(result.j.relationshipStage || '陌路');
  const body = '<p>与' + escapeHtml(npcName || result.j.npc?.name || '此人') + '的关系：' + relation + '。</p>' +
    '<p class="note">选择一个话题交谈。人物记忆只包含此角色亲历或 NPC 实际目击的事情。</p>' + lockedHtml;
  const choices = available.map(topic => ({ choice_id:topic.id, text:topic.title }));
  choices.push({ choice_id:'close', text:'暂时告辞' });
  openChoiceDialogue(npcName || '人物交谈', body, choices, async topicId => {
    if (topicId === 'close') { closeDialogue(); return; }
    const reply = await api('/dialogue', { characterId, npc:personId, topic:topicId });
    if (!reply.j?.ok) {
      closeDialogue();
      showToast(reply.j?.error || '交谈未能完成');
      return;
    }
    const line = reply.j.line || reply.j.textEntry?.text || '【文本待补】';
    const provenance = reply.j.memoryProvenance;
    const memory = reply.j.memoryLine
      ? '<p class="note">' + escapeHtml(provenance?.label || '共同经历') + '：' + escapeHtml(reply.j.memoryLine) +
        (provenance ? '（可信度约' + Math.round((provenance.confidence ?? 1) * 100) + '%；' + escapeHtml(provenance.evidence || '') + '）' : '') + '</p>'
      : '';
    const relationLine = '<p class="note">关系阶段：' + escapeHtml(reply.j.relationshipStage || '陌路') +
      (reply.j.settled ? ' · 本次深谈已结算' : ' · 此话题此前已结算') + '</p>';
    closeDialogue();
    openChoiceDialogue(npcName || '人物交谈', '<p>「' + escapeHtml(line) + '」</p>' + memory + relationLine,
      [{ choice_id:'back', text:'继续选择话题' }, { choice_id:'close', text:'结束交谈' }],
      async action => {
        closeDialogue();
        if (action === 'back') await openNpcTopicMenu(personId, npcName);
      });
  });
}
async function loadStory() {
  // 每次重新读取前先清空旧角色状态，避免切换账号/角色时短暂显示上一个存档。
  storyState = null;
  if (characterStage === 'dead') { taskListEl.innerHTML = '<div class="task-list-label">此世已终结，请完成轮回后再继续。</div>'; taskListEl.style.display='block'; return; }
  if (characterStage === 'childhood') { storyState=null; taskListEl.innerHTML = '<div class="task-list-label">童年剧情进行中，完成三幕后开启正式任务。</div>'; taskListEl.style.display='block'; return; }
  const m = await api('/story/meta');
  if (!Array.isArray(m.j?.tasks)) {
    storyMeta = null;
    taskListEl.innerHTML = '<div class="task-list-label">任务资料暂不可用，请稍后重试。</div>';
    taskListEl.style.display = 'block';
    showToast(m.j?.error || '任务资料加载失败');
    return;
  }
  storyMeta = m.j;
  if (token && !characterId) {
    taskListEl.innerHTML = '<div class="task-list-label">当前账号未能确认有效角色，已停止读取任务；请返回角色选择重新进入。</div>';
    taskListEl.style.display = 'block';
    showToast('角色身份未确认，未加载游客任务');
    return;
  }
  if (token && characterId) {
    const r = await api(`/story?characterId=${encodeURIComponent(characterId)}`);
    if (!r.j?.ok || !r.j?.story || !Array.isArray(r.j.story.tasks)) {
      taskListEl.innerHTML = '<div class="task-list-label">角色任务存档读取失败，未切换到游客数据。</div>';
      taskListEl.style.display = 'block';
      showToast(r.j?.error || '角色任务读取失败');
      return;
    }
    storyState = r.j.story;
  } else { // 只有真正未登录的访客才使用本地演示状态。
    storyState = { guest: true, tasks: storyMeta.tasks.map(t => ({ ...t, objective:t.objectives?.[0], state: t.task_id==='task_main_yaoshi_report'||t.task_id==='task_main_bridge_alt' ? 'locked' : 'available', progress: 0 })) };
  }
  renderTasks(); taskListEl.style.display='block'; document.getElementById('taskToggle').textContent='收起';
}
function renderTasks() {
  if (!storyState || !Array.isArray(storyState.tasks)) return;
  const show = storyState.tasks.filter(t => t && t.state !== 'locked');
  // 主线优先于支线与委托；同类型优先处理已激活/待交付任务。
  const categoryRank = { mainline:0, side:1, commission:2 };
  const stateRank = { ready:0, active:1, available:2 };
  const actionable = show.filter(t =>
    ['active','ready','available'].includes(t.state) &&
    Number.isFinite(t.objective?.target?.x) &&
    Number.isFinite(t.objective?.target?.z) &&
    Number.isFinite(t.objective?.target?.radius) &&
    t.objective.target.radius > 0
  );
  actionable.sort((a,b) =>
    (categoryRank[a.category] ?? 9) - (categoryRank[b.category] ?? 9) ||
    (stateRank[a.state] ?? 9) - (stateRank[b.state] ?? 9)
  );
  const current = actionable[0] || null;
  const taskRows = show.map(t => {
    const done = t.state === 'completed';
    const target = t.objective?.target;
    const validTarget = Number.isFinite(target?.x) && Number.isFinite(target?.z);
    const dist = validTarget ? Math.hypot(player.x - target.x, player.z - target.z) : null;
    const stateLabel = done ? '已完成' :
      t.state === 'ready' ? '待交付' :
      t.state === 'active' ? '进行中' :
      t.state === 'available' ? '可接取' : '暂不可用';
    const description = done ? '已完成' :
      (t.objective?.text || t.summary || '目标资料暂缺') +
      (dist === null ? '' : ` · 约${dist.toFixed(0)}米`);
    return `<div class="task ${done?'done':''}" data-task="${escapeHtml(t.task_id)}">
      <span class="cat">${escapeHtml(CAT[t.category]||t.category||'探索')} · ${escapeHtml(stateLabel)}</span><b>${escapeHtml(t.title||'未命名任务')}</b>${done?' ✓':''}
      <div class="obj">${escapeHtml(description)}</div></div>`;
  }).join('');
  taskListEl.innerHTML = (current
    ? `<div class="task-current"><div class="task-current-kicker">当前指引 · ${escapeHtml(CAT[current.category]||'探索')}</div><b>${escapeHtml(current.title||'当前任务')}</b><div class="task-current-desc">${escapeHtml(current.objective.text||'前往目标地点')}</div><div class="task-current-distance">距离目标约 ${Math.hypot(player.x-current.objective.target.x,player.z-current.objective.target.z).toFixed(0)} 米</div><button class="task task-go" data-task="${current.task_id}" type="button">前往任务地点 ›</button></div>`
    : '<div class="task-current"><b>当前没有可前往的任务</b><div class="task-current-desc">可继续探索附近人物与场景，等待新的任务指引。</div></div>') +
    '<div class="task-list-label">任务记录</div>' + (taskRows || '暂无任务');
  taskListEl.querySelectorAll('.task[data-task]').forEach(el =>
    el.addEventListener('click', () => startTravel(el.dataset.task)));
  // 将当前角色存档中的任务状态映射到对应NPC头顶标记；不依赖额外后端字段。
  const byPerson=new Map();
  for(const task of storyState.tasks){
    const personId=task?.objective?.target?.person_id;
    if(!personId)continue;
    const prev=byPerson.get(personId);
    const rank={ready:0,active:1,available:2,completed:3,locked:4};
    if(!prev||(rank[task.state]??9)<(rank[prev.state]??9))byPerson.set(personId,task);
  }
  for(const npc of npcMeshes){
    const task=byPerson.get(npc.def.person_id);
    if(!task){npc.questMarker.userData.setState('','side');continue;}
    if(task.state==='completed'){npc.questMarker.userData.setState('已完成','done');continue;}
    if(task.state==='locked'){npc.questMarker.userData.setState('尚未解锁','side');continue;}
    const label=task.state==='ready'?'待交付':task.state==='active'?'主线目标':'可接任务';
    npc.questMarker.userData.setState(label,task.state==='ready'?'ready':task.category==='mainline'?'main':'side');
  }
}
const taskbarEl = document.getElementById('taskbar');
taskbarEl.classList.add('is-collapsed');
document.getElementById('taskToggle').textContent = '展开';
document.getElementById('taskToggle').parentElement.addEventListener('click', () => {
  const collapsed = taskbarEl.classList.toggle('is-collapsed');
  document.getElementById('taskToggle').textContent = collapsed ? '展开' : '收起';
  document.getElementById('taskToggle').setAttribute('aria-expanded', String(!collapsed));
});
function showTravelBar(text) {
  travelBarEl.style.display = 'block';
  travelBarEl.innerHTML = `${escapeHtml(text)} <button id="travelCancel">取消赶路</button>`;
  document.getElementById('travelCancel').addEventListener('click', async () => {
    travel.cancel(); travelBarEl.style.display = 'none'; showToast('已取消赶路，恢复手动控制');
    if (token && characterId) await api('/story/travel', { characterId, op:'cancel' });
  });
}
let travelStartPending = false;
async function startTravel(taskId) {
  if (travelStartPending) { showToast('正在确认赶路请求，请稍候'); return; }
  const task = storyState?.tasks?.find(t => t.task_id === taskId);
  if (!task || !['active','ready','available'].includes(task.state)) { showToast('该任务当前不可赶路'); return; }
  const target = task.objective?.target;
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z) ||
      !Number.isFinite(target.radius) || target.radius <= 0) {
    showToast('任务目标资料不完整，暂时无法规划路线'); return;
  }
  if (dialogueOpen || battleState) return;
  const route = travel.plan(task, player);
  if (!route.ok) { showToast(route.reason || '路线不可达'); return; }
  // 登录状态下先暂停本地自动移动，等待服务端确认后再启动。
  if (token && characterId) travel.set('PAUSED', '等待服务端确认赶路');
  const requestTravelId = 'travel_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  travelId = requestTravelId;
  checkpointIndex = 0;
  travelStartPending = true;
  showTravelBar('正在确认路线…');
  try {
    if (token && characterId) {
      const res = await api('/story/travel', { characterId, op:'start', task_id: taskId, travel_id: requestTravelId,
        requestId: 'travel_start_' + requestTravelId,
        x: player.x, z: player.z, place_id: SCENE.place_id, path_length: Math.round(route.length) });
      if (travelId !== requestTravelId) return;
      if (!res.j?.ok) {
        travel.cancel(); travelBarEl.style.display='none';
        showToast(res.j?.error || '服务端未确认赶路，已停止自动移动'); return;
      }
    }
    if (travelId !== requestTravelId) return;
    // 登录角色必须先获得服务端确认，再正式开始自动移动。
    travel.set('TRAVELING', '路线已确认');
    showTravelBar(`前往「${task.title}」约${route.length.toFixed(0)}米`);
    showToast('自动赶路中，摇杆/按键可随时接管');
  } catch (err) {
    if (travelId === requestTravelId) {
      travel.cancel(); travelBarEl.style.display='none';
      showToast('赶路请求异常，已停止自动移动');
    }
    console.error('travel start failed', err);
  } finally {
    if (travelId === requestTravelId) travelStartPending = false;
  }
}
async function interruptTravel(reason) {
  if (travel.state !== 'TRAVELING') return;
  travel.interrupt(reason);
  showTravelBar('已接管控制，点任务可重新赶路');
  if (token && characterId) await api('/story/travel', { characterId, op:'pause' });
}
let checkpointPending = false;
async function onCheckpoint() {
  if (checkpointPending) return;
  travel.checkpointDone();
  if (!token || !characterId) return; // 游客不触发服务端事件
  checkpointPending = true;
  const currentTravelId = travelId;
  const currentCheckpoint = checkpointIndex + 1;
  checkpointIndex = currentCheckpoint;
  try {
    const r = await api('/story/event', { characterId, travel_id: currentTravelId, checkpoint_index: currentCheckpoint,
      requestId: 'checkpoint_' + currentTravelId + '_' + currentCheckpoint,
      x: +player.x.toFixed(2), z: +player.z.toFixed(2), place_id: SCENE.place_id });
    if (travelId !== currentTravelId) return;
    if (!r.j?.ok) {
      travel.interrupt('途中事件校验失败');
      showTravelBar('途中事件请求未确认，自动赶路已暂停');
      await api('/story/travel', { characterId, op:'pause', travel_id: currentTravelId });
      showToast(r.j?.error || '途中事件未获服务端确认，已暂停赶路');
      return;
    }
    if (r.j.event) {
      travel.interrupt('途中事件');
      showRoadEvent(r.j.event);
    }
    if (r.j.story) { storyState = r.j.story; renderTasks(); }
  } catch (err) {
    if (travelId === currentTravelId) {
      travel.interrupt('途中事件请求异常');
      showTravelBar('途中事件请求异常，自动赶路已暂停');
      showToast('途中事件未能确认，已暂停赶路');
    }
    console.error('travel checkpoint failed', err);
  } finally {
    checkpointPending = false;
  }
}
function openChoiceDialogue(title, bodyHtml, choices, onChoice) {
  resetWorldInput(); dialogueOpen = true;
  document.getElementById('dlgTitle').textContent = title;
  document.getElementById('dlgBody').innerHTML = bodyHtml +
    choices.map(c => `<button class="choicebtn" data-choice="${escapeHtml(c.choice_id)}">${escapeHtml(c.text)}</button>`).join('');
  dlgEl.classList.add('show'); promptEl.classList.remove('show');
  // 同一弹窗只允许提交一次，防止连续点击造成重复结算/重复请求。
  let choosing = false;
  const buttons = [...dlgEl.querySelectorAll('.choicebtn')];
  buttons.forEach(b => b.addEventListener('click', async () => {
    if (choosing) return;
    choosing = true;
    buttons.forEach(btn => { btn.disabled = true; });
    try {
      await onChoice(b.dataset.choice);
    } catch (err) {
      choosing = false;
      buttons.forEach(btn => { btn.disabled = false; });
      showToast('操作未完成，请重试');
      console.error('dialogue choice failed', err);
    }
  }));
}
function showRoadEvent(ev) {
  showToast('途中：' + ev.title);
  const resumeTaskId = travel.task?.task_id || null;
  openChoiceDialogue(ev.title, `<p>${escapeHtml(ev.scene)}</p>`, ev.choices, async (choiceId) => {
    const r = await api('/story/event', { characterId, op:'resolve', choice_id: choiceId,
      requestId: 'road_' + travelId + '_' + checkpointIndex });
    if (!r.j?.ok) {
      closeDialogue();
      showToast(r.j?.error || '途中事件处理失败，赶路已暂停');
      return;
    }
    closeDialogue();
    showToast(r.j.result_text || '已处理');
    if (r.j.story) { storyState = r.j.story; renderTasks(); }
    // 只有服务端返回的最新任务仍可执行时才恢复赶路，避免追踪已完成/锁定任务。
    const next = storyState?.tasks?.find(t => t.task_id === resumeTaskId);
    if (resumeTaskId && next && ['active','ready','available'].includes(next.state)) {
      await startTravel(resumeTaskId);
    } else {
      travel.cancel();
      travelBarEl.style.display = 'none';
    }
  });
}
let arrivalPending = false;
async function onArriveCheck() {
  if (arrivalPending) return;
  const task = travel.task;
  if (!task || dialogueOpen || battleState) return;
  const currentTravelId = travelId;
  const currentCharacterId = characterId;
  arrivalPending = true;
  travel.set('ARRIVAL_CHECK', '等待服务端确认抵达');
  travelBarEl.style.display = 'block';
  travelBarEl.textContent = '已抵达目标，正在确认…';
  try {
    player.heading = Math.atan2(task.objective.target.x - player.x, task.objective.target.z - player.z);
    if (token && currentCharacterId) {
      const r = await api('/story/travel', { characterId: currentCharacterId, op:'arrive',
        travel_id: currentTravelId, task_id: task.task_id,
        requestId: 'travel_arrive_' + currentTravelId,
        x: +player.x.toFixed(2), z: +player.z.toFixed(2), place_id: SCENE.place_id });
      // 忽略切换角色/重新赶路后才返回的旧响应。
      if (travelId !== currentTravelId || characterId !== currentCharacterId) return;
      if (!r.j?.ok || !Array.isArray(r.j?.story?.tasks)) {
        travel.set('PAUSED', '到达校验未通过');
        showTravelBar('到达未获确认，可重新点击任务尝试');
        showToast(r.j?.error || '服务端未返回有效任务状态，未进入交互');
        return;
      }
      storyState = r.j.story;
      renderTasks();
    }
    if (travelId !== currentTravelId || characterId !== currentCharacterId) return;
    travel.confirmArrived();
    travelBarEl.style.display = 'none';
    pendingArrivalTask = task.task_id;
    await confirmArrivalInteract();
  } catch (err) {
    if (travelId === currentTravelId && characterId === currentCharacterId) {
      travel.set('PAUSED', '到达请求异常');
      showTravelBar('到达确认失败，可重新点击任务尝试');
      showToast('到达确认请求异常，未进入任务交互');
    }
    console.error('travel arrival failed', err);
  } finally {
    arrivalPending = false;
  }
}
async function confirmArrivalInteract() {
  const taskId = pendingArrivalTask; if (!taskId) return;
  pendingArrivalTask = null; promptEl.classList.remove('show');
  if (taskId === 'task_main_ahe_herb') {
    openChoiceDialogue('阿禾 · 溪湾边',
      '<p>「你来啦？」阿禾把篮子往身后挪了挪，草叶上还沾着水珠，「这篮青草要送去药师堂，可沉了。」</p>',
      (storyMeta?.aheChoices?.length ? storyMeta.aheChoices : [
        { choice_id:'help', text:'帮她把药草送去药师堂' },
        { choice_id:'decline', text:'婉言谢绝' }
      ]), async (choiceId) => {
        if (token && characterId) {
          const r = await api('/story/interact', { characterId, task_id: taskId, choice_id: choiceId,
            x: player.x, z: player.z, place_id: SCENE.place_id, requestId: 'ahe_' + characterId });
          closeDialogue();
          if (r.j.ok) { showResult('阿禾', r.j.immediate_text); storyState = r.j.story; }
          else showToast(r.j.error || '交互失败');
        } else {
          closeDialogue();
          showResult('阿禾（游客演示，不存档）', '选择已记录在本地演示中，登录后选择才会写入存档并产生后续影响。');
          // 游客演示只推进本地存在的任务；缺少后续任务数据时不崩溃、不伪造任务。
          const guestTask = storyState?.tasks?.find(t => t.task_id === taskId);
          if (guestTask) guestTask.state = 'completed';
          const nextTask = storyState?.tasks?.find(t => t.task_id === 'task_main_yaoshi_report');
          if (nextTask && nextTask.state === 'locked') nextTask.state = 'available';
        }
        renderTasks();
      });
    return;
  }
  const task = storyState?.tasks?.find(t => t.task_id === taskId) || null;
  const taskTitle = task?.title || '任务交互';
  const taskSummary = task?.summary || '你已抵达目标地点。当前为游客演示，登录并创建角色后可体验完整任务结算。';
  openChoiceDialogue(taskTitle, `<p>${escapeHtml(taskSummary)}</p>`,
    [{ choice_id:'confirm', text: task ? '把事情说清' : '继续体验' }, { choice_id:'later', text:'稍后再处理' }],
    async (choiceId) => {
      closeDialogue();
      if (choiceId === 'later') { showToast('任务进度保留，点任务可再次赶来'); return; }
      if (token && characterId) {
        const r = await api('/story/interact', { characterId, task_id: taskId,
          x: player.x, z: player.z, place_id: SCENE.place_id, requestId: 'task_' + taskId + '_' + characterId });
        if (r.j.ok) { showResult(taskTitle, r.j.immediate_text); storyState = r.j.story; }
        else showToast(r.j.error || '交互失败');
      } else {
        showResult(taskTitle + '（游客演示）', task
          ? '已完成本地演示，登录后写入存档。'
          : '这是世界内交互演示。注册并登录后，任务选择、结算与进度将写入独立角色存档。');
        if (task) task.state = 'completed';
      }
      if (storyState) renderTasks();
    });
}


async function openCultivationPanel() {
  if (!token || !characterId) {
    openChoiceDialogue('修炼与境界', '<p>修炼、突破和渡劫必须绑定已登录角色，由服务端结算。请先登录并创建角色。</p>',
      [{choice_id:'close',text:'明白'}], async () => closeDialogue());
    return;
  }
  const loaded = await api('/character?id=' + encodeURIComponent(characterId));
  const c = loaded.j?.character;
  if (!c) { showToast(loaded.j?.error || '角色修为资料读取失败'); return; }
  window.__fcCultivationCharacter = c;
  if (c.tribulation) { startTribulationVisual(c.tribulation.intensityPct, c.tribulation.presentation, c.tribulation.target); renderTribulationRound(c.tribulation); return; }
  endTribulationVisual();
  const ri = c.realmInfo || {};
  const ageText = Number.isFinite(c.age) && Number.isFinite(c.lifespan)
    ? ' · 寿元 ' + c.age + '/' + c.lifespan : '';
  const status = '<p><b>' + escapeHtml(ri.realm || '境界未明') + '</b> · 修为 ' +
    escapeHtml(String(c.cultivation ?? 0)) + ageText + '</p>' +
    '<p>修炼和世界时间由服务端结算；离线不会自动增加修为。</p>';
  const choices = [
    {choice_id:'cultivate_4',text:'静心修炼 · 4刻（1小时）'},
    {choice_id:'cultivate_24',text:'闭目调息 · 24刻（6小时）'},
    {choice_id:'cultivate_96',text:'闭关修炼 · 96刻（1日）'}
  ];
  if (c.unlockedRealm === 1) choices.push({choice_id:'breakthrough',text:'尝试突破聚元（存在失败风险）'});
  if (c.unlockedRealm >= 2 && c.nextTribulation) choices.push({choice_id:'tribulation_preview',text:'查看下一境天劫与引动条件'});
  choices.push({choice_id:'close',text:'暂不修炼'});
  openChoiceDialogue('修炼与境界', status, choices, async (choiceId) => {
    if (choiceId === 'close') { closeDialogue(); return; }
    if (choiceId.startsWith('cultivate_')) {
      const ticks = Number(choiceId.split('_')[1]);
      const result = await api('/action', {characterId, action:'cultivate', ticks});
      closeDialogue();
      if (!result.j?.ok) { showToast(result.j?.error || '修炼未能结算'); return; }
      const ch = result.j.character || {};
      showResult('修炼结束', '本次修为 +' + (result.j.gained ?? 0) +
        '。当前境界：' + (ch.realmInfo?.realm || '未入境') +
        '；当前修为：' + (ch.cultivation ?? '未知') + '。');
      return;
    }
    if (choiceId === 'breakthrough') {
      closeDialogue();
      openChoiceDialogue('突破聚元 · 最终确认',
        '<p>服务端将独立掷定成功率。失败会损失修为并进入重伤调息；灵石每颗可提高5%成功率，最多3颗。</p>',
        [{choice_id:'confirm',text:'确认尝试（不消耗灵石）'},{choice_id:'cancel',text:'暂不突破'}],
        async (confirmChoice) => {
          closeDialogue();
          if (confirmChoice !== 'confirm') return;
          const result = await api('/breakthrough', {characterId, spiritStones:0});
          if (!result.j?.ok) { showToast(result.j?.error || '突破未能结算'); return; }
          const ch = result.j.character || {};
          showResult(result.j.success ? '突破成功' : '突破失败',
            (result.j.success ? '成功踏入聚元境。' : '突破失败，修为回落并进入重伤调息。') +
            '服务端判定：成功率 ' + result.j.rate + '%，独立掷值 ' + result.j.roll +
            '；当前境界 ' + (ch.realmInfo?.realm || '未知') + '，修为 ' + (ch.cultivation ?? '未知') + '。');
        });
      return;
    }
    if (choiceId === 'tribulation_preview') {
      const preview = await api('/tribulation', {characterId, op:'preview'});
      closeDialogue();
      const risk = preview.j?.risk;
      if (!preview.j?.ok || !risk) { showToast(preview.j?.error || '天劫风险读取失败'); return; }
      const details = '<p><b>目标境界：</b>' + escapeHtml(risk.targetRealm) +
        ' · <b>劫数：</b>' + escapeHtml(String(risk.total)) + '道</p>' +
        '<p><b>修为门槛：</b>' + escapeHtml(String(risk.needCultivation)) +
        ' · <b>陨落概率：</b>' + escapeHtml(String(risk.fallRate)) + '%</p>' +
        '<p><b>当前修为：</b>' + escapeHtml(String(preview.j.cultivation)) +
        ' · <b>可否引动：</b>' + (preview.j.canStart ? '满足条件' : '条件不足或已有渡劫') + '</p>' +
        '<p>应对方式：功法减伤、法宝减伤（消耗耐久）、回气丹（每场最多3次）、稳守。布阵另耗灵石2颗，全程减伤。</p>' +
        '<p>天劫强度将在引动时独立确定，失败可能重伤回落，部分境界存在陨落风险。</p>';
      const opts = [{choice_id:'start_plain',text:'确认引动 · 不布阵' }];
      if ((c.spiritStones || 0) >= 2) opts.push({choice_id:'start_array',text:'确认引动 · 布阵（消耗2颗灵石）'});
      opts.push({choice_id:'close',text:'暂不引动'});
      openChoiceDialogue('天劫风险预览', details, opts, async (choice) => {
        closeDialogue();
        if (choice === 'close') return;
        const started = await api('/tribulation', {characterId, op:'start', confirm:true, useArray:choice==='start_array'});
        if (!started.j?.ok || !started.j?.tribulation) {
          showToast(started.j?.error || '天劫未能引动');
          return;
        }
        const tr = started.j.tribulation;
        startTribulationVisual(started.j.intensityPct, started.j.presentation || tr.presentation, tr.target);
        showResult('天劫已引动', '目标：' + tr.targetRealm + '；共' + tr.total +
          '道；本次强度' + started.j.intensityPct + '%。请逐道选择应对。');
        renderTribulationRound(tr);
      });
    }
  });
}
function renderTribulationRound(tr) {
  if (!tr) { showToast('当前没有进行中的天劫'); return; }
  const hpPct = Math.max(0, Math.min(100, Math.round(tr.hp / Math.max(1,tr.maxHp) * 100)));
  const status = '<p><b>' + escapeHtml(tr.targetRealm || '天劫') + '</b> · 第 ' +
    escapeHtml(String((tr.round || 0) + 1)) + '/' + escapeHtml(String(tr.total)) + ' 道</p>' +
    '<p>气血：' + escapeHtml(String(tr.hp)) + '/' + escapeHtml(String(tr.maxHp)) +
    '（' + hpPct + '%） · 引动强度：' + escapeHtml(String(tr.intensityPct)) + '%</p>' +
    '<p>已服丹：' + escapeHtml(String(tr.danUsed || 0)) + '/' + escapeHtml(String(tr.danMax || 3)) +
    ' · 布阵减伤：' + escapeHtml(String(Math.round((tr.arrayBonus || 0)*100))) + '%</p>' +
    '<p>每次应对都会由服务端独立计算劫雷伤害、暴击与结果。中途离开后可再次打开此处继续。</p>';
  const choices = [
    {choice_id:'gongfa',text:'运转功法 · 稳定减伤'},
    {choice_id:'shoushi',text:'凝神稳守 · 均衡应对'}
  ];
  if (cHasTribulationArtifact()) choices.push({choice_id:'fabao',text:'催动青冥照水镜 · 消耗8点耐久'});
  if ((window.__fcCultivationCharacter?.inventory?.['回气丹'] || 0) > 0) choices.push({choice_id:'dan',text:'服用回气丹 · 回复气血并减伤'});
  openChoiceDialogue('渡劫 · 逐道应对', status, choices, async (choice) => {
    const result = await api('/tribulation', {characterId, op:'respond', respond:choice, round:(tr.round||0)+1});
    closeDialogue();
    if (!result.j?.ok) {
      showToast(result.j?.error || '应对未能结算，请重新打开修炼面板');
      return;
    }
    if (result.j.character) window.__fcCultivationCharacter = result.j.character;
    const resolvedRound = result.j.tribulation?.log?.slice(-1)[0] || result.j.character?.tribulation?.log?.slice(-1)[0];
    if (resolvedRound) strikeTribulationVisual(!!resolvedRound.crit);
    if (result.j.done) {
      endTribulationVisual();
      if (result.j.fallen) {
        showResult('此世陨落', '天劫已由服务端判定失败，角色此世终结。可以查看前世记录，并选择新的出身开始下一世。');
        setTimeout(()=>openReincarnationPanel(result.j.character),180);
      } else if (result.j.success) {
        showResult('渡劫成功', '成功踏入' + (result.j.character?.realmInfo?.realm || tr.targetRealm) +
          '。境界、修为和存档已由服务端结算。');
      } else {
        showResult('渡劫失败', '未能渡过天劫，角色重伤回落。修为损失：' +
          (result.j.cultivationDrop ?? 0) + '。');
      }
      return;
    }
    const next = result.j.tribulation;
    const last = next?.log?.[next.log.length-1];
    if (last) showToast('第' + last.round + '道劫雷：伤害 ' + last.dmg + (last.crit ? ' · 暴击' : ''));
    renderTribulationRound(next);
  });
}

async function openReincarnationPanel(characterSnapshot) {
  if(reincarnationBusy||!token||!characterId)return;
  const c=characterSnapshot||{};
  if(c.stage!=='dead' && characterStage!=='dead')return;
  reincarnationBusy=true;
  try{
    const data=await api('/origins');
    const origins=data.j?.origins;
    if(!Array.isArray(origins)||!origins.length){showToast(data.j?.error||'轮回出身资料读取失败');return;}
    const history=Array.isArray(c.pastLives)?c.pastLives:[];
    const historyHtml=(history.length?'<p>前世记录：'+history.map(v=>escapeHtml('第'+v.lifeNumber+'世 · '+v.originName+' · '+(v.death?.realm||'境界未知'))).join('；')+'</p>':'<p>这是当前角色的第一世。</p>')+(c.opportunityClue?'<p>前世遗留机缘：'+escapeHtml(c.opportunityClue)+'。它不会直接带来修为或装备，只可能在今世首次探索时带来一次微弱机缘。</p>':'');
    // 当前客户端只有石溪村 site_shixi 场景包；其他出身地尚无对应3D场景，不能把角色伪装传送到石溪村。
    const playableOrigins=origins.filter(o=>o.location==='石溪村');
    const lockedOrigins=origins.filter(o=>o.location!=='石溪村');
    const choices=playableOrigins.map(o=>({choice_id:o.id,text:o.name+' · '+o.location+' · '+o.familyTier}));
    choices.push({choice_id:'cancel',text:'暂不轮回'});
    const lockedHtml=lockedOrigins.length?'<p class="note">尚未开放对应3D场景：'+lockedOrigins.map(o=>escapeHtml(o.name+'（'+o.location+'）')).join('、')+'。场景完成后开放选择。</p>':'';
    openChoiceDialogue('轮回 · 选择下一世出身',historyHtml+'<p>前世修为、财富、装备与关系不会继承；仅保留一条机缘线索。选择出身后，将重新经历三幕童年。</p>'+lockedHtml,choices,async originId=>{
      if(originId==='cancel'){closeDialogue();reincarnationBusy=false;return;}
      const chosen=origins.find(o=>o.id===originId);
      const result=await api('/reincarnate',{characterId,origin:originId});
      if(!result.j?.ok||!result.j.character){closeDialogue();showToast(result.j?.error||'轮回结算失败');reincarnationBusy=false;return;}
      const next=result.j.character;
      characterStage=next.stage||'childhood';
      window.__fcReincarnatedOrigin=originId;
      localStorage.setItem('fc_char',String(next.id||characterId));
      player.x=SCENE.spawn.x;player.z=SCENE.spawn.z;player.heading=SCENE.spawn.heading;player.y=heightAt(player.x,player.z);
      const posSaved=await api('/position',{characterId,place_id:SCENE.place_id,x:SCENE.spawn.x,z:SCENE.spawn.z,heading:SCENE.spawn.heading});
      if(!posSaved.j?.ok){closeDialogue();showToast(posSaved.j?.error||'新一世位置保存失败，请刷新后重试');return;}
      if(next.opportunity?.rareBonusAvailable)showToast('前世机缘已留下微弱线索：今世首次探索的稀有发现概率额外提高2个百分点，仅此一次，不保证获得。');
      closeDialogue();
      showChildhoodSequence(chosen,0);
    });
  }catch(err){showToast('轮回资料读取异常，请稍后重试');console.error('reincarnation panel failed',err);}
  finally{reincarnationBusy=false;}
}
async function showChildhoodSequence(origin,step) {
  const scenes=origin?.childhood;
  if(!Array.isArray(scenes)||step>=scenes.length){
    characterStage='formal';
    await fetch(API_CFG.apiUrl('/position'),{method:'POST',headers:{'Content-Type':'application/json',...(API_CFG.publishableKey?{apikey:API_CFG.publishableKey}:{}),Authorization:'Bearer '+token},
      body:JSON.stringify({characterId,place_id:SCENE.place_id,x:SCENE.spawn.x,z:SCENE.spawn.z,heading:SCENE.spawn.heading})}).catch(()=>{});
    await initFromServer();await loadStory();
    showResult('新的一世 · 踏入南境','童年三幕已完成。新的角色状态已经写入服务端存档，继续在石溪村世界中探索。');
    return;
  }
  const scene=scenes[step];
  if(!scene||!Array.isArray(scene.options)||!scene.options.length){showToast('童年剧情资料不完整，未跳过未完成选择');return;}
  const options=scene.options.map((o,i)=>({choice_id:String(i),text:o.text}));
  openChoiceDialogue('童年 · '+(step+1)+'/3 · '+scene.title,'<p>'+escapeHtml(scene.text||'')+'</p>',options,async choice=>{
    const result=await api('/childhood',{characterId,option:Number(choice),requestId:'step_'+step});
    if(!result.j?.ok){closeDialogue();showToast(result.j?.error||'童年选择未能结算');return;}
    closeDialogue();
    const outcome=result.j.outcome?.text||'你的选择将成为这一世的起点。';
    const close=result.j.close?.text||'';
    openChoiceDialogue('童年回忆 · '+(step+1)+'/3','<p>'+escapeHtml(outcome)+'</p><p>'+escapeHtml(close)+'</p>',[{choice_id:'continue',text:step===scenes.length-1?'走向南境':'继续下一幕'}],async()=>{closeDialogue();showChildhoodSequence(origin,step+1);});
  });
}

function cHasTribulationArtifact() {
  return !!window.__fcCultivationCharacter?.artifact?.obtained &&
    window.__fcCultivationCharacter.artifact.state === 'hovering' &&
    window.__fcCultivationCharacter.artifact.durability > 0;
}

function showBattleResult(title, outcome, drops, resume='', witnesses=[]) {
  resetWorldInput(); dialogueOpen = true;
  document.getElementById('dlgTitle').textContent = title;
  const obtained = (Array.isArray(drops) ? drops : []).filter(drop => drop?.got === true);
  const rewardHtml = outcome === 'victory'
    ? (obtained.length
      ? `<section class="battle-rewards"><h3>战利品</h3><div class="battle-reward-list">${obtained.map(drop => {
          const name = escapeHtml(drop.item_name || drop.name || drop.item_id || '未知物品');
          const qty = Math.max(1, Math.floor(Number(drop.qty) || 1));
          return `<div class="battle-reward"><span>${name}</span><b>×${qty}</b></div>`;
        }).join('')}</div></section>`
      : '<section class="battle-rewards"><h3>战利品</h3><p>本次未获得物品。</p></section>')
    : '';
  const summary = outcome === 'defeat' ? '重伤调息中，修炼暂停。已回到3D世界原地，未被传送。'
    : outcome === 'beast_fled' ? '妖兽逃离，不计击败、无掉落。'
    : outcome === 'victory' ? '击败已由服务端确认，掉落已结算至背包。'
    : '已回到3D世界原地，位置未被传送。';
  const witnessNames = (Array.isArray(witnesses) ? witnesses : []).map(id => npcMeshes.find(npc => npc.def.person_id === id)?.def.name).filter(Boolean);
  const witnessHtml = witnessNames.length
    ? `<section class="battle-witness"><b>目击此事</b><p>${witnessNames.map(escapeHtml).join('、')}亲眼见到了这场冲突。消息与印象已记录，后续相遇时可能影响对话。</p></section>`
    : '<p class="note">附近没有村民目击这场战斗。</p>';
  document.getElementById('dlgBody').innerHTML = `<p>${escapeHtml(summary)}</p>${rewardHtml}${witnessHtml}${resume ? `<p class="note">${escapeHtml(resume)}</p>` : ''}`;
  dlgEl.classList.add('show');
}


// ---- 第四步：妖兽生态同步 / 遭遇 / 3D战斗面板（服务端权威，游客只看不结算）----
const monsterMeshes = new Map(); // monster_id -> {mesh,data,tx,tz,speed}
const ecologyFoodMeshes = new Map(); // shared world food patches rendered as persistent terrain objects
const ecologyWaterMeshes = new Map(); // shared drinking sites rendered at accessible riverbanks/springs
let ecologyWeatherSignature = null;
let ecologyPopulationSeason = null, ecologyPopulationInitialized = false;
const ecologyPopulationEventSeen = new Set();
let ecologyState = null, battleState = null, nearestMonster = null, encounterCooldownUntil = 0;
const battleEl = document.getElementById('battle');
const ecologyPanelBody = document.getElementById('ecologyBody');
const ecologyToggle = document.getElementById('ecologyToggle');
ecologyToggle?.addEventListener('click',()=>{
  const panel=document.getElementById('ecologyPanel');
  const collapsed=panel.classList.toggle('collapsed');
  ecologyToggle.setAttribute('aria-expanded',String(!collapsed));
  ecologyToggle.lastElementChild.textContent=collapsed?'＋':'－';
});
const escapeEcoText = value => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
async function loadEcologyMeta() {
  try {
    const r = await api('/ecology/meta');
    for (const sp of r.j.spawns || []) {
      if (monsterMeshes.has(sp.monster_id)) continue;
      const mesh = makeMonster(sp.visual); mergeStatic(mesh.group);
      mesh.group.position.set(sp.x, heightAt(sp.x, sp.z), sp.z);
      scene.add(mesh.group);
      monsterMeshes.set(sp.monster_id, { mesh, tx: sp.x, tz: sp.z, speed: 0,
        data: { monster_id: sp.monster_id, species_id: sp.species_id, monster_name: '未知妖兽', current_state: 'forage',
          x: sp.x, z: sp.z, heading: 0, known_level: 0, sign_text: sp.sign_text, dist: null } });
    }
  } catch { /* 服务端未连：无妖兽明示于状态栏，不冒充 */ }
}
function makeEcologyFoodVisual(patch) {
  const group = new THREE.Group();
  const type = patch.id.split('_')[1];
  const make = (geometry, color, x, y, z, sx=1, sy=1, sz=1) => {
    const material = new THREE.MeshStandardMaterial({ color, roughness:0.88, metalness:0.02 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x,y,z); mesh.scale.set(sx,sy,sz); mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData.baseColor = color; group.add(mesh); return mesh;
  };
  const stem = new THREE.CylinderGeometry(0.045,0.075,0.62,7);
  const leaf = new THREE.IcosahedronGeometry(0.22,1);
  if (type === 'creek') {
    for (let i=0;i<5;i++) {
      const a=i*1.256, x=Math.cos(a)*0.34, z=Math.sin(a)*0.34;
      make(stem,0x789b58,x,0.34,z,0.75,1+((i%2)*0.2),0.75);
      const blade=make(new THREE.ConeGeometry(0.13,0.72,6),0x5d9a76,x*1.4,0.53,z*1.4,0.75,1,0.55);
      blade.rotation.z=Math.cos(a)*0.45; blade.rotation.x=Math.sin(a)*0.35;
    }
    make(new THREE.SphereGeometry(0.25,10,8),0x78a99b,0,0.08,0,1.5,0.22,1.1);
  } else if (type === 'forest') {
    for (let i=0;i<4;i++) {
      const x=(i-1.5)*0.22,z=(i%2?0.18:-0.18);
      make(new THREE.CylinderGeometry(0.055,0.07,0.28,8),0xe6d6b7,x,0.14,z,1,1,1);
      make(new THREE.SphereGeometry(0.18,10,8),[0xb87955,0xc99b62,0x9e7658,0xc17d62][i],x,0.32,z,1.25,0.72,1.1);
      make(leaf,0x67864d,x+0.1,0.12,z+0.16,0.72,0.5,0.72);
    }
  } else if (type === 'mine') {
    for (let i=0;i<5;i++) {
      const a=i*1.256;
      make(new THREE.DodecahedronGeometry(0.24+(i%2)*0.1,0),[0x8d9991,0x687d78,0xa1a79a][i%3],
        Math.cos(a)*0.28,0.2+(i%2)*0.12,Math.sin(a)*0.28,0.85,1.15,0.9);
    }
    make(new THREE.OctahedronGeometry(0.16,0),0x9bb9a9,0,0.43,0,0.8,1.5,0.8);
  } else {
    for (let i=0;i<7;i++) {
      const a=i*0.897, r=0.18+(i%3)*0.09, x=Math.cos(a)*r, z=Math.sin(a)*r;
      const blade=make(new THREE.ConeGeometry(0.13,0.66+(i%2)*0.18,6),
        type==='field'?0x79924b:0x6d984f,x,0.32,z,0.72,1,0.72);
      blade.rotation.z=Math.cos(a)*0.3; blade.rotation.x=Math.sin(a)*0.3;
    }
    for(let i=0;i<3;i++) make(new THREE.SphereGeometry(0.065,8,6),[0xd8c16d,0xe6d9a0,0xb8c879][i],
      (i-1)*0.22,0.56,((i%2)-0.5)*0.28,1,0.8,1);
  }
  group.position.set(patch.x,heightAt(patch.x,patch.z),patch.z);
  group.userData.patchId = patch.id;
  scene.add(group);
  return group;
}
function makeEcologyWaterVisual(point) {
  const group = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({color:0x8e9a91,roughness:0.96});
  const waterMat = new THREE.MeshStandardMaterial({color:0x75aeb0,roughness:0.28,metalness:0.04,transparent:true,opacity:0.62});
  const mossMat = new THREE.MeshStandardMaterial({color:0x668b57,roughness:1});
  const pool = new THREE.Mesh(new THREE.CircleGeometry(0.72,24),waterMat);
  pool.rotation.x=-Math.PI/2; pool.position.y=0.035; group.add(pool);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.52,0.025,6,32),new THREE.MeshBasicMaterial({color:0xb5d9cf,transparent:true,opacity:0.52}));
  ring.rotation.x=Math.PI/2; ring.position.y=0.06; group.add(ring);
  for(let i=0;i<7;i++) {
    const a=i*Math.PI*2/7, r=0.82+(i%2)*0.12;
    const stone=new THREE.Mesh(new THREE.DodecahedronGeometry(0.17+(i%3)*0.035,0),stoneMat);
    stone.position.set(Math.cos(a)*r,0.09,Math.sin(a)*r);
    stone.scale.set(1.2,0.7,0.9); stone.rotation.set(i*0.2,a,i*0.13); stone.castShadow=true; group.add(stone);
  }
  for(let i=0;i<4;i++) {
    const reed=new THREE.Mesh(new THREE.ConeGeometry(0.075,0.58+(i%2)*0.16,6),mossMat);
    const a=i*1.57+0.4; reed.position.set(Math.cos(a)*0.52,0.28,Math.sin(a)*0.52);
    reed.rotation.z=Math.cos(a)*0.22; reed.rotation.x=Math.sin(a)*0.2; group.add(reed);
  }
  group.position.set(point.x,heightAt(point.x,point.z),point.z);
  group.userData.waterId=point.id; group.userData.ripple=ring;
  scene.add(group); return group;
}
function updateEcologyWaterPoints(points) {
  for(const point of points || []) {
    if(!Number.isFinite(point.x)||!Number.isFinite(point.z)) continue;
    let group=ecologyWaterMeshes.get(point.id);
    if(!group) { group=makeEcologyWaterVisual(point); ecologyWaterMeshes.set(point.id,group); }
    group.position.y=heightAt(point.x,point.z);
  }
}
function updateEcologyWaterMotion(now) {
  for(const group of ecologyWaterMeshes.values()) {
    const ring=group.userData.ripple; if(!ring) continue;
    const phase=now*0.001+((group.userData.waterId.length*0.37)%6.28);
    const pulse=(Math.sin(phase*1.3)+1)*0.5;
    ring.scale.setScalar(0.82+pulse*0.3);
    ring.material.opacity=0.24+pulse*0.28;
  }
}
function updateEcologyFoodPatches(patches) {
  for (const patch of patches || []) {
    if (!Number.isFinite(patch.x) || !Number.isFinite(patch.z)) continue;
    let group = ecologyFoodMeshes.get(patch.id);
    if (!group) { group = makeEcologyFoodVisual(patch); ecologyFoodMeshes.set(patch.id,group); }
    const ratio = patch.max > 0 ? Math.max(0,Math.min(1,patch.stock/patch.max)) : 0;
    group.position.y = heightAt(patch.x,patch.z);
    group.scale.setScalar(0.68 + ratio*0.32);
    group.traverse(node => {
      if (!node.isMesh || !node.material?.color) return;
      const base = node.userData.baseColor ?? 0x82906d;
      node.material.color.setHex(ratio <= 0 ? 0x625f4f : base);
      node.material.opacity = ratio <= 0 ? 0.78 : 1;
      node.material.transparent = ratio <= 0;
    });
    group.userData.stock = patch.stock;
    group.userData.max = patch.max;
  }
}
const ambientWildlifeMeshes = new Map(); // population-backed, non-interactive ambient wildlife
const ambientCarcassMeshes = new Map(); // world-shared carcass remains, keyed by global individual ID
const AMBIENT_WILDLIFE_LIMIT = 18;
function wildlifeStableUnit(value) {
  let h=2166136261;
  for(let i=0;i<String(value).length;i++){h^=String(value).charCodeAt(i);h=Math.imul(h,16777619);}
  return (h>>>0)/4294967296;
}
function disposeAmbientWildlife(entry) {
  scene.remove(entry.group);
  entry.group.traverse(node=>{
    if(node.isMesh && node.material) {
      const materials=Array.isArray(node.material)?node.material:[node.material];
      for(const material of materials) material.dispose();
    }
  });
}
function syncAmbientWildlife(population, foodPatches) {
  if(!population || !Array.isArray(population.populations)) return;
  const prototypes=new Map();
  for(const entry of monsterMeshes.values()) if(entry.data?.species_id&&!prototypes.has(entry.data.species_id))
    prototypes.set(entry.data.species_id,entry);
  const wanted=new Map();
  const individuals=Array.isArray(population.individuals)?population.individuals:[];
  for(const individual of individuals.slice(0,AMBIENT_WILDLIFE_LIMIT)) {
    const prototype=prototypes.get(individual.species_id);
    if(!prototype||!Number.isFinite(individual.x)||!Number.isFinite(individual.z)) continue;
    const stage=individual.life_stage==='juvenile'?'juvenile':individual.life_stage==='elder'?'elder':'adult';
    wanted.set(individual.id,{id:individual.id,speciesId:individual.species_id,habitatId:individual.habitat_id,
      stage,ageDays:individual.age_days,sex:individual.sex,homeX:individual.x,homeZ:individual.z,
      behaviorState:individual.behavior_state||'normal',threatenedBy:individual.threatened_by||null,
      prototype,parentId:Array.isArray(individual.parent_ids)?individual.parent_ids[0]:null});
  }
  for(const [id,entry] of ambientWildlifeMeshes) {
    if(!wanted.has(id)){disposeAmbientWildlife(entry);ambientWildlifeMeshes.delete(id);}
  }
  for(const [id,def] of wanted) {
    let entry=ambientWildlifeMeshes.get(id);
    if(!entry) {
      const group=def.prototype.mesh.group.clone(true);
      group.traverse(node=>{
        if(!node.isMesh) return;
        if(Array.isArray(node.material)) node.material=node.material.map(m=>m.clone());
        else if(node.material) node.material=node.material.clone();
      });
      const size=def.stage==='juvenile'?0.62:def.stage==='elder'?0.9:1;
      group.scale.multiplyScalar(size);
      group.position.set(def.homeX,heightAt(def.homeX,def.homeZ),def.homeZ);
      group.userData.ambientWildlife=true;
      scene.add(group);
      entry={...def,group,phase:wildlifeStableUnit(id+':phase')*Math.PI*2,radius:1.2+wildlifeStableUnit(id+':radius')*2.4};
      ambientWildlifeMeshes.set(id,entry);
    } else {
      entry.homeX=def.homeX;entry.homeZ=def.homeZ;entry.parentId=def.parentId;
      entry.ageDays=def.ageDays;entry.sex=def.sex;entry.habitatId=def.habitatId;
      entry.behaviorState=def.behaviorState;entry.threatenedBy=def.threatenedBy;
      if(entry.stage!==def.stage) {
        entry.stage=def.stage;
        const base=entry.stage==='juvenile'?0.62:entry.stage==='elder'?0.9:1;
        entry.group.scale.setScalar(base);
      }
    }
  }
}
function updateAmbientWildlife(dt, now) {
  for(const entry of ambientWildlifeMeshes.values()) {
    const parent=entry.parentId?ambientWildlifeMeshes.get(entry.parentId):null;
    entry.phase+=dt*(entry.stage==='juvenile'?0.42:0.24);
    const predator=entry.threatenedBy?ambientWildlifeMeshes.get(entry.threatenedBy):null;
    let targetX,targetZ;
    if(entry.behaviorState==='fleeing') {
      const dx=entry.group.position.x-(predator?.group.position.x??entry.homeX-3);
      const dz=entry.group.position.z-(predator?.group.position.z??entry.homeZ+3);
      const length=Math.max(0.001,Math.hypot(dx,dz));
      targetX=entry.group.position.x+dx/length*7;
      targetZ=entry.group.position.z+dz/length*7;
    } else if(parent) {
      targetX=parent.group.position.x+Math.sin(entry.phase*1.25)*1.15;
      targetZ=parent.group.position.z+Math.cos(entry.phase*1.25)*1.15;
    } else {
      targetX=entry.homeX+Math.sin(entry.phase)*entry.radius*0.55;
      targetZ=entry.homeZ+Math.cos(entry.phase*0.83)*entry.radius*0.55;
    }
    const dx=targetX-entry.group.position.x,dz=targetZ-entry.group.position.z;
    const distance=Math.hypot(dx,dz);
    if(distance>0.04) {
      const step=Math.min(distance,dt*(entry.stage==='juvenile'?1.05:0.72));
      entry.group.position.x+=dx/distance*step;
      entry.group.position.z+=dz/distance*step;
      entry.group.rotation.y=Math.atan2(dx,dz);
    }
    entry.group.position.y=heightAt(entry.group.position.x,entry.group.position.z)
      +Math.sin(now*0.002+entry.phase)*0.025;
    const playerDistance=Math.hypot(player.x-entry.group.position.x,player.z-entry.group.position.z);
    entry.group.visible=playerDistance<54;
  }
}
function syncEcologyCarcasses(carcasses) {
  const wanted=new Map((Array.isArray(carcasses)?carcasses:[])
    .filter(item=>item&&item.state!=='decayed'&&Number.isFinite(item.x)&&Number.isFinite(item.z))
    .map(item=>[item.individual_id||item.id,item]));
  for(const [id,entry] of ambientCarcassMeshes) {
    if(!wanted.has(id)){scene.remove(entry.group);entry.group.traverse(node=>{
      if(node.isMesh){node.geometry?.dispose();if(node.material)node.material.dispose();}
    });ambientCarcassMeshes.delete(id);}
  }
  for(const [id,corpse] of wanted) {
    let entry=ambientCarcassMeshes.get(id);
    if(!entry) {
      const group=new THREE.Group();
      const body=new THREE.Mesh(new THREE.SphereGeometry(0.42,7,5),
        new THREE.MeshStandardMaterial({color:0x66584a,roughness:1}));
      body.scale.set(1.45,0.48,0.72); body.position.y=0.24; group.add(body);
      const boneMat=new THREE.MeshStandardMaterial({color:0xb8aa8b,roughness:1});
      for(let n=0;n<2;n++) {
        const bone=new THREE.Mesh(new THREE.CylinderGeometry(0.045,0.06,0.72,5),boneMat.clone());
        bone.rotation.z=Math.PI/2+(n?0.18:-0.18); bone.position.set(0.02,0.18,n?0.24:-0.24); group.add(bone);
      }
      group.userData.ecologyCarcass=true; scene.add(group);
      entry={group,state:corpse.state};ambientCarcassMeshes.set(id,entry);
    }
    entry.state=corpse.state;
    entry.group.position.set(corpse.x,heightAt(corpse.x,corpse.z)+0.03,corpse.z);
    entry.group.rotation.y=wildlifeStableUnit(id)*Math.PI*2;
    entry.group.visible=Math.hypot(player.x-corpse.x,player.z-corpse.z)<48;
    entry.group.scale.setScalar(corpse.state==='fresh'?1:corpse.state==='scavenged'?0.55:0.78);
  }
}
let npcBehaviorRefreshAt=0,npcBehaviorBusy=false;
async function refreshNpcBehavior(force=false) {
  if(!token||!characterId||npcBehaviorBusy||(!force&&Date.now()-npcBehaviorRefreshAt<30000)) return;
  npcBehaviorBusy=true; npcBehaviorRefreshAt=Date.now();
  try {
    const r=await api('/world');
    if(!r.j?.ok||!Array.isArray(r.j.npcs)) return;
    const host=document.getElementById('ecoNpcBehavior'); if(!host) return;
    const villagers=r.j.npcs.filter(npc=>npc.home==='石溪村');
    host.innerHTML='<div class="eco-commission-head">村民动态 · '+villagers.length+'</div>'+villagers.map(npc=>`<div class="eco-npc"><b>${escapeEcoText(npc.name)} · ${escapeEcoText(npc.mood||'平静')}</b><span>${escapeEcoText(npc.activity||'日常活动')}</span><small>${escapeEcoText(npc.currentAction||npc.agenda||'按日程生活')}${npc.fear>0?' · 警戒 '+Math.round(npc.fear):''}</small></div>`).join('');
  } finally { npcBehaviorBusy=false; }
}
let ecologyCommissionRefreshAt=0, ecologyCommissionBusy=false, ecologyCommissionData=[];
async function refreshEcologyCommissions(force=false) {
  if(!token||!characterId||ecologyCommissionBusy||(!force&&Date.now()-ecologyCommissionRefreshAt<12000)) return;
  ecologyCommissionBusy=true; ecologyCommissionRefreshAt=Date.now();
  try {
    const r=await api('/ecology/commissions?characterId='+encodeURIComponent(characterId));
    if(!r.j?.ok) return;
    ecologyCommissionData=Array.isArray(r.j.commissions)?r.j.commissions:[];
    const host=document.getElementById('ecoCommissionList'); if(!host) return;
    const active=ecologyCommissionData.filter(item=>['available','active'].includes(item.state));
    host.innerHTML='<div class="eco-commission-head">生态调查委托 · '+active.length+'</div>'+
      (active.length?active.slice(0,5).map(item=>`<div class="eco-commission"><b>${escapeEcoText(item.title)}</b><span>${escapeEcoText(item.publisher_name)} · ${escapeEcoText(item.source_label)}</span><small>${escapeEcoText(item.evidence)} · 奖励 ${item.reward_copper} 文</small><div class="eco-commission-actions">${item.state==='available'?`<button data-eco-op="accept" data-eco-id="${escapeEcoText(item.event_id)}">接取</button><button data-eco-op="refuse" data-eco-id="${escapeEcoText(item.event_id)}">婉拒</button>`:`<button data-eco-op="complete" data-eco-id="${escapeEcoText(item.event_id)}">抵达现场并调查</button>`}</div></div>`).join(''):'<div class="eco-total">暂时没有新的生态调查委托。留意附近NPC的目击与传闻。</div>');
    host.querySelectorAll('button[data-eco-op]').forEach(button=>button.addEventListener('click',async()=>{
      if(button.disabled) return; button.disabled=true;
      const result=await api('/ecology/commission',{characterId,event_id:button.dataset.ecoId,op:button.dataset.ecoOp,requestId:'eco_'+button.dataset.ecoOp+'_'+button.dataset.ecoId});
      showToast(result.j?.error|| (result.j?.ok?(button.dataset.ecoOp==='complete'?'调查完成，奖励已结算':button.dataset.ecoOp==='accept'?'已接取生态调查委托':'已婉拒委托'):'委托操作失败'));
      ecologyCommissionRefreshAt=0; await refreshEcologyCommissions(true);
    }));
  } finally { ecologyCommissionBusy=false; }
}
function applyEcology(eco) {
  if (!eco) return;
  ecologyState = eco;
  updateEcologyFoodPatches(eco.foodPatches);
  updateEcologyWaterPoints(eco.waterPoints);
  syncAmbientWildlife(eco.population,eco.foodPatches);
  syncEcologyCarcasses(eco.population?.carcasses);
  const weatherSignature = (eco.foodWeather || []).map(item => item.name).join('、') || '常态天气';
  if (ecologyWeatherSignature !== null && ecologyWeatherSignature !== weatherSignature) {
    showToast(weatherSignature === '常态天气'
      ? '石溪村天气转为平常，野外资源恢复常态'
      : '石溪村天气变化：' + weatherSignature + '（野外食物恢复速度已调整）');
  }
  ecologyWeatherSignature = weatherSignature;
  const population=eco.population;
  if (population) {
    if (ecologyPanelBody) {
      const total=population.populations.reduce((sum,p)=>sum+p.count,0);
      ecologyPanelBody.innerHTML=`
        <div class="eco-season"><span>${escapeEcoText(population.season_name)}季 · 第${(population.day%96)+1}日</span><span>总量 ${total}</span></div>
        ${population.populations.map(p=>`<div class="eco-row" title="繁衍 ${p.births} · 自然减员 ${p.deaths} · 猎捕 ${p.hunted}"><span>${escapeEcoText(p.species_name)}</span><b>${p.count}/${p.capacity}</b></div>`).join('')}
        <div class="eco-total">迁徙累计 ${population.populations.reduce((sum,p)=>sum+p.migrants,0)} · 世界第${population.year}年</div>
        <div class="eco-total">场景野生个体展示 ${ambientWildlifeMeshes.size}/${AMBIENT_WILDLIFE_LIMIT}（幼兽会跟随成年个体）</div>
        <div id="ecoCommissionList" class="eco-commission-list"><div class="eco-total">正在读取附近NPC委托…</div></div><div id="ecoNpcBehavior" class="eco-commission-list"><div class="eco-total">正在读取村民动态…</div></div>`;
    }
    if (ecologyPopulationSeason!==null && ecologyPopulationSeason!==population.season) {
      showToast('石溪村进入'+population.season_name+'季，野外资源与妖兽繁衍节律已变化');
    }
    ecologyPopulationSeason=population.season;
    refreshEcologyCommissions();
    refreshNpcBehavior();
    const events=population.recentEvents||[];
    if (!ecologyPopulationInitialized) {
      for (const event of events) ecologyPopulationEventSeen.add(event.id);
      ecologyPopulationInitialized=true;
    } else {
      for (const event of events) {
        if (!event.id||ecologyPopulationEventSeen.has(event.id)) continue;
        ecologyPopulationEventSeen.add(event.id);
        if (event.type==='birth') showToast(event.species_name+'种群自然繁衍，新增'+event.count+'只');
        else if (event.type==='mortality') showToast(event.species_name+'种群出现自然减员'+event.count+'只：'+event.detail);
        else if (event.type==='migration') showToast(event.species_name+'种群迁徙'+event.count+'只：'+event.detail);
        else if (event.type==='hunted') showToast(event.species_name+'遭到猎杀，当地种群数量减少');
        else if (event.type==='predation') showToast(event.species_name+'被野外捕食者捕杀，附近留下遗骸');
        else if (event.type==='predation_escape') showToast(event.species_name+'遭遇捕食追逐后成功逃脱');
        else if (event.type==='scavenging') showToast('灰毛林獾正在取食妖兽遗骸，野外留下残骸痕迹');
        else if (event.type==='recolonize') showToast(event.species_name+'重新出现在恢复后的栖息地');
      }
      if (ecologyPopulationEventSeen.size>200) {
        const keep=events.map(event=>event.id).filter(Boolean);
        ecologyPopulationEventSeen.clear(); keep.forEach(id=>ecologyPopulationEventSeen.add(id));
      }
    }
  }
  for (const m of eco.monsters || []) {
    const e = monsterMeshes.get(m.monster_id); if (!e) continue;
    const previousState = e.data?.current_state;
    const respawned = (previousState === 'dead' || previousState === 'gone') &&
      !['dead', 'gone'].includes(m.current_state);
    if (respawned) {
      // 服务端确认刷新后直接回到栖息地出生点，不让新生妖兽从旧尸体位置滑行回家。
      e.mesh.group.position.set(m.x, heightAt(m.x, m.z), m.z);
      e.mesh.group.rotation.y = m.heading || 0;
      e.speed = 0;
    } else {
      e.speed = Math.hypot(m.x - e.data.x, m.z - e.data.z);
    }
    if (m.current_state !== previousState) {
      if (m.current_state === 'hurt') {
        e.animOverride = 'hurt';
        e.animOverrideUntil = performance.now() + 620;
      } else if (m.current_state === 'dead' || m.current_state === 'gone') {
        e.animOverride = m.current_state;
        e.animOverrideUntil = Infinity;
      } else {
        e.animOverride = null;
        e.animOverrideUntil = 0;
      }
    }
    e.data = m; e.tx = m.x; e.tz = m.z;
  }
  if (eco.battle3d) showBattle(eco.battle3d);
}
let ecologyTimer = 0;
async function ecologyTick(now) {
  if (now - ecologyTimer < 1000) return;
  ecologyTimer = now;
  if (!token || !characterId) return; // 游客：妖兽静态觅食演示，不结算
  try {
    const r = await api('/ecology/tick', { characterId, x: +player.x.toFixed(2), z: +player.z.toFixed(2),
      place_id: SCENE.place_id, dt: 1 });
    if (r.j.ok) {
      applyEcology(r.j.ecology);
      for (const ev of r.j.events || []) {
        if (ev.type === 'detected') onMonsterDetected(ev.monster_id);
        else if (ev.type === 'alert') showToast('附近妖兽警觉起来了');
        else if (ev.type === 'flee') showToast('妖兽受惊逃离');
        else if (ev.type === 'deaggro') showToast('妖兽放弃追击，返回栖息地');
        else if (ev.type === 'forage_start') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '抵达' + (ev.patch_name || '觅食点') + '，开始进食（约' + ev.duration + '秒）');
        }
        else if (ev.type === 'forage_interrupted') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '被惊扰，停止进食并离开' + (ev.patch_name || '觅食点'));
        }
        else if (ev.type === 'forage') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '正在' + (ev.terrain || '栖息地') + '觅食：' + ev.resource +
            (Number.isFinite(ev.patch_stock) ? '（食物余量 ' + ev.patch_stock + '/' + ev.patch_max + '）' : '') +
            (ev.weather_hint ? '；' + ev.weather_hint : ''));
        }
        else if (ev.type === 'forage_depleted') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '发现' + (ev.patch_name || '食物带') + '暂时枯竭' +
            (ev.next_patch_id ? '，正迁往其他觅食点' : '，附近暂时没有可用食物'));
        }
        else if (ev.type === 'seek_water') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '口渴了，正前往' + (ev.water_name || '附近水源'));
        }
        else if (ev.type === 'drink_start') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '抵达' + (ev.water_name || '水源') + '，正在饮水');
        }
        else if (ev.type === 'drink') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '饮水完毕，恢复活动');
        }
        else if (ev.type === 'hunger_seek_food') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '饥饿难耐，开始寻找食物');
        }
        else if (ev.type === 'natural_injury') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + (ev.stage >= 2 ? '因长期缺水缺食，已极度虚弱' : '因补给不足开始虚弱'));
        }
        else if (ev.type === 'natural_death') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '因长期缺乏生存补给而死亡，尸体将在一段时间后自然刷新');
        }
        else if (ev.type === 'hunt_spotted') {
          const hunter = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '捕食者';
          const prey = monsterMeshes.get(ev.prey_id)?.data?.monster_name || '猎物';
          showToast(hunter + '发现了受伤的' + prey + '，开始潜伏追踪');
        }
        else if (ev.type === 'prey_alert') {
          const hunter = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '捕食者';
          const prey = monsterMeshes.get(ev.prey_id)?.data?.monster_name || '猎物';
          showToast(prey + '察觉到' + hunter + '靠近，开始逃跑');
        }
        else if (ev.type === 'predation_kill') {
          const hunter = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '捕食者';
          const prey = monsterMeshes.get(ev.prey_id)?.data?.monster_name || ev.prey_name || '猎物';
          showToast(hunter + '完成捕食：' + prey + '倒在了野外');
        }
        else if (ev.type === 'predation_escape') {
          const prey = monsterMeshes.get(ev.prey_id)?.data?.monster_name || ev.prey_name || '猎物';
          showToast(prey + '挣脱了扑击，带伤逃入林中');
        }
        else if (ev.type === 'hunt_lost') {
          const hunter = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '捕食者';
          showToast(hunter + '失去了猎物踪迹');
        }
        else if (ev.type === 'territory_encounter' || ev.type === 'territory_clash') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          const rival = monsterMeshes.get(ev.rival_id)?.data?.monster_name || '另一只妖兽';
          showToast(name + '与' + rival + (ev.outcome === '驱赶' ? '发生领地驱赶' : '发生领地对峙'));
        }
        else if (ev.type === 'respawn') {
          const name = monsterMeshes.get(ev.monster_id)?.data?.monster_name || '妖兽';
          showToast(name + '已在原栖息地重新出现');
        }
      }
      if (r.j.taskUpdate) { showToast('已避开妖兽安全通过'); loadStory(); }
    }
  } catch { /* 网络抖动下轮再试 */ }
}
function onMonsterDetected(monsterId) {
  const e = monsterMeshes.get(monsterId); if (!e || battleState || dialogueOpen) return;
  if (performance.now() < encounterCooldownUntil) return;
  if (travel.state === 'TRAVELING') interruptTravel('遭遇妖兽');
  showEncounter(e.data);
}
function showEncounter(m) {
  const name = m.known_level >= 1 ? m.monster_name : '未知妖兽';
  openChoiceDialogue(`遭遇 · ${name}`,
    `<p>${m.known_level >= 1 ? escapeHtml(m.behavior_hint || '') : '林影里有双眼睛盯着你，轮廓看不真切。'}</p>
     <p class="note">${escapeHtml(m.sign_text || '')} 距离约${escapeHtml(m.dist ?? '?')}米。不强制战斗，可观察、规避或撤离。</p>`,
    [{ choice_id: 'fight', text: '迎战' }, { choice_id: 'observe', text: '观察辨识' },
     { choice_id: 'avoid', text: '避开它' }, { choice_id: 'evacuate', text: '撤回村里' }],
    async (choiceId) => {
      closeDialogue();
      encounterCooldownUntil = performance.now() + 8000;
      if (!token || !characterId) { showToast('游客演示：登录后战斗/观察才结算存档'); return; }
      if (choiceId === 'fight') {
        const r = await api('/battle3d', { characterId, op: 'start', monster_id: m.monster_id,
          x: player.x, z: player.z, place_id: SCENE.place_id, source: 'encounter',
          requestId: 'b3d_start_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '_' + Math.random().toString(36).slice(2)) });
        if (r.j.ok) { applyEcology(r.j.ecology); showBattle(r.j.battle3d); }
        else showToast(r.j.error || '无法交战');
      } else if (choiceId === 'observe') {
        const r = await api('/ecology/action', { characterId, op: 'observe', monster_id: m.monster_id,
          x: player.x, z: player.z, place_id: SCENE.place_id });
        if (r.j.ok) {
          const mm = r.j.monster;
          showResult(`${mm.monster_name} · 辨识`,
            `${mm.realm_band}境 · 气血${mm.attributes.hp} 攻击${mm.attributes.atk} · 技能「${mm.skills[0].name}」${mm.skills[0].desc}。警戒${mm.alert_range}米，侦测${mm.detection_range}米。可能掉落：${mm.drop_hint.join('、')}。`);
          if (r.j.story) { storyState = r.j.story; renderTasks(); }
          const e = monsterMeshes.get(m.monster_id); if (e) e.data = mm;
        } else showToast(r.j.error || '观察失败');
      } else {
        const r = await api('/ecology/action', { characterId, op: choiceId, monster_id: m.monster_id,
          x: player.x, z: player.z, place_id: SCENE.place_id });
        showToast(r.j.note || r.j.error || '已处理');
        if (r.j.ecology) applyEcology(r.j.ecology);
      }
    });
}
function hpBar(hp, max) {
  // 服务端数值异常或最大气血为0时，血条保持稳定，不输出 NaN/Infinity 样式。
  const current = Number(hp), maximum = Number(max);
  const pct = Number.isFinite(current) && Number.isFinite(maximum) && maximum > 0
    ? Math.max(0, Math.min(100, current / maximum * 100)) : 0;
  return `<div class="hpbar"><i style="width:${pct.toFixed(2)}%"></i></div>`;
}
let battleActionPending = false;
let selectedBattleSkillId = '';
let playerCombatPose = null;
function showBattle(b) {
  if (!b) return;
  battleState = b;
  resetWorldInput();
  battleEl.classList.add('show');
  const skills = Array.isArray(b.skills) ? b.skills : [];
  if (!skills.some(skill => skill.technique_id === selectedBattleSkillId))
    selectedBattleSkillId = skills[0]?.technique_id || '';
  const selectedSkill = skills.find(skill => skill.technique_id === selectedBattleSkillId) || skills[0] || null;
  const distance = Number.isFinite(b.monster?.x) && Number.isFinite(b.monster?.z)
    ? Math.hypot(player.x - b.monster.x, player.z - b.monster.z) : Infinity;
  const inAttackRange = distance <= 2.8;
  const skillOptions = skills.map(skill => {
    const readyText = skill.ready ? '可用' : `冷却至第${skill.ready_exchange}次交锋`;
    return `<option value="${escapeHtml(skill.technique_id)}" ${skill.technique_id === selectedBattleSkillId ? 'selected' : ''}>${escapeHtml(skill.technique_name)} · ${escapeHtml(skill.skill_name)}（${readyText}）</option>`;
  }).join('');
  const skillInfo = selectedSkill
    ? `${escapeHtml(selectedSkill.skill_name)} · ${selectedSkill.kind === 'damage' ? '攻击' : selectedSkill.kind === 'heal' ? '回复' : '护盾'} · ${selectedSkill.ready ? '当前可用' : `冷却至第${selectedSkill.ready_exchange}次交锋`}`
    : '尚未习得可用于战斗的功法技能';
  const log = (b.log || []).slice(-5).map(l => `<div>${escapeHtml(l.text)}</div>`).join('');
  const pillRemaining = Number(b.pill?.remaining ?? Math.max(0, (b.pill?.maxPerBattle || 0) - (b.pill?.used || 0)));
  const pillReady = pillRemaining > 0 && b.pill?.available !== false;
  const artifactReady = !!b.artifact?.obtained && b.artifact?.state === 'hovering' &&
    Number(b.artifact?.durability) > 0 && Number(b.exchange) >= Number(b.artifact?.ready_exchange || 1);
  battleEl.innerHTML = `
    <div class="bhead"><b>${escapeHtml(b.monster_name)}</b><span>第${escapeHtml(b.exchange)} / ${escapeHtml(b.maxExchanges)}次交锋</span></div>
    <div class="bmeta"><span>撤退成功率 ${escapeHtml(b.retreat_rate)}%</span><span>双方距离 ${Number.isFinite(distance) ? distance.toFixed(1) + '米' : '未知'}</span></div>
    ${hpBar(b.monster.hp, b.monster.maxHp)}<div class="bnum">妖兽气血 ${escapeHtml(b.monster.hp)}/${escapeHtml(b.monster.maxHp)} · ${escapeHtml(b.monster.current_state)}</div>
    ${hpBar(b.player.hp, b.player.maxHp)}<div class="bnum">你的气血 ${escapeHtml(b.player.hp)}/${escapeHtml(b.player.maxHp)}${b.player.shield ? ` · 护盾${escapeHtml(b.player.shield)}` : ''}</div>
    <div class="bskill"><label for="battleSkillSelect">功法技能</label><select id="battleSkillSelect" ${skills.length ? '' : 'disabled'}>${skillOptions || '<option>暂无可用功法</option>'}</select><small>${skillInfo}</small></div>
    <div class="bstatus">${inAttackRange ? '已进入普通攻击距离，可以出手。' : '距离较远：先观察/防御一回合，让妖兽主动逼近后再攻击。'}</div>
    <div class="blog">${log}</div>
    <div class="bbtns">
      <button data-act="attack" ${!inAttackRange ? 'disabled title="距离超过2.8米，等待妖兽靠近"' : ''}>普通攻击</button>
      <button data-act="skill" ${!selectedSkill || !selectedSkill.ready ? 'disabled title="未习得技能或技能冷却中"' : ''}>施展功法</button>
      <button data-act="defend">防御</button>
      <button data-act="pill" ${!pillReady ? 'disabled title="无可用丹药或本场服丹次数已满"' : ''}>服丹（余${pillRemaining}）</button>
      <button data-act="artifact" ${!artifactReady ? 'disabled title="法宝未悬浮、耐久不足或仍在冷却"' : ''}>照水月华</button>
      <button data-act="retreat">尝试撤退</button>
    </div>`;
  const skillSelect = battleEl.querySelector('#battleSkillSelect');
  skillSelect?.addEventListener('change', () => { selectedBattleSkillId = skillSelect.value; showBattle(battleState); });
  battleEl.querySelectorAll('.bbtns button').forEach(btn => {
    btn.disabled = btn.disabled || battleActionPending;
    btn.addEventListener('click', () => battleAct(btn.dataset.act));
  });
}
async function battleAct(action) {
  if (!battleState || battleActionPending) return;
  battleActionPending = true;
  battleEl.querySelectorAll('button').forEach(btn => { btn.disabled = true; });
  const beforePlayerHp = Number(battleState.player?.hp);
  const beforeMonsterHp = Number(battleState.monster?.hp);
  const battleId = battleState.battle_id;
  const body = { characterId, op: 'act', action, x: +player.x.toFixed(2), z: +player.z.toFixed(2),
    place_id: SCENE.place_id, requestId: 'b3d_' + battleId + '_' + battleState.exchange + '_' + action };
  if (action === 'skill') {
    body.skillId = battleEl.querySelector('#battleSkillSelect')?.value || selectedBattleSkillId;
    if (!body.skillId) {
      battleActionPending = false;
      showToast('尚未习得可用功法');
      if (battleState) showBattle(battleState);
      return;
    }
  }
  // 仅在请求发出时触发动作；最终受击/死亡必须以服务端结算为准。
  if (['attack', 'skill', 'artifact'].includes(action)) {
    setCharacterAssetState(playerMesh, 'attack');
    playerCombatPose = { type: 'attack', started: performance.now(), until: performance.now() + 520 };
  }
  let r;
  try {
    r = await api('/battle3d', body);
  } catch (error) {
    showToast('战斗请求异常，已解除操作锁，请检查网络后重试');
    return;
  } finally {
    // 无论请求正常返回还是意外抛错，都必须解除前端操作锁。
    battleActionPending = false;
    battleEl.querySelectorAll('button').forEach(btn => { btn.disabled = false; });
  }
  if (!r?.j?.ok) {
    showToast(r?.j?.error || '战斗请求未成功，状态未更新');
    if (battleState) showBattle(battleState);
    return;
  }
  if (r.j.ecology) applyEcology(r.j.ecology);
  if (r.j.story) { storyState = r.j.story; renderTasks(); }
  const settledBattle = r.j.battle3d;
  // 以服务端本回合日志驱动妖兽攻击演出；日志只决定表现，不参与命中/伤害判定。
  const lastMonsterAction = [...(settledBattle?.log || [])].reverse()
    .find(entry => entry?.actor === 'monster' && ['attack', 'skill'].includes(entry.action));
  if (lastMonsterAction && settledBattle?.monster_id) {
    const attacker = monsterMeshes.get(settledBattle.monster_id);
    if (attacker && attacker.data?.current_state !== 'dead' && attacker.data?.current_state !== 'gone') {
      attacker.animOverride = 'attack';
      attacker.animOverrideUntil = performance.now() + 780;
    }
  }
  const afterPlayerHp = Number(settledBattle?.player?.hp);
  const afterMonsterHp = Number(settledBattle?.monster?.hp);
  // 仅在服务端确认妖兽气血下降时显示命中反馈；未命中不生成命中特效。
  if (['attack', 'skill', 'artifact'].includes(action) &&
      Number.isFinite(beforeMonsterHp) && Number.isFinite(afterMonsterHp) &&
      afterMonsterHp < beforeMonsterHp && settledBattle?.monster) {
    const impactKind = action === 'artifact' ? 'artifact' : action === 'attack' ? 'attack' : 'skill';
    spawnCombatImpact(impactKind, settledBattle.monster.x, settledBattle.monster.z);
    spawnCombatDamageNumber(beforeMonsterHp - afterMonsterHp, settledBattle.monster.x, settledBattle.monster.z);
    const struckMonster = monsterMeshes.get(settledBattle.monster_id);
    if (struckMonster && struckMonster.data?.current_state !== 'dead') {
      struckMonster.animOverride = 'hurt';
      struckMonster.animOverrideUntil = performance.now() + 680;
    }
  }
  if (Number.isFinite(beforePlayerHp) && Number.isFinite(afterPlayerHp) && afterPlayerHp < beforePlayerHp)
    spawnCombatDamageNumber(beforePlayerHp - afterPlayerHp, player.x, player.z, false, 'player');
  if (r.j.outcome === 'defeat' || (r.j.done && r.j.outcome === 'defeat')) {
    setCharacterAssetState(playerMesh, 'death');
    playerCombatPose = { type: 'death', until: Infinity };
  } else if (Number.isFinite(beforePlayerHp) && Number.isFinite(afterPlayerHp) && afterPlayerHp < beforePlayerHp) {
    setCharacterAssetState(playerMesh, 'hit');
    playerCombatPose = { type: 'hit', until: performance.now() + 720 };
  } else if (Number.isFinite(beforeMonsterHp) && Number.isFinite(afterMonsterHp) && afterMonsterHp < beforeMonsterHp) {
    // 主角动作已经播放；妖兽实际受击由服务端生态状态决定，不在此猜测妖兽身份。
  }
  if (r.j.done) {
    // 终局以服务端生态状态为准，清除战斗期间的临时攻击覆盖，避免撤退/逃跑后残留攻击姿态。
    const finishedMonster = settledBattle?.monster_id ? monsterMeshes.get(settledBattle.monster_id) : null;
    if (finishedMonster && !['dead', 'gone'].includes(finishedMonster.data?.current_state)) {
      finishedMonster.animOverride = null;
      finishedMonster.animOverrideUntil = 0;
    }
    resetWorldInput();
    battleState = null;
    battleEl.classList.remove('show');
    const title = { victory: '战斗胜利', defeat: '不敌重伤', retreated: '成功撤退',
      beast_fled: '妖兽逃离', draw: '缠斗未决' }[r.j.outcome] || '战斗结束';
    const resume = r.j.travelResume ? '原赶路已暂停，点任务可继续/重新规划，或取消。' : '';
    showBattleResult(title, r.j.outcome, r.j.drops || [], resume, r.j.witnesses || []);
    if (r.j.travelResume) showTravelBar('战斗结束，点任务继续赶路');
  } else showBattle(r.j.battle3d);
}
function updateMonsters(dt, t) {
  nearestMonster = null;
  updateAmbientWildlife(dt,t);
  for (const e of monsterMeshes.values()) {
    const g = e.mesh.group;
    const dx = e.tx - g.position.x, dz = e.tz - g.position.z;
    const d = Math.hypot(dx, dz);
    const step = Math.min(d, dt * 4.5);
    if (d > 0.02) { g.position.x += dx / d * step; g.position.z += dz / d * step; }
    g.position.y = heightAt(g.position.x, g.position.z);
    const targetHeading = e.data.heading ?? g.rotation.y;
    let dh = targetHeading - g.rotation.y;
    while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
    g.rotation.y += dh * Math.min(1, dt * 6);
    const distP = Math.hypot(player.x - g.position.x, player.z - g.position.z);
    e.data.dist = +distP.toFixed(1);
    // 已死亡、已消失或正在逃离的妖兽不可再次触发近距离遭遇入口。
    const encounterable = !['dead', 'gone', 'flee'].includes(e.data.current_state);
    if (distP < 9 && encounterable && (!nearestMonster || distP < nearestMonster.data.dist))
      nearestMonster = e;
    e.mesh.group.visible = distP < 48 && e.data.current_state !== 'gone'; // 远距妖兽不渲染，保draw基线
    if (e.animOverride && performance.now() > e.animOverrideUntil && e.animOverride !== 'dead' && e.animOverride !== 'gone') {
      e.animOverride = null; e.animOverrideUntil = 0;
    }
    const visualState = e.animOverride || e.data.current_state;
    if (e.mesh.group.visible) animateMonster(e.mesh, visualState, d > 0.1 ? 2.5 : 0, dt, t);
  }
}

// ---- 服务端衔接 ----
const token=localStorage.getItem('fc_token')||'';
let characterId=null,lastSave=0;
let characterStage=null, reincarnationBusy=false;
const statusEl=document.getElementById('status');
async function initFromServer(){
  if(!token){statusEl.textContent='游客演示（未登录）：位置不存档。';return;}
  try{const r=await fetch(API_CFG.apiUrl('/characters'),{headers:{...(API_CFG.publishableKey?{apikey:API_CFG.publishableKey}:{}),Authorization:'Bearer '+token}});
    const j=await r.json();
    if(!j?.ok||!Array.isArray(j.characters)){statusEl.textContent='角色列表读取失败：已停止加载角色存档。';showToast('角色列表读取失败，在线存档未加载');return;}
    const wanted=localStorage.getItem('fc_char');
    const chars=j.characters;
    const c=wanted?chars.find(v=>String(v.id)===String(wanted)):chars.length===1?chars[0]:null;
    if(wanted&&!c){statusEl.textContent='上次选择的角色不属于当前账号或已不可用，请重新选择角色。';showToast('角色选择无效，请重新选择角色');return;}
    if(!c){statusEl.textContent=chars.length?'当前账号有多个角色，请先选择角色。':'当前账号尚无角色，请先创建角色。';showToast(chars.length?'当前账号有多个角色，请先选择角色':'当前账号尚无角色，请先创建角色');return;}
    if(c.id===undefined||c.id===null||String(c.id)===''){statusEl.textContent='角色资料缺少有效ID，已停止加载存档。';showToast('角色资料异常，在线存档未加载');return;}
    characterId=c.id;
    characterStage=c.stage||'formal';
    const pos=c.pos;
    if(pos&&pos.place_id===SCENE.place_id&&Number.isFinite(pos.x)&&Number.isFinite(pos.z)){
      player.x=pos.x;player.z=pos.z;
      if(Number.isFinite(pos.heading))player.heading=pos.heading;
      player.y=heightAt(player.x,player.z);
    }
    statusEl.textContent=`已登录：${c.name||'角色'} · ${c.location||'未知地点'}`;
    if(characterStage==='dead') { setTimeout(()=>openReincarnationPanel(c),180); }
  }catch{
    characterId=null;
    statusEl.textContent='账号服务连接失败：已停止加载存档与在线结算，请检查网络后重新进入。';showToast('账号服务连接失败，在线存档与结算已停止');
  }
}
async function savePos(){ if(!token||!characterId)return;
  try{await fetch(API_CFG.apiUrl('/position'),{method:'POST',headers:{'Content-Type':'application/json',...(API_CFG.publishableKey?{apikey:API_CFG.publishableKey}:{}),Authorization:'Bearer '+token},
    body:JSON.stringify({characterId,place_id:SCENE.place_id,x:+player.x.toFixed(2),z:+player.z.toFixed(2),heading:+player.heading.toFixed(3)})});}catch{} }
applyDebugMode();
loadEcologyMeta().then(() => initFromServer()).then(async () => {
  if (token && characterId && characterStage === 'childhood') {
    const data = await api('/origins');
    const current = await api('/character?id='+encodeURIComponent(characterId));
    const origin = data.j?.origins?.find(o => o.id === current.j?.character?.origin);
    if (origin) showChildhoodSequence(origin, Number(current.j?.character?.childhoodStep)||0);
    else showToast('童年剧情资料暂不可用，请勿重复创建角色');
  } else await loadStory();
}).then(async () => { if (token && characterId && characterStage !== 'childhood') { const r = await api('/ecology?characterId=' + characterId); if (r.j.ok) applyEcology(r.j.ecology); } });
addEventListener('beforeunload',()=>{if(token&&characterId)fetch(API_CFG.apiUrl('/position'),
  {method:'POST',keepalive:true,headers:{'Content-Type':'application/json',...(API_CFG.publishableKey?{apikey:API_CFG.publishableKey}:{}),Authorization:'Bearer '+token},
   body:JSON.stringify({characterId,place_id:SCENE.place_id,x:player.x,z:player.z,heading:player.heading})}).catch(()=>{});});

function resize(){renderer.setSize(innerWidth,innerHeight);camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();}
addEventListener('resize',resize);resize();

const hud=document.getElementById('hud');
let last=performance.now(),fpsN=0,fpsT=0,fps=0,frameMs=0,frameNo=0;
window.__perf={fps:0,frameMs:0,drawCalls:0,triangles:0};
function loop(now){
  requestAnimationFrame(loop);
  const t0=performance.now();
  const dt=Math.min(0.05,(now-last)/1000);last=now;
  updateTribulationVisual(dt,now);
  fpsN++;fpsT+=dt;if(fpsT>=0.5){fps=Math.round(fpsN/fpsT);fpsN=0;fpsT=0;}
  const kbF=(keys.KeyW||keys.ArrowUp?1:0)-(keys.KeyS||keys.ArrowDown?1:0)-dirInput.y;
  const kbS=(keys.KeyD||keys.ArrowRight?1:0)-(keys.KeyA||keys.ArrowLeft?1:0)+dirInput.x;
  const manualMag = Math.hypot(kbF-joy.y, kbS+joy.x);
  if (!dialogueOpen && !battleState && travel.state==='TRAVELING' && manualMag > 0.25) interruptTravel('手动接管');
  let input;
  if (dialogueOpen || battleState) input = {forward:0,strafe:0,camYaw};
  else if (travel.state==='TRAVELING') {
    const st = travel.step(player, dt);
    if(st.moving){ if(!window.__stuck||Math.hypot(player.x-window.__stuck.x,player.z-window.__stuck.z)>2) window.__stuck={x:player.x,z:player.z,t:now};
      else if(now-window.__stuck.t>2500){ window.__stuck={x:player.x,z:player.z,t:now}; const tid=travel.task.task_id; travel.wp=Math.min(travel.wp+2,travel.path.length-1); showToast('路线受阻，已跳过卡点继续'); } }
    if (st.arrived) { input = {forward:0,strafe:0,camYaw}; onArriveCheck(); }
    else if (st.moving) {
      if (st.checkpointDue) onCheckpoint();
      // 期望世界方向→stepMovement输入（forward向量=(-sin,-cos)）
      input = { forward: st.mag, strafe: 0, camYaw: Math.atan2(-st.dirX, -st.dirZ) };
    } else input = {forward:0,strafe:0,camYaw};
  } else input = {forward:kbF-joy.y,strafe:kbS+joy.x,camYaw};
  stepMovement(player,input,dt);
  const turnRate=dt>0?(player.heading-prevHeading)/dt:0; prevHeading=player.heading;
  playerMesh.group.position.set(player.x,player.y,player.z);
  playerBlob.position.set(player.x,player.y+0.05,player.z);
  playerMesh.group.rotation.y=player.heading;
  animateCharacter(playerMesh,player.speed,dt,now/1000,{turnRate,combatAction:playerCombatPose && performance.now() < playerCombatPose.until ? playerCombatPose.type : null,combatProgress:playerCombatPose?.started ? Math.min(1,(performance.now()-playerCombatPose.started)/520) : 0});
  if (playerCombatPose && performance.now() >= playerCombatPose.until && playerCombatPose.type !== 'death') playerCombatPose = null;
  updateCharacterAssetAnimations(dt,playerMesh,player.speed,npcMeshes,talkingId);
  for(const p of npcMeshes){
    const dx=player.x-p.def.x,dz=player.z-p.def.z,dist=Math.hypot(dx,dz);
    if(dist>42&&talkingId!==p.def.person_id) continue; // 远距NPC跳过动画更新（不可见细节）
    let look=0;
    if(dist<9){ let want=Math.atan2(dx,dz)-p.def.heading;
      while(want>Math.PI)want-=Math.PI*2;while(want<-Math.PI)want+=Math.PI*2; look=want; }
    animateCharacter(p,0,dt,now/1000,{lookYaw:look,talking:talkingId===p.def.person_id});
  }
  ecologyTick(now); updateMonsters(dt, now/1000); updateEcologyWaterMotion(now);
  // 接近提示（妖兽遭遇优先）
  if(!dialogueOpen && !battleState && nearestMonster && nearestMonster.data.dist < 7){
    promptEl.textContent=`⚔ ${nearestMonster.data.known_level>=1?nearestMonster.data.monster_name:'未知妖兽'}（点此遭遇处理）`;
    promptEl.classList.add('show');
  } else if(!dialogueOpen){ const st=interactionState(player);
    if(st.canInteract){promptEl.textContent=`💬 ${st.prompt}（点此或按E）`;promptEl.classList.add('show');}
    else promptEl.classList.remove('show'); }
  for(const wm of windMaterials){const u=wm.userData.windUniform;if(u)u.value=now/1000;}
  waterMesh.position.y=-1.15+Math.sin(now/1400)*0.025;
  if(waterMesh.userData.shader)waterMesh.userData.shader.uniforms.uTime.value=now/1000;
  if(waterMesh.userData.tex)waterMesh.userData.tex.offset.y=(now/26000)%1; // 水纹缓流
  const cp=cameraPos(player,camYaw,camPitch,camDist);
  camera.position.set(cp.x,cp.y,cp.z);
  // 构图：注视点前移至角色前方，主角落画面中下偏中央，前方留探索空间
  const fx=Math.sin(player.heading),fz=Math.cos(player.heading);
  camera.lookAt(cp.lookX+fx*2.6,cp.lookY+0.55,cp.lookZ+fz*2.6);
  sun.position.set(player.x+62,88,player.z+36);sun.target.position.set(player.x,0,player.z);
  if(DEBUG&&(frameNo%15===0))hud.textContent=`石溪村 · ${player.x.toFixed(1)}, ${player.z.toFixed(1)} · ${player.running?'奔跑':player.moving?'行走':'站立'} · ${fps}fps`; // HUD降频，正式模式不写DOM
  if(now-lastSave>3000&&player.moving){lastSave=now;savePos();}
  frameNo++;
  if(frameNo%30===0 && storyState) renderTasks();
  if(player.moving||travel.state==='TRAVELING'||frameNo%3===0)renderer.shadowMap.needsUpdate=true;
  renderer.render(scene,camera);
  frameMs=frameMs*0.9+(performance.now()-t0)*0.1;
  window.__perf={fps,frameMs:+frameMs.toFixed(2),drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles};
}
requestAnimationFrame(loop);
window.__fcAssets={pipeline:assetPipeline,readiness:getAssetReadiness,characterState:getCharacterAssetState,setCharacterState:setCharacterAssetState};
window.__fc3d={player,scene,camera,renderer,SCENE,tryInteract,closeDialogue,travel,startTravel,confirmArrivalInteract,getStory:()=>storyState,monsterMeshes,showEncounter,showBattle,battleAct,getBattle:()=>battleState,API_CFG,
  setCam:(y,p,d)=>{camYaw=y;camPitch=p;camDist=d;},teleport:(x,z,h)=>{player.x=x;player.z=z;if(h!==undefined)player.heading=h;}};
