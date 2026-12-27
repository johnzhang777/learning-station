import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {COURSE_INFO,courseForPath,courseHref} from '../dist/courses.js';
import {validDrill,MAX_DRILL_FIELDS} from '../dist/course-schema.js';
import {spellingScore,readingScore,gradeRound,recordRound,notebook,promptText} from '../dist/grading.js';
import {features,trimVoice,hearWord} from '../dist/phones.js';
import {ProgressSync} from '../dist/progress-sync.js';
import {Voice} from '../dist/voice.js';
import {Drills} from '../dist/drills.js';
import {reviewSet,shuffleReview} from '../dist/review.js';
import {gradeDay} from '../dist/grading.js';
import {compareRound} from '../dist/speech-round.js';
import {fingerprint,similarity} from '../dist/similarity.js';
import {validateFields} from '../server/learning-api.js';

const read=path=>readFile(new URL('../dist/'+path,import.meta.url));
const courses=await Promise.all(COURSE_INFO.map(async info=>JSON.parse(await read(info.data))));
const words=courses.flatMap(d=>d.entries);
const fieldsOf=values=>Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value,actor:'a'.repeat(32),clock:1}]));
const save=(fields,mode,entries,answers,when=1000)=>{
  const round=gradeRound(mode,entries,answers);
  Object.assign(fields,fieldsOf(recordRound(mode,round,fields,when)));
  return round;
};

test('every lesson and recall day has distinct Chinese prompts and both scoreable IPA targets',()=>{
  assert.equal(words.length,2036);
  for(const course of courses){
    for(const path of ['drill/1/dictation','drill/1/reading','mistakes','mistakes/reading']){
      const url=courseHref(path,course.id);
      assert.equal(courseForPath(url.slice(2).split('/'),courses.at(-1).id),course.id);
    }
    const map=new Map(course.entries.map(e=>[e.id,e]));
    for(const d of course.days.filter(d=>['learn','recall'].includes(d.kind))){
      const prompts=d.entryIds.map(id=>promptText(map.get(id)));
      assert.equal(new Set(prompts).size,prompts.length,course.id+' day '+d.id);
      assert.ok(prompts.every(p=>p&&!/[a-z]/i.test(p)));
    }
    for(const e of course.entries){
      assert.equal(readingScore(e,e.ipaUK),100,e.word);
      assert.equal(readingScore(e,e.ipaUS),100,e.word);
      assert.equal(spellingScore(e.word,e.word),100);
    }
  }
  assert.match(promptText(words.find(e=>e.id==='j029')),/过去式/);
  assert.match(promptText(words.find(e=>e.id==='h038')),/原形/);
});

