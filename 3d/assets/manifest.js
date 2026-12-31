// 正式资产登记表。当前仓库尚无正式 GLB/GLTF 文件，保持空登记，禁止用程序化占位冒充正式模型。
// 资产到位后按 { id, url, role, scale, notes } 登记，并在对应场景中调用 assetPipeline.mount。
export const ASSET_MANIFEST = Object.freeze({
  characters: Object.freeze({ player: null, villager: null, child: null, monster: null }),
  buildings: Object.freeze({ villageHouse: null, courtyard: null, workshop: null, sectHall: null }),
  environment: Object.freeze({ pine: null, broadleaf: null, bamboo: null, rocks: null })
});

export function getAssetReadiness() {
  const all = Object.values(ASSET_MANIFEST).flatMap(group => Object.values(group));
  const ready = all.filter(Boolean).length;
  return { ready, required: all.length, missing: all.length - ready, status: ready ? 'partial' : 'awaiting-model-files' };
}
