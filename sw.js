// Fa que l'app s'obri encara que no hi hagi connexió (primer xarxa, si no, còpia guardada).
const C='plats-compra-v1';
const OK=u=>u.origin===location.origin||u.host==='www.gstatic.com'||u.host.endsWith('fonts.googleapis.com')||u.host.endsWith('fonts.gstatic.com');
self.addEventListener('install',e=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||!OK(u))return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok||r.type==='opaque'){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r})
    .catch(()=>caches.match(e.request,{ignoreSearch:true}).then(r=>r||caches.match('./index.html'))));
});
