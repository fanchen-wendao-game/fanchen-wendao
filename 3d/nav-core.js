// 导航核心（纯逻辑 Node可测）：路点网格 A* + 赶路状态机
// 考虑：道路低成本、桥梁、院落篱笆、山路坡度、深水、建筑/树岩碰撞、不可通行、封路（blockedCells）
import { SCENE, heightAt, roadFactor, isWater, colliders, PLAYER_RADIUS } from './scene-core.js';

export const NAV = { cell: 2, min: -78, max: 78 };
const N = Math.floor((NAV.max - NAV.min) / NAV.cell) + 1;
const idx = (i, j) => j * N + i;
const toCell = (x, z) => [Math.round((x - NAV.min) / NAV.cell), Math.round((z - NAV.min) / NAV.cell)];
const toWorld = (i, j) => ({ x: NAV.min + i * NAV.cell, z: NAV.min + j * NAV.cell });

let _blocked = null;
export function blockedGrid(extraBlocked = []) {
  if (_blocked && !extraBlocked.length) return _blocked;
  const g = new Uint8Array(N * N);
  const cols = colliders();
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const { x, z } = toWorld(i, j);
    let b = 0;
    if (isWater(x, z) && Math.abs(x - SCENE.river.x) < SCENE.river.halfWidth - 0.6) b = 1; // 深水不可通行（桥面isWater=false）
    const onBridgeDeck = x>-45 && x<-23 && z>19.4 && z<24.6; // 桥面走廊不被护栏格挡
    if (!b && !onBridgeDeck) for (const c of cols) {
      if (c.type === 'obb') {
        const cos = Math.cos(-c.rot), sin = Math.sin(-c.rot);
        const lx = (x - c.x) * cos - (z - c.z) * sin, lz = (x - c.x) * sin + (z - c.z) * cos;
        if (Math.abs(lx) < c.hw + PLAYER_RADIUS + 0.4 && Math.abs(lz) < c.hd + PLAYER_RADIUS + 0.4) { b = 1; break; }
      } else if (c.type === 'segment') {
        const vx = c.x2 - c.x1, vz = c.z2 - c.z1, L2 = vx * vx + vz * vz;
        const t = Math.max(0, Math.min(1, ((x - c.x1) * vx + (z - c.z1) * vz) / L2));
        if (Math.hypot(x - (c.x1 + vx * t), z - (c.z1 + vz * t)) < c.r + PLAYER_RADIUS + 0.3) { b = 1; break; }
      } else if (Math.hypot(x - c.x, z - c.z) < c.r + PLAYER_RADIUS + 0.25) { b = 1; break; }
    }
    g[idx(i, j)] = b;
  }
  for (const e of extraBlocked) { const [i, j] = toCell(e.x, e.z);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++)
      if (i + di >= 0 && j + dj >= 0 && i + di < N && j + dj < N) g[idx(i + di, j + dj)] = 1; }
  if (!extraBlocked.length) _blocked = g;
  return g;
}
function cellCost(x, z, nx, nz) {
  const dist = Math.hypot(nx - x, nz - z);
  const slope = Math.abs(heightAt(nx, nz) - heightAt(x, z)) / Math.max(0.1, dist);
  if (slope > 1.15) return Infinity; // 陡坡不可通行
  const road = roadFactor(nx, nz);
  let cost = dist * (1 - road * 0.45);           // 道路优先
  cost *= 1 + slope * 1.6;                        // 山路坡度代价
  if (Math.abs(nx - SCENE.river.x) < 11 && nz > 19 && nz < 25) cost *= 0.35; // 石桥走廊强优先
  return cost;
}
function nearestFree(g, i, j) {
  if (!g[idx(i, j)]) return [i, j];
  for (let r = 1; r < 12; r++)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const ni = i + di, nj = j + dj;
      if (ni >= 0 && nj >= 0 && ni < N && nj < N && !g[idx(ni, nj)]) return [ni, nj];
    }
  return null;
}
// A* 寻路：返回 {ok, path:[{x,z}], length, reason}
export function findPath(from, to, opts = {}) {
  const g = blockedGrid(opts.blockedCells || []);
  let [si, sj] = toCell(from.x, from.z), [ti, tj] = toCell(to.x, to.z);
  si = Math.max(0, Math.min(N - 1, si)); sj = Math.max(0, Math.min(N - 1, sj));
  ti = Math.max(0, Math.min(N - 1, ti)); tj = Math.max(0, Math.min(N - 1, tj));
  const s = nearestFree(g, si, sj), t = nearestFree(g, ti, tj);
  if (!s || !t) return { ok: false, reason: '起点或目标被完全阻挡', state: 'TARGET_UNAVAILABLE' };
  [si, sj] = s; [ti, tj] = t;
  const open = new Map(), came = new Map(), gs = new Map();
  const h = (i, j) => Math.hypot(i - ti, j - tj) * NAV.cell * 0.55;
  gs.set(idx(si, sj), 0); open.set(idx(si, sj), h(si, sj));
  const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
  let found = false, guard = 0;
  while (open.size && guard++ < 20000) {
    let cur = null, best = Infinity;
    for (const [k, v] of open) if (v < best) { best = v; cur = k; }
    open.delete(cur);
    const ci = cur % N, cj = Math.floor(cur / N);
    if (ci === ti && cj === tj) { found = true; break; }
    const cw = toWorld(ci, cj);
    for (const [di, dj] of dirs) {
      const ni = ci + di, nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= N || nj >= N || g[idx(ni, nj)]) continue;
      if (di && dj && (g[idx(ci + di, cj)] || g[idx(ci, cj + dj)])) continue; // 防斜穿墙角
      const nw = toWorld(ni, nj);
      const step = cellCost(cw.x, cw.z, nw.x, nw.z);
      if (!isFinite(step)) continue;
      const ng = gs.get(cur) + step, nk = idx(ni, nj);
      if (ng < (gs.get(nk) ?? Infinity)) { gs.set(nk, ng); came.set(nk, cur); open.set(nk, ng + h(ni, nj)); }
    }
  }
  if (!found) return { ok: false, reason: '无可行路线（封路/不可达）', state: 'BLOCKED' };
  const cells = []; let k = idx(ti, tj);
  while (k !== undefined) { cells.push([k % N, Math.floor(k / N)]); k = came.get(k); }
  cells.reverse();
  let path = cells.map(([i, j]) => toWorld(i, j));
  path[0] = { x: from.x, z: from.z };
  path.push({ x: to.x, z: to.z });
  path = smooth(path, g);
  let length = 0;
  for (let i = 1; i < path.length; i++) length += Math.hypot(path[i].x - path[i-1].x, path[i].z - path[i-1].z);
  return { ok: true, path, length, etaSec: length / 7.2, state: 'TRAVELING' };
}
function lineFree(a, b, g) {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.8);
  for (let i = 1; i < steps; i++) {
    const x = a.x + (b.x - a.x) * i / steps, z = a.z + (b.z - a.z) * i / steps;
    const [ci, cj] = toCell(x, z);
    if (ci < 0 || cj < 0 || ci >= N || cj >= N || g[idx(ci, cj)]) return false;
    if (isWater(x, z) && Math.abs(x - SCENE.river.x) < SCENE.river.halfWidth - 1.2) return false;
  }
  return true;
}
function smooth(path, g) {
  if (path.length < 3) return path;
  const out = [path[0]]; let i = 0;
  while (i < path.length - 1) {
    let j = path.length - 1;
    while (j > i + 1 && !lineFree(path[i], path[j], g)) j--;
    out.push(path[j]); i = j;
  }
  return out;
}
// 赶路状态机（纯逻辑）：IDLE/PLANNING/TRAVELING/PAUSED/REPLANNING/ARRIVAL_CHECK/ARRIVED/BLOCKED/TARGET_UNAVAILABLE/CANCELLED/FAILED
export const TRAVEL_STATES = ['IDLE','PLANNING','TRAVELING','PAUSED','REPLANNING','ARRIVAL_CHECK','ARRIVED','BLOCKED','TARGET_UNAVAILABLE','CANCELLED','FAILED'];
export class TravelController {
  constructor() { this.state = 'IDLE'; this.path = []; this.wp = 0; this.task = null; this.log = []; this.checkpointDist = 0; this.totalDist = 0; }
  set(state, note) { this.state = state; this.log.push({ state, note, at: Date.now() }); }
  plan(task, from, opts = {}) {
    this.set('PLANNING', `规划前往 ${task.title}`);
    const target = task.objective.target;
    if (target.place_id !== SCENE.place_id) { this.set('TARGET_UNAVAILABLE', '目标区域未开放'); return { ok: false, state: this.state }; }
    const r = findPath(from, target, opts);
    if (!r.ok) { this.set(r.state, r.reason); return r; }
    this.task = task; this.path = r.path; this.wp = 1; this.length = r.length;
    this.checkpointDist = 0; this.totalDist = 0;
    this.set('TRAVELING', `路线 ${r.length.toFixed(0)} 米，预计 ${Math.ceil(r.etaSec)} 秒`);
    return { ok: true, ...r };
  }
  // 每帧推进：返回期望移动方向与速度倍率；到达返回 arrived
  step(player, dt) {
    if (this.state !== 'TRAVELING') return { moving: false, state: this.state };
    const target = this.task.objective.target;
    const distTarget = Math.hypot(player.x - target.x, player.z - target.z);
    if (distTarget <= Math.min(2.4, target.radius)) { this.set('ARRIVAL_CHECK', '进入目标范围，双校验'); return { moving: false, arrived: true, state: this.state }; }
    while (this.wp < this.path.length &&
           Math.hypot(player.x - this.path[this.wp].x, player.z - this.path[this.wp].z) < 1.6) this.wp++;
    const wp = this.path[Math.min(this.wp, this.path.length - 1)];
    const dx = wp.x - player.x, dz = wp.z - player.z, d = Math.hypot(dx, dz) || 1;
    const slow = distTarget < 6 ? Math.max(0.35, distTarget / 6) : 1; // 到达减速
    this.checkpointDist += 7.2 * slow * dt; this.totalDist += 7.2 * slow * dt;
    return { moving: true, dirX: dx / d, dirZ: dz / d, mag: slow, distTarget,
      checkpointDue: this.checkpointDist >= 18, state: this.state };
  }
  checkpointDone() { this.checkpointDist = 0; }
  interrupt(reason = '手动接管') { if (this.state === 'TRAVELING') this.set('PAUSED', reason); }
  cancel() { this.set('CANCELLED', '取消赶路'); this.task = null; this.path = []; }
  confirmArrived() { this.set('ARRIVED', '双校验通过，等待确认交互'); }
}
