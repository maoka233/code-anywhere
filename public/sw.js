// Cache only public interface files, never credentials, conversation APIs or task results.
const CACHE='pi-anywhere-shell-v9';
const PREFIX='pi-anywhere-shell-';
const FALLBACK_MS=3000,NETWORK_TIMEOUT_MS=15000;
const SHELL_ROUTES=new Set(['/','/claude','/claude/','/claude/terminal','/antigravity','/antigravity/','/agy','/agy/']);
const SHELL_FILES=new Set(['/icon.svg','/icon-180.png','/icon-192.png','/icon-512.png','/manifest.webmanifest','/appearance-init.js']);
const HASHED_ASSET=/^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(?:js|css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf)$/i;
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(c=>c.addAll(['/','/icon.svg?v=5','/icon-180.png?v=5','/icon-192.png?v=5','/icon-512.png?v=5','/manifest.webmanifest','/appearance-init.js'])).then(()=>self.skipWaiting()));});
// A cached shell or an already-open tab can still reference an older hashed
// chunk. Activation must not delete those immutable files out from under it.
self.addEventListener('activate',event=>{event.waitUntil(self.clients.claim());});

function cacheable(response,request,kind){
 if(!response||response.status!==200||!response.ok||response.redirected||!['basic','default'].includes(response.type))return false;
 if(/(?:^|,)\s*(?:no-store|private)(?:\s*(?:,|=)|$)/i.test(response.headers.get('Cache-Control')||''))return false;
 const type=(response.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
 if(kind==='navigation')return type==='text/html';
 const path=new URL(request.url).pathname;
 if(path.endsWith('.js'))return ['text/javascript','application/javascript','text/ecmascript','application/ecmascript'].includes(type);
 if(path.endsWith('.css'))return type==='text/css';
 if(path.endsWith('.webmanifest'))return ['application/manifest+json','application/json'].includes(type);
 if(/\.(?:woff2?|ttf|otf)$/i.test(path))return type.startsWith('font/')||['application/font-woff','application/octet-stream','application/x-font-ttf','application/x-font-opentype'].includes(type);
 return type.startsWith('image/');
}
async function cachedInterface(request,kind){
 try{
  const names=[CACHE,...(await caches.keys()).filter(name=>name.startsWith(PREFIX)&&name!==CACHE).reverse()];
  for(const name of names){const cache=await caches.open(name);
   for(const key of kind==='navigation'?[request.url,'/']:[request.url]){const hit=await cache.match(key);if(cacheable(hit,request,kind))return hit;}
  }
 }catch{/* A disabled/full Cache API must not prevent a real network request. */}
}
async function fetchInterface(request,kind,bounded=true){
 const controller=bounded?new AbortController():null;
 const timer=controller?setTimeout(()=>controller.abort(),NETWORK_TIMEOUT_MS):undefined;
 try{
  const response=await fetch(request,controller?{signal:controller.signal}:undefined);
  if(cacheable(response,request,kind)){
   // Finish the body inside the deadline, rather than accepting a fast header
   // followed by a stalled HTML stream as a completed navigation.
   await response.clone().arrayBuffer();
   try{const cache=await caches.open(CACHE);await cache.put(request.url,response.clone());}catch{/* Cache writes are best-effort. */}
  }
  return response;
 }finally{clearTimeout(timer);}
}
async function networkFirst(request,kind,network){
 const cached=cachedInterface(request,kind);
 let timer;
 const fallback=new Promise(resolve=>{timer=setTimeout(()=>{void cached.then(resolve);},FALLBACK_MS);});
 try{
  return await Promise.race([
   network.then(async response=>response.status>=400?(await cached)||response:response).catch(async error=>{const hit=await cached;if(hit)return hit;throw error;}),
   fallback.then(hit=>hit||network)
  ]);
 }finally{clearTimeout(timer);}
}
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=='GET'||request.headers?.has('Authorization')||url.origin!==self.location.origin||url.username||url.password||url.pathname==='/api'||url.pathname.startsWith('/api/'))return;
 // Query-bearing pages can contain pairing/authorization data. They, unknown
 // documents and non-interface resources stay entirely outside this cache.
 const hashed=!url.search&&HASHED_ASSET.test(url.pathname);
 const navigation=request.mode==='navigate'&&!url.search&&SHELL_ROUTES.has(url.pathname);
 const shellFile=SHELL_FILES.has(url.pathname)&&(!url.search||url.pathname.startsWith('/icon')&&/^\?v=\d+$/.test(url.search));
 if(!hashed&&!navigation&&!shellFile)return;
 if(hashed){
  const work=cachedInterface(request,'asset').then(hit=>hit||fetchInterface(request,'asset',false));
  event.respondWith(work);event.waitUntil(work.then(()=>{},()=>{}));return;
 }
 const kind=navigation?'navigation':'asset',network=fetchInterface(request,kind);
 event.waitUntil(network.then(()=>{},()=>{}));
 event.respondWith(networkFirst(request,kind,network));
});