test('dictation accepts ordinary input differences and known variants, still tests letters, phrases and tense',()=>{
  for(const [word,answer] of [['T-shirt',' Ｔ‑SHIRT  '],["o'clock",'o’clock'],['go home','Go    home '],
    ['Labour Day','labor day'],['kilometre','kilometer'],['programme','Program'],['community centre','Community Center']]){
    assert.equal(spellingScore(word,answer),100);
  }
  for(const [word,answer] of [['room','rom'],['were','was'],['bought','buy'],['go home','gohome'],["o'clock",'oclock'],['team','teams'],['read',''],['clean','clean!']]){
    assert.equal(spellingScore(word,answer),0);
  }
});
test('blank or unvisited spelling counts after submission and correction keeps history',()=>{
  const list=words.slice(0,5),fields={};
  const round=save(fields,'dictation',list,['Clean','rom',null,'mop','bucket']);
  assert.equal(round.score,60);assert.equal(round.missed.length,2);
  assert.equal(fields['d:w002'].value.spelling,'rom');
  assert.deepEqual(notebook(list,fields,'dictation').map(r=>r.entry.word),['room','broom']);
  assert.equal(notebook(list,fields,'reading').length,0);
  save(fields,'dictation',list.slice(1,3),['room','boom'],5000);
  assert.equal(notebook(list,fields,'dictation').length,1);
  const [fixed]=notebook(list,fields,'dictation',true);
  assert.equal(fixed.record.spelling,'rom');assert.equal(fixed.record.lastMiss,1000);
  assert.deepEqual(fields['d:w003'].value,{misses:2,lastMiss:5000,spelling:'boom',score:0,day:0,stage:0});
  save(fields,'dictation',[list[1]],['romm'],6000);
  assert.equal(notebook(list,fields,'dictation')[0].record.misses,2);
  assert.equal(notebook(list,fields,'dictation',true).length,0);
  assert.equal(notebook(courses[1].entries,fields,'dictation').length,0);
});
test('reading is phonetic, respects different senses of read, and excludes failed or skipped takes',()=>{
  const [clean,room,broom]=words;
  assert.equal(readingScore(clean,'klin'),100);
  assert.ok(readingScore(room,'klin')<80);
  assert.ok(readingScore(broom,'ɹum')<80);
  const now=words.find(e=>e.id==='h038'),past=words.find(e=>e.id==='j029');
  assert.equal(readingScore(now,'ɹid'),100);assert.ok(readingScore(now,'ɹɛd')<80);
  assert.equal(readingScore(past,'ɹɛd'),100);assert.ok(readingScore(past,'ɹid')<80);
  assert.equal(readingScore(clean,''),null);
  const fields={};
  const round=save(fields,'reading',[clean,room,broom],[80,70,null]);
  assert.equal(round.count,2);assert.equal(round.score,75);assert.equal(round.missed.length,1);
  assert.equal(save(fields,'reading',[room],[null]).score,null);
  assert.equal(fields['s:w003'],undefined);
  save(fields,'dictation',[room],['room']);
  assert.equal(notebook(words,fields,'reading').length,1);
  save(fields,'reading',[room],[93]);
  assert.equal(notebook(words,fields,'reading',true).length,1);
});
test('reject silence and clicks before inference, emit finite filterbank values for voice',async()=>{
  const pcm=new Float32Array(16000);
  assert.equal(trimVoice(pcm),null);
  pcm[200]=1;
  assert.equal(await hearWord(null,null,null,pcm), '');
  for(let i=2000;i<6800;i++)pcm[i]=.2*Math.sin(i*.31);
  const x=features(trimVoice(pcm));
  assert.ok(x.length>80*40&&x.length%80===0&&x.every(Number.isFinite));
});
test('guest notebook is isolated, an offline signed-in round retries atomically after reload',async()=>{
  const data=new Map(),storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
  let online=false,sent;
  const opts={storage,drillOwner:'user-test',notify:()=>{},apply:()=>{},api:async(path,o)=>{
    assert.equal(path,'/api/drills');if(!online)throw Error('offline');
    if(o?.method){sent=JSON.parse(o.body);return {};}
    return {fields:{}};
  }};
  const pending=recordRound('dictation',gradeRound('dictation',words.slice(0,2),['wrong','room']),{});
  let a=new ProgressSync(opts);a.changeMany(pending);await a.flush();a.stop();
  const guest=new ProgressSync({...opts,drillOwner:'guest',localOnly:true});
  await guest.start();assert.deepEqual(guest.fields,{});guest.stop();
  online=true;a=new ProgressSync(opts);await a.start();a.stop();
  assert.deepEqual(Object.keys(sent.fields),['d:w001','d:w002']);
  assert.equal(sent.fields['d:w001'].value.misses,1);assert.equal(a.pending,null);
});
test('drill schema excludes arbitrary payloads and all possible fields fit one checkpoint',()=>{
  const max={score:100,misses:99999,lastMiss:4102444799999};
  const fields={};
  for(const e of words){
    for(const prefix of ['d:','s:']){
      const value=prefix==='d:'?{...max,spelling:'x'.repeat(40)}:max;
      fields[prefix+e.id]={value,actor:'b'.repeat(32),clock:1e12};
    }
  }
  assert.equal(Object.keys(fields).length,MAX_DRILL_FIELDS);
  assert.deepEqual(validateFields(fields,true),fields);
  assert.ok(Buffer.byteLength(JSON.stringify(fields))+256<900000);
  for(const [k,v] of [['w001',max],['s:w001',{...max,spelling:'test'}],['d:w001',{...max,audio:'test'}],
    ['d:w001',{...max,score:60}],['s:w001',{...max,misses:-1}],['s:w001',{...max,score:101}],
    ['d:s001',{...max,spelling:'<script>'}],['d:w001',{...max,spelling:'x'.repeat(41)}],['s:j286',max]]){
    assert.equal(validDrill(k,v),false);assert.throws(()=>validateFields(fieldsOf({[k]:v}),true));
  }
});
test('local model and WASM hashes match pinned upstream assets, large files excluded from app install',async()=>{
  const worker=String(await read('speech-worker.js')),sw=String(await read('sw.js'));
  const hash=createHash('sha256');
  for(const file of ['zipa-0.bin','zipa-1.bin','zipa-2.bin','zipa-3.bin','tokens.txt','ort-wasm-simd-threaded.wasm']){
    const bytes=await read('speech/v1/'+file);assert.ok(bytes.length<25000000);
    assert.ok(worker.includes(createHash('sha256').update(bytes).digest('hex')));
    if(file.endsWith('.bin'))hash.update(bytes);
  }
  assert.equal(hash.digest('hex'),'d0e28b68164e8b1fbd6105100c01798828aa0855000ce9bbbd1a2cec233adf13');
  assert.doesNotMatch(sw.match(/const CORE=.*/)[0],/speech\/v1/);
  assert.doesNotMatch(worker,/https?:|getUserMedia/);
});
test('cancelled permission request closes late mic stream and does not score',async t=>{
  let grant,stopped=0;
  const mock=(obj,key,value)=>{
    const prev=Object.getOwnPropertyDescriptor(obj,key);
    Object.defineProperty(obj,key,{value,configurable:true});
    t.after(()=>prev?Object.defineProperty(obj,key,prev):delete obj[key]);
  };
  mock(globalThis,'window',{isSecureContext:true});
  mock(globalThis,'AudioContext',class{
    audioWorklet={addModule:async()=>{}};
    async resume(){} async close(){}
  });
  mock(navigator,'mediaDevices',{getUserMedia:()=>new Promise(resolve=>grant=resolve)});
  const v=new Voice(()=>{});v.phase='ready';
  const pending=v.start(()=>assert.fail('should not score'));
  v.destroy();grant({getTracks:()=>[{stop(){stopped++;}}]});
  await pending;assert.equal(stopped,1);assert.equal(v.phase,'idle');assert.equal(v.take,null);
});

