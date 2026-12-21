import { readdirSync, writeFileSync } from 'node:fs'
const assets = readdirSync('out', { recursive: true })
  .filter((f) => /\.(js|css|woff2|png|webp|svg|webmanifest)$/.test(f) && !f.endsWith('sw.js'))
  .map((f) => '/' + f)
writeFileSync(
  'out/sw.js',
  `
const cache='krikbuzz-${Date.now()}';
const files=${JSON.stringify(['/', ...assets])};
self.addEventListener('push',e=>{
 const {title,body,tag}=e.data.json();
 e.waitUntil(self.registration.showNotification(title,{body,tag,icon:'/icon-192.png'}));
});
self.addEventListener('notificationclick',e=>{
 e.notification.close();
 e.waitUntil(self.clients.matchAll({type:'window'}).then(w=>w[0]?w[0].focus():self.clients.openWindow('/')));
});
self.addEventListener('install',e=>e.waitUntil(caches.open(cache).then(c=>c.addAll(files)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('krikbuzz-')&&k!==cache).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const url=new URL(e.request.url);
 if(url.origin!==location.origin||e.request.method!=='GET'||!files.includes(url.pathname))return;
 e.respondWith(caches.open(cache).then(async c=>(await c.match(url.pathname))||fetch(e.request)));
});
`,
)
