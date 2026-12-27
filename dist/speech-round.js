import {fingerprint,similarity} from './similarity.js';

async function decode(url,signal){
  const r=await fetch(url,{signal});
  if(!r.ok)throw Error('clip');
  const decoder=new OfflineAudioContext(1,1,16000);
  const audio=await decoder.decodeAudioData(await r.arrayBuffer());
  return audio.getChannelData(0).slice();
}

// Only called after submission. The default path uses existing word MP3s.
// Recordings never enter a URL, a request body or browser storage.
export async function compareRound(list,takes,clips,accent,signal,read=decode,progress=()=>{}){
  // Similar endings (room/broom) belong near one another, even if the quiz
  // was shuffled. Break ties by ID and map every score back to its question.
  const order=list.map((e,index)=>{
    const ipa=(accent==='uk'?e.ipaUK:e.ipaUS)||'';
    const key=Array.from(ipa.replace(/[\/ˈˌ.\s]/g,'')).reverse().join('')+'\0'+e.id;
    return {index,key,src:clips[e.id]?.[accent]?.word?.src};
  });
  if(order.length>5)order.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const n=list.length,scores=Array(n).fill(null),refs=[];
  let graded=0;
  for(let offset=0;offset<n;offset+=5){
    signal.throwIfAborted();
    const batch=await Promise.all(order.slice(offset,offset+5).map(async ({src})=>{
      if(!src)return null;
      try{return fingerprint(await read(src,signal));}catch{return null;}
    }));
    signal.throwIfAborted();
    refs.push(...batch);
    // Wait for two neighbours on the right across decode boundaries.
    // At either end use the nearest full window of up to five references.
    const ready=refs.length===n?n:refs.length-2;
    while(graded<ready){
      const {index}=order[graded],pcm=takes[index],ref=refs[graded];
      if(pcm){
        if(!ref)throw Error('missing reference');
        const start=Math.max(0,Math.min(graded-2,n-5));
        scores[index]=similarity(fingerprint(pcm),ref,refs.slice(start,start+5));
      }
      graded++;
      if(graded>=5)refs[graded-5]=null;
      if(n>5&&(graded%5===0||graded===n))progress(graded);
    }
  }
  return scores;
}

// Optional phoneme mode retains the original verified, cacheable assets.
// Release the whole worker, including its model and any PCM, on exit.
export function phonemeRound(list,takes,signal,update){
  return new Promise((resolve,reject)=>{
    let worker,timer,index=-1;
    const scores=list.map(()=>null);
    const end=error=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      worker?.terminate();
      if(error)reject(error);else resolve(scores);
    };
    const cancel=()=>end(Error('cancelled'));
    const limit=ms=>{clearTimeout(timer);timer=setTimeout(()=>end(Error('timeout')),ms);};
    const next=()=>{
      do{index++;}while(index<list.length&&!takes[index]);
      if(index===list.length)return end();
      update('正在核对朗读 · '+(index+1)+' / '+list.length);
      const {word,ipaUK,ipaUS}=list[index];
      // Leave the original available in case the device cannot run the model.
      worker.postMessage({pcm:takes[index],target:{word,ipaUK,ipaUS}});
      limit(30000);
    };
    signal.throwIfAborted();
    signal.addEventListener('abort',cancel,{once:true});
    limit(180000);
    Promise.all(['w097','w137'].map(id=>decode('audio/clips/'+id+'-us-word.mp3',signal))).then(([before,after])=>{
      if(signal.aborted)return;
      worker=new Worker(new URL('./speech-worker.js',import.meta.url),{type:'module'});
      worker.onerror=()=>end(Error('model'));
      worker.onmessage=({data})=>{
        if(data.failed)return end(Error('model'));
        if(data.ready)return next();
        if(data.progress!==undefined)return update('正在准备音素评分 · '+data.progress+' / 82 MB');
        scores[index]=data.score;next();
      };
      worker.postMessage({before,after},[before.buffer,after.buffer]);
    }).catch(end);
  });
}
