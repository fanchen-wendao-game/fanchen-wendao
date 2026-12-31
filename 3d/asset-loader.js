// 凡尘问道 GLB/GLTF 资产管线：本地 Three.js r160，失败不阻断场景启动。
import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

const cache = new Map();
const activeMixers = new Set();
const allowedExt = /\\.(glb|gltf)(?:[?#].*)?$/i;

function safeAssetUrl(input) {
  if (typeof input !== 'string' || !input.trim()) throw new TypeError('模型地址不能为空');
  const url = new URL(input, document.baseURI);
  const base = new URL('./', import.meta.url);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error('模型必须来自当前游戏站点的 3d 目录');
  }
  if (!allowedExt.test(url.pathname)) throw new Error('仅支持 .glb / .gltf 模型');
  return url.href;
}

export class AssetPipeline {
  constructor({ onStatus = () => {} } = {}) {
    this.loader = new GLTFLoader();
    this.onStatus = onStatus;
    this.failed = new Map();
  }
  load(key, url) {
    if (cache.has(key)) return cache.get(key);
    let safe;
    try { safe = safeAssetUrl(url); }
    catch (error) { this.failed.set(key, error.message); this.onStatus({key,status:'error',error:error.message}); return Promise.reject(error); }
    const promise = new Promise((resolve, reject) => {
      this.onStatus({key,status:'loading'});
      this.loader.load(safe, gltf => {
        const record = { key, url: safe, scene: gltf.scene, scenes: gltf.scenes || [], animations: gltf.animations || [], asset: gltf.asset || {} };
        record.scene.traverse(node => {
          if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; }
        });
        this.failed.delete(key); this.onStatus({key,status:'ready',animations:record.animations.length}); resolve(record);
      }, undefined, error => {
        const message = error?.message || '模型加载失败'; this.failed.set(key,message); this.onStatus({key,status:'error',error:message}); reject(error instanceof Error ? error : new Error(message));
      });
    });
    cache.set(key, promise);
    promise.catch(() => cache.delete(key));
    return promise;
  }
  async mount(key, url, parent, options = {}) {
    const record = await this.load(key, url);
    const object = options.clone ? record.scene.clone(true) : record.scene;
    if (options.position) object.position.set(...options.position);
    if (options.rotation) object.rotation.set(...options.rotation);
    if (options.scale !== undefined) object.scale.setScalar(options.scale);
    parent.add(object);
    let mixer = null;
    if (options.animation !== false && record.animations.length) {
      mixer = new THREE.AnimationMixer(object);
      const clip = typeof options.animation === 'string' ? record.animations.find(a => a.name === options.animation) : record.animations[0];
      if (clip) { mixer.clipAction(clip).play(); activeMixers.add(mixer); }
    }
    return { object, mixer, record, dispose() { if (mixer) { mixer.stopAllAction(); activeMixers.delete(mixer); } parent.remove(object); } };
  }
  update(deltaSeconds) { for (const mixer of activeMixers) mixer.update(deltaSeconds); }
  diagnostics() { return { cached: [...cache.keys()], failed: Object.fromEntries(this.failed), activeAnimations: activeMixers.size }; }
}

export const assetPipeline = new AssetPipeline();
