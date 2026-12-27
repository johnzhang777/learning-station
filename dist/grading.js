import {validDrill,READING_PASS} from './course-schema.js';
import {nextSchedule} from './smart-review.js';

export const PASS=READING_PASS;
export const fieldName=(mode,id)=>(mode==='dictation'?'d:':'s:')+id;
export const passed=(mode,score)=>score>=(mode==='dictation'?100:PASS);
export function promptText(e){
  let text=e.meaning.replace(/（[^）]*[a-zA-Z/][^）]*）/g,'').replace(/^;[a-z]+\.\s*/,'').replace('T恤衫','短袖汗衫');
  if(/的过去式|（过去式读/.test(e.meaning))text+='（过去式）';
  else if(e.meaning.includes('过去式'))text+='（原形）';
  if(e.word==='gift'||e.word==='present')text+=e.word==='gift'?'（一个音节）':'（两个音节）';
  if(e.word==='rest'&&text==='休息')text+='（四个字母）';
  if(e.word==='break'&&text==='休息')text+='（五个字母）';
  if(e.word==='smart'||e.word==='clever')text+=e.word==='smart'?'（一个音节）':'（两个音节）';
  return text;
}
export const normalize=value=>(value??'').normalize('NFKC').trim().replace(/[’‘ʼ]/g,"'").replace(/[‐‑–—−]/g,'-').replace(/\s+/g,' ').toLowerCase();
const variants=new Map(Object.entries({
  'neighbour':'neighbor','favourite':'favorite','behaviour':'behavior','grey':'gray',
  'pyjamas':'pajamas','centre':'center','apologise':'apologize','flavour':'flavor',
  'yoghurt':'yogurt','labour day':'labor day','theatre':'theater','kilometre':'kilometer',
  'harbour':'harbor','neighbourhood':'neighborhood','organise':'organize','litre':'liter',
  'metre':'meter','centimetre':'centimeter','millimetre':'millimeter','community centre':'community center','programme':'program',
  'second-hand':'secondhand','hard-working':'hardworking','ping-pong':'ping pong','ice-skate':'ice skate'
}));
export function spellingScore(word,input){
  const key=normalize(word),answer=normalize(input);
  return answer===key||answer===variants.get(key)?100:0;
}

// Collapse IPA notation differences, leaving vowel contrasts such as read /ri:d/ vs /red/.
function units(ipa){
  return Array.from(ipa.toLowerCase().replace(/ɚ|ə˞|ɜ˞|ɛ˞|ɝ/g,'ər').replace(/[ɹɻ]/g,'r')
    .replace(/ɡ/g,'g').replace(/ɾ/g,'t').replace(/[ɒ]/g,'ɑ').replace(/əʊ/g,'oʊ')
    .replace(/eɪ/g,'E').replace(/a[ɪj]/g,'I').replace(/aʊ/g,'A').replace(/oʊ/g,'O')
    .replace(/ɔɪ/g,'Y').replace(/ɛ/g,'e').replace(/tʃ/g,'C').replace(/dʒ/g,'J')
    .replace(/[^a-zA-Zæŋðθʒʃɑɪʊʌɔəɜ]/g,''));
}
const nearby=['əʌɜ','ɑɔ','eæ','iɪ','uʊ','td','sz','pb','kg','fv','Cʃ','Jʒ','nŋ'];
function distance(a,b){
  let prev=b.map((_,j)=>j+1);
  prev.unshift(0);
  for(let i=1;i<=a.length;i++){
    const row=[i];
    for(let j=1;j<=b.length;j++){
      const x=a[i-1],y=b[j-1];
      const sub=x===y?0:nearby.some(group=>group.includes(x)&&group.includes(y)) ? .45 : 1;
      row[j]=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+sub);
    }
    prev=row;
  }
  return prev[b.length];
}
export function readingScore(e,heard){
  const actual=units(heard);
  const targets=[e.ipaUK,e.ipaUS].flatMap(ipa=>ipa.includes('(r)')?[units(ipa),units(ipa.replace('(r)',''))]:[units(ipa)]);
  // These two dictionary transcriptions intentionally omit the Chinese proper name.
  if(e.word==='Hong Kong-Zhuhai-Macao Bridge')targets.push(units('hɔŋkɔŋdʒjuhaɪməkaʊbrɪdʒ'));
  if(e.word==='Jinggangshan Revolution Museum')targets.push(units('dʒɪŋgæŋʃən'+e.ipaUK));
  if(!actual.length||actual.length===1&&targets.every(t=>t.length>2))return null;
  return Math.max(...targets.map(t=>Math.round(100*(1-distance(t,actual)/Math.max(t.length,actual.length)))));
}

export function gradeRound(mode,entries,answers){
  const rows=entries.map((e,i)=>{
    const answer=answers[i];
    const score=mode==='dictation'?spellingScore(e.word,answer||''):answer??null;
    return {entry:e,answer,score,ok:score===null?null:passed(mode,score)};
  });
  const marked=rows.filter(r=>r.score!==null);
  const score=marked.length?Math.round(marked.reduce((sum,r)=>sum+r.score,0)/marked.length):null;
  return {rows,score,count:marked.length,missed:marked.filter(r=>!r.ok)};
}
export function recordRound(mode,round,fields,now=Date.now(),smart=false){
  const changes={};
  for(const {entry,ok,score,answer} of round.rows){
    if(ok===null)continue;
    const key=fieldName(mode,entry.id),old=fields[key]?.value;
    const next={score,misses:Math.min(99999,(old?.misses||0)+(ok?0:1)),lastMiss:ok?old?.lastMiss||0:now,
      ...nextSchedule(old,ok,now,smart&&mode==='dictation')};
    if(mode==='dictation'){
      const spelling=ok?old?.spelling:normalize(answer);
      if(spelling&&/^[a-z '-]{1,40}$/.test(spelling))next.spelling=spelling;
    }
    if(validDrill(key,next))changes[key]=next;
  }
  return changes;
}
export function notebook(entries,fields,mode,corrected=false){
  return entries.map(entry=>({entry,record:fields[fieldName(mode,entry.id)]?.value}))
    .filter(({record})=>record?.misses&&passed(mode,record.score)===corrected)
    .sort((a,b)=>b.record.lastMiss-a.record.lastMiss||a.entry.id.localeCompare(b.entry.id));
}

// The two skills share a single submission but never overwrite each other.
export function gradeDay(list,spellings,scores,fields,now=Date.now(),smart=false){
  const changes={},rounds={};
  if(spellings)rounds.dictation=gradeRound('dictation',list,spellings);
  if(scores)rounds.reading=gradeRound('reading',list,scores);
  for(const [mode,round] of Object.entries(rounds)){
    Object.assign(changes,recordRound(mode,round,fields,now,smart));
  }
  return {rounds,changes};
}
