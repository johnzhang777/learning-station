import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {COURSE_INFO,courseAssets} from '../dist/courses.js';
import {reviewSet,monthOptionLabel,ReviewProgress,REVIEW_GROUP_SIZE} from '../dist/review.js';

const courses=await Promise.all(COURSE_INFO.map(async c=>
  JSON.parse(await readFile(new URL('../dist/'+c.data,import.meta.url),'utf8'))));

test('course summary counts remain accurate before other courses are loaded',()=>{
  for(const [i,course] of courses.entries()){
    assert.equal(COURSE_INFO[i].storyCount,course.stories?.length||0);
  }
});

test('first load saves just the selected book and its index, even before worker activation',async()=>{
  const meta=COURSE_INFO[3],requested=[],cached=new Map();
  const snapshot={open:async()=>({
    put:async(key,res)=>cached.set(key,res),match:async key=>cached.get(key)?.clone()
  })};
  const online=async file=>{
    requested.push(file);
    return new Response(await readFile(new URL('../dist/'+file,import.meta.url)));
  };
  const pair=await courseAssets(meta,online,snapshot);
  assert.deepEqual(requested,[meta.data,meta.audio]);
  assert.equal(cached.size,1);
  assert.equal(pair[0].entries.length,333);
  const offline=async()=>{throw Error('offline');};
  assert.deepEqual(await courseAssets(meta,offline,snapshot),pair);
  await assert.rejects(courseAssets(COURSE_INFO[4],offline,snapshot),/offline/);
  const partial=async file=>file===meta.audio?new Response(null,{status:503}):Response.json({...pair[0],id:'incorrect'});
  assert.deepEqual(await courseAssets(meta,partial,snapshot),pair);
  assert.deepEqual(await courseAssets(meta,offline,snapshot),pair);
  const blocked={open:async()=>{throw Error('permission denied');}};
  assert.deepEqual(await courseAssets(meta,online,blocked),pair);
  await assert.rejects(courseAssets(meta,partial,blocked),/unavailable/);
});

test('monthly labels and pools match the acquisition or recall calendar in all six courses',()=>{
  const expected=[
    [90,110,105,115,105], [103,102,88,102,100], [74,105,110,55,100],
    [33,92,100,115,110,100], [81,110,110,55,100], [30,74,93,115,105,100]
  ];
  for(const [n,course] of courses.entries()){
    const original=structuredClone(course.monthlyReviews);
    assert.equal(course.monthlyReviews.length,expected[n].length);
    for(const [index,{year,month,entryIds}] of original.entries()){
      const group=reviewSet(course,'month',index);
      const prefix=year+'-'+String(month).padStart(2,'0')+'-';
      const learned=new Set(course.days.filter(d=>d.kind==='learn'&&d.date.startsWith(prefix)).flatMap(d=>d.entryIds));
      const size=expected[n][index];
      assert.equal(group.entryIds.length,size,course.id+' '+group.period);
      assert.equal(new Set(group.entryIds).size,size);
      assert.equal(monthOptionLabel(course,index),year+'年'+month+'月 · '+size+'词');
      if(learned.size){
        assert.deepEqual(group.entryIds,[...learned]);
        assert.match(group.selection,/积累日/);
      }else{
        assert.match(group.selection,/回顾月/);
        const positions=group.entryIds.map(id=>entryIds.indexOf(id));
        assert.equal(positions[0],0);
        assert.equal(positions.at(-1),entryIds.length-1);
        const steps=positions.slice(1).map((p,i)=>p-positions[i]);
        assert.ok(Math.min(...steps)>0&&Math.max(...steps)-Math.min(...steps)<=1);
        assert.deepEqual(reviewSet(course,'month',index).entryIds,group.entryIds);
      }
    }
    assert.deepEqual(course.monthlyReviews,original);
  }
});

test('small recall-only months deduplicate without sampling, excluding rest and Saturday reviews',()=>{
  const course={monthlyReviews:[{year:2029,month:1}],days:[
    {kind:'learn',date:'2028-01-01',entryIds:['old']},
    {kind:'recall',date:'2029-01-01',entryIds:['b','a']},
    {kind:'recall',date:'2029-01-02',entryIds:['a','c']},
    {kind:'review',date:'2029-01-06',entryIds:['other']},
    {kind:'rest',date:'2029-01-07',entryIds:[]}
  ]};
  assert.deepEqual(reviewSet(course,'month',0).entryIds,['b','a','c']);
  assert.equal(monthOptionLabel(course,1),'');
});

test('all weekly pools remain intact and term pools keep every distinct course entry',()=>{
  for(const course of courses){
    for(const week of course.weeks){
      const ids=week.reviewIds??course.days.find(d=>d.week===week.number&&d.kind==='review').entryIds;
      assert.deepEqual(reviewSet(course,'week',week.number).entryIds,[...new Set(ids)]);
    }
    const term=reviewSet(course,'term',0);
    assert.deepEqual(term.entryIds,course.entries.map(e=>e.id));
    assert.equal(reviewSet(course,'term',1),null);
    assert.equal(reviewSet(course,'other',1),null);
  }
  assert.deepEqual(reviewSet({entries:[{id:'a'},{id:'b'},{id:'a'}]},'term',0).entryIds,['a','b']);
});

