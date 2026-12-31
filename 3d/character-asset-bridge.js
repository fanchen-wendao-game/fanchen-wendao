// 正式角色模型桥接：仅在 manifest 提供真实 GLB/GLTF URL 时启用。
// 验证尺寸/骨骼，加载失败回退临时模型；按角色状态切换动画并交叉淡入淡出。
import * as THREE from './vendor/three.module.js';
import { clone } from './vendor/SkeletonUtils.js';
const characterStates = new WeakMap();
const mixers = new Set();

function findClip(clips, requested, fallbackPattern) {
  if (!clips?.length) return null;
  const wanted = String(requested || '').toLowerCase();
  return clips.find(c => String(c.name || '').toLowerCase() === wanted) || clips.find(c => fallbackPattern.test(String(c.name || ''))) || null;
}

export async function attachCharacterAsset(character, spec, pipeline) {
  if (!spec?.url) return { status: 'not-configured' };
  // 在异步加载前记录临时人物自身的网格；不要误隐藏随后挂载的任务标记、名称牌或场景道具。
  const fallbackMeshes = new Set();
  character.group.traverse(node => { if (node.isMesh) fallbackMeshes.add(node); });
  let model = null;
  let mixer = null;
  let state = null;
  try {
    const record = await pipeline.load(spec.id || spec.url, spec.url);
    model = clone(record.scene);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3(); bounds.getSize(size);
    if (!Number.isFinite(size.y) || size.y < 0.2 || size.y > 20 || size.x > 20 || size.z > 20) throw new Error('角色模型尺寸异常，拒绝替换临时模型');
    let hasRig = false;
    let rigBoneCount = 0;
    model.traverse(node => {
      if (node.isSkinnedMesh && node.skeleton?.bones?.length) {
        hasRig = true;
        rigBoneCount = Math.max(rigBoneCount, node.skeleton.bones.length);
      }
    });
    if (spec.requireRig && !hasRig) throw new Error('该角色资产要求有效骨骼蒙皮，但未检测到带有效 Skeleton 的 SkinnedMesh');
    const animations = record.animations || [];
    if (spec.requireAnimations) {
      const requiredStates = Object.keys(spec.animations || {});
      const patterns = { idle: /idle|stand|breath/i, walk: /walk|walking/i, run: /run|sprint/i, talk: /talk|speak|gesture/i, attack: /attack|hit|strike/i, hit: /hit|hurt|damage/i, death: /death|die|dead/i };
      const missing = requiredStates.filter(name => !findClip(animations, spec.animations?.[name], patterns[name] || new RegExp(name, 'i')));
      if (missing.length) throw new Error('角色动画片段缺失：' + missing.join(', '));
    }
    const targetHeight = Number(spec.targetHeight) || character.spec?.height || 1.6;
    model.scale.multiplyScalar(targetHeight / size.y);
    model.updateMatrixWorld(true);
    const fitted = new THREE.Box3().setFromObject(model);
    model.position.y -= fitted.min.y;
    if (spec.forwardAxis === '-Z') model.rotation.y = Math.PI;
    model.traverse(node => { if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; } });
    // 动画初始化先在未挂载状态完成；全部成功后再一次性替换，避免半途失败留下空人物。
    if (animations.length) {
      mixer = new THREE.AnimationMixer(model);
      state = { mixer, animations, spec, activeAction: null, activeName: null };
      const idleClip = findClip(animations, spec.animations?.idle, /idle|stand|breath/i);
      if (idleClip) {
        const action = mixer.clipAction(idleClip);
        action.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
        state.activeAction = action; state.activeName = 'idle';
      }
    } else if (spec.requireAnimations) {
      throw new Error('角色模型没有动画片段，无法满足该角色动画要求');
    }
    character.group.add(model);
    for (const node of fallbackMeshes) node.visible = false;
    if (state) { mixers.add(mixer); characterStates.set(character, state); }
    character.formalAsset = model;
    return { status: 'replaced', model, animations, hasRig, rigBoneCount };
  } catch (error) {
    if (model?.parent) model.parent.remove(model);
    if (mixer) { mixer.stopAllAction(); mixers.delete(mixer); }
    for (const node of fallbackMeshes) node.visible = true;
    characterStates.delete(character);
    if (character.formalAsset === model) delete character.formalAsset;
    console.warn('[凡尘问道] 正式角色模型未能加载，保留临时模型：', error);
    return { status: 'fallback', error: error?.message || String(error) };
  }
}

export function setCharacterAssetState(character, stateName, fade = 0.12) {
  const state = characterStates.get(character);
  if (!state) return { status: 'unavailable', reason: '正式骨骼动画尚未加载' };
  const patterns = {
    idle: /idle|stand|breath/i, walk: /walk|walking/i, run: /run|sprint/i,
    talk: /talk|speak|gesture/i, attack: /attack|strike|slash/i,
    hit: /hit|hurt|damage/i, death: /death|die|dead/i
  };
  const clip = findClip(state.animations, state.spec.animations?.[stateName], patterns[stateName] || new RegExp(stateName, 'i'));
  if (!clip) return { status: 'missing-clip', state: stateName };
  const next = state.mixer.clipAction(clip);
  next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1);
  if (['attack', 'hit', 'death'].includes(stateName)) {
    next.setLoop(THREE.LoopOnce, 1);
    next.clampWhenFinished = stateName === 'death';
  } else {
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
  }
  next.play();
  if (state.activeAction && state.activeAction !== next) state.activeAction.crossFadeTo(next, Math.max(0, fade), false);
  state.activeAction = next;
  state.activeName = stateName;
  state.requestedState = stateName;
  if (!state.finishedListener) {
    state.finishedListener = event => {
      if (event.action !== state.activeAction || state.activeName === 'death') return;
      state.activeName = '';
      state.requestedState = null;
    };
    state.mixer.addEventListener('finished', state.finishedListener);
  }
  return { status: 'playing', state: stateName, clip: clip.name };
}

export function getCharacterAssetState(character) {
  const state = characterStates.get(character);
  return state ? { status: 'ready', active: state.activeName, clips: state.animations.map(c => c.name) }
    : { status: 'unavailable', reason: '未加载正式骨骼动画' };
}

function playState(character, stateName, fade = 0.18) {
  const state = characterStates.get(character);
  if (!state || state.activeName === stateName) return;
  if (state.activeName === 'death') return;
  if (['attack', 'hit'].includes(state.activeName) && state.activeAction?.isRunning()) return;
  const patterns = { idle: /idle|stand|breath/i, walk: /walk|walking/i, run: /run|sprint/i, talk: /talk|speak|gesture/i };
  const clip = findClip(state.animations, state.spec.animations?.[stateName], patterns[stateName] || /idle/i);
  if (!clip) return;
  const next = state.mixer.clipAction(clip);
  next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
  if (state.activeAction && state.activeAction !== next) state.activeAction.crossFadeTo(next, fade, false);
  state.activeAction = next; state.activeName = stateName;
}

export function updateCharacterAssetAnimations(dt, playerCharacter, playerSpeed = 0, npcCharacters = [], talkingId = null) {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  if (playerCharacter) playState(playerCharacter, playerSpeed > 5.2 ? 'run' : playerSpeed > 0.15 ? 'walk' : 'idle');
  for (const npc of npcCharacters) playState(npc, talkingId === npc.def?.person_id ? 'talk' : 'idle');
  for (const mixer of mixers) mixer.update(safeDt);
}
