// 正式角色模型桥接：仅在 manifest 提供真实 GLB/GLTF URL 时启用。
// 保留角色根节点位置/朝向/任务标记；隐藏临时程序化 Mesh，加载失败则完整回退。
import * as THREE from './vendor/three.module.js';
import { clone } from './vendor/SkeletonUtils.js';
const mixers = new Set();
const clipsByCharacter = new WeakMap();

export async function attachCharacterAsset(character, spec, pipeline) {
  if (!spec?.url) return { status: 'not-configured' };
  try {
    const record = await pipeline.load(spec.id || spec.url, spec.url);
    const model = clone(record.scene);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3(); bounds.getSize(size);
    if (!Number.isFinite(size.y) || size.y < 0.2 || size.y > 20) throw new Error('角色模型高度异常，拒绝替换临时模型');
    const targetHeight = Number(spec.targetHeight) || character.spec?.height || 1.6;
    model.scale.multiplyScalar(targetHeight / size.y);
    model.updateMatrixWorld(true);
    const fitted = new THREE.Box3().setFromObject(model);
    model.position.y -= fitted.min.y;
    if (spec.forwardAxis === '-Z') model.rotation.y = Math.PI;
    model.traverse(node => { if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; } });
    character.group.add(model);
    // 模型挂载成功后才隐藏旧视觉，失败绝不留下空角色。
    character.group.traverse(node => { if (node.isMesh && !model.getObjectById(node.id)) node.visible = false; });
    if (record.animations?.length) {
      const mixer = new THREE.AnimationMixer(model);
      const preferred = spec.animations?.idle;
      const idle = record.animations.find(clip => clip.name === preferred) || record.animations[0];
      if (idle) mixer.clipAction(idle).play();
      mixers.add(mixer); clipsByCharacter.set(character, { mixer, animations: record.animations, spec });
    }
    character.formalAsset = model;
    return { status: 'replaced', model, animations: record.animations || [] };
  } catch (error) {
    console.warn('[凡尘问道] 正式角色模型未能加载，保留临时模型：', error);
    return { status: 'fallback', error: error?.message || String(error) };
  }
}

export function updateCharacterAssetAnimations(dt) {
  for (const mixer of mixers) mixer.update(Math.min(Math.max(dt, 0), 0.05));
}
