import ort from './speech/v1/ort.wasm.min.js';
import {hearWord,respeed} from './phones.js';
import {readingScore,PASS} from './grading.js';

const base=new URL('./speech/v1/',import.meta.url);
const hashes=[
  'f856908c6eb5e294daed681ad629916e2b687d24429abce885165fe6cc663413',
  '448024adc5f156f802d3724749c4dccc10fc6d20649f2cf4cf1cfcc5bfa08b30',
  '6bbaa17c37b1c2e5a2abd413ceef772ac1dde6ffc91a003a603c50b43cc62da8',
  'fbcc0c52917704f808bf6d28035e211d1c537a1028083df8169d5adb8fced261'
];
let session,tokens,before,after,loaded=0;
async function asset(file,hash){
  const url=new URL(file,base);
  const response=await fetch(url);
  if(!response.ok)throw Error('Missing model file');
  const bytes=new Uint8Array(await response.arrayBuffer());
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')!==hash){
    try{await (await caches.open('drill-speech-v1')).delete(url);}catch{}
    throw Error('Model integrity');
  }
  loaded+=bytes.byteLength;
  postMessage({progress:Math.round(loaded/1e6)});
  return bytes;
}

async function load(){
  ort.env.wasm.numThreads=1;
  ort.env.wasm.wasmPaths={mjs:new URL('ort-wasm-simd-threaded.js',base).href};
  ort.env.wasm.wasmBinary=await asset('ort-wasm-simd-threaded.wasm','71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4');
  const table=await asset('tokens.txt','f8e042a0c9130532b22d03ec7cae2f75a23fbec70c450c31a8efb51787b2b8fe');
  tokens=new TextDecoder().decode(table).trim().split(/\r?\n/).map(row=>row.split(' ')[0]);
  const model=new Uint8Array(70677672);
  for(const [i,hash] of hashes.entries()){
    model.set(await asset('zipa-'+i+'.bin',hash),i*18000000);
  }
  session=await ort.InferenceSession.create(model,{
    executionProviders:['wasm'],enableCpuMemArena:false,enableMemPattern:false,
    graphOptimizationLevel:'basic'
  });
}
self.onmessage=async({data})=>{
  try{
    if(data.pcm){
      const evaluate=async pcm=>readingScore(data.target,await hearWord(ort,session,tokens,pcm,before,after));
      let score=await evaluate(data.pcm);
      if(score!==null&&score>=45&&score<PASS){
        for(const ratio of [.87,1.075]){
          score=Math.max(score,await evaluate(respeed(data.pcm,ratio))??0);
          if(score>=PASS)break;
        }
      }
      postMessage({score});
    }else{
      before=data.before;after=data.after;
      await load();
      postMessage({ready:true});
    }
  }catch{postMessage({failed:true});}
};
