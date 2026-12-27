import test from 'node:test';
import assert from 'node:assert/strict';
import { ProgressSync, RECORD_KEY } from '../dist/progress-sync.js';
import { COURSE_LIMITS } from '../dist/course-schema.js';
const makeStorage = () => { const data = new Map(); return { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) }; };
const options = (storage, api, apply = () => {}) => ({ storage, api, apply, notify: () => {} });
test('offline changes survive refresh and retry; newest local changes remain queued during an upload', async () => {
  const storage = makeStorage(); let offline = true, received;
  const api = async (url, options) => { if (offline) throw Error('offline'); if (options?.method) { received = JSON.parse(options.body); return { ok: true }; } return { fields: {} }; };
  let sync = new ProgressSync(options(storage, api)); sync.change('w001', 'learned'); await sync.flush(); sync.stop();
  assert.ok(JSON.parse(storage.getItem(RECORD_KEY)).pending);
  sync = new ProgressSync(options(storage, api)); offline = false; await sync.start();
  assert.equal(received.fields.w001.value, 'learned'); assert.equal(sync.pending, null); sync.stop();
  let release; const blocked = new Promise(resolve => release = resolve);
  sync = new ProgressSync(options(makeStorage(), async () => { await blocked; return { ok: true }; }));
  sync.change('w001', 'learned'); const upload = sync.flush(); sync.change('w002', 'practice'); release(); await upload;
  assert.ok(sync.pending); assert.equal(sync.pending.fields.w002.value, 'practice'); await sync.flush(); assert.equal(sync.pending, null); sync.stop();
});
test('migration merges legacy records; remote versions win; a remote tombstone does not resurrect a word', async () => {
  const storage = makeStorage(), actor = 'f'.repeat(32); let applied;
  const sync = new ProgressSync(options(storage, async (url, options) => options?.method ? { ok: true } : { fields: { w001: { value: null, clock: 50, actor }, position: { value: { lastDay: 8, lastIndex: 4 }, clock: 51, actor } } }, f => applied = f));
  await sync.start({ status: { w001: 'learned', w002: 'practice' }, lastDay: 2, lastIndex: 1 });
  assert.equal(applied.w001.value, null); assert.equal(applied.w002.value, 'practice'); assert.equal(applied.position.value.lastDay, 8);
  sync.change('w003', 'learned'); assert.ok(sync.fields.w003.clock > 51); sync.stop();
});

const page = () => Object.assign(new EventTarget(), {
  document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  storage(key, newValue) { this.dispatchEvent(Object.assign(new Event('storage'), { key, newValue })); }
});
const local = (storage, extra = {}) => new ProgressSync({
  ...options(storage, () => assert.fail('Guest records must stay offline')),
  localOnly: true, ...extra
});

test('a full legacy import batches all six terms into one local write and one pending snapshot', async () => {
  const storage = makeStorage(), write = storage.setItem;
  let calls = 0;
  storage.setItem = (...args) => { calls++; write(...args); };
  const status = {}, positions = {};
  for (const [course, rule] of Object.entries(COURSE_LIMITS)) {
    positions[course] = { lastDay: rule.days, lastIndex: rule.index };
    for (let i = 1; i <= rule.words; i++) status[rule.prefix + String(i).padStart(3, '0')] = 'learned';
  }
  const sync = local(storage);
  await sync.start({ status, positions });
  const saved = JSON.parse(storage.getItem(RECORD_KEY));
  assert.equal(calls, 1);
  assert.equal(Object.keys(saved.fields).length, Object.keys(status).length + Object.keys(positions).length);
  assert.deepEqual(saved.pending.fields, saved.fields);
  sync.stop();
});

test('stale local tabs merge before writing, including resume positions and a newer deletion', async () => {
  const storage = makeStorage(), a = local(storage), b = local(storage);
  await Promise.all([a.start(), b.start()]);
  a.changeMany({ w001: 'learned', position: { lastDay: 6, lastIndex: 1 } });
  b.change('s001', 'practice');
  a.change('w001', null);
  b.change('g001', 'learned');
  const reload = local(storage);
  assert.equal(reload.fields.w001.value, null);
  assert.equal(reload.fields.s001.value, 'practice');
  assert.equal(reload.fields.g001.value, 'learned');
  assert.deepEqual(reload.fields.position.value, { lastDay: 6, lastIndex: 1 });
  assert.deepEqual(reload.pending.fields, reload.fields);
  a.stop(); b.stop(); reload.stop();
});

test('simultaneous writes recover from out-of-order storage events without a write loop', async () => {
  const storage = makeStorage(), events = page(), observer = local(storage, { events });
  await observer.start();
  // Two pages read the empty state at the same time, then each replaces it.
  const a = local(makeStorage()), b = local(makeStorage());
  a.change('w001', 'learned'); b.change('w002', 'practice');
  const lost = a.storage.getItem(RECORD_KEY), latest = b.storage.getItem(RECORD_KEY);
  storage.setItem(RECORD_KEY, latest);
  events.storage(RECORD_KEY, lost);
  const repaired = storage.getItem(RECORD_KEY), { fields, pending } = JSON.parse(repaired);
  assert.equal(fields.w001.value, 'learned');
  assert.equal(fields.w002.value, 'practice');
  assert.deepEqual(pending.fields, fields);
  events.storage(RECORD_KEY, latest);
  events.storage(RECORD_KEY, lost);
  assert.equal(storage.getItem(RECORD_KEY), repaired);
  a.stop(); b.stop(); observer.stop();
});