const fakeStorage=()=>{
  const data=new Map();
  return {data,getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
};
const options=(overrides={})=>({
  owner:'guest',courseId:courses[3].id,group:reviewSet(courses[3],'term',0),
  storage:fakeStorage(),random:()=>0,...overrides
});

test('shuffle once across all 333 words, persist group boundaries only, and finish with three words',()=>{
  const opts=options();
  const first=new ReviewProgress(opts);
  assert.equal(REVIEW_GROUP_SIZE,10);
  assert.equal(first.total,34);
  assert.equal(first.completed,0);
  assert.equal(first.finishedWords,0);
  assert.equal(opts.storage.data.size,0);
  assert.notDeepEqual(first.order,opts.group.entryIds);
  const seen=[];
  for(let i=0;i<first.total;i++){
    const progress=i===0?first:new ReviewProgress({...opts,random:()=>assert.fail('unexpected reshuffle')});
    assert.equal(progress.completed,i);
    assert.equal(progress.finishedWords,10*i);
    assert.equal(progress.done,false);
    const group=progress.current();
    assert.equal(group.groupNumber,i+1);
    assert.equal(group.groupCount,34);
    assert.equal(group.fixedOrder,true);
    assert.equal(group.entryIds.length,i===33?3:10);
    const reopened=new ReviewProgress(opts).current();
    assert.deepEqual(reopened.entryIds,group.entryIds);
    seen.push(...group.entryIds);
    assert.equal(group.onComplete(),true);
    assert.equal(group.onComplete(),false);
    assert.equal(reopened.onComplete(),false);
    assert.equal(progress.saved,true);
  }
  const finished=new ReviewProgress(opts);
  assert.deepEqual(seen,first.order);
  assert.deepEqual([...seen].sort(),[...opts.group.entryIds].sort());
  assert.equal(finished.done,true);
  assert.equal(finished.finishedWords,333);
  assert.equal(finished.current(),null);
  assert.equal(opts.storage.data.size,1);
  const checkpoint=JSON.parse(opts.storage.getItem(finished.key));
  assert.deepEqual(Object.keys(checkpoint).sort(),['completed','order','round']);
});

test('reset invalidates old callbacks even for a repeated shuffle, and starts at group one',()=>{
  const opts=options({group:reviewSet(courses[3],'month',5)});
  const a=new ReviewProgress(opts),old=a.current();
  const b=new ReviewProgress(opts);
  b.reset();
  assert.equal(old.onComplete(),false);
  const fresh=b.current();
  assert.equal(fresh.onComplete(),true);
  assert.equal(b.finishedWords,10);
  const c=new ReviewProgress({...opts,random:()=>.5});
  c.reset();
  assert.notDeepEqual(c.order,b.order);
  assert.equal(c.completed,0);
  assert.equal(c.current().groupNumber,1);
  assert.equal(c.total,10);
});

test('owner, course, review kind and calendar index are independent',()=>{
  const opts=options();
  const a=new ReviewProgress(opts);
  a.current().onComplete();
  for(const patch of [{owner:'user-test'},{courseId:'another-course'},{type:'month'},{index:1}]){
    const b=new ReviewProgress({...opts,...patch,group:{...opts.group,...patch}});
    assert.notEqual(a.key,b.key);
    assert.equal(b.completed,0);
    b.current();
  }
  assert.equal(new ReviewProgress(opts).completed,1);
});

test('invalid or out-of-date checkpoints start a fresh round without losing the real word list',()=>{
  const opts=options({group:reviewSet(courses[3],'month',5)});
  const p=new ReviewProgress(opts);
  const bad=['{','null','{}',...[{completed:-1},{completed:1.5},{completed:11},{round:null},
    {order:[]},{order:p.order.map(()=>p.order[0])},{order:['old',...p.order.slice(1)]}]
    .map(patch=>JSON.stringify({order:p.order,completed:1,round:'test',...patch}))];
  for(const raw of bad){
    opts.storage.setItem(p.key,raw);
    const recovered=new ReviewProgress(opts);
    assert.equal(recovered.completed,0);
    assert.deepEqual(recovered.order,p.order);
    assert.equal(recovered.current().groupNumber,1);
    assert.equal(JSON.parse(opts.storage.getItem(p.key)).completed,0);
  }
});

test('unavailable, inaccessible and full storage keep a session round across navigation',()=>{
  const denied=()=>{throw Error('blocked');};
  for(const [i,storage] of [null,{getItem:denied,setItem(){}},{getItem:()=>null,setItem:denied}].entries()){
    const opts=options({owner:'fallback-'+i,storage});
    const a=new ReviewProgress(opts);
    const first=a.current();
    assert.equal(a.saved,false);
    assert.equal(first.onComplete(),true);
    const b=new ReviewProgress({...opts,random:()=>.8});
    assert.equal(b.saved,false);
    assert.equal(b.completed,1);
    assert.equal(b.current().groupNumber,2);
    assert.deepEqual(b.order,a.order);
    b.reset();
    assert.equal(new ReviewProgress(opts).completed,0);
  }
});
