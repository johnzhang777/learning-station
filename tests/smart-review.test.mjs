import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {COURSE_INFO} from '../dist/courses.js';
import {MAX_DRILL_FIELDS,validDrill} from '../dist/course-schema.js';
import {gradeDay} from '../dist/grading.js';
import {studyDay,nextSchedule,smartPlan} from '../dist/smart-review.js';
import {validateFields} from '../server/learning-api.js';

const courses=await Promise.all(COURSE_INFO.map(async info=>
  JSON.parse(await readFile(new URL('../dist/'+info.data,import.meta.url),'utf8'))));
const [autumn,spring]=courses;
const DAY=86400000,midnight=Date.parse('2028-02-28T16:00:00Z');
const today=Date.UTC(2028,1,29)/DAY;
const actor='b'.repeat(32);
const fieldsOf=values=>Object.fromEntries(Object.entries(values).map(([key,value])=>[key,{value,actor,clock:1}]));
const passed={score:100,misses:0,lastMiss:0};
const missed={score:0,misses:1,lastMiss:midnight-DAY};

test('the study day changes at Beijing midnight, including leap day',()=>{
  assert.equal(studyDay(midnight-1),today-1);
  assert.equal(studyDay(midnight),today);
  assert.equal(studyDay(midnight+DAY-1),today);
  assert.equal(studyDay(midnight+DAY),today+1);
});

test('only marked or tested words qualify, without importing other terms or discarded recordings',()=>{
  const marks={w002:'learned',w005:'practice',s001:'practice'};
  const fields=fieldsOf({'s:w001':null,'d:w003':passed,'s:w003':passed,'s:s002':missed});
  const blank=smartPlan(autumn,{}, {},midnight);
  assert.equal(blank.seen,0);
  assert.deepEqual(blank.entryIds,[]);
  const a=smartPlan(autumn,marks,fields,midnight);
  assert.equal(a.seen,3);
  assert.deepEqual(a.entryIds,['w005','w002','w003']);
  assert.deepEqual(smartPlan(spring,marks,fields,midnight).entryIds,['s002','s001']);
  assert.deepEqual(smartPlan(courses[3],marks,fields,midnight).entryIds,[]);
});

test('legacy successes and corrections are due immediately, outstanding errors wait one calendar day',()=>{
  const old={
    'd:w001':{...missed,lastMiss:midnight,spelling:'cleen'},
    's:w002':{...missed,lastMiss:midnight,score:80},
    's:w003':{...missed,score:79},
    'd:w004':passed
  };
  const fields=fieldsOf(old),before=structuredClone(fields);
  assert.deepEqual(validateFields(fields,true),before);
  const plan=smartPlan(autumn,{},fields,midnight);
  assert.deepEqual(plan.entryIds,['w003','w002','w004']);
  assert.equal(plan.corrections,1);
  assert.equal(plan.nextIn,1);
  assert.equal(smartPlan(autumn,{},fields,midnight+DAY).corrections,2);
  assert.deepEqual(fields,before);
  const {changes}=gradeDay([autumn.entries[0]],['clean'],null,fields,midnight+DAY);
  assert.deepEqual(changes['d:w001'],{...old['d:w001'],score:100,day:today+1,stage:1});
});

test('due errors precede practice marks and learned words, with deterministic ties and no duplicate skills',()=>{
  const fields=fieldsOf({
    'd:w001':{...passed,day:today-7,stage:3},
    's:w001':{...passed,day:today,stage:5},
    'd:w002':{...missed,day:today-1,stage:0},
    's:w003':{...missed,score:79,day:today-1,stage:0},
    'd:w003':{...missed,day:today-1,stage:0},
    'd:w004':{...missed,lastMiss:midnight-2*DAY,day:today-2,stage:0},
    's:w005':{...missed,score:80,day:today,stage:2}
  });
  const marks={w006:'practice',w007:'learned',w008:'learned'};
  const plan=smartPlan(autumn,marks,fields,midnight);
  assert.deepEqual(plan.entryIds,['w004','w003','w002','w006','w007','w008','w001']);
  assert.equal(plan.corrections,3);
  assert.equal(plan.nextIn,3);
  assert.equal(plan.waiting,0);
  assert.equal(plan.seen,8);
});

test('the daily selection has five base places and at most three additional error places',()=>{
  const entries=autumn.entries.slice(0,15);
  const marks=Object.fromEntries(entries.map(e=>[e.id,'learned']));
  for(const [count,size] of [[0,5],[1,6],[2,7],[3,8],[7,8]]){
    const errors=entries.slice(15-count).map(e=>e.id);
    const fields=fieldsOf(Object.fromEntries(errors.map(id=>['d:'+id,missed])));
    const plan=smartPlan(autumn,marks,fields,midnight);
    assert.equal(plan.entryIds.length,size);
    assert.deepEqual(plan.entryIds.slice(0,count),errors);
    assert.equal(plan.corrections,count);
    assert.equal(plan.waiting,15-size);
  }
});