test('every daily reference is a pre-existing standalone US word MP3, not an example segment',async()=>{
  for(const [index,info] of COURSE_INFO.entries()){
    const clips=JSON.parse(await read(info.audio)).entries;
    for(const e of courses[index].entries){
      const us=clips[e.id].us;
      assert.match(us.word.src,/-us-word\.mp3$/);
      assert.equal(us.word.start,0);
      assert.notEqual(us.word.src,us.ex1.src);
      assert.notEqual(us.word.src,us.ex2.src);
    }
  }
});

test('combined quiz requires a recording for each spelling and never grades on navigation',t=>{
  const prev=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:{WebAssembly,Worker:class {}},configurable:true});
  t.after(()=>prev?Object.defineProperty(globalThis,'window',prev):delete globalThis.window);
  const ui=Object.assign(Object.create(Drills.prototype),{
    mode:'dictation',combined:true,view:'quiz',list:words.slice(0,2),index:0,answers:[null,null],
    takes:[null,null],voice:{supported:true,phase:'ready',reset(){}},
    stopAudio(){},draw(){},scroll(){},sync:{changeMany(){assert.fail('premature grading');}}
  });
  assert.match(ui.quiz(),/打扫/);
  assert.doesNotMatch(ui.quiz(),/id="spelling"|clean|听示范|data-drill="sample"|跳过|不会写|\d+ 分/);
  ui.takes[0]=new Float32Array(20);
  assert.match(ui.quiz(),/id="spelling"/);
  assert.doesNotMatch(ui.quiz(),/\d+ 分|读得|正确|错误/);
  ui.index=1;ui.answers=['clean','rom'];
  assert.doesNotMatch(ui.quiz(),/跳过|id="spelling"/);
  ui.next();assert.ok(!ui.confirm);
  ui.takes[1]=new Float32Array(20);
  assert.match(ui.quiz(),/id="spelling"/);
  ui.next();assert.equal(ui.confirm,true);assert.equal(ui.view,'quiz');
  assert.match(ui.quiz(),/确认交卷/);assert.doesNotMatch(ui.quiz(),/room|clean|\d+ 分/);
  ui.mode='reading';ui.combined=false;ui.confirm=false;ui.index=0;ui.accent='us';
  assert.match(ui.quiz(),/听美式示范/);assert.doesNotMatch(ui.quiz(),/\d+ 分|正确|错误|id="spelling"/);
});

