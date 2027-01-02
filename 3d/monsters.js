// 妖兽临时程序化模型 v1（非正式骨骼蒙皮资产，如实标注）：四足/猿/鸟三体型，状态动作
// 待机觅食/移动/警戒/攻击扑咬/受伤/逃跑/死亡倒地。碰撞半径与服务端 visual.collision_r 一致。
import * as THREE from './vendor/three.module.js';
const cache = new Map();
function mat(c) {
  if (!cache.has(c)) cache.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.92, flatShading: true }));
  return cache.get(c);
}
function box(w, h, d, c, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(c));
  m.position.set(x, y, z); m.castShadow = true; return m;
}
function ball(r, c, x = 0, y = 0, z = 0, sy = 1) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), mat(c));
  m.position.set(x, y, z); m.scale.y = sy; m.castShadow = true; return m;
}
function cone(r, h, c, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 7), mat(c));
  m.position.set(x, y, z); m.castShadow = true; return m;
}
export function makeMonster(visual) {
  const [main, light, dark] = visual.palette;
  const s = visual.scale || 1;
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body);
  const legs = [], wings = [];
  let head;
  if (visual.body === 'bird') {
    body.add(ball(0.42, main, 0, 0.95, 0, 0.9));
    body.add(ball(0.3, light, 0, 0.88, 0.22, 0.85));
    head = new THREE.Group(); head.position.set(0, 1.42, 0.12); body.add(head);
    head.add(ball(0.3, main));
    head.add(ball(0.13, 0xf2e8d5, -0.12, 0.03, 0.24));
    head.add(ball(0.13, 0xf2e8d5, 0.12, 0.03, 0.24));
    head.add(ball(0.055, 0x1c1a16, -0.12, 0.05, 0.35));
    head.add(ball(0.055, 0x1c1a16, 0.12, 0.05, 0.35));
    const beak = cone(0.09, 0.24, 0xd8a848, 0, -0.08, 0.34); beak.rotation.x = Math.PI / 2; head.add(beak);
    for (const sd of [-1, 1]) {
      const ear = cone(0.09, 0.3, dark, sd * 0.18, 0.32, 0); ear.rotation.z = -sd * 0.35; head.add(ear);
      const w = new THREE.Group(); w.position.set(sd * 0.34, 1.1, 0);
      w.add(box(0.62, 0.07, 0.5, dark, sd * 0.3, 0, -0.05));
      body.add(w); wings.push(w);
      const leg = new THREE.Group(); leg.position.set(sd * 0.16, 0.55, 0);
      leg.add(box(0.09, 0.55, 0.09, 0xd8a848, 0, -0.27, 0));
      body.add(leg); legs.push(leg);
    }
    const tail = box(0.34, 0.06, 0.5, dark, 0, 0.82, -0.48); tail.rotation.x = 0.5; body.add(tail);
  } else {
    const ape = visual.body === 'ape';
    const bodyY = ape ? 0.98 : 0.78;
    const torso = ball(0.52, main, 0, bodyY, 0, 0.82); torso.scale.z = 1.45; body.add(torso);
    body.add(ball(0.4, light, 0, bodyY - 0.18, 0.12, 0.68));
    for (let i = 0; i < 5; i++) body.add(cone(0.13, 0.34, dark, 0, bodyY + 0.44, 0.42 - i * 0.24));
    head = new THREE.Group(); head.position.set(0, bodyY + (ape ? 0.42 : 0.26), 0.8); body.add(head);
    head.add(ball(0.34, main, 0, 0, 0, 0.9));
    head.add(box(0.34, 0.26, 0.42, light, 0, -0.12, 0.3));
    head.add(ball(0.07, 0x2a211c, 0, -0.04, 0.52));
    head.add(ball(0.06, 0x1c1a16, -0.17, 0.12, 0.26));
    head.add(ball(0.06, 0x1c1a16, 0.17, 0.12, 0.26));
    if (visual.horns === 'antler') {
      for (const sd of [-1, 1]) {
        const a = new THREE.Group(); a.position.set(sd * 0.2, 0.28, -0.05); a.rotation.z = -sd * 0.45;
        a.add(cone(0.05, 0.58, 0xcbb894, 0, 0.28, 0));
        const tine = cone(0.035, 0.3, 0xcbb894, sd * 0.12, 0.34, 0.08); tine.rotation.z = -sd * 0.8; a.add(tine);
        head.add(a);
      }
    } else if (visual.horns === 'tusk') {
      for (const sd of [-1, 1]) {
        const t = cone(0.06, 0.34, 0xf2ead2, sd * 0.2, -0.14, 0.42);
        t.rotation.x = -0.7; t.rotation.z = -sd * 0.3; head.add(t);
        head.add(cone(0.1, 0.24, dark, sd * 0.26, 0.3, -0.05));
      }
    } else if (visual.horns === 'fin') {
      const fin = cone(0.2, 0.42, dark, 0, 0.42, -0.05); fin.scale.z = 0.35; head.add(fin);
      for (const sd of [-1, 1]) {
        const f = cone(0.14, 0.34, light, sd * 0.34, 0.05, 0);
        f.rotation.z = sd * 1.25; f.scale.z = 0.3; head.add(f);
      }
    } else {
      for (const sd of [-1, 1]) head.add(cone(0.11, 0.26, dark, sd * 0.24, 0.32, -0.04));
    }
    // 四肢（猿前肢长）
    const legPos = [[-0.3, 0.48], [0.3, 0.48], [-0.3, -0.52], [0.3, -0.52]];
    legPos.forEach(([lx, lz], i) => {
      const front = i < 2;
      const len = ape && front ? 0.95 : 0.72;
      const leg = new THREE.Group(); leg.position.set(lx, bodyY - 0.15, lz);
      leg.add(box(0.17, len, 0.19, i % 2 ? main : dark, 0, -len / 2, 0));
      leg.add(box(0.2, 0.12, 0.28, dark, 0, -len, 0.05));
      body.add(leg); legs.push(leg);
    });
    const tail = cone(0.11, 0.62, dark, 0, bodyY + 0.12, -0.85);
    tail.rotation.x = 2.25; body.add(tail);
  }
  g.scale.setScalar(s);
  return { group: g, body, head, legs, wings, visual, deadT: 0, state: 'forage', speed: 0 };
}
export function animateMonster(m, state, speed, dt, t) {
  const safeDt = Math.min(Math.max(dt || 0, 0), 0.05);
  if (m.state !== state) {
    m.previousState = m.state;
    m.state = state;
    m.stateElapsed = 0;
    if (state === 'hurt') m.hitPulse = 1;
    if (state === 'dead') m.deadT = 0;
    // 尸体刷新为活体时清理上一次攻击/死亡残留的局部姿态，避免复活后仍带着扑击位移或折叠肢体。
    if ((m.previousState === 'dead' || m.previousState === 'gone') &&
        state !== 'dead' && state !== 'gone') {
      m.deadT = 0;
      m.body.position.z = 0;
      m.body.position.y = 0;
      m.body.rotation.set(0, 0, 0);
      m.head.rotation.set(0, 0, 0);
      m.legs.forEach(leg => leg.rotation.set(0, 0, 0));
      m.wings.forEach((wing, i) => wing.rotation.set(0, 0, i ? -0.12 : 0.12));
      m.group.visible = true;
    }
  } else m.stateElapsed = (m.stateElapsed || 0) + safeDt;
  m.speed = speed;
  const moving = speed > 0.15;
  const bodyType = m.visual?.body || 'quadruped';
  const run = state === 'flee' || state === 'approach' || state === 'attack' || state === 'hunt_chase' || state === 'hunt_pounce';
  const freq = run ? 11 : 6.5, amp = moving ? (run ? 0.72 : 0.42) : 0;
  m.legs.forEach((leg, i) => {
    const phase = (i % 2) * Math.PI + (i > 1 ? Math.PI : 0);
    const gait = Math.sin(t * freq + phase) * amp;
    leg.rotation.x += (gait - leg.rotation.x) * Math.min(1, safeDt * 12);
  });
  m.wings.forEach((w, i) => {
    const flap = moving || state === 'attack' ? Math.sin(t * 14) * 0.65 : 0.12 + Math.sin(t * 1.6) * 0.05;
    w.rotation.z += ((i ? -1 : 1) * flap - w.rotation.z) * Math.min(1, safeDt * 10);
  });
  // 攻击采用完整的蓄势—扑击—收招循环；只改变客户端演出，不参与服务端命中或伤害计算。
  const attackPhase = ((m.stateElapsed || 0) % 0.78) / 0.78;
  const pouncing = state === 'attack' || state === 'hunt_pounce';
  const attackWindup = pouncing && attackPhase < 0.28;
  const attackStrike = pouncing && attackPhase >= 0.28 && attackPhase < 0.62;
  const attackRecover = pouncing && attackPhase >= 0.62;
  const attackHead = bodyType === 'bird'
    ? (attackWindup ? -0.12 : attackStrike ? 0.95 : 0.18)
    : bodyType === 'ape'
      ? (attackWindup ? -0.55 : attackStrike ? 0.78 : 0.16)
      : (attackWindup ? -0.38 : attackStrike ? 0.62 : 0.12);
  const headPitch = state === 'forage' ? 0.55 + Math.sin(t * 1.8) * 0.18
    : state === 'seek_water' ? -0.12 + Math.sin(t * 2.1) * 0.08
    : state === 'drink' ? 0.82 + Math.sin(t * 4.2) * 0.12
    : state === 'alert' || state === 'territory_alert' || state === 'detected' ? -0.28
    : state === 'attack' || state === 'hunt_pounce' ? attackHead
    : state === 'hunt_stalk' ? -0.42
    : state === 'hunt_chase' ? -0.16
    : state === 'rest' ? 0.38 : state === 'hurt' ? -0.42 : state === 'dead' ? 0.72 : 0.02;
  m.head.rotation.x += (headPitch - m.head.rotation.x) * Math.min(1, safeDt * (attackStrike ? 18 : 9));
  const bob = state === 'drink' ? -0.035 + Math.sin(t * 4.2) * 0.008
    : state === 'rest' ? Math.sin(t * 0.7) * 0.008
    : moving ? Math.abs(Math.sin(t * freq)) * 0.07 : Math.sin(t * 1.7) * 0.02;
  const strikePulse = attackStrike ? Math.sin(((attackPhase - 0.28) / 0.34) * Math.PI) : 0;
  // 依物种体型区分出招：鸟类俯冲啄击、猿类前扑挥击、四足类扑咬。
  const lungeScale = bodyType === 'bird' ? 0.16 : bodyType === 'ape' ? 0.30 : 0.24;
  const lunge = pouncing ? (attackWindup ? -0.045 : strikePulse * lungeScale) : 0;
  m.body.position.z += (lunge - m.body.position.z) * Math.min(1, safeDt * (attackStrike ? 20 : 12));
  if (state === 'attack' || state === 'hunt_pounce') {
    const pitch = attackWindup ? (bodyType === 'bird' ? -0.08 : -0.18) : attackStrike ? (bodyType === 'bird' ? -0.42 : bodyType === 'ape' ? -0.34 : -0.22) : 0;
    const roll = bodyType === 'ape' && attackStrike ? Math.sin(attackPhase * 14) * 0.12 : 0;
    m.body.rotation.x += (pitch - m.body.rotation.x) * Math.min(1, safeDt * 15);
    m.body.rotation.z += (roll - m.body.rotation.z) * Math.min(1, safeDt * 12);
  }
  if (state === 'dead') {
    m.deadT = Math.min(1, (m.deadT || 0) + safeDt * 1.35);
    const fallAngle = bodyType === 'bird' ? 1.48 : bodyType === 'ape' ? 1.05 : 1.25;
    m.body.rotation.z += (fallAngle * m.deadT - m.body.rotation.z) * Math.min(1, safeDt * 8);
    m.body.rotation.x += ((bodyType === 'bird' ? 0.18 : 0.06) * m.deadT - m.body.rotation.x) * Math.min(1, safeDt * 6);
    m.body.position.y += (-0.22 * m.deadT - m.body.position.y) * Math.min(1, safeDt * 8);
    m.legs.forEach((leg, i) => {
      const fold = bodyType === 'bird' ? (i % 2 ? 0.9 : -0.65) : (i < 2 ? 0.58 : -0.22);
      leg.rotation.x += (fold * m.deadT - leg.rotation.x) * Math.min(1, safeDt * 5);
    });
    m.group.visible = true;
  } else if (state === 'gone') {
    m.group.visible = false;
  } else {
    m.deadT = 0;
    m.body.position.y += (bob - m.body.position.y) * Math.min(1, safeDt * 10);
    if (state === 'hurt') {
      m.hitPulse = Math.max(0, (m.hitPulse || 0) - safeDt * 2.8);
      const recoil = Math.sin((1 - m.hitPulse) * Math.PI) * 0.22 * m.hitPulse;
      m.body.rotation.x += (recoil - m.body.rotation.x) * Math.min(1, safeDt * 16);
      m.body.rotation.z += (Math.sin(t * 40) * 0.045 * m.hitPulse - m.body.rotation.z) * Math.min(1, safeDt * 14);
    } else {
      m.body.rotation.x += (0 - m.body.rotation.x) * Math.min(1, safeDt * 8);
      m.body.rotation.z += (0 - m.body.rotation.z) * Math.min(1, safeDt * 8);
    }
    m.group.visible = true;
  }
}
