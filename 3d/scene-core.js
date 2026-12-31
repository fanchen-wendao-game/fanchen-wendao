// 石溪村3D场景核心（纯逻辑，无渲染依赖，Node可测）
// place_id 复用 A批 WORLD_PLACES：site_shixi。坐标系：x东 z南，单位米，区域 160x160。
export const SCENE = {
  place_id: 'site_shixi', name: '石溪村', version: 2,
  bounds: { minX: -78, maxX: 78, minZ: -78, maxZ: 78 },
  spawn: { x: 0, z: 26, heading: Math.PI }, // 村口石桥南端，面朝北（村内）
  // 溪流：沿 x=-34 纵贯南北，宽 10；石桥在 z=18..26 跨溪（桥面可走）
  river: { x: -34, halfWidth: 5, bridgeZ: [14, 30], bridgeHalfWidth: 3.2 },
  buildings: [
    { id:'house_shen', name:'沈砚叔猎户屋', x:-14, z:-6, w:10, d:8, h:5.2, rot:0, roof:0x4a5d6b, wall:0xf2e8d5, archetype:'hunter' },
    { id:'house_yaoshi', name:'药师堂', x:16, z:-14, w:12, d:9, h:6, rot:0, roof:0x51665a, wall:0xf5eedd, archetype:'herbalist' },
    { id:'house_ahe', name:'阿禾家', x:-12, z:8, w:8, d:7, h:4.6, rot:0, roof:0x6b5548, wall:0xefe3cc, archetype:'gatherer' },
    { id:'house_luchi', name:'陆迟家', x:14, z:4, w:8, d:7, h:4.6, rot:0, roof:0x4a5d6b, wall:0xf2e8d5, archetype:'youth' },
    { id:'house_1', name:'民居', x:30, z:-30, w:9, d:7, h:4.8, rot:0.2, roof:0x5d4a3a, wall:0xe9dcc0, archetype:'weaver' },
    { id:'house_2', name:'民居', x:-4, z:-34, w:9, d:7, h:4.8, rot:-0.15, roof:0x51665a, wall:0xf5eedd, archetype:'woodworker' },
    { id:'house_3', name:'民居', x:34, z:18, w:8, d:7, h:4.6, rot:0, roof:0x6b5548, wall:0xefe3cc, archetype:'family' },
    { id:'house_4', name:'民居', x:-52, z:-20, w:8, d:7, h:4.6, rot:0.1, roof:0x4a5d6b, wall:0xf2e8d5, archetype:'farmer' },
    { id:'house_5', name:'民居', x:8, z:38, w:9, d:7, h:4.8, rot:0, roof:0x5d4a3a, wall:0xe9dcc0, archetype:'farmer' },
  ],
  npcs: [
    { person_id:'person_shen_yanshu', name:'沈砚叔', x:-14, z:1.5, heading:0, role:'猎户', visual_id:'char_shen_yanshu_v2', asset_version:2 },
    { person_id:'person_a_he', name:'阿禾', x:-20, z:16, heading:1.2, role:'采药女', visual_id:'char_a_he_v2', asset_version:2 },
    { person_id:'person_lu_chi', name:'陆迟', x:8, z:12, heading:-0.6, role:'少年', visual_id:'char_lu_chi_v2', asset_version:2 },
    { person_id:'person_yao_shi', name:'药师', x:16, z:-7.5, heading:0, role:'村中坐堂药师', visual_id:'char_yao_shi_v2', asset_version:2 },
  ],
  fields: [ {x:44,z:-8,w:26,d:18}, {x:46,z:34,w:24,d:16}, {x:-58,z:26,w:22,d:20} ],
  // 院落篱笆（线段碰撞，与视觉一致；南侧留院门缺口）
  fences: [
    {x1:-20,z1:2.6,x2:-15.6,z2:2.6},{x1:-12.4,z1:2.6,x2:-8,z2:2.6},{x1:-20,z1:2.6,x2:-20,z2:-11},{x1:-8,z1:2.6,x2:-8,z2:-11},
    {x1:9,z1:-7.6,x2:14.2,z2:-7.6},{x1:17.8,z1:-7.6,x2:23,z2:-7.6},{x1:9,z1:-7.6,x2:9,z2:-20},{x1:23,z1:-7.6,x2:23,z2:-20},
    {x1:-17,z1:13,x2:-13.6,z2:13},{x1:-10.4,z1:13,x2:-7,z2:13},{x1:-17,z1:13,x2:-17,z2:3.4},{x1:-7,z1:13,x2:-7,z2:3.4},
  ],
  // 树木/岩石确定性布点（种子伪随机，避开道路/建筑/溪流在生成时过滤）
  treeSeed: 20261231, treeCount: 90, rockCount: 26,
};
function rng(seed){ let s=seed>>>0; return ()=>{ s=(s*1664525+1013904223)>>>0; return s/4294967296; }; }
// 道路：南北主道 x∈[-3,3]（z -60..60），东西道 z∈[19,25] 通石桥，支路至药师堂
export function roadFactor(x,z){
  const dMain = Math.abs(x), dEast = Math.abs(z-22), dBranch = Math.abs(z+10);
  let f = 0;
  if (z>-62 && z<62) f = Math.max(f, Math.max(0, 1-Math.max(0,dMain-3)/4));
  if (x>-60 && x<46) f = Math.max(f, Math.max(0, 1-Math.max(0,dEast-3)/4));
  if (x>-2 && x<24) f = Math.max(f, Math.max(0, 1-Math.max(0,dBranch-2.4)/3.6));
  return Math.min(1,f);
}
export function heightAt(x,z){
  // 丘陵地形：边缘抬升成山，村内平缓；溪谷下切；道路压平
  const edge = Math.max(Math.abs(x),Math.abs(z));
  let h = Math.sin(x*0.045)*Math.cos(z*0.04)*1.6 + Math.sin((x+z)*0.021)*1.1;
  h += Math.max(0, edge-56)*0.55;                       // 四周山体
  h += Math.max(0, -z-40)*0.18;                          // 北面后山抬升
  const dxr = Math.abs(x-SCENE.river.x);
  const valley = Math.max(0, 1-dxr/14);
  h = h*(1-valley*0.75) - valley*valley*2.6;             // 溪谷下切
  const rf = roadFactor(x,z);
  const roadH = Math.sin(z*0.03)*0.5;
  h = h*(1-rf) + roadH*rf;
  // 建筑地基压平
  for (const b of SCENE.buildings){
    const d = Math.max(Math.abs(x-b.x)-b.w/2, Math.abs(z-b.z)-b.d/2);
    if (d<5){ const f=Math.max(0,1-Math.max(0,d)/5); h = h*(1-f) + 0.2*f; }
  }
  // 石桥桥面
  if (Math.abs(x-SCENE.river.x)<SCENE.river.halfWidth+4 && z>SCENE.river.bridgeZ[0] && z<SCENE.river.bridgeZ[1])
    h = Math.max(h, 0.55 - Math.abs(z-22)*0.01);
  return h;
}
export function isWater(x,z){
  if (Math.abs(x-SCENE.river.x) >= SCENE.river.halfWidth) return false;
  if (z>SCENE.river.bridgeZ[0] && z<SCENE.river.bridgeZ[1]) return false; // 桥面
  return true;
}
export function scatter(){
  const r = rng(SCENE.treeSeed), trees=[], rocks=[];
  const clear = (x,z,pad)=> !isWater(x,z) && roadFactor(x,z)<0.25 &&
    SCENE.buildings.every(b=>Math.abs(x-b.x)>b.w/2+pad && Math.abs(z-b.z)>b.d/2+pad) &&
    SCENE.fields.every(f=>Math.abs(x-f.x)>f.w/2+2 || Math.abs(z-f.z)>f.d/2+2);
  let guard=0;
  while (trees.length<SCENE.treeCount && guard++<4000){
    const x=-74+r()*148, z=-74+r()*148;
    if (clear(x,z,3)){const typeRoll=r();trees.push({x,z,s:0.8+r()*0.7,kind:typeRoll<0.28?'bamboo':typeRoll<0.62?'broadleaf':'pine'});}
  }
  guard=0;
  while (rocks.length<SCENE.rockCount && guard++<2000){
    const x=-72+r()*144, z=-72+r()*144;
    if (clear(x,z,2)) rocks.push({x,z,s:0.5+r()*1.1,rot:r()*6.28});
  }
  return { trees, rocks };
}
const _scatter = scatter();
export function colliders(){
  const list = [];
  for (const b of SCENE.buildings) list.push({type:'obb', id:b.id, x:b.x, z:b.z, hw:b.w/2, hd:b.d/2, rot:b.rot||0});
  for (const f of SCENE.fences) list.push({type:'segment', ...f, r:0.16});
  // 石桥护栏（桥面两侧，与视觉栏杆一致）
  list.push({type:'segment', x1:SCENE.river.x-7.4, z1:18.9, x2:SCENE.river.x+7.4, z2:18.9, r:0.18});
  list.push({type:'segment', x1:SCENE.river.x-7.4, z1:25.1, x2:SCENE.river.x+7.4, z2:25.1, r:0.18});
  for (const n of SCENE.npcs) list.push({type:'circle', id:n.person_id, x:n.x, z:n.z, r:0.42});
  for (const t of _scatter.trees) list.push({type:'circle', x:t.x, z:t.z, r:0.45*t.s});
  for (const rk of _scatter.rocks) if (rk.s>0.8) list.push({type:'circle', x:rk.x, z:rk.z, r:0.7*rk.s});
  return list;
}
const COLLIDERS = colliders();
export const PLAYER_RADIUS = 0.42;
export const WALK_SPEED = 4.2, RUN_SPEED = 8.4;
// 一步移动：input {forward:-1..1, strafe:-1..1, run:bool, camYaw} 世界方向由摄像机朝向换算
export function stepMovement(state, input, dt){
  dt = Math.min(dt, 0.05);
  let mx = input.strafe||0, mz = input.forward||0;
  const len = Math.hypot(mx,mz);
  const moving = len > 0.01;
  let speed = 0;
  if (moving){
    mx/=Math.max(1,len); mz/=Math.max(1,len);
    const sin=Math.sin(input.camYaw||0), cos=Math.cos(input.camYaw||0);
    // camYaw=0 时摄像机在角色南侧看向北(-z)：forward→-z，strafe右→+x
    const wx = mx*cos - mz*sin, wz = -mx*sin - mz*cos;
    // 默认奔跑（胡定）：推满/键盘=WASD全速奔跑，摇杆轻推慢走；无专门奔跑键
    const mag = Math.min(1, len);
    speed = input.run ? RUN_SPEED : (mag < 0.45 ? WALK_SPEED*mag/0.45*0.75 : WALK_SPEED + (RUN_SPEED-WALK_SPEED)*((mag-0.45)/0.55));
    let nx = state.x + wx*speed*dt, nz = state.z + wz*speed*dt;
    // 分轴碰撞解析（贴墙滑动，不穿墙）
    nx = resolveAxis(nx, state.z, 'x'); nz = resolveAxis(nx, nz, 'z');
    // 深水阻挡（浅滩边缘可走：仅水域核心阻挡）
    if (isWater(nx,nz) && Math.abs(nx-SCENE.river.x) < SCENE.river.halfWidth-1.2){ nx=state.x; nz=state.z; speed=0; }
    nx = Math.max(SCENE.bounds.minX, Math.min(SCENE.bounds.maxX, nx));
    nz = Math.max(SCENE.bounds.minZ, Math.min(SCENE.bounds.maxZ, nz));
    const targetHeading = Math.atan2(wx, wz);
    state.heading = turnToward(state.heading, targetHeading, dt*10);
    state.x = nx; state.z = nz;
  }
  state.y = heightAt(state.x, state.z);
  state.speed = moving ? speed : 0;
  state.moving = moving && speed>0;
  state.running = !!(moving && speed > WALK_SPEED*1.15);
  return state;
}
function resolveAxis(nx, nz, axis){
  for (const c of COLLIDERS){
    if (c.type==='obb'){
      // 世界→建筑局部坐标（与视觉旋转一致），局部AABB推出再转回，贴墙滑动不卡角
      const cos=Math.cos(-c.rot), sin=Math.sin(-c.rot);
      let lx=(nx-c.x)*cos-(nz-c.z)*sin, lz=(nx-c.x)*sin+(nz-c.z)*cos;
      if (Math.abs(lx)<c.hw+PLAYER_RADIUS && Math.abs(lz)<c.hd+PLAYER_RADIUS){
        const px=c.hw+PLAYER_RADIUS-Math.abs(lx), pz=c.hd+PLAYER_RADIUS-Math.abs(lz);
        if (px<pz) lx=(lx<0?-1:1)*(c.hw+PLAYER_RADIUS); else lz=(lz<0?-1:1)*(c.hd+PLAYER_RADIUS);
        const c2=Math.cos(c.rot), s2=Math.sin(c.rot);
        nx=c.x+lx*c2-lz*s2; nz=c.z+lx*s2+lz*c2;
      }
    } else if (c.type==='segment'){
      const vx=c.x2-c.x1, vz=c.z2-c.z1, L2=vx*vx+vz*vz;
      const t=Math.max(0,Math.min(1,((nx-c.x1)*vx+(nz-c.z1)*vz)/L2));
      const qx=c.x1+vx*t, qz=c.z1+vz*t, dx=nx-qx, dz=nz-qz, d=Math.hypot(dx,dz), min=c.r+PLAYER_RADIUS;
      if (d<min){ if(d>1e-6){ nx=qx+dx/d*min; nz=qz+dz/d*min; } else nz=qz+min; }
    } else {
      const dx=nx-c.x, dz=nz-c.z, d=Math.hypot(dx,dz), min=c.r+PLAYER_RADIUS;
      if (d<min && d>1e-6){ nx=c.x+dx/d*min; nz=c.z+dz/d*min; }
    }
  }
  return axis==='x'?nx:nz;
}
export function turnToward(cur, target, maxStep){
  let d = target-cur;
  while (d>Math.PI) d-=Math.PI*2; while (d<-Math.PI) d+=Math.PI*2;
  return cur + Math.max(-maxStep, Math.min(maxStep, d));
}
// 第三人称摄像机：yaw/pitch/dist → 位置，防穿地（不低于地形+0.6）
export function cameraPos(player, yaw, pitch, dist){
  pitch = Math.max(0.08, Math.min(0.95, pitch)); // 防穿地/俯视异常
  dist = Math.max(3.5, Math.min(16, dist));
  const cx = player.x - Math.sin(yaw)*Math.cos(pitch)*dist;
  const cz = player.z + Math.cos(yaw)*Math.cos(pitch)*dist;
  let cy = player.y + 1.7 + Math.sin(pitch)*dist;
  cy = Math.max(cy, heightAt(cx,cz)+1.6, player.y+1.2);
  return { x:cx, y:cy, z:cz, lookX:player.x, lookY:player.y+1.7, lookZ:player.z };
}
export function validPos(place_id, x, z){
  if (place_id !== SCENE.place_id) return false;
  return Number.isFinite(x) && Number.isFinite(z) &&
    x>=SCENE.bounds.minX && x<=SCENE.bounds.maxX && z>=SCENE.bounds.minZ && z<=SCENE.bounds.maxZ && !isWater(x,z);
}