test('jumping to the last question cannot submit earlier missing recordings or unvisited words',async()=>{
  let jump;
  const ui=Object.assign(Object.create(Drills.prototype),{
    mode:'dictation',combined:true,view:'quiz',list:words.slice(0,3),index:2,answers:['clean','room','broom'],
    takes:[null,{},{}],voice:{phase:'ready'},toast(){},goto(i){jump=i;}
  });
  ui.next();assert.equal(jump,0);assert.ok(!ui.confirm);
  ui.confirm=true;ui.takes[0]={};ui.answers[1]=null;
  await ui.submit();assert.equal(jump,1);assert.equal(ui.view,'quiz');
});

test('each weekly and monthly selection has distinct prompts and shuffles without losing words',()=>{
  for(const course of courses){
    const map=new Map(course.entries.map(e=>[e.id,e]));
    for(const [type,items] of [['week',course.weeks],['month',course.monthlyReviews]]){
      for(const [index,item] of items.entries()){
        const group=reviewSet(course,type,type==='week'?item.number:index);
        const sat=course.days.find(d=>d.kind==='review'&&d.week===item.number);
        const ids=type==='week'?sat?.entryIds||item.reviewIds:group.entryIds;
        const baseline=[...ids];
        assert.deepEqual(group.entryIds,baseline);
        assert.equal(new Set(group.entryIds.map(id=>promptText(map.get(id)))).size,ids.length,group.period);
        for(const random of [()=>0,()=>.999999,Math.random]){
          const output=shuffleReview(group.entryIds,random);
          assert.notDeepEqual(output,baseline);
          assert.deepEqual([...output].sort(),[...baseline].sort());
          assert.deepEqual(group.entryIds,baseline);
        }
      }
    }
    assert.equal(reviewSet(course,'month',999),null);
    assert.equal(reviewSet(course,'week',0),null);
  }
});

test('result shows raw spelling including correct entries, and maps each recording and demo to its own row',()=>{
  const list=[words[1],words[0]],answers=['ROOM','cle<an'];
  const {rounds}=gradeDay(list,answers,[94,50],{});
  const ui=Object.assign(Object.create(Drills.prototype),{list,rounds,mode:'dictation',combined:true,
    takes:[new Float32Array([.1]),new Float32Array([.2])],local:true,href:s=>s,accent:'us',view:'result'});
  const markup=ui.result();
  assert.match(markup,/ROOM/);assert.match(markup,/cle&lt;an/);assert.doesNotMatch(markup,/cle<an/);
  assert.match(markup,/listen-own"[^>]*data-index="0".*data-id="w002".*listen-own"[^>]*data-index="1".*data-id="w001"/);
  let played;
  ui.voice={phase:'ready',play(pcm){played=pcm;}};ui.stopAudio=()=>{};
  ui.action({target:{closest(){return {dataset:{drill:'listen-own',index:'1'}};}}});
  assert.equal(played,ui.takes[1]);
});

