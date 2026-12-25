import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

// Static Next exports need inline hydration scripts. Trust only this build's exact contents.
const hashes = new Set()
for (const path of readdirSync('out', { recursive: true }).filter((f) => f.endsWith('.html'))) {
  let html = readFileSync('out/' + path, 'utf8')
  if (path === 'index.html') {
    // Next places inline scripts after blocking CSS. Start the public feed first.
    const bootstrap = html.match(/<script id="score-bootstrap">[\s\S]*?<\/script>/)?.[0]
    if (!bootstrap) throw Error('Missing score bootstrap')
    html = html.replace(bootstrap, '').replace('<link ', () => bootstrap + '<link ')
    // Avoid a second round trip before the first score can paint.
    html = html.replace(
      /<link rel="stylesheet" href="(\/_next\/static\/css\/[\w.-]+\.css)"[^>]*>/g,
      (_, href) => '<style>' + readFileSync('out' + href, 'utf8') + '</style>',
    )
    writeFileSync('out/' + path, html)
  }
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!body || /\bsrc\s*=/i.test(attrs)) continue
    hashes.add("'sha256-" + createHash('sha256').update(body).digest('base64') + "'")
  }
}
writeFileSync('out/script-hashes.json', JSON.stringify([...hashes]))
writeFileSync(
  '.next/script-policy.conf',
  `add_header Content-Security-Policy "default-src 'self'; script-src 'self' ${[...hashes].join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'" always;\n`,
)

const assets = readdirSync('out', { recursive: true })
  .filter((f) => /\.(js|css|woff2|png|webp|svg|webmanifest)$/.test(f) && !f.endsWith('sw.js'))
  .map((f) => '/' + f)
writeFileSync(
  'out/sw.js',
  `
const cache='krikbuzz-${Date.now()}';
const files=${JSON.stringify(['/', ...assets])};
self.addEventListener('push',e=>{
 const {title,body,tag,matchId}=e.data.json();
 e.waitUntil(self.registration.showNotification(title,{body,tag,data:{matchId},icon:'/icon-192.png'}));
});
self.addEventListener('notificationclick',e=>{
 e.notification.close();
 const matchId=e.notification.data?.matchId || 'demo';
 const path=matchId==='demo' ? '/' : '/?match='+encodeURIComponent(matchId);
 e.waitUntil(self.clients.matchAll({type:'window'}).then(w=>{
   const same=w.find(client=>client.url===new URL(path,self.location.origin).href);
   return same?same.focus():self.clients.openWindow(path);
 }));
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
