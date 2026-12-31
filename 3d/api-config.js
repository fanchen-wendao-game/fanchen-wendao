// 《凡尘问道》统一 API/静态资源基址配置（3D 与 DOM 客户端共用同一解析规则）
// 优先级：显式 config.apiBase > URL ?api= > localStorage fc_api_base > supabase cloud 配置 > 同源根路径('')
// 支持环境：
//  本地同源        apiBase=''                      -> /story
//  Pages 子路径同源 apiBase='./' 或 '/fanchen-wendao' -> 相对页面目录 / 子路径前缀
//  正式 Supabase   apiBase='https://<ref>.supabase.co/functions/v1/game'（或 mode:'cloud'+url 自动拼）
// 静态资源与 API 分离：staticBase 独立配置，默认相对页面目录 './'，不随 API 基址变化。
export function normalizeBase(base) {
  if (base === null || base === undefined) return '';
  let b = String(base).trim();
  if (!b) return '';
  if (b === '.' || b === './') return './';
  b = b.replace(/\/+$/, ''); // 去尾斜杠，join 时统一补
  return b;
}
export function joinBase(base, path) {
  const b = normalizeBase(base);
  let p = String(path || '');
  if (/^https?:\/\//i.test(p)) return p; // 已是绝对地址不重复拼
  if (!p.startsWith('/')) p = '/' + p;
  if (!b) return p;                       // 同源根
  if (b === './') return '.' + p;         // 相对页面目录（Pages 子路径）
  return b + p;                           // 子路径前缀或绝对基址
}
export function resolveApiConfig({ config = {}, search = '', stored = '' } = {}) {
  const q = new URLSearchParams(search || '');
  let apiBase = null, source = 'same-origin';
  if (config.apiBase !== undefined && config.apiBase !== null && config.apiBase !== '') {
    apiBase = config.apiBase; source = 'config';
  } else if (q.get('api')) { apiBase = q.get('api'); source = 'query'; }
  else if (stored) { apiBase = stored; source = 'storage'; }
  else if (config.mode === 'cloud' && config.url) {
    apiBase = String(config.url).replace(/\/+$/, '') + '/functions/v1/game'; source = 'supabase-cloud';
  } else apiBase = '';
  const staticBase = config.staticBase !== undefined && config.staticBase !== null
    ? config.staticBase
    : (config.mode === 'cloud' && config.url
      ? String(config.url).replace(/\/+$/, '') + '/storage/v1/object/public/game-client/'
      : './');
  const crossOrigin = /^https?:\/\//i.test(String(apiBase || ''));
  return {
    apiBase: normalizeBase(apiBase), staticBase: normalizeBase(staticBase) || './',
    source, crossOrigin,
    publishableKey: config.publishableKey || '',
    apiUrl: (path) => joinBase(apiBase, path),
    staticUrl: (path) => joinBase(staticBase, path),
  };
}
// 浏览器入口：读 window.FANCHEN_CONFIG / FANCHEN_SUPABASE / location / localStorage（全部可选，缺失走同源）
export function browserApiConfig(win = globalThis) {
  const cfg = { ...(win.FANCHEN_SUPABASE || {}), ...(win.FANCHEN_CONFIG || {}) };
  let stored = '';
  try { stored = win.localStorage?.getItem('fc_api_base') || ''; } catch { stored = ''; }
  return resolveApiConfig({ config: cfg, search: win.location?.search || '', stored });
}
// 跨域/网络错误分类：给用户可读原因，不把 CORS/超时/HTTP 混成一句「失败」
export function classifyFetchError(err, status) {
  if (status) return { kind: 'http', status, message: `服务端返回 ${status}` };
  const name = err?.name || '', msg = String(err?.message || err || '');
  if (name === 'AbortError') return { kind: 'timeout', message: '请求超时，请检查网络后重试' };
  if (/failed to fetch|networkerror|load failed/i.test(msg))
    return { kind: 'network-or-cors', message: '无法连接服务端（网络中断或跨域被拦截），请检查 API 基址配置' };
  return { kind: 'unknown', message: msg || '请求失败' };
}