test('a day produces two scores together, skips unrecorded speech and saves one atomic set of fields',()=>{
  const {rounds,changes}=gradeDay(words.slice(0,3),['clean','rom','broom'],[96,60,null],{},12345);
  assert.equal(rounds.reading.score,78);assert.equal(rounds.dictation.score,67);
  assert.equal(changes['d:w002'].lastMiss,12345);assert.equal(changes['s:w002'].lastMiss,12345);
  assert.equal(changes['s:w003'],undefined);
  assert.equal(changes['d:w002'].spelling,'rom');
  assert.deepEqual(validateFields(fieldsOf(changes),true),fieldsOf(changes));
  assert.equal(gradeDay(words.slice(0,1),null,[null],{}).rounds.dictation,undefined);
  assert.equal(gradeDay(words.slice(0,1),['clean'],null,{}).rounds.reading,undefined);
});

test('discarding a mistaken reading restores the prior record and never changes the dictation',()=>{
  const list=words.slice(0,2),before=fieldsOf({'s:w001':{score:91,misses:1,lastMiss:10}});
  const {rounds,changes}=gradeDay(list,['clean','rom'],[72,50],before,50);
  const fields=fieldsOf(changes);
  const sync={fields,changeMany(values){Object.assign(fields,fieldsOf(values));}};
  const ui=Object.assign(Object.create(Drills.prototype),{
    sync,list,view:'result',mode:'dictation',combined:true,rounds,before,saved:{...fields},
    answers:['clean','rom'],scores:[72,50],draw(){},toast(){}
  });
  ui.discard(0);assert.deepEqual(fields['s:w001'],before['s:w001']);
  assert.equal(ui.rounds.reading.score,50);ui.discard(1);assert.equal(ui.rounds.reading.score,null);
  assert.equal(fields['s:w002'].value,null);assert.equal(fields['d:w002'].value.spelling,'rom');
  assert.equal(validDrill('d:w002',null),false);assert.deepEqual(validateFields(fields,true),fields);
  assert.equal(notebook(list,fields,'reading').length,0);
});

test('default local comparison only reads word MP3s, rejects silence and fails safely on missing clips',async()=>{
  const make=(a,b)=>Float32Array.from({length:12000},(_,i)=>.2*Math.sin(i*(i<6000?a:b)));
  const clean=make(.14,.22),room=make(.53,.71);
  const clips={w001:{us:{word:{src:'a.mp3'}}},w002:{us:{word:{src:'b.mp3'}}}};
  const paths=[],signal=new AbortController().signal;
  const scores=await compareRound(words.slice(0,2),[clean,clean],clips,'us',signal,async url=>{
    paths.push(url);return url==='a.mp3'?clean:room;
  });
  assert.deepEqual(paths,['a.mp3','b.mp3']);assert.equal(scores[0],100);assert.ok(scores[1]<80);
  assert.equal(similarity(fingerprint(new Float32Array(16000)),fingerprint(clean)),null);
  await assert.rejects(compareRound(words.slice(0,1),[clean],{},'us',signal),/reference/);
});

test('large review grading limits concurrent MP3 decodes and maintains row alignment across batches',async()=>{
  const list=shuffleReview(words.slice(0,17)),clips={};
  let running=0,peak=0;
  const completed=[];
  const pcm=list.map((e,k)=>{
    clips[e.id]={us:{word:{src:e.id}}};
    return Float32Array.from({length:4600},(_,i)=>.3*Math.sin(i*(.1+k*.04)));
  });
  const scores=await compareRound(list,pcm,clips,'us',new AbortController().signal,async id=>{
    running++;peak=Math.max(peak,running);
    const k=list.findIndex(e=>e.id===id);
    await new Promise(resolve=>setTimeout(resolve,5-k%5));
    running--;return pcm[k];
  },n=>completed.push(n));
  assert.equal(peak,5);assert.deepEqual(completed,[5,10,15,17]);
  assert.deepEqual(scores,list.map(()=>100));
});