test('returning to the foreground catches missed events, isolates drill owners and detaches on stop', async () => {
  const storage = makeStorage(), events = page();
  let updates = 0;
  const watcher = local(storage, { events, drillOwner: 'guest', apply: () => updates++ });
  const guest = local(storage, { drillOwner: 'guest' });
  const signed = new ProgressSync({ ...options(storage, () => {}), drillOwner: 'user-learner' });
  await watcher.start();
  const correct = { score: 100, misses: 0, lastMiss: 0 };
  signed.change('d:w001', correct, false);
  events.storage(signed.key, storage.getItem(signed.key));
  assert.deepEqual(watcher.fields, {});
  guest.change('d:w002', correct);
  events.document.visibilityState = 'hidden';
  events.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(updates, 1);
  events.document.visibilityState = 'visible';
  events.document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(watcher.fields['d:w002'].value, correct);
  assert.equal(watcher.fields['d:w001'], undefined);
  guest.change('s:w002', correct);
  events.dispatchEvent(new Event('pageshow'));
  assert.deepEqual(watcher.fields['s:w002'].value, correct);
  assert.equal(updates, 3);
  watcher.stop();
  guest.change('s:w002', null);
  events.storage(guest.key, storage.getItem(guest.key));
  events.document.dispatchEvent(new Event('visibilitychange'));
  events.dispatchEvent(new Event('pageshow'));
  assert.equal(updates, 3);
  guest.stop(); signed.stop();
});

test('a failed local write stays visible until retry succeeds and preserves intervening edits', async () => {
  const storage = makeStorage(), write = storage.setItem, events = page(), messages = [];
  const sync = local(storage, { events, notify: m => messages.push(m) });
  storage.setItem = () => { throw Error('quota'); };
  await sync.start({ status: { w001: 'learned' } });
  assert.match(messages.at(-1), /无法保存/);
  assert.equal(sync.change('w002', 'practice'), false);
  assert.equal(messages.at(-1), sync.storageError);
  assert.equal(storage.getItem(RECORD_KEY), undefined);
  storage.setItem = write;
  const other = local(storage);
  other.change('w003', 'learned');
  events.dispatchEvent(new Event('pageshow'));
  assert.equal(sync.storageError, '');
  assert.equal(sync.change('w002', 'practice'), true);
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(RECORD_KEY)).pending.fields).sort(), ['w001', 'w002', 'w003']);
  sync.stop(); other.stop();
});

test('cloud success is distinguished from a failed local cache and an offline failure never claims success', async () => {
  const messages = [], storage = makeStorage(), write = storage.setItem;
  storage.setItem = () => { throw Error('blocked'); };
  let online = false;
  const sync = new ProgressSync({ ...options(storage, async () => {
    if (!online) throw Error('offline');
    return { ok: true };
  }), notify: m => messages.push(m) });
  assert.equal(sync.change('w001', 'learned', false), false);
  await sync.flush();
  assert.ok(sync.pending);
  assert.match(messages.at(-1), /无法保存/);
  assert.doesNotMatch(messages.at(-1), /本机已保存|已保存在本机/);
  online = true;
  await sync.flush();
  assert.equal(sync.pending, null);
  assert.match(messages.at(-1), /无法保存本机记录.*云端已保存/);
  storage.setItem = write;
  sync.refreshLocal();
  assert.equal(sync.pending, null);
  assert.equal(sync.storageError, '');
  assert.equal(JSON.parse(storage.getItem(RECORD_KEY)).fields.w001.value, 'learned');
  sync.stop();
});

test('a temporary read failure cannot overwrite another tab or silently drop in-memory changes', async () => {
  const storage = makeStorage(), read = storage.getItem, other = local(storage);
  other.change('w001', 'practice');
  const original = read(RECORD_KEY);
  storage.getItem = () => { throw Error('unavailable'); };
  const sync = local(storage);
  await sync.start();
  assert.equal(sync.change('w002', 'learned'), false);
  assert.match(sync.storageError, /无法读取/);
  assert.equal(read(RECORD_KEY), original);
  storage.getItem = read;
  sync.refreshLocal();
  assert.equal(sync.storageError, '');
  const restored = JSON.parse(read(RECORD_KEY));
  assert.equal(restored.fields.w001.value, 'practice');
  assert.equal(restored.fields.w002.value, 'learned');
  assert.deepEqual(restored.pending.fields, restored.fields);
  sync.stop(); other.stop();
});

test('a slow pull or upload acknowledgement never erases changes queued in another tab', async () => {
  const storage = makeStorage(), sent = [];
  let finishPull, finishUpload;
  const pull = new Promise(resolve => { finishPull = resolve; });
  const upload = new Promise(resolve => { finishUpload = resolve; });
  const api = async (_, request) => {
    if (!request?.method) return pull;
    sent.push(JSON.parse(request.body));
    await upload;
    return { ok: true };
  };
  const a = new ProgressSync(options(storage, api)), b = local(storage);
  const reading = a.pull();
  b.change('w001', 'learned');
  finishPull({ fields: { s001: { value: 'practice', actor: 'c'.repeat(32), clock: 10 } } });
  await reading;
  assert.equal(a.pending.fields.w001.value, 'learned');
  const saving = a.flush();
  b.change('w002', 'practice');
  const queued = JSON.parse(storage.getItem(RECORD_KEY)).pending;
  finishUpload();
  await saving;
  assert.deepEqual(a.pending, queued);
  assert.deepEqual(JSON.parse(storage.getItem(RECORD_KEY)).pending, queued);
  await a.flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].fields.w002, undefined);
  assert.deepEqual(sent[1], queued);
  assert.equal(sent[1].fields.s001.value, 'practice');
  assert.equal(sent[1].fields.w002.value, 'practice');
  assert.equal(JSON.parse(storage.getItem(RECORD_KEY)).pending, null);
  b.refreshLocal();
  assert.equal(b.pending, null);
  a.stop(); b.stop();
});