// ---- 角色资源登记（visual_id/版本，程序化风格化模型v2，非生成式正式资产）----
export const CHARACTERS = {
  player: { visual_id:'char_player_v2', asset_version:2, name:'主角', ageGroup:'少年（开局8-10岁）', height:1.42, build:'清瘦少年', hair:'束发小髻+垂缕', palette:['靛蓝短袍','米白内衬','棕布腰带'] },
  person_shen_yanshu: { visual_id:'char_shen_yanshu_v2', asset_version:2, name:'沈砚叔', ageGroup:'中年', height:1.78, build:'壮实猎户', hair:'半束发+短须', palette:['墨绿猎装','兽皮护肩','弓袋'] },
  person_a_he: { visual_id:'char_a_he_v2', asset_version:2, name:'阿禾', ageGroup:'少女', height:1.52, build:'纤细', hair:'双环髻+红绳', palette:['藕粉上衣','青绿裙','药篓'] },
  person_lu_chi: { visual_id:'char_lu_chi_v2', asset_version:2, name:'陆迟', ageGroup:'少年', height:1.58, build:'瘦高', hair:'高马尾', palette:['藏青劲装','灰蓝护腕'] },
  person_yao_shi: { visual_id:'char_yao_shi_v2', asset_version:2, name:'药师', ageGroup:'中老年', height:1.70, build:'清癯微驼', hair:'灰白发髻+长须', palette:['青灰长袍','药囊','木杖'] },
};
// ---- NPC/入口交互（基础对话框架；阿禾七分支事件留第三步，此处不假分支）----
export const INTERACT_RANGE = 3.2;
export const DIALOGUES = {
  person_shen_yanshu: { title:'沈砚叔 · 猎户', lines:['山里这几日不太平，进林子别走太深。','弓弦松了，正好收拾收拾。你饿了就进屋，锅里还有热饭。'], note:'基础交谈（事件分支后续接入）' },
  person_a_he: { title:'阿禾 · 采药女', lines:['你来啦？我刚从溪湾回来，篮子里是新采的青草。','药师说这草晒干了能换几个铜钱。'], note:'基础交谈；阿禾分支事件第三步接入，此处不冒充' },
  person_lu_chi: { title:'陆迟 · 少年', lines:['我刚在后山练了会儿拳，栖霞门招人时我可不想落下。','你要是去白石驿道，捎我一段路呗。'], note:'基础交谈（事件分支后续接入）' },
  person_yao_shi: { title:'药师 · 村中坐堂药师', lines:['气色还好。修行先养身，气血亏了什么都谈不上。','堂里常备些草药，缺什么进来问。'], note:'基础交谈（交易/委托后续接入）' },
};
export function interactables(){
  const list = SCENE.npcs.map(n=>({ kind:'npc', id:n.person_id, name:n.name, x:n.x, z:n.z, range:INTERACT_RANGE }));
  for (const b of SCENE.buildings){
    const cos=Math.cos(b.rot||0), sin=Math.sin(b.rot||0);
    list.push({ kind:'entrance', id:b.id, name:b.name+'门口', x:b.x+sin*(b.d/2+1.2), z:b.z+cos*(b.d/2+1.2), range:2.6,
      dialogue:{ title:b.name, lines:['屋门虚掩，屋里透出暖光。'], note:'室内场景后续接入，当前不可进入' } });
  }
  return list;
}
export function nearestInteractable(player){
  let best=null;
  for (const it of interactables()){
    const d=Math.hypot(player.x-it.x, player.z-it.z);
    if (!best || d<best.dist) best={...it, dist:d, inRange:d<=it.range};
  }
  return best;
}
export function interactionState(player){
  const n=nearestInteractable(player);
  if (!n) return { canInteract:false, reason:'附近没有可交互对象' };
  if (n.inRange) return { canInteract:true, target:n, prompt:`与${n.name}交谈` };
  return { canInteract:false, target:n, reason:`距${n.name}还有 ${n.dist.toFixed(1)} 米，走近些再交谈` };
}
