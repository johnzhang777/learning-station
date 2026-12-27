import test from 'node:test';
import assert from 'node:assert/strict';
import {pbkdf2Sync} from 'node:crypto';
import {handle} from '../server/learning-api.js';
import {CheckinBoard,chinaToday,localCheckinBackup,restoreLocalCheckins} from '../dist/checkins.js';
const now=Date.parse('2026-11-07T16:00:01Z'),origin='https://checkin.example';
const env={ACCOUNT_USERNAME:'testchild',ACCOUNT_PASSWORD_SALT:'ab'.repeat(16),ACCOUNT_PASSWORD_HASH:pbkdf2Sync('synthetic-checkin',Buffer.from('ab'.repeat(16),'hex'),120000,32,'sha256').toString('hex'),SESSION_SECRET:'cd'.repeat(32)};
class KV{
  data=new Map();get=async key=>this.data.get(key)||null;put=async(key,value)=>this.data.set(key,value);
  async list({prefix,cursor,limit}){const keys=[...this.data.keys()].filter(k=>k.startsWith(prefix)&&(!cursor||k>=cursor)).sort();return {keys:keys.length?keys.slice(0,limit).map(key=>({key})):null,complete:keys.length<=limit,cursor:keys[limit]||null};}
}
function request(path,{method='GET',data,cookie,csrf,source=origin}={}){return new Request(origin+path,{method,headers:{...(method==='POST'?{Origin:source,'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});}
const call=(kv,path,options={},config=env,time=now)=>handle(request(path,options),config,kv,{now:time});
async function login(kv,config=env){const res=await call(kv,'/api/login',{method:'POST',data:{username:config.ACCOUNT_USERNAME,password:'synthetic-checkin'}},config);assert.equal(res.status,200);return {cookie:res.headers.get('set-cookie').split(';')[0],csrf:(await res.json()).csrf};}
const input=(date,n=1)=>({date,id:n.toString(16).padStart(32,'0')});

test('China calendar crosses midnight at UTC 16:00 and empty native lists are valid',async()=>{
  assert.equal(chinaToday(Date.parse('2026-11-07T15:59:59Z')),'2026-11-07');assert.equal(chinaToday(now),'2026-11-08');
  const kv=new KV(),user=await login(kv),res=await call(kv,'/api/checkins?month=2026-11',user);assert.equal(res.status,200);
  assert.deepEqual((await res.json()).records,[]);assert.equal(res.headers.get('cache-control'),'private, no-store');
});
test('check-in and make-up history are persisted and their type is assigned by the server',async()=>{
  const kv=new KV(),user=await login(kv);
  for(const [date,kind,n]of [['2026-11-08','normal',1],['2026-11-07','makeup',2]]){
    const res=await call(kv,'/api/checkins',{...user,method:'POST',data:{...input(date,n),kind:kind==='normal'?'makeup':'normal'}});assert.equal(res.status,200);
    const body=await res.json();assert.equal(body.record.kind,kind);assert.equal(body.record.createdAt,now);
  }
  const fresh=await login(kv),history=await (await call(kv,'/api/checkins?month=2026-11',fresh)).json();assert.equal(history.records.length,2);
  assert.equal(history.records[0].kind,'makeup');assert.equal(history.records[1].kind,'normal');assert.equal('owner' in history.records[0],false);
});
test('duplicate retries and concurrent requests keep one visible day and preserve the first normal check-in',async()=>{
  const kv=new KV(),user=await login(kv),options={...user,method:'POST',data:input('2026-11-08')};
  const first=await (await call(kv,'/api/checkins',options)).json();
  const retry=await (await call(kv,'/api/checkins',options,env,now+86400000)).json();assert.deepEqual(retry.record,first.record);
  await Promise.all([2,3].map(n=>call(kv,'/api/checkins',{...user,method:'POST',data:input('2026-11-08',n)})));
  const records=(await (await call(kv,'/api/checkins?month=2026-11',user)).json()).records;assert.equal(records.length,1);assert.equal(records[0].kind,'normal');
});
test('check-ins require account, origin and CSRF; another account cannot read the history',async()=>{
  const kv=new KV(),user=await login(kv);
  assert.equal((await call(kv,'/api/checkins')).status,401);
  assert.equal((await call(kv,'/api/checkins',{method:'POST',cookie:user.cookie,data:input('2026-11-08')})).status,403);
  assert.equal((await call(kv,'/api/checkins',{...user,method:'POST',source:'https://other.example',data:input('2026-11-08')})).status,403);
  await call(kv,'/api/checkins',{...user,method:'POST',data:input('2026-11-08')});
  const otherEnv={...env,ACCOUNT_USERNAME:'otherchild'},other=await login(kv,otherEnv);
  assert.deepEqual((await (await call(kv,'/api/checkins?month=2026-11',other,otherEnv)).json()).records,[]);
});
test('future and nonexistent dates are rejected and months are filtered',async()=>{
  const kv=new KV(),user=await login(kv);
  for(const date of ['2026-11-09','2026-02-30','2026-13-01','bad'])assert.equal((await call(kv,'/api/checkins',{...user,method:'POST',data:input(date)})).status,400);
  assert.equal((await call(kv,'/api/checkins?month=2026-12',user)).status,400);
  await call(kv,'/api/checkins',{...user,method:'POST',data:input('2026-10-31')});
  assert.equal((await (await call(kv,'/api/checkins?month=2026-10',user)).json()).records.length,1);
  assert.equal((await (await call(kv,'/api/checkins?month=2026-11',user)).json()).records.length,0);
});
test('write failure does not acknowledge a check-in',async()=>{
  const kv=new KV(),user=await login(kv),put=kv.put;kv.put=async()=>{throw Error('sensitive storage failure');};
  const old=console.error;console.error=()=>{};
  try{const res=await call(kv,'/api/checkins',{...user,method:'POST',data:input('2026-11-08')});assert.equal(res.status,503);assert.equal((await res.json()).code,'CHECKIN_WRITE');}finally{console.error=old;kv.put=put;}
  assert.equal((await (await call(kv,'/api/checkins',user)).json()).records.length,0);
});
test('local check-ins survive refresh without cloud calls; failed cloud retries retain the request ID',async()=>{
  const saved=new Map(),storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
  let calls=0;const local=new CheckinBoard({localOnly:true,owner:'local',storage,toast:()=>{},api:()=>{calls++;}});local.render=()=>{};
  local.today='2026-11-08';await local.sign('2026-11-08');await local.sign('2026-11-07');assert.equal(calls,0);
  const restored=new CheckinBoard({localOnly:true,owner:'local',storage,toast:()=>{}});assert.equal(restored.records['2026-11-07'].kind,'makeup');assert.equal(restored.records['2026-11-08'].kind,'normal');
  const ids=[],cloud=new CheckinBoard({localOnly:false,owner:'testchild',storage,toast:()=>{},api:async(path,options)=>{const value=JSON.parse(options.body);ids.push(value.id);if(ids.length===1)throw Error('unavailable');return {today:'2026-11-08',record:{...value,kind:'normal',createdAt:now}};}});cloud.render=()=>{};cloud.today='2026-11-08';
  await cloud.sign('2026-11-08');assert.equal(cloud.records['2026-11-08'],undefined);await cloud.sign('2026-11-08');assert.equal(ids[0],ids[1]);assert.equal(cloud.records['2026-11-08'].kind,'normal');
});

const localKey = 'listening-checkins-v1:local';
const localRecord = (date, kind, n) => ({ ...input(date, n), kind, createdAt: now });
const localStorageFixture = initial => {
  const saved = new Map(Object.entries(initial || {}));
  return {
    saved, writes: 0, reads: [],
    getItem(key) { this.reads.push(key); return saved.get(key); },
    setItem(key, value) { this.writes++; saved.set(key, value); }
  };
};

test('local backup and restore preserve normal and makeup days, skip conflicts and never touch account records', () => {
  const accountKey = 'listening-checkins-v1:testchild';
  const today = localRecord('2026-11-08', 'normal', 1);
  const previous = localRecord('2026-11-07', 'makeup', 2);
  const old = localRecord('2026-11-06', 'makeup', 3);
  const source = localStorageFixture({
    [accountKey]: 'account',
    [localKey]: JSON.stringify({ records: { [today.date]: today, [previous.date]: previous, [old.date]: old }, requestIds: { ignored: 'pending' } })
  });
  const backup = localCheckinBackup(source, now);
  assert.deepEqual(backup, { [today.date]: today, [previous.date]: previous, [old.date]: old });
  assert.deepEqual(source.reads, [localKey]);
  assert.equal(source.writes, 0);
  const kept = { ...old, id: 'a'.repeat(32), kind: 'normal', createdAt: now - 2 * 86400000 };
  const requestIds = { '2026-11-03': 'b'.repeat(32) };
  const target = localStorageFixture({
    [accountKey]: 'account',
    [localKey]: JSON.stringify({ records: { [kept.date]: kept }, requestIds })
  });
  assert.equal(restoreLocalCheckins(backup, target, now), true);
  assert.equal(restoreLocalCheckins(backup, target, now), true);
  assert.equal(target.writes, 1);
  assert.deepEqual(target.reads, [localKey, localKey]);
  assert.equal(target.saved.get(accountKey), 'account');
  assert.deepEqual(JSON.parse(target.saved.get(localKey)), {
    records: { [today.date]: today, [previous.date]: previous, [old.date]: kept }, requestIds
  });
});

test('local check-in import validates the Beijing date, rejects malformed attributes and ignores extra data', () => {
  const today = localRecord('2026-11-08', 'normal', 1);
  const validLeapDay = { ...localRecord('2024-02-29', 'makeup', 2), createdAt: now - 86400000 };
  const invalid = [
    localRecord('2026-11-09', 'normal', 3),
    localRecord('2026-02-29', 'makeup', 4),
    localRecord('2026-11-06', 'normal" hidden="', 5),
    localRecord('2026-11-05" hidden="', 'makeup', 6),
    { ...localRecord('2026-11-04', 'makeup', 7), id: '<invalid>' },
    { ...localRecord('2026-11-03', 'makeup', 8), createdAt: 'unknown' },
    { ...localRecord('2026-11-01', 'makeup', 9), createdAt: now + 86400000 }
  ];
  const records = {
    ...Object.fromEntries(invalid.map(record => [record.date, record])),
    '2026-11-02': localRecord('2026-11-01', 'makeup', 9),
    [today.date]: { ...today, note: '<invalid>' },
    [validLeapDay.date]: validLeapDay
  };
  const source = localStorageFixture({ [localKey]: JSON.stringify({ records }) });
  const target = localStorageFixture();
  const expected = { [today.date]: today, [validLeapDay.date]: validLeapDay };
  assert.deepEqual(localCheckinBackup(source, now), expected);
  assert.deepEqual(localCheckinBackup(source, now - 2000), { [validLeapDay.date]: validLeapDay });
  assert.equal(restoreLocalCheckins(records, target, now), true);
  assert.deepEqual(JSON.parse(target.saved.get(localKey)).records, expected);
  for (const storage of [source, target]) {
    const board = new CheckinBoard({ localOnly: true, owner: 'local', storage, api: () => assert.fail('No cloud') });
    board.month = '2026-11';
    board.root = { isConnected: true };
    board.render();
    assert.doesNotMatch(board.root.innerHTML, /hidden=|<invalid>/);
    assert.match(board.root.innerHTML, /checkin-kind normal/);
  }
});

test('an older backup requires no storage access and storage failures never report a successful restore', () => {
  const today = localRecord('2026-11-08', 'normal', 1);
  const records = { [today.date]: today };
  const disabled = { getItem() { throw Error('blocked'); } };
  assert.equal(restoreLocalCheckins(undefined, disabled, now), true);
  assert.equal(localCheckinBackup(disabled, now), null);
  assert.equal(restoreLocalCheckins(records, disabled, now), false);
  const storage = localStorageFixture();
  assert.deepEqual(localCheckinBackup(storage, now), {});
  storage.setItem = () => { throw Error('full'); };
  assert.equal(restoreLocalCheckins(records, storage, now), false);
  assert.equal(storage.saved.size, 0);
});
