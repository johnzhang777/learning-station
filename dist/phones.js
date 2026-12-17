// ZIPA input: 16 kHz mono float PCM, Kaldi-style 80-bin log Mel filterbank.
// 25 ms Povey window every 10 ms, centered with reflected boundaries.
const size=512, frame=400, step=160;
const windowFn=Array.from({length:frame},(_,i)=>(.5-.5*Math.cos(2*Math.PI*i/(frame-1)))**.85);
const reverse=Array.from({length:size},(_,i)=>parseInt(i.toString(2).padStart(9,'0').split('').reverse().join(''),2));
const cos=Float64Array.from(reverse,(_,i)=>Math.cos(-2*Math.PI*i/size));
const sin=Float64Array.from(reverse,(_,i)=>Math.sin(-2*Math.PI*i/size));
const mel=f=>Math.log(1+f/700);
const bank=Array.from({length:80},(_,band)=>{
  const weights=[];
  for(let i=0;i<256;i++){
    const m=81*(mel(i*16000/size)-mel(20))/(mel(7600)-mel(20));
    const weight=1-Math.abs(m-band-1);
    if(weight>0)weights.push([i,weight]);
  }
  return weights;
});

function powerSpectrum(samples,re,im){
  for(let i=0;i<size;i++){re[i]=samples[reverse[i]];im[i]=0;}
  for(let width=2;width<=size;width*=2){
    const half=width/2;
    for(let i=0;i<size;i+=width){
      for(let j=0;j<half;j++){
        const a=i+j,b=a+half,k=j*size/width;
        const x=cos[k]*re[b]-sin[k]*im[b],y=cos[k]*im[b]+sin[k]*re[b];
        re[b]=re[a]-x;im[b]=im[a]-y;
        re[a]+=x;im[a]+=y;
      }
    }
  }
  for(let i=0;i<256;i++)re[i]=re[i]**2+im[i]**2;
}

export function features(pcm){
  const n=Math.round(pcm.length/step),out=new Float32Array(n*80);
  const buf=new Float64Array(size),re=new Float64Array(size),im=new Float64Array(size);
  for(let f=0;f<n;f++){
    let sum=0;
    for(let i=0;i<frame;i++){
      const k=f*step-120+i;
      const v=pcm[k<0?-k-1:k>=pcm.length?2*pcm.length-k-1:k];
      sum+=v;buf[i]=v;
    }
    for(let i=frame-1;i>=0;i--){
      buf[i]=(buf[i]-.97*buf[Math.max(i-1,0)]-.03*sum/frame)*windowFn[i];
    }
    powerSpectrum(buf,re,im);
    for(let i=0;i<80;i++){
      let power=0;
      for(const [bin,w] of bank[i])power+=re[bin]*w;
      out[f*80+i]=Math.log(Math.max(1.1920929e-7,power));
    }
  }
  return out;
}

// Leave a short quiet margin at either end. Silence or a click isn't a wrong word.
export function trimVoice(pcm){
  const energy=[];
  let peak=0;
  for(let i=0;i+step<=pcm.length;i+=step){
    let sum=0;
    for(let j=i;j<i+step;j++)sum+=pcm[j]*pcm[j];
    const rms=Math.sqrt(sum/step);
    energy.push(rms);peak=Math.max(peak,rms);
  }
  const loud=e=>e>Math.max(.002,peak*.04);
  if(peak<.006||energy.filter(loud).length<9)return null;
  const start=Math.max(0,energy.findIndex(loud)-14)*step;
  const end=Math.min(pcm.length,(energy.findLastIndex(loud)+15)*step);
  const samples=new Float32Array(end-start+4800);
  samples.set(pcm.subarray(start,end),2400);
  return samples;
}

export async function transcribe(ort,session,tokens,audio){
  const x=features(audio),n=x.length/80;
  const result=await session.run({
    x:new ort.Tensor('float32',x,[1,n,80]),
    x_lens:new ort.Tensor('int64',BigInt64Array.of(BigInt(n)),[1])
  });
  const logits=result.log_probs.data;
  let prev=-1,phones='';
  for(let i=0;i<Number(result.log_probs_len.data[0]);i++){
    const start=i*tokens.length;
    let top=0;
    for(let j=1;j<tokens.length;j++)if(logits[start+j]>logits[start+top])top=j;
    if(top!==prev&&top>=4)phones+=tokens[top];
    prev=top;
  }
  return phones;
}

// Supply the same fixed English context ("listen" ... "now") for all words.
// No expected spelling or IPA is passed to the recognition model.
export async function hearWord(ort,session,tokens,pcm,before,after){
  const voice=trimVoice(pcm);
  if(!voice)return '';
  const audio=new Float32Array(before.length+voice.length+after.length);
  audio.set(before);
  audio.set(voice,before.length);
  audio.set(after,before.length+voice.length);
  const result=await transcribe(ort,session,tokens,audio);
  // If either anchor could not be found, ask for another take.
  return /^l[ɪi]sə?n(.+?)naʊ+$/u.exec(result)?.[1]||'';
}

// Recheck a borderline take at a slightly different speed before marking it.
// Interpolation is only applied to a temporary copy, never to playback.
export function respeed(pcm,ratio){
  const output=new Float32Array(Math.floor(pcm.length/ratio));
  for(let i=0;i<output.length;i++){
    const at=i*ratio,j=Math.floor(at);
    output[i]=pcm[j]+(at-j)*((pcm[j+1]||0)-pcm[j]);
  }
  return output;
}