test('light grading keeps the same references across shuffled decode boundaries',async()=>{
  const tone=(a,b)=>Float32Array.from({length:12000},(_,i)=>.2*Math.sin(i*(i<6000?a:b)));
  const room=tone(.18,.22),broom=tone(.14,.22),other=tone(.53,.71);
  const list=words.slice(0,25);
  const clips=Object.fromEntries(list.map(e=>[e.id,{us:{word:{src:e.id}}}]));
  const read=id=>id==='w002'?room:id==='w003'?broom:other;
  const order=[2,20,23,16,13,3].map(n=>list[n-1]);
  order.push(...list.filter(e=>!order.includes(e)));
  const swapped=order.slice();
  [swapped[4],swapped[5]]=[swapped[5],swapped[4]];
  async function attempt(questions,take){
    const original=questions.slice();
    const takes=questions.map(e=>e.id==='w002'?take:e.id==='w004'?null:read(e.id));
    const scores=await compareRound(questions,takes,clips,'us',new AbortController().signal,read);
    assert.deepEqual(questions,original);
    return Object.fromEntries(questions.map((e,i)=>[e.id,scores[i]]));
  }
  // The simulated mistake would otherwise pass if its reference were omitted.
  assert.ok(similarity(fingerprint(broom),fingerprint(room))>=80);
  const baseline=await attempt(order,broom);
  assert.ok(baseline.w002<80);
  assert.equal(baseline.w003,100);
  assert.equal(baseline.w004,null);
  assert.deepEqual(await attempt(swapped,broom),baseline);
  assert.deepEqual(await attempt(swapped.toReversed(),broom),baseline);
  assert.equal((await attempt(order,room)).w002,100);
});

test('sliding question dots use absolute question numbers for jumps and the final window',()=>{
  const ui=Object.assign(Object.create(Drills.prototype),{
    mode:'dictation',combined:true,view:'quiz',list:words.slice(0,25),
    answers:Array(25).fill(null),takes:Array(25).fill(null),voice:{phase:'ready',supported:true}
  });
  for(const i of [0,1,2,3,22]){ui.answers[i]='text';ui.takes[i]={};}
  ui.takes[21]={};ui.answers[24]='text';
  function visible(at){
    ui.index=at;
    const completed=[];
    const buttons=Array.from(ui.quiz().matchAll(/data-index="(\d+)" data-drill="jump"/g),([,index])=>({
      dataset:{index},classList:{toggle(name,on){if(on)completed.push(Number(index)+1);}}
    }));
    ui.root={querySelectorAll:()=>buttons};
    ui.updateDots();
    return completed;
  }
  assert.deepEqual(visible(4),[3,4]);
  assert.deepEqual(visible(24),[23]);
  assert.deepEqual(visible(1),[1,2,3,4]);
});

test('guard only protects an active or pending answer and marking',()=>{
  const ui=Object.assign(Object.create(Drills.prototype),{
    view:'quiz',voice:{phase:'ready'},answers:[null],takes:[null]
  });
  assert.equal(ui.hasUnsubmitted,false);
  ui.voice.phase='request';assert.equal(ui.hasUnsubmitted,false);
  ui.voice.phase='recording';assert.equal(ui.hasUnsubmitted,true);
  ui.voice.phase='processing';assert.equal(ui.hasUnsubmitted,true);
  ui.voice.phase='ready';ui.takes[0]={};assert.equal(ui.hasUnsubmitted,true);
  ui.takes[0]=null;ui.answers[0]='word';ui.confirm=true;assert.equal(ui.hasUnsubmitted,true);
  ui.answers[0]='';assert.equal(ui.hasUnsubmitted,false);
  ui.view='marking';assert.equal(ui.hasUnsubmitted,true);
  ui.takes[0]={};ui.view='result';assert.equal(ui.hasUnsubmitted,false);
  ui.view='book';assert.equal(ui.hasUnsubmitted,false);
});

