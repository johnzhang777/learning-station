// The model lives in a dedicated worker. Only the current take is kept for playback.
const stopStream=stream=>stream?.getTracks().forEach(track=>track.stop());

async function contextClip(id,signal){
  const response=await fetch('audio/clips/'+id+'-us-word.mp3',{signal});
  if(!response.ok)throw Error('context');
  const decoder=new OfflineAudioContext(1,1,16000);
  const audio=await decoder.decodeAudioData(await response.arrayBuffer());
  return audio.getChannelData(0).slice();
}

export class Voice {
  constructor(update){
    this.update=update;
    this.phase='idle';
    this.supported=!!(window.isSecureContext&&navigator.mediaDevices?.getUserMedia&&
      window.WebAssembly&&window.Worker&&window.AudioContext&&window.AudioWorkletNode&&window.OfflineAudioContext);
    this.version=0;
  }
  set(phase,message){
    this.phase=phase;
    this.update(message);
  }
  async prepare(){
    if(this.phase!=='idle')return;
    this.set('loading','正在准备本机评分…');
    const abort=this.abort=new AbortController();
    this.loadTimer=setTimeout(()=>this.failModel(),180000);
    try{
      const [before,after]=await Promise.all(['w097','w137'].map(id=>contextClip(id,abort.signal)));
      if(abort.signal.aborted)return;
      const worker=this.worker=new Worker(new URL('./speech-worker.js',import.meta.url),{type:'module'});
      worker.onerror=()=>this.failModel();
      worker.onmessage=({data})=>{
        if(this.worker!==worker)return;
        if(data.failed)return this.failModel();
        if(data.ready){
          clearTimeout(this.loadTimer);
          this.set('ready','准备好了，点麦克风开始读。');
        }else if(data.progress!==undefined){
          this.update(data.progress===82?'正在启动评分…':'正在准备评分 · '+data.progress+' / 82 MB');
        }else if(this.phase==='scoring'){
          clearTimeout(this.scoreTimer);
          this.phase='ready';
          this.onScore(data.score);
        }
      };
      worker.postMessage({before,after},[before.buffer,after.buffer]);
    }catch{if(!abort.signal.aborted)this.failModel();}
  }
  failModel(){
    this.destroy();
    this.set('idle','评分加载失败，请联网重试或换用新版浏览器。可以先听示范，未评分不记错。');
  }
  async start(onScore,{word,ipaUK,ipaUS}={}){
    if(this.phase!=='ready')return;
    this.reset();
    const version=this.version;
    this.onScore=onScore;
    this.target={word,ipaUK,ipaUS};
    this.set('request','等待麦克风授权…');
    try{
      // Capture at the device rate. Some browsers reject a mic attached to a 16 kHz context.
      const ctx=this.ctx=new AudioContext();
      const opening=ctx.resume();
      const setup=ctx.audioWorklet.addModule(new URL('./mic-worklet.js',import.meta.url));
      const permission=navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false}).then(stream=>{
        if(version!==this.version)stopStream(stream);
        else this.stream=stream;
      });
      await Promise.all([opening,setup,permission]);
      if(version!==this.version)return;
      const node=this.input=new AudioWorkletNode(ctx,'voice-input');
      this.source=ctx.createMediaStreamSource(this.stream);
      this.source.connect(node);
      node.connect(ctx.destination); // worklet only posts PCM, outputs silence
      this.parts=[];
      let voiced=0,last=0,total=0;
      node.port.onmessage=({data})=>{
        if(version!==this.version||this.phase!=='recording')return;
        this.parts.push(data);
        total+=data.length;
        let power=0;
        for(const v of data)power+=v*v;
        if(Math.sqrt(power/data.length)>.012){voiced+=data.length;last=total;}
        if(voiced>.12*ctx.sampleRate&&total-last>1.15*ctx.sampleRate)this.finish();
      };
      this.limit=setTimeout(()=>this.finish(),7000);
      this.set('recording','正在听，请读一个词或词组。读完停一下就好。');
    }catch(error){
      if(version!==this.version)return;
      this.reset();
      this.set('ready',error.name==='NotAllowedError'?'麦克风权限未开启。请在地址栏的站点设置中允许麦克风，或先跳过。':'麦克风暂时不可用。检查设备后重试，或先跳过。');
    }
  }
  release(){
    clearTimeout(this.limit);
    if(this.input){this.input.port.onmessage=null;this.input.disconnect();this.input=null;}
    this.source?.disconnect();this.source=null;
    stopStream(this.stream);this.stream=null;
  }
  async finish(){
    if(this.phase!=='recording')return;
    const version=this.version;
    this.release();
    this.set('scoring','正在对照英美读音…');
    try{
      const raw=new Float32Array(this.parts.reduce((n,x)=>n+x.length,0));
      let offset=0;
      for(const part of this.parts){raw.set(part,offset);offset+=part.length;}
      this.parts=[];
      let pcm=raw;
      if(raw.length&&this.ctx.sampleRate!==16000){
        const rate=this.ctx.sampleRate;
        const offline=new OfflineAudioContext(1,Math.ceil(raw.length*16000/rate),16000);
        const src=offline.createBufferSource();
        src.buffer=offline.createBuffer(1,raw.length,rate);src.buffer.copyToChannel(raw,0);
        src.connect(offline.destination);src.start();
        pcm=(await offline.startRendering()).getChannelData(0).slice();
      }
      if(version!==this.version)return;
      this.take=pcm.length?pcm.slice():null;
      this.scoreTimer=setTimeout(()=>this.failModel(),20000);
      this.worker.postMessage({pcm,target:this.target},[pcm.buffer]);
    }catch{if(version===this.version)this.failModel();}
  }
  stopReplay(){this.replay?.stop();this.replay=null;}
  play(){
    if(!this.take||!this.ctx)return;
    this.stopReplay();
    const src=this.replay=this.ctx.createBufferSource();
    src.buffer=this.ctx.createBuffer(1,this.take.length,16000);
    src.buffer.copyToChannel(this.take,0);
    src.connect(this.ctx.destination);src.start();
  }
  reset(){
    this.version++;
    this.release();
    this.stopReplay();
    this.ctx?.close().catch(()=>{});this.ctx=null;
    this.parts=[];this.take=null;
    if(this.phase==='recording'||this.phase==='request')this.phase='ready';
  }
  destroy(){
    this.reset();
    clearTimeout(this.loadTimer);clearTimeout(this.scoreTimer);
    this.abort?.abort();
    this.worker?.terminate();this.worker=null;
    this.phase='idle';
  }
}
