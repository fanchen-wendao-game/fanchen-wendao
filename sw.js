/* Fanchen mobile app shell. Never cache Supabase auth, saves, or game API data. */
const CACHE='fanchen-shell-v1';
const SHELL=['./','./manifest.webmanifest','./icons/icon.svg'];
const API=/\/(functions\/v1|auth\/v1|rest\/v1|storage\/v1)\//;
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('fanchen-shell-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const r=e.request;if(r.method!=='GET')return;
 const u=new URL(r.url);if(u.origin!==self.location.origin||API.test(u.pathname))return;
 if(r.mode==='navigate'){e.respondWith(fetch(r).then(res=>{if(res.ok)caches.open(CACHE).then(c=>c.put('./',res.clone()));return res;}).catch(async()=>await caches.match('./')||Response.error()));return;}
 if(u.pathname.includes('/icons/')||u.pathname.endsWith('/manifest.webmanifest'))e.respondWith(caches.match(r).then(hit=>hit||fetch(r).then(res=>{if(res.ok)caches.open(CACHE).then(c=>c.put(r,res.clone()));return res;})));
});
