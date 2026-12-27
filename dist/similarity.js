import {features,trimVoice} from './phones.js';

// A local acoustic comparison, not speech recognition. Compare spectral shape
// in short frames, discarding volume and most speaker-specific pitch detail.
const width=13;
const basis=Array.from({length:width},(_,i)=>Float32Array.from(
  {length:80},(_,j)=>Math.cos(Math.PI*(i+1)*(j+.5)/80)
));
export function fingerprint(pcm){
  const audio=trimVoice(pcm);
  if(!audio)return null;
  const mel=features(audio),frames=[];
  for(let i=0;i<mel.length;i+=160){
    const bins=mel.subarray(i,i+80);
    let max=-Infinity;
    for(const x of bins)max=Math.max(max,x);
    if(max<-11)continue;
    const row=new Float32Array(width);
    for(let j=0;j<width;j++){
      for(let k=0;k<80;k++)row[j]+=basis[j][k]*Math.max(-12,bins[k]-max);
      row[j]*=Math.sqrt(j+1);
    }
    frames.push(row);
  }
  if(frames.length<5)return null;
  const mean=new Float32Array(width);
  for(const row of frames)for(let j=0;j<width;j++)mean[j]+=row[j]/frames.length;
  for(const row of frames){
    for(let j=0;j<width;j++)row[j]-=.65*mean[j];
    const norm=Math.hypot(...row)||1;
    for(let j=0;j<width;j++)row[j]/=norm;
  }
  return frames;
}

// Dynamic time warping allows a child to speak more slowly than the demo.
export function distance(a,b){
  const n=a.length,m=b.length;
  let prev=new Float32Array(m+1).fill(Infinity),row=prev.slice();
  prev[0]=0;
  for(let i=1;i<=n;i++){
    for(let j=1;j<=m;j++){
      let dot=0;
      for(let k=0;k<width;k++)dot+=a[i-1][k]*b[j-1][k];
      const cost=1-Math.min(1,dot);
      row[j]=Math.min(prev[j-1]+2*cost,Math.min(prev[j],row[j-1])+cost+.08);
    }
    [prev,row]=[row,prev];row[0]=Infinity;
  }
  return prev[m]/(n+m)+Math.max(0,Math.abs(Math.log(n/m))-.47)*.2;
}
export function similarity(take,reference,others=[]){
  if(!take||!reference)return null;
  const gap=distance(take,reference);
  const best=others.reduce((d,other)=>other&&other!==reference?Math.min(d,distance(take,other)):d,gap);
  // Penalise a clearly better match to a different word in the same set.
  const loss=32*gap+55*Math.max(0,gap-.52)+155*Math.max(0,gap-best-.015);
  return Math.max(0,Math.min(100,Math.round(100-loss)));
}