test('one smart submission per term and Beijing day survives ordinary retries and a reload',()=>{
  const marks=Object.fromEntries(autumn.entries.slice(0,10).map(e=>[e.id,'learned']));
  marks.s001='learned';
  const list=autumn.entries.slice(0,5),spellings=list.map(e=>e.word);
  const when=midnight-1;
  const ordinary=gradeDay(list,spellings,null,{},when);
  assert.equal(smartPlan(autumn,marks,fieldsOf(ordinary.changes),when).completed,0);
  const {changes}=gradeDay(list,['wrong',...spellings.slice(1)],[79,80,null,99,97],{},when,true);
  const fields=fieldsOf(changes);
  assert.equal(changes['d:w001'].smart,true);
  assert.equal(changes['d:w001'].stage,0);
  assert.equal(changes['s:w001'].smart,undefined);
  assert.equal(changes['s:w003'],undefined);
  assert.deepEqual(validateFields(fields,true),fields);
  const retry=gradeDay(list,spellings,null,fields,when);
  Object.assign(fields,fieldsOf(retry.changes));
  const restored=JSON.parse(JSON.stringify(fields));
  const plan=smartPlan(autumn,marks,restored,when);
  assert.equal(plan.completed,5);
  assert.deepEqual(plan.entryIds,[]);
  assert.equal(plan.waiting,5);
  assert.deepEqual(smartPlan(spring,marks,restored,when).entryIds,['s001']);
  const next=smartPlan(autumn,marks,restored,midnight);
  assert.equal(next.completed,0);
  assert.equal(next.entryIds.length,6);
  assert.equal(next.entryIds[0],'w001');
  const normal=gradeDay(list,spellings,null,restored,midnight);
  assert.equal(normal.changes['d:w001'].smart,undefined);
});

test('success intervals are 1, 3, 7, 14 and 30 days, early repeats do not promote, a miss resets',()=>{
  let now=midnight;
  let schedule=nextSchedule(null,true,now);
  for(const [i,interval] of [1,3,7,14,30].entries()){
    assert.equal(schedule.stage,i+1);
    const fields=fieldsOf({'d:w001':{...passed,...schedule}});
    assert.equal(smartPlan(autumn,{},fields,now).nextIn,interval);
    now+=interval*DAY;
    assert.deepEqual(smartPlan(autumn,{},fields,now-1).entryIds,[]);
    assert.equal(nextSchedule(schedule,true,now-1).stage,schedule.stage);
    assert.deepEqual(smartPlan(autumn,{},fields,now).entryIds,['w001']);
    schedule=nextSchedule(schedule,true,now);
  }
  assert.equal(schedule.stage,5);
  const reset=nextSchedule(schedule,false,now);
  assert.deepEqual(reset,{day:studyDay(now),stage:0});
  assert.equal(nextSchedule(reset,true,now).stage,1);
});

test('client and server enforce paired day and stage, score consistency, and spelling-only smart markers',()=>{
  const d='d:w001',s='s:w001',ok={...passed,day:today,stage:1};
  for(const [key,value] of [[d,{...ok,day:0}],[d,{...ok,day:47482,stage:5,smart:true}],
    [s,{...ok,score:80}],[s,{...missed,score:79,day:today,stage:0}],[s,null]]){
    assert.equal(validDrill(key,value),true);
    const fields=fieldsOf({[key]:value});
    assert.deepEqual(validateFields(fields,true),fields);
  }
  const invalid=[{...passed,day:today},{...passed,stage:1},{...passed,smart:true},
    ...[-1,47483,1.5,'1',null].map(day=>({...ok,day})),
    ...[-1,0,6,1.5,'1',null].map(stage=>({...ok,stage})),
    ...[false,1,'true',null].map(smart=>({...ok,smart})),
    {...missed,day:today,stage:1},{...ok,recording:'audio'}];
  for(const [key,value] of [...invalid.map(v=>[d,v]),[s,{...ok,smart:true}],
    [s,{...missed,day:today,score:79,stage:1}],[s,{...ok,score:80,stage:0}]]){
    assert.equal(validDrill(key,value),false,JSON.stringify(value));
    assert.throws(()=>validateFields(fieldsOf({[key]:value}),true),{status:400});
  }
});

test('all 4,072 fully scheduled records fit the 900,000-byte drill upload including its envelope',()=>{
  const full={score:100,misses:99999,lastMiss:4102444799999,day:47482,stage:5};
  const fields={};
  for(const course of courses)for(const {id} of course.entries){
    fields['d:'+id]={actor,clock:1e12,value:{...full,smart:true,spelling:'x'.repeat(40)}};
    fields['s:'+id]={actor,clock:1e12,value:full};
  }
  assert.equal(Object.keys(fields).length,MAX_DRILL_FIELDS);
  const payload={writer:actor,sequence:Number.MAX_SAFE_INTEGER,fields:validateFields(fields,true)};
  assert.deepEqual(payload.fields,fields);
  assert.ok(Buffer.byteLength(JSON.stringify(payload))<900000);
});
