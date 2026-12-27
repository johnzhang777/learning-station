// No credentials in browser storage. The HttpOnly cookie belongs to the server.
import { COURSE_LIMITS, positionRule, validWordId, validDrill } from './course-schema.js';
export const RECORD_KEY = 'little-listening-sync-v2';
const actorId = /^[a-f0-9]{32}$/;
const newer = (field, old) => !old || field.clock > old.clock || (field.clock === old.clock && field.actor > old.actor);
const missing = (target, source) => Object.keys(source).some(key => newer(source[key], target?.[key]));
const sameQueue = (a, b) => a?.writer === b?.writer && a?.sequence === b?.sequence;
export function mergeFields(target, incoming) {
  for (const [name, f] of Object.entries(incoming || {})) {
    if (newer(f, target[name])) target[name] = f;
  }
  return target;
}
function validProgress(name, value) {
  if (validWordId(name)) return ['learned', 'practice', null].includes(value);
  const rule = positionRule(name);
  return rule && Number.isInteger(value?.lastDay) && value.lastDay >= 1 && value.lastDay <= rule.days &&
    Number.isInteger(value?.lastIndex) && value.lastIndex >= 0 && value.lastIndex <= rule.index;
}
export class ProgressSync {
  constructor({ storage, api, apply, notify, localOnly = false, drillOwner = '', events = globalThis.window }) {
    Object.assign(this, { storage, api, apply, notify, localOnly, events });
    // Vocabulary marks migrate on sign-in. Practice records stay with their owner.
    this.key = drillOwner ? 'listening-drills-v1:' + drillOwner : RECORD_KEY;
    this.endpoint = drillOwner ? '/api/drills' : '/api/progress';
    this.valid = drillOwner ? validDrill : validProgress;
    this.actor = crypto.randomUUID().replaceAll('-', '');
    this.sequence = Date.now();
    this.storageError = '';
    this.fields = {};
    this.pending = null;
    this.onStorage = event => {
      if (event.key === this.key && (!event.storageArea || event.storageArea === this.storage)) this.refreshLocal(event.newValue);
    };
    this.onResume = () => {
      if (this.events.document?.visibilityState !== 'hidden') this.refreshLocal();
    };
    this.reconcile();
    if (this.storageError) this.report();
  }
  report(message = '') {
    if (!this.storageError) this.notify(message);
    else if (this.localOnly || !message) this.notify(this.storageError);
    else this.notify(this.storageError + ' ' + message);
  }
  readFields(fields) {
    const result = {};
    for (const [name, f] of Object.entries(fields || {})) {
      if (Number.isSafeInteger(f?.clock) && f.clock > 0 && f.clock <= 1e12 && actorId.test(f.actor) && this.valid(name, f.value)) result[name] = f;
    }
    return result;
  }
  queue() {
    this.sequence = Math.max(Date.now(), this.sequence + 1);
    this.pending = { writer: this.actor, sequence: this.sequence, fields: structuredClone(this.fields) };
  }
  // Read immediately before every write, including after awaiting the network.
  // A delayed storage event may be the only surviving copy of a concurrent edit.
  reconcile(eventValue) {
    let raw, saved;
    try {
      this.storage ??= globalThis.localStorage;
      raw = this.storage.getItem(this.key) ?? null;
      // Avoid parsing and revalidating thousands of unchanged fields on each word.
      if (!eventValue && !this.storageError && raw === this.lastSnapshot) return {};
      saved = JSON.parse(raw || 'null');
      this.readFailed = false;
    } catch {
      this.readFailed = true;
      this.storageError = '暂时无法读取本机记录，请先导出备份。';
      return {};
    }
    const disk = this.readFields(saved?.fields);
    let changed = missing(this.fields, disk);
    mergeFields(this.fields, disk);
    if (eventValue) {
      try {
        const incoming = this.readFields(JSON.parse(eventValue)?.fields);
        changed ||= missing(this.fields, incoming);
        mergeFields(this.fields, incoming);
      } catch { /* Keep the current snapshot if an earlier event was malformed. */ }
    }
    const repair = missing(disk, this.fields);
    if (repair) {
      // Never change a payload under an existing writer/sequence. The previous
      // request may already be in flight or saved by another tab.
      // After a successful cloud save and a failed local write, only retry the
      // local copy. There is no new cloud work unless another tab queued it.
      const needsUpload = this.pending ? missing(this.pending.fields, this.fields) : !this.storageError || saved?.pending;
      if (needsUpload) this.queue();
    } else {
      this.lastSnapshot = raw;
      const pending = saved?.pending;
      if (!sameQueue(pending, this.pending)) {
        this.pending = actorId.test(pending?.writer) && Number.isSafeInteger(pending?.sequence) && pending.sequence > 0
          ? { writer: pending.writer, sequence: pending.sequence, fields: this.readFields(pending.fields) } : null;
      }
    }
    return { changed, repair };
  }
  cache() {
    if (this.readFailed) return false;
    try {
      const raw = JSON.stringify({ fields: this.fields, pending: this.pending });
      this.storage.setItem(this.key, raw);
      this.lastSnapshot = raw;
      this.storageError = '';
      return true;
    } catch {
      this.storageError = this.localOnly ? '浏览器无法保存记录，请在设置中导出备份。' : '浏览器无法保存本机记录，请保持联网。';
      return false;
    }
  }
  refreshLocal(eventValue, autoUpload = true) {
    if (this.stopped) return;
    const before = this.pending, retry = !!this.storageError;
    const { changed, repair } = this.reconcile(eventValue);
    if (repair || retry) this.cache();
    if (changed) this.apply(this.fields);
    if (autoUpload && this.pending && !this.localOnly && !this.uploading) this.schedule();
    if (changed || repair || retry || this.storageError || !sameQueue(before, this.pending)) {
      if (this.storageError) this.report();
      else this.report(this.localOnly ? '记录已保存在这台设备' : this.pending ? '有记录等待同步' : '已更新本机记录');
    }
  }
  change(name, value, schedule = true) {
    return this.changeMany({ [name]: value }, schedule);
  }
  changeMany(values, schedule = true) {
    if (this.stopped) return false;
    const { changed, repair } = this.reconcile();
    const changes = Object.entries(values).filter(([name, value]) => JSON.stringify(this.fields[name]?.value) !== JSON.stringify(value));
    if (changes.length) {
      let clock = Math.max(0, ...Object.values(this.fields).map(f => f.clock));
      for (const [name, value] of changes) this.fields[name] = { value, clock: ++clock, actor: this.actor };
      this.queue();
    }
    if (changes.length || repair || this.storageError) {
      const ok = this.cache();
      this.report(!ok ? '' : this.localOnly ? '记录已保存在这台设备' : '记录已保存在本机，等待同步');
    }
    if (changed) this.apply(this.fields);
    if (schedule && this.pending && !this.localOnly) this.schedule();
    return !this.storageError;
  }
  schedule(delay = 1000) {
    if (this.localOnly || this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), delay);
  }
  async start(legacy) {
    this.events?.addEventListener('storage', this.onStorage);
    this.events?.addEventListener('pageshow', this.onResume);
    this.events?.document?.addEventListener('visibilitychange', this.onResume);
    this.reconcile();
    if (!Object.keys(this.fields).length && legacy && this.key === RECORD_KEY) {
      const values = {};
      for (const [id, value] of Object.entries(legacy.status || {})) {
        if (validWordId(id) && ['learned', 'practice'].includes(value)) values[id] = value;
      }
      for (const [course, rule] of Object.entries(COURSE_LIMITS)) {
        let position = legacy.positions?.[course];
        if (course === 'english-2026') {
          if (!position && (!legacy.courseId || legacy.courseId === course)) position = { lastDay: legacy.lastDay, lastIndex: legacy.lastIndex };
          if (position?.lastDay === 1 && position.lastIndex === 0) continue;
        }
        if (validProgress(rule.position, position)) values[rule.position] = position;
      }
      this.changeMany(values, false);
    }
    if (this.localOnly) {
      this.apply(this.fields);
      this.report('记录保存在这台设备 · 云端同步暂未启用');
      return;
    }
    await this.pull();
    if (this.pending) await this.flush();
    if (!this.stopped) this.apply(this.fields);
  }
  async pull() {
    if (this.localOnly || this.stopped || this.pulling) return;
    this.pulling = true;
    try {
      const remote = await this.api(this.endpoint);
      if (this.stopped) return;
      this.reconcile();
      mergeFields(this.fields, remote.fields); this.cache(); this.apply(this.fields);
      this.report(this.pending ? '有记录等待同步' : '已读取云端记录 · 跨设备更新可能需约 1 分钟');
    } catch (e) { if (!this.stopped) this.report(e.status === 401 ? '登录已过期，请重新登录' : '云端暂时无法连接，请稍后重试。'); }
    finally { this.pulling = false; }
  }
  async flush({ keepalive = false } = {}) {
    if (this.localOnly || this.stopped || this.uploading) return;
    clearTimeout(this.timer);
    this.refreshLocal(null, false);
    if (!this.pending) return;
    this.uploading = true; const sent = this.pending;
    this.report('正在保存到云端…');
    try {
      // Keepalive has a browser-wide ~64 KiB limit; a multi-course record
      // can exceed it, so pagehide relies on the already persisted queue instead.
      const payload = JSON.stringify(sent);
      await this.api(this.endpoint, { method: 'POST', body: payload, keepalive: keepalive && new TextEncoder().encode(payload).length < 60000 });
      if (this.stopped) return;
      const { changed } = this.reconcile();
      if (sameQueue(this.pending, sent)) this.pending = null;
      this.retry = 0; this.cache();
      if (changed) this.apply(this.fields);
      this.report(this.pending ? '继续保存新记录…' : '云端已保存 · 其他设备约 1 分钟内可更新');
    } catch (e) {
      if (!this.stopped) {
        this.report(e.status === 401 ? '登录已过期，请重新登录' : '联网后会继续同步');
        this.retry = Math.min((this.retry || 0) + 1, 6);
      }
    } finally {
      this.uploading = false;
      if (!this.stopped && this.pending) this.schedule(this.retry ? Math.min(60000, 2000 * 2 ** this.retry) : 1000);
    }
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.events?.removeEventListener('storage', this.onStorage);
    this.events?.removeEventListener('pageshow', this.onResume);
    this.events?.document?.removeEventListener('visibilitychange', this.onResume);
  }
}
