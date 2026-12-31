// 正式资产登记表。URL 仅在模型文件真正进入仓库后填写；空值表示尚未交付，不允许伪造已完成状态。
export const CHARACTER_ASSET_SPECS = Object.freeze({
  player: Object.freeze({ url: null, targetHeight: 1.42, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', run: 'Run' } }),
  villager: Object.freeze({ url: null, targetHeight: 1.68, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', talk: 'Talk' } }),
  person_shen_yanshu: Object.freeze({ url: null, targetHeight: 1.78, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', talk: 'Talk' } }),
  person_a_he: Object.freeze({ url: null, targetHeight: 1.52, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', talk: 'Talk' } }),
  person_lu_chi: Object.freeze({ url: null, targetHeight: 1.58, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', talk: 'Talk' } }),
  person_yao_shi: Object.freeze({ url: null, targetHeight: 1.70, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', talk: 'Talk' } }),
  child: Object.freeze({ url: null, targetHeight: 1.18, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk' } }),
  monster: Object.freeze({ url: null, targetHeight: 1.35, forwardAxis: '+Z', requireRig: true, requireAnimations: true, animations: { idle: 'Idle', walk: 'Walk', attack: 'Attack', hit: 'Hit', death: 'Death' } })
});

export const ASSET_MANIFEST = Object.freeze({
  characters: CHARACTER_ASSET_SPECS,
  buildings: Object.freeze({ villageHouse: null, courtyard: null, workshop: null, sectHall: null }),
  environment: Object.freeze({ pine: null, broadleaf: null, bamboo: null, rocks: null })
});

export function getAssetReadiness() {
  const characterEntries = Object.values(CHARACTER_ASSET_SPECS);
  const otherEntries = [ ...Object.values(ASSET_MANIFEST.buildings), ...Object.values(ASSET_MANIFEST.environment) ];
  const required = characterEntries.length + otherEntries.length;
  const ready = characterEntries.filter(item => !!item.url).length + otherEntries.filter(Boolean).length;
  return { ready, required, missing: required-ready, status: ready ? 'partial' : 'awaiting-model-files' };
}