test('only the original smart dictation marks today’s smart review as complete',()=>{
  const ui=Object.assign(Object.create(Drills.prototype),{
    reviewGroup:{type:'smart'},mode:'dictation',combined:true,retry:false,
    list:[words[0]],answers:['clean'],scores:[92],before:{}
  });
  const {changes}=ui.grade();
  assert.equal(changes['d:w001'].smart,true);
  assert.equal(changes['s:w001'].smart,undefined);
  ui.repeat=true;
  assert.equal(ui.grade().changes['d:w001'].smart,undefined);
  ui.repeat=false;
  ui.retry=true;ui.combined=false;
  assert.equal(ui.grade().changes['d:w001'].smart,undefined);
  ui.retry=false;ui.combined=true;ui.reviewGroup={type:'week'};
  assert.equal(ui.grade().changes['d:w001'].smart,undefined);
});

test('fixed group order, navigation and completion callback survive redraw, repeat and retry',async t=>{
  const list=[words[2],words[0],words[1]],events=[];
  const reviewGroup={fixedOrder:true,type:'week',entryIds:list.map(e=>e.id)};
  const sync={fields:{},changeMany(changes){
    events.push('write');
    Object.assign(this.fields,fieldsOf(changes));
  }};
  const tone=(a,b)=>Float32Array.from({length:12000},(_,i)=>.2*Math.sin(i*(i<6000?a:b)));
  const target=tone(.14,.22),wrong=tone(.53,.71);
  t.mock.method(globalThis,'fetch',async()=>({ok:true,arrayBuffer:async()=>target.buffer}));
  const original=Object.getOwnPropertyDescriptor(globalThis,'OfflineAudioContext');
  globalThis.OfflineAudioContext=class{
    async decodeAudioData(buf){return {getChannelData:()=>new Float32Array(buf)};}
  };
  t.after(()=>original?Object.defineProperty(globalThis,'OfflineAudioContext',original):delete globalThis.OfflineAudioContext);
  const ui=Object.assign(Object.create(Drills.prototype),{
    reviewGroup,sync,accent:'us',local:true,href:path=>path,voice:{phase:'ready',reset(){}},
    clips:Object.fromEntries(list.map(e=>[e.id,{us:{word:{src:e.id}}}])),
    draw(){},scroll(){},stopAudio(){},focusInput(){},toast(){},
    onGraded(payload){events.push(payload);return payload.retry?undefined:'<a>下一组</a>';}
  });
  const command=(drill,mode)=>ui.action({target:{closest:()=>({dataset:{drill,mode}})}});
  ui.begin([...list],'dictation',false);
  assert.deepEqual(ui.list,list);
  const complete=async()=>{
    ui.takes=[wrong,target,target];ui.answers=['oops',list[1].word,list[2].word];
    ui.confirm=true;await ui.submit();
  };
  await complete();
  assert.equal(events[0],'write');
  const submitted=events[1];
  assert.equal(submitted.reviewGroup,reviewGroup);
  assert.deepEqual(submitted.list,list);
  assert.equal(submitted.rounds,ui.rounds);
  assert.equal(submitted.changes['d:w003'].score,0);
  assert.equal(submitted.retry,false);assert.equal(submitted.repeat,false);
  assert.match(ui.result(),/^<a>下一组<\/a>/);
  ui.discard(0);assert.match(ui.result(),/^<a>下一组<\/a>/);
  assert.equal(events.length,3);assert.equal(events[2],'write');
  command('again');assert.deepEqual(ui.list,list);assert.equal(ui.hasUnsubmitted,false);
  await complete();
  assert.equal(events[4].repeat,true);assert.equal(events[4].retry,false);
  command('missed','dictation');assert.deepEqual(ui.list,[list[0]]);
  ui.answers=[list[0].word];ui.confirm=true;await ui.submit();
  assert.equal(events[6].retry,true);assert.equal(events[6].repeat,false);
  assert.doesNotMatch(ui.result(),/下一组/);
  sync.storageError='无法持久化';assert.match(ui.syncNote(),/无法持久化/);
});
