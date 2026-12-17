import {handleCheckins} from './checkin-api.js';
import {MAX_PROGRESS_FIELDS,MAX_DRILL_FIELDS,validWordId,positionRule,validDrill} from '../dist/course-schema.js';
import { handleFeedback } from './feedback-api.js';
// Web-standard APIs only: runs in EdgeOne Edge Functions, not Node Functions.
const encoder = new TextEncoder();
const AGE = 30 * 24 * 3600;
const ITERATIONS = 120000;
const uuid = /^[a-f0-9]{32}$/;
const noCache = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'Vary': 'Cookie', 'X-Content-Type-Options': 'nosniff' };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { ...noCache, ...headers } });
const publicFailure = Symbol('publicFailure');
const fail = (message, status) => { throw Object.assign(new Error(message), { status, [publicFailure]: true }); };
const diagnosticCodes = new Set(['CHECKIN_READ', 'CHECKIN_PARSE', 'CHECKIN_WRITE', 'CHECKIN_LIST', 'FEEDBACK_TICKET', 'FEEDBACK_READ', 'FEEDBACK_WRITE', 'FEEDBACK_PARSE', 'FEEDBACK_LIST', 'CRYPTO_PASSWORD_IMPORT', 'CRYPTO_PASSWORD_DERIVE', 'CRYPTO_PASSWORD_EXPORT', 'PASSWORD_SERVICE_FETCH', 'PASSWORD_SERVICE_RESPONSE', 'PASSWORD_SERVICE_VERIFY', 'CRYPTO_SESSION_IMPORT', 'CRYPTO_SESSION_SIGN', 'CRYPTO_DIGEST', 'SESSION_RANDOM', 'LOGIN_RATE_READ', 'LOGIN_RATE_WRITE', 'LOGIN_RATE_PARSE', 'PROGRESS_LIST', 'PROGRESS_READ', 'PROGRESS_PARSE', 'PROGRESS_WRITE']);
const errorKinds = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'NotSupportedError', 'OperationError', 'DataError', 'InvalidAccessError', 'InvalidStateError', 'QuotaExceededError', 'SecurityError', 'AbortError']);
const errorReasons = new Set(['RUNTIME_ERROR', 'ITERATION_LIMIT', 'UNSUPPORTED_ALGORITHM']);
function cryptoFailureReason(code, error) {
  if (!['CRYPTO_PASSWORD_IMPORT', 'CRYPTO_PASSWORD_DERIVE'].includes(code)) return 'RUNTIME_ERROR';
  // Classify a native error without returning its message, inputs or numbers.
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/iteration/i.test(message) && /limit|max|<=|too (?:large|high|many)|above|greater than|exceed|at most/i.test(message)) return 'ITERATION_LIMIT';
  if (/not supported|unsupported|unrecognized|not recognized/i.test(message)) return 'UNSUPPORTED_ALGORITHM';
  return 'RUNTIME_ERROR';
}
async function cloudOperation(code, action) {
  try { return await action(); }
  catch (error) {
    // Vendor exceptions can include keys or credentials: keep fixed labels only.
    throw Object.assign(new Error('Cloud operation failed'), { diagnosticCode: code, kind: errorKinds.has(error?.name) ? error.name : 'Error', reason: cryptoFailureReason(code, error) });
  }
}
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g), b => parseInt(b, 16));
function constantEqual(a, b) { let diff = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return diff === 0; }
async function digest(text) { return hex(await cloudOperation('CRYPTO_DIGEST', () => crypto.subtle.digest('SHA-256', encoder.encode(text)))); }
export async function passwordHash(password, salt) {
  // Used by local account setup; production login uses the Node verifier below.
  // Use explicit algorithm objects and raw buffers across edge runtimes.
  const raw = encoder.encode(password).buffer;
  const params = { name: 'PBKDF2', salt: unhex(salt).buffer, iterations: ITERATIONS, hash: { name: 'SHA-256' } };
  const key = await cloudOperation('CRYPTO_PASSWORD_IMPORT', () => crypto.subtle.importKey('raw', raw, { name: 'PBKDF2' }, false, ['deriveBits']));
  let bits;
  try { bits = await crypto.subtle.deriveBits(params, key, 256); }
  catch {
    // Try the second standard entry point when deriveBits cannot execute.
    // Exporting a 256-bit HMAC key yields the same PBKDF2 bytes, not a new hash.
    const base = await cloudOperation('CRYPTO_PASSWORD_IMPORT', () => crypto.subtle.importKey('raw', raw, { name: 'PBKDF2' }, false, ['deriveKey']));
    const derived = await cloudOperation('CRYPTO_PASSWORD_DERIVE', () => crypto.subtle.deriveKey(params, base, { name: 'HMAC', hash: { name: 'SHA-256' }, length: 256 }, true, ['sign']));
    bits = await cloudOperation('CRYPTO_PASSWORD_EXPORT', () => crypto.subtle.exportKey('raw', derived));
  }
  return cloudOperation('CRYPTO_PASSWORD_DERIVE', () => {
    const bytes = bits instanceof ArrayBuffer ? new Uint8Array(bits) : ArrayBuffer.isView(bits) ? new Uint8Array(bits.buffer, bits.byteOffset, bits.byteLength) : null;
    if (!bytes || bytes.byteLength !== 32) throw Error('Invalid derived length');
    return hex(bytes);
  });
}
export async function verifyWithNode(request, env, input, { fetch: transport = globalThis.fetch } = {}) {
  // A dedicated server credential does not expose the cookie-signing secret.
  const token = await digest('learning-station:password-verifier:v1\n' + env.SESSION_SECRET);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await cloudOperation('PASSWORD_SERVICE_FETCH', () => transport(new URL('/internal/verify-password', request.url).href, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ username: input.username, password: input.password })
    }));
    return await cloudOperation('PASSWORD_SERVICE_RESPONSE', async () => {
      if (response.status !== 200 || !(response.headers.get('content-type') || '').startsWith('application/json')) throw Error('Invalid verifier response');
      const result = await response.json();
      if (typeof result?.valid !== 'boolean') throw Error('Invalid verifier result');
      return result.valid;
    });
  } finally { clearTimeout(timer); }
}
function config(env, kv) {
  if (!/^[a-z]{2,40}$/.test(env.ACCOUNT_USERNAME || '') || !/^[a-f0-9]{32}$/.test(env.ACCOUNT_PASSWORD_SALT || '') || !/^[a-f0-9]{64}$/.test(env.ACCOUNT_PASSWORD_HASH || '') || !/^[a-f0-9]{64}$/.test(env.SESSION_SECRET || '') || !kv?.get || !kv?.put || !kv?.list) fail('登录服务尚未完成配置，请联系家长。', 503);
}
function local(request) { const u = new URL(request.url); return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); }
function cookieName(request) { return local(request) ? 'learning_session' : '__Host-learning_session'; }
function cookie(request, value, age = AGE) { return `${cookieName(request)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${local(request) ? '' : '; Secure'}`; }
async function sign(value, secret) {
  const key = await cloudOperation('CRYPTO_SESSION_IMPORT', () => crypto.subtle.importKey('raw', unhex(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']));
  return hex(await cloudOperation('CRYPTO_SESSION_SIGN', () => crypto.subtle.sign('HMAC', key, encoder.encode(value))));
}
async function issue(env, now) {
  const nonce = await cloudOperation('SESSION_RANDOM', () => hex(crypto.getRandomValues(new Uint8Array(16))));
  const payload = btoa(JSON.stringify({ sub: env.ACCOUNT_USERNAME, exp: Math.floor(now / 1000) + AGE, nonce }));
  return `${payload}.${await sign(payload, env.SESSION_SECRET)}`;
}
async function session(request, env, now) {
  const raw = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName(request) + '='))?.slice(cookieName(request).length + 1);
  if (!raw || raw.length > 1024) fail('请先登录。', 401);
  const parts = raw.split('.');
  if (parts.length !== 2 || !constantEqual(parts[1], await sign(parts[0], env.SESSION_SECRET))) fail('登录已过期，请重新登录。', 401);
  let s; try { s = JSON.parse(atob(parts[0])); } catch { fail('请重新登录。', 401); }
  if (s.sub !== env.ACCOUNT_USERNAME || !uuid.test(s.nonce) || !Number.isSafeInteger(s.exp) || s.exp <= Math.floor(now / 1000) || s.exp > Math.floor(now / 1000) + AGE + 60) fail('登录已过期，请重新登录。', 401);
  return s;
}
function sameOrigin(request) {
  if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') fail('请求来源无效。', 403);
}
async function body(request, limit) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) fail('请求格式无效。', 415);
  if (Number(request.headers.get('content-length')) > limit) fail('请求过大。', 413);
  const reader = request.body?.getReader(); if (!reader) fail('请求内容为空。', 400);
  let size = 0, chunks = [];
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    // EdgeOne streams also return raw ArrayBuffers, views, and strings.
    // Normalize before counting bytes; ArrayBuffer and DataView have no length.
    let chunk;
    if (typeof value === 'string') chunk = encoder.encode(value);
    else if (value instanceof ArrayBuffer) chunk = new Uint8Array(value);
    else if (ArrayBuffer.isView(value)) chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    else { await reader.cancel(); fail('请求格式无效。', 400); }
    size += chunk.byteLength;
    if (size > limit) { await reader.cancel(); fail('请求过大。', 413); }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size); let offset = 0; for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { fail('请求格式无效。', 400); }
}
export function validateFields(fields, drills=false) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length > (drills?MAX_DRILL_FIELDS:MAX_PROGRESS_FIELDS)) fail('学习记录格式无效。', 400);
  const clean = {};
  for (const [name, field] of Object.entries(fields)) {
    if (!field || !Number.isSafeInteger(field.clock) || field.clock < 1 || field.clock > 1e12 || !uuid.test(field.actor)) fail('学习记录版本无效。', 400);
    if(drills){
      if(!validDrill(name,field.value))fail('练习记录无效。',400);
      clean[name]={value:field.value,clock:field.clock,actor:field.actor};
      continue;
    }
    const rule=positionRule(name);
    if (rule) {
      if (!field.value || !Number.isInteger(field.value.lastDay) || field.value.lastDay < 1 || field.value.lastDay > rule.days || !Number.isInteger(field.value.lastIndex) || field.value.lastIndex < 0 || field.value.lastIndex > rule.index) fail('学习位置无效。', 400);
      clean[name] = { value: { lastDay: field.value.lastDay, lastIndex: field.value.lastIndex }, clock: field.clock, actor: field.actor };
    } else if (validWordId(name) && ['learned', 'practice', null].includes(field.value)) {
      clean[name] = { value: field.value, clock: field.clock, actor: field.actor };
    } else fail('学习标记无效。', 400);
  }
  return clean;
}
export function mergeFields(target, incoming) {
  for (const [name, f] of Object.entries(incoming)) {
    const old = target[name];
    if (!old || f.clock > old.clock || (f.clock === old.clock && f.actor > old.actor)) target[name] = f;
  }
  return target;
}
async function load(kv,prefix,drills) {
  // Immutable checkpoints: concurrent devices never write over one another.
  // List metadata, then fetch only the newest checkpoint of each writer.
  const writers = new Map(); let cursor;
  do {
    const page = await cloudOperation('PROGRESS_LIST', () => kv.list({ prefix, limit: 256, ...(cursor ? { cursor } : {}) }));
    for (const { key } of page.keys??[]) {
      if(!key.startsWith(prefix))continue;
      const match = /^([a-f0-9]{32})_(\d{16})$/.exec(key.slice(prefix.length)); if (!match) continue;
      const list = writers.get(match[1]) || []; list.push(key); writers.set(match[1], list);
    }
    if (page.complete) break;
    if (!page.cursor || page.cursor === cursor) throw Error('Invalid KV pagination');
    cursor = page.cursor;
  } while (true);
  const fields = {};
  // Bound parallel reads instead of loading one value per historical edit.
  const lists = [...writers.values()];
  for (let i = 0; i < lists.length; i += 8) {
    const docs = await Promise.all(lists.slice(i, i + 8).map(async keys => {
      for (const key of keys.sort().reverse()) {
        const raw = await cloudOperation('PROGRESS_READ', () => kv.get(key)); if (!raw) continue;
        return validateFields((await cloudOperation('PROGRESS_PARSE', () => JSON.parse(raw))).fields,drills);
      }
      return {};
    }));
    for (const doc of docs) mergeFields(fields, doc);
  }
  return { fields, writers };
}
export async function handle(request, env, kv, { now = Date.now(), clientIp, verifyPassword, allowLegacyLogin = true } = {}) {
  try {
    config(env, kv);
    if (!local(request) && new URL(request.url).protocol !== 'https:') fail('请使用 HTTPS 打开学习站。', 400);
    const route = new URL(request.url).pathname.replace(/\/$/, '');
    if (request.method === 'POST') sameOrigin(request);
    if (route === '/api/login' && request.method === 'POST' && !allowLegacyLogin) fail('登录页面已更新，请刷新后再试。', 410);
    if (['/api/login', '/api/login-ticket'].includes(route) && request.method === 'POST') {
      const input = await body(request, 1024);
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('请求格式无效。', 400);
      // eo.clientIp is supplied by EdgeOne; no spoofable X-Forwarded-For trust.
      const ip = clientIp || request.eo?.clientIp;
      // If the runtime does not expose a trusted client IP, keep a shared account
      // limit instead of silently disabling it. Never trust arbitrary headers.
      const rateKey = ip ? 'login_rate_' + (await digest(ip)).slice(0, 32) : 'login_rate_account';
      const rawRate = await cloudOperation('LOGIN_RATE_READ', () => kv.get(rateKey));
      let rate = await cloudOperation('LOGIN_RATE_PARSE', () => JSON.parse(rawRate || 'null'));
      if (!rate || rate.until <= now) rate = { count: 0, until: now + 600000 };
      if (rate.count >= 8) return json({ error: '尝试次数较多，请十分钟后再试。' }, 429, { 'Retry-After': String(Math.ceil((rate.until - now) / 1000)) });
      if (typeof input.username !== 'string' || typeof input.password !== 'string' || input.username.length > 40 || input.password.length > 128) fail('姓名拼音或验证码不正确。', 401);
      if (route === '/api/login-ticket') {
        // Count before issuing a credential-bound ticket: clients cannot omit
        // a failed-password report to bypass the existing KV rate limit.
        rate.count++; await cloudOperation('LOGIN_RATE_WRITE', () => kv.put(rateKey, JSON.stringify(rate)));
        const nonce = await cloudOperation('SESSION_RANDOM', () => hex(crypto.getRandomValues(new Uint8Array(16))));
        const payload = btoa(JSON.stringify({ nonce, exp: Math.floor(now / 1000) + 60, origin: new URL(request.url).origin }));
        const value = 'learning-station:login-ticket:v1\n' + payload + '\n' + JSON.stringify([input.username.trim().toLowerCase(), input.password]);
        return json({ ticket: payload + '.' + await sign(value, env.SESSION_SECRET) });
      }
      let valid;
      if (verifyPassword) {
        valid = await verifyPassword({ username: input.username, password: input.password });
        if (typeof valid !== 'boolean') await cloudOperation('PASSWORD_SERVICE_VERIFY', () => { throw Error('Invalid verification result'); });
      } else {
        const hash = await passwordHash(input.password, env.ACCOUNT_PASSWORD_SALT);
        valid = constantEqual(input.username.trim().toLowerCase(), env.ACCOUNT_USERNAME) && constantEqual(hash, env.ACCOUNT_PASSWORD_HASH);
      }
      rate.count = valid ? 0 : rate.count + 1; await cloudOperation('LOGIN_RATE_WRITE', () => kv.put(rateKey, JSON.stringify(rate)));
      if (!valid) fail('姓名拼音或验证码不正确。', 401);
      const token = await issue(env, now); const s = JSON.parse(atob(token.split('.')[0]));
      return json({ username: s.sub, csrf: s.nonce, expiresAt: s.exp * 1000 }, 200, { 'Set-Cookie': cookie(request, token) });
    }
    if (route === '/api/login-complete' && request.method === 'POST') {
      const input = await body(request, 1024);
      const proof = input?.proof;
      if (typeof proof !== 'string' || proof.length > 512) fail('登录确认已失效，请重新登录。', 401);
      const parts = proof.split('.');
      if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[1]) || !constantEqual(parts[1], await sign('learning-station:login-proof:v1\n' + parts[0], env.SESSION_SECRET))) fail('登录确认已失效，请重新登录。', 401);
      let verified; try { verified = JSON.parse(atob(parts[0])); } catch { fail('登录确认已失效，请重新登录。', 401); }
      if (verified?.sub !== env.ACCOUNT_USERNAME || !uuid.test(verified?.nonce) || !Number.isSafeInteger(verified?.exp) || verified.exp <= Math.floor(now / 1000) || verified.exp > Math.floor(now / 1000) + 65) fail('登录确认已失效，请重新登录。', 401);
      const ip = clientIp || request.eo?.clientIp;
      const rateKey = ip ? 'login_rate_' + (await digest(ip)).slice(0, 32) : 'login_rate_account';
      await cloudOperation('LOGIN_RATE_WRITE', () => kv.put(rateKey, JSON.stringify({ count: 0, until: now + 600000 })));
      const token = await issue(env, now); const s = JSON.parse(atob(token.split('.')[0]));
      return json({ username: s.sub, csrf: s.nonce, expiresAt: s.exp * 1000 }, 200, { 'Set-Cookie': cookie(request, token) });
    }
    if (route.startsWith('/api/feedback/')) return await handleFeedback(request, env, kv, { now, clientIp, session, json, fail, body, sign, digest, constantEqual, local, cloudOperation });
    const s = await session(request, env, now);
    if (route === '/api/session' && request.method === 'GET') return json({ username: s.sub, csrf: s.nonce, expiresAt: s.exp * 1000 });
    if (request.method === 'POST' && !constantEqual(request.headers.get('x-csrf-token') || '', s.nonce)) fail('请刷新页面后再试。', 403);
    if (route === '/api/checkins') return await handleCheckins(request,env,kv,{now,user:s,json,fail,body,digest,cloudOperation});
    if (route === '/api/logout' && request.method === 'POST') return json({ ok: true }, 200, { 'Set-Cookie': cookie(request, '', 0) });
    const drills=route==='/api/drills';
    const prefix=drills?'drills_v1_'+(await digest(s.sub)).slice(0,32)+'_':'progress_v2_';
    if ((drills||route === '/api/progress') && request.method === 'GET') {
      const { fields } = await load(kv,prefix,drills);
      return json({ fields, savedAt: now, consistencyDelaySeconds: 60 });
    }
    if ((drills||route === '/api/progress') && request.method === 'POST') {
      const input = await body(request, drills?900000:300000);
      if (!uuid.test(input.writer) || !Number.isSafeInteger(input.sequence) || input.sequence < 1 || input.sequence > 1e15) fail('设备记录格式无效。', 400);
      const fields = validateFields(input.fields,drills);
      const key = prefix+input.writer+'_'+String(input.sequence).padStart(16,'0');
      const doc = { fields, savedAt: now };
      // Await persistence before acknowledging. Retried writes reuse the same key.
      const existing = await cloudOperation('PROGRESS_READ', () => kv.get(key));
      if (existing && JSON.stringify((await cloudOperation('PROGRESS_PARSE', () => JSON.parse(existing))).fields) !== JSON.stringify(fields)) fail('记录版本重复，请刷新页面。', 409);
      await cloudOperation('PROGRESS_WRITE', () => kv.put(key, JSON.stringify(doc)));
      return json({ ok: true, sequence: input.sequence, savedAt: now });
    }
    return json({ error: '接口不存在。' }, 404);
  } catch (e) {
    if (e?.[publicFailure]) return json({ error: e.message }, e.status);
    const code = diagnosticCodes.has(e?.diagnosticCode) ? e.diagnosticCode : 'INTERNAL';
    const kind = errorKinds.has(e?.kind || e?.name) ? (e.kind || e.name) : 'Error';
    const reason = errorReasons.has(e?.reason) ? e.reason : 'RUNTIME_ERROR';
    // Never log raw errors, credentials, cookies, request bodies or KV values.
    console.error(JSON.stringify({ event: 'learning_api_failure', code, kind, reason }));
    return json({ error: `云端暂时无法连接，请稍后重试。（诊断码：${code}）`, code, kind, reason }, 503);
  }
}
