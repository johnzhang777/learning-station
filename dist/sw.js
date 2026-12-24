const CACHE='listening-station-v15-spelling-pad';
const VOICE='drill-speech-v1';
const CORE=['./spelling-pad.js','./review.js','./speech-round.js','./similarity.js','./drills.css','./drills.js','./grading.js','./voice.js','./mic-worklet.js','./speech-worker.js','./phones.js','./','./index.html','./styles.css','./app.js','./progress-sync.js','./courses.js','./course-schema.js','./grade5-autumn-data.json','./grade5-spring-data.json','./grade5-autumn-audio-manifest.json','./grade5-spring-audio-manifest.json','./grade6-autumn-data.json','./grade6-spring-data.json','./grade6-autumn-audio-manifest.json','./grade6-spring-audio-manifest.json','./feedback.js','./feedback-auth.js','./checkins.js','./spring-data.json','./spring-audio-manifest.json','./data.json','./audio-manifest.json','./icon.svg','./icon-192.png','./icon-512.png','./manifest.webmanifest'];
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(CORE)));self.skipWaiting();});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('listening-station-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',event=>{
  const u=new URL(event.request.url);
  const contextClip=/\/audio\/clips\/w(097|137)-us-word\.mp3$/.test(u.pathname)&&!event.request.headers.has('range');
  if(event.request.method!=='GET'||u.origin!==self.location.origin||(u.pathname.includes('/audio/')&&!contextClip)||(u.pathname.startsWith('/api/')||u.pathname.startsWith('/internal/')||u.pathname.startsWith('/auth/')))return;
  if(u.pathname.includes('/speech/v1/')||contextClip){
    // Large immutable files are on demand only. Never retry 82 MB on each practice.
    event.respondWith((async()=>{
      let cache;
      try{
        cache=await caches.open(VOICE);
        const hit=await cache.match(event.request);
        if(hit)return hit;
      }catch{}
      const response=await fetch(event.request);
      if(cache&&response.ok&&response.status===200){
        try{await cache.put(event.request,response.clone());}catch{}
      }
      return response;
    })());
    return;
  }
  event.respondWith(fetch(event.request).then(response=>{
    if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy));}
    return response;
  }).catch(()=>caches.match(event.request).then(cached=>cached||Response.error())));
});
