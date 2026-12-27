import {CheckinBoard,localCheckinBackup,restoreLocalCheckins} from './checkins.js';
import { AUTUMN, COURSE_INFO, COURSE_TITLE, COURSE_LIMITS, validWordId, courseAssets, courseForPath, positionField, audioEntries, isCoursePrefix, courseHref as hrefForCourse } from './courses.js';
import { FeedbackBoard, createFeedbackGate } from './feedback.js';
import { ProgressSync } from './progress-sync.js';
import {reviewSet,shuffleReview,monthOptionLabel,ReviewProgress,REVIEW_GROUP_SIZE} from './review.js';
import {smartPlan,studyDay} from './smart-review.js';
import { Drills,drillLinks } from './drills.js';
import { validDrill } from './course-schema.js';
// Normal URLs use account login; ?local=1 keeps public listening available.
const LOCAL_MODE = new URL(location.href).searchParams.get('local') === '1';
function learningModeUrl(local = false) {
  const url = new URL(location.href);
  url.searchParams.delete('login'); url.searchParams.delete('local');
  if (local) url.searchParams.set('local', '1');
  return url.href;
}
function speedPanel(id){
  return '<details class="speed-panel" '+(matchMedia('(min-width:761px)').matches?'open':'')+'><summary>播放速度 <span data-rate-value>'+playbackRateText()+'</span></summary>'+playbackSpeedControl(id)+'</details>';
}
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons = {
  play:'<path d="m9 5 10 7-10 7z"/>', pause:'<path d="M8 5v14M16 5v14"/>',
  speaker:'<path d="M4 9h4l5-4v14l-5-4H4zM17 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/>',
  arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>', left:'<path d="m14 5-7 7 7 7"/>',
  down:'<path d="m6 9 6 6 6-6"/>', search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  check:'<path d="m5 12 4 4 10-10"/>', star:'<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3l-5.5 2.9 1-6.2L3 9.6l6.2-.9z"/>',
  repeat:'<path d="M20 8a8 8 0 0 0-14-2L3 9m0-6v6h6M4 16a8 8 0 0 0 14 2l3-3m0 6v-6h-6"/>',
  book:'<path d="M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3zM12 6v15M6 8h3M6 12h3M15 8h3M15 12h3"/>',
  chat:'<path d="M4 4h16v12H9l-5 4zM8 8h8M8 12h5"/>', calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18M7 14h2M13 14h2M7 17h2"/>',
  headphones:'<path d="M4 13v-2a8 8 0 0 1 16 0v2"/><rect x="2" y="12" width="5" height="9" rx="2"/><rect x="17" y="12" width="5" height="9" rx="2"/>'
};
const I = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.play}</svg>`;
const STORAGE = 'little-listening-station-v1';
const defaults = {accent:'us',rate:1,gap:3,lastDay:1,lastIndex:0,status:{},courseId:AUTUMN};
let state;
try { state = {...defaults, ...JSON.parse(localStorage.getItem(STORAGE) || '{}')}; } catch { state = {...defaults}; }
// Older versions persisted UK even when the learner never selected an accent.
if(state.accentVersion!==2||!['us','uk'].includes(state.accent))state.accent='us';
state.accentVersion=2;
state.rate = normalizePlaybackRate(state.rate);
if(![2,3,5,8].includes(Number(state.gap))) state.gap = 3;
if(!state.status || typeof state.status !== 'object' || Array.isArray(state.status)) state.status = {};
if(!state.positions||typeof state.positions!=='object'||Array.isArray(state.positions))state.positions={[AUTUMN]:{lastDay:state.lastDay,lastIndex:state.lastIndex}};
let data, days, wordBack = '', currentView = {}, initialized=false, routeId=0;
let lookupReturn=null;
const entries=new Map(),audioMap={entries:{}},loadingCourses=new Map();
let reviewDeck=null,previewOpen=false;
let reviewType = 'week', reviewWeek = 1, reviewMonth = 0, hideEnglish = false, revealed = new Set();
let toastTimer;
let account = null, recordSync = null, syncMessage = '正在读取云端记录…';
let authGeneration = 0;
let drills=null,drillSync=null;
function startDrillSync(){
  drillSync?.stop();
  let sync;
  sync=drillSync=new ProgressSync({
    api,localOnly:LOCAL_MODE,drillOwner:LOCAL_MODE?'guest':'user-'+account.username,
    apply:()=>{drills?.refresh();refreshPlan();},
    notify:message=>{
      if(!sync||sync!==drillSync)return;
      if(!LOCAL_MODE&&sync.localOnly&&!account)message=sync.storageError||'登录已过期，本轮先保存在本机。请在离开后重新登录同步。';
      sync.message=message;
      const status=$('#drill-sync');
      if(status)status.textContent=message;
    }
  });
  return sync.start();
}
function drillBackup(){
  return Object.fromEntries(Object.entries(drillSync?.fields||{}).map(([key,f])=>[key,f.value]));
}
function saveDeviceState(){
  try{localStorage.setItem(STORAGE,JSON.stringify(state));}catch{toast(LOCAL_MODE?'浏览器无法保存记录，请在设置中导出备份。':'浏览器无法保存本机记录，请等待云端同步完成。');}
}
// A tab only writes the field that the learner changed. A lookup never moves the bookmark.
function persist(fields={}){
  const ok=recordSync && (LOCAL_MODE||account) ? recordSync.changeMany(fields) : true;
  saveDeviceState();
  return ok!==false;
}
function rememberPosition(day,index){
  state.lastDay=day;
  state.lastIndex=index;
  const position=state.positions[data.id]={lastDay:day,lastIndex:index};
  persist({[positionField(data.id)]:position});
}
function toast(text){const el=$('#toast');el.textContent=text;el.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,3200);}
function dateLabel(date){return `${Number(date.slice(5,7))}月${Number(date.slice(8,10))}日`;}
function shortDate(date){return `${Number(date.slice(5,7))}/${Number(date.slice(8,10))}`;}
const accentName = a => a === 'uk' ? '英式' : '美式';
const weekdayName = n => ['周一','周二','周三','周四','周五','周六','周日'][n];
function safeDay(){const d=days.get(Number(state.lastDay));return d&&(d.kind==='learn'||d.kind==='recall'||d.storyId)?d:days.get(1);}
function routeTo(hash){if(data?.id!==AUTUMN&&/^#\/(english|review|practice|day|word|stories|story)(?:\/|$)/.test(hash))hash=courseHref(hash.slice(2));if(location.hash===hash)renderRoute();else location.hash=hash;}
function backLink(text,hash){return `<a class="back-link" href="${esc(hash)}">${I('left')}${esc(text)}</a>`;}
function pageTop(title,description,badge=''){return `<div class="page-top"><div><h1>${esc(title)}</h1>${description?`<p>${esc(description)}</p>`:''}</div>${badge?`<span class="pill">${esc(badge)}</span>`:''}</div>`;}
function lessonHash(d,index=0){return d.storyId?courseHref(`story/${d.storyId}`,d.courseId||data.id):courseHref(`day/${d.id}/${index}`,d.courseId||data.id);}

function normalizePlaybackRate(value){
  const rate = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(rate) && rate >= .5 && rate <= 1.5 ? Math.round(rate * 20) / 20 : 1;
}
const playbackRateText = (rate = state.rate) => `${rate.toFixed(2)} 倍`;
function playbackSpeedControl(id){
  return `<div class="playback-speed" role="group" aria-label="播放速度"><div class="playback-speed-heading"><label for="${id}">播放速度</label><output for="${id}" data-rate-value aria-live="off">${playbackRateText()}</output></div><input id="${id}" data-rate-slider type="range" min="0.5" max="1.5" step="0.05" value="${state.rate}" aria-valuetext="${playbackRateText()}" aria-describedby="${id}-hint"><div class="speed-limits" aria-hidden="true"><span>0.5 倍 · 慢</span><span>1.5 倍 · 快</span></div><div class="speed-presets" role="group" aria-label="常用倍速">${[.6,.8,1].map(rate=>`<button type="button" data-action="rate" data-rate="${rate}" class="${state.rate===rate?'selected':''}" aria-pressed="${state.rate===rate}">${rate.toFixed(1)} 倍</button>`).join('')}</div><small id="${id}-hint">向左慢一点，向右快一点。会记住这台设备的选择。</small></div>`;
}
function setPlaybackRate(value){
  state.rate = normalizePlaybackRate(value);
  if(player){player.audio.playbackRate=state.rate;player.audio.preservesPitch=true;player.updateDock();}
  // Speed is a device preference. Update controls in place so dragging keeps
  // focus, the current audio position, expanded examples and the playback queue.
  $$('[data-rate-slider]').forEach(el=>{el.value=String(state.rate);el.setAttribute('aria-valuetext',playbackRateText());});
  $$('[data-rate-value]').forEach(el=>el.textContent=playbackRateText());
  $$('[data-action="rate"]').forEach(button=>{const active=Number(button.dataset.rate)===state.rate;button.classList.toggle('selected',active);button.setAttribute('aria-pressed',String(active));});
  saveDeviceState();
}

class ClipPlayer {
  constructor(){
    this.audio=$('#lesson-audio');this.audio.preload='metadata';this.phase='idle';this.token=0;this.queue=[];this.index=0;this.frame=0;
    this.audio.addEventListener('loadedmetadata',()=>{if(this.current&&this.phase==='loading'){this.audio.currentTime=this.current.clip.start;}});
    this.audio.addEventListener('playing',()=>{if(this.phase==='paused'){this.audio.pause();return;}if(this.current){this.phase='playing';this.updateDock();this.tick();}});
    this.audio.addEventListener('waiting',()=>{if(this.current&&this.phase!=='paused'){this.phase='loading';this.updateDock();}});
    this.audio.addEventListener('timeupdate',()=>this.checkEnd());
    this.audio.addEventListener('ended',()=>{if(this.current&&['playing','loading'].includes(this.phase))this.complete();});
    this.audio.addEventListener('error',()=>{if(this.current)this.fail();});
  }
  run(items,title){
    this.stop();this.queue=items.filter(i=>entries.has(i.entry));this.title=title;
    if(!this.queue.length)return;
    this.index=0;this.startCurrent();
  }
  startCurrent(){
    clearTimeout(this.timer);cancelAnimationFrame(this.frame);
    const item=this.queue[this.index],clip=audioMap.entries[item.entry]?.[item.accent||state.accent]?.[item.part];
    if(!clip){this.current={...item,clip:null};this.fail();return;}
    this.current={...item,clip};this.phase='loading';const token=++this.token;
    syncLessonToItem(item);this.highlight();this.updateDock();
    const src=new URL(clip.src,location.href.split('#')[0]).href;
    if(this.audio.src!==src)this.audio.src=src;
    this.audio.playbackRate=Number(state.rate);this.audio.preservesPitch=true;
    try{this.audio.currentTime=clip.start;}catch{}
    // play() is initiated in the tap handler. The same element is reused for the queue.
    this.audio.play().then(()=>{
      if(token!==this.token)return;
      if(this.phase==='paused'){this.audio.pause();return;}
      if(this.audio.currentTime<clip.start-.08)this.audio.currentTime=clip.start;
      this.phase='playing';this.updateDock();this.tick();
    }).catch(()=>{if(token===this.token)this.fail();});
  }
  checkEnd(){if(this.phase==='playing'&&this.current?.clip&&this.audio.currentTime>=this.current.clip.end-.02)this.complete();}
  tick(){cancelAnimationFrame(this.frame);if(this.phase!=='playing')return;this.checkEnd();if(this.phase==='playing'){this.updateProgress();this.frame=requestAnimationFrame(()=>this.tick());}}
  complete(){
    if(!this.current||!['playing','loading'].includes(this.phase))return;
    this.audio.pause();cancelAnimationFrame(this.frame);
    if(this.index+1>=this.queue.length){this.phase='finished';this.clearHighlights();this.updateDock();this.timer=setTimeout(()=>this.stop(),2300);return;}
    this.phase='gap';this.gapLeft=Number(state.gap)*1000;this.gapDeadline=performance.now()+this.gapLeft;
    this.updateDock();this.scheduleGap();
  }
  scheduleGap(){clearTimeout(this.timer);this.timer=setTimeout(()=>{if(this.phase==='gap'){this.index++;this.startCurrent();}},this.gapLeft);}
  toggle(){
    if(this.phase==='error'){this.startCurrent();return;}
    if(this.phase==='finished'){this.run(this.queue,this.title);return;}
    if(this.phase==='paused'){
      if(this.pausedFrom==='gap'){this.phase='gap';this.gapDeadline=performance.now()+this.gapLeft;this.scheduleGap();this.updateDock();}
      else{this.phase='loading';const token=this.token;this.updateDock();this.audio.play().then(()=>{if(token===this.token){if(this.phase==='paused'){this.audio.pause();return;}this.phase='playing';this.updateDock();this.tick();}}).catch(()=>{if(token===this.token)this.fail();});}
    }else if(['playing','loading','gap'].includes(this.phase)){
      this.pausedFrom=this.phase;this.audio.pause();cancelAnimationFrame(this.frame);clearTimeout(this.timer);
      if(this.phase==='gap')this.gapLeft=Math.max(0,this.gapDeadline-performance.now());
      this.phase='paused';this.updateDock();
    }
  }
  fail(){this.audio.pause();cancelAnimationFrame(this.frame);clearTimeout(this.timer);this.phase='error';this.updateDock();toast(navigator.onLine?'音频没加载好，点播放器的重试按钮再听。':'现在没有网络，连接后再点重试。');}
  stop(){this.token++;clearTimeout(this.timer);cancelAnimationFrame(this.frame);this.audio.pause();this.phase='idle';this.current=null;this.queue=[];this.clearHighlights();$('#player-dock').hidden=true;document.body.classList.remove('has-player');}
  clearHighlights(){$$('.is-playing').forEach(el=>el.classList.remove('is-playing'));}
  highlight(){
    this.clearHighlights();if(!this.current)return;
    const {entry,part}=this.current;
    $$(`[data-sound-entry="${entry}"][data-sound-part="${part}"],.review-card[data-entry="${entry}"]`).forEach(el=>el.classList.add('is-playing'));
    if(part==='ex2')$('#example-two')?.setAttribute('open','');
    if(currentView.type==='story'&&part==='sentence'){
      const active=$('.reading-sentence .is-playing');
      if(active){
        const r=active.getBoundingClientRect();
        if(r.top<64||r.bottom>innerHeight-180)active.scrollIntoView({block:'center',behavior:'instant'});
      }
    }
  }
  updateProgress(){if(!this.current?.clip)return;const c=this.current.clip,p=Math.min(100,Math.max(0,(this.audio.currentTime-c.start)/(c.end-c.start)*100));$('#player-progress').style.width=p+'%';}
  updateDock(){
    if(!this.current)return;
    const dock=$('#player-dock'),e=entries.get(this.current.entry),part=this.current.part;
    dock.hidden=false;document.body.classList.add('has-player');dock.className='player-dock '+this.phase;
    $('#player-title').textContent=e.kind==='story-audio'?e.spoken:part==='word'?e.word:e.examples[part==='ex1'?0:1].en;
    let label=`${accentName(this.current.accent||state.accent)} · ${e.kind==='story-audio'?(part==='passage'?'整篇短文':'短文句子'):part==='word'?'单词':part==='ex1'?'例句①':'例句②'} · ${playbackRateText()}`;
    if(this.phase==='loading')label+=' · 正在加载';
    if(this.phase==='paused')label+=' · 已暂停';
    if(this.phase==='gap')label=`轮到你读啦 · ${state.gap}秒后继续`;
    if(this.phase==='finished')label='听完啦，再读一遍给自己听。';
    if(this.phase==='error')label=navigator.onLine?'点右边重试':'连接网络后点重试';
    if(this.queue.length>1&&!['finished','gap','error'].includes(this.phase))label+=` · ${this.index+1}/${this.queue.length}`;
    $('#player-status').textContent=label;
    const togg=$('#player-toggle');togg.innerHTML=I(['paused','error','finished'].includes(this.phase)?'play':'pause');
    togg.setAttribute('aria-label',this.phase==='error'?'重试音频':this.phase==='paused'?'继续播放':this.phase==='finished'?'再听一次':'暂停播放');
    if(this.phase==='loading')$('#player-progress').style.width='0%';
    if(['gap','finished'].includes(this.phase))$('#player-progress').style.width='100%';
  }
}
let player;

const feedbackGate=createFeedbackGate();
let feedbackBoard=null;let checkinBoard=null;
let feedbackUnlocked=false;
try{feedbackUnlocked=sessionStorage.getItem('listening-feedback-open')==='1';}catch{}
const courseData=new Map();
function currentCourseLabel(){return COURSE_INFO.find(c=>c.id===data?.id)?.label||'四年级上学期';}
function courseHref(route,course=data?.id||AUTUMN){return hrefForCourse(route,course);}
function courseLinks(markup){return data.id===AUTUMN?markup:markup.replace(/href="#\/(?=(?:english|review|practice|day|word|stories|story)(?:\/|"))/g,`href="${courseHref('')}`);}
function syncPositionToState(){
  if(!data)return;
  const p=state.positions[data.id]||{lastDay:1,lastIndex:0};const d=courseData.get(data.id).days.find(d=>d.id===Number(p.lastDay));
  const valid=d&&(d.kind==='learn'||d.kind==='recall'||d.storyId);
  state.lastDay=valid?d.id:1;state.lastIndex=valid?Math.max(0,Math.min(d.entryIds.length-1,Number(p.lastIndex)||0)):0;
}
function selectCourse(course){
  if(data?.id===course)return;
  if(data)state.positions[data.id]={lastDay:state.lastDay,lastIndex:state.lastIndex};
  data=courseData.get(course);days=new Map(data.days.map(d=>[d.id,d]));state.courseId=data.id;syncPositionToState();
  reviewWeek=safeDay().week;
  const month=Number(safeDay().date.slice(5,7));
  reviewMonth=Math.max(0,data.monthlyReviews.findIndex(x=>x.month===month));reviewType="week";reviewDeck=null;previewOpen=false;revealed.clear();saveDeviceState();
}
function applyProgressFields(fields){
  const status={};for(const[id,f]of Object.entries(fields))if(validWordId(id)&&['learned','practice'].includes(f.value))status[id]=f.value;
  state.status=status;
  for(const c of COURSE_INFO){const p=fields[positionField(c.id)]?.value;if(p)state.positions[c.id]={lastDay:p.lastDay,lastIndex:p.lastIndex};}
  syncPositionToState();saveDeviceState();refreshPlan();
}
function courseCards(compact=false){return `<div class="course-choices ${compact?'compact':''}">${COURSE_INFO.map(c=>{const count=COURSE_LIMITS[c.id].words;return `<article class="panel course-choice"><span class="pill">${c.label}</span><h2>${COURSE_TITLE}</h2><p>${c.period}<br>${esc(c.description)}</p><div class="collection-stats"><span><b>${count}</b> 个不同词条</span><span><b>${count*2}</b> 句例句</span>${c.storyCount?`<span><b>${c.storyCount}</b> 篇短文</span>`:''}</div><a class="btn primary" href="#/${c.prefix}/english">打开${c.label}${I('arrow')}</a>${!compact?`<div class="material-downloads">${c.materials.map(m=>`<a href="${esc(m.href)}" download="${esc(c.label+'_'+COURSE_TITLE+'_'+m.label+'.pdf')}" target="_blank" rel="noopener">${esc(m.label)}</a>`).join('')}</div>`:''}</article>`;}).join('')}</div>`;}
function home(){return legacyHome()+`<section class="panel checkin-entry"><div><h2>学习签到</h2><p>记录每天的学习，也可以查看历史和补签。</p></div><a class="btn primary" href="#/checkins">签到与历史${I('arrow')}</a></section>`+`<div class="section-heading"><div><h2>选择学期</h2><small>每个学期分别保存进度，声音和速度沿用你的选择。</small></div></div>`+courseCards(true);}
function library(){currentView={type:'library'};return pageTop('我的学习资料','选择对应的学期，听单词、听例句，也听短文。')+courseCards()+`<p class="quiet-note">所有音频均预先保存，英式与美式都能听。教材词会安排复现；卡片统计的是去重后的词条。</p>`;}
function settings(){return '<div class="version-tag">听听学堂 · v1.3</div>'+legacySettings()+`<section class="panel feedback-entry-row"><div><strong>留言</strong><p>关于学习资料和使用体验。</p></div><button type="button" class="btn secondary" data-action="feedback-gate">留言</button></section>`;}
function moduleNav(active){return `<nav class="module-nav" aria-label="英语资料导航"><a class="${active==='catalog'?'active':''}" href="${courseHref('english')}">周次 / 日期</a><a class="${active==='review'?'active':''}" href="${courseHref('review')}">周月复习</a><a class="${active==='practice'?'active':''}" href="${courseHref('practice')}">再练词 <span>${data.entries.filter(e=>state.status[e.id]==='practice').length||''}</span></a>${data.stories?`<a class="${active==='stories'?'active':''}" href="${courseHref('stories')}">短文复习</a>`:''}<a href="${courseHref('mistakes')}">错题本</a></nav>`;}
function weekCard(w){return `<details class="week-card" ${w.number===safeDay().week?'open':''}><summary><span class="week-label">${esc(w.icon)} 第 ${w.number} 周</span><h3>${esc(w.theme)}</h3><span class="week-date">${dateLabel(w.startDate)}开始 · ${w.learnSlots!=null?(w.learnSlots?`${w.learnSlots}次词汇积累`:'短文与词汇复习'):'25个词'}</span>${I('down')}</summary><div class="week-days">${w.dayIds.map(id=>{const d=days.get(id),label=d.storyId?'短文＋词汇回顾':d.kind==='learn'?'5个词':d.kind==='recall'?`回顾${d.entryIds.length}词`:d.kind==='review'?`复习${d.entryIds.length}词`:'休息';return `<a class="day-button ${d.kind}" href="${lessonHash(d)}">${weekdayName(d.weekday)} · ${shortDate(d.date)}<span>Day ${d.id} · ${label}</span></a>`;}).join('')}</div></details>`;}
function catalog(){currentView={type:'catalog'};return `${backLink('学习资料','#/library')}${pageTop(currentCourseLabel()+' · 每天五个词',COURSE_INFO.find(c=>c.id===data.id)?.description||'找纸上的 Day，或者直接搜单词。',`${data.weeks.length}周 · 英美双口音`)}${moduleNav('catalog')}${drillLinks(safeDay(),courseHref,'Day '+safeDay().id+' 课后练习')}<div class="catalog-toolbar"><label class="search-box">${I('search')}<input id="word-search" type="search" placeholder="搜英文单词或中文意思，如 classroom / 教室" autocomplete="off" aria-label="搜索英文单词或中文意思"></label><form id="day-jump" class="day-jump"><label for="jump-number">跳到 Day</label><input id="jump-number" type="number" inputmode="numeric" min="1" max="${data.days.length}" placeholder="32" required><button type="submit" class="btn secondary">前往${I('arrow')}</button></form></div><section id="catalog-content"><div class="week-grid">${data.weeks.map(weekCard).join('')}</div></section>`;}
// A clock tick or a remote edit must never redraw an exercise in progress.
function refreshPlan(){
  const previous=currentView;
  if(!initialized||!['home','smart'].includes(previous.type))return;
  queueMicrotask(()=>{
    if(currentView!==previous||!initialized||!data)return;
    if(previous.stamp!==planStamp())renderRoute({stop:false,scroll:false});
  });
}
function planStamp(){
  return JSON.stringify([studyDay(),state.lastDay,state.lastIndex,state.status,
    data.entries.map(({id})=>['d:','s:'].map(k=>drillSync.fields[k+id]?.value))]);
}
function todayPlan(){
  return smartPlan(data,state.status,drillSync?.fields||{});
}
function planHint(plan){
  if(plan.completed)return '今天已复习 '+plan.completed+' 词。明天再来看看。';
  if(plan.entryIds.length)return plan.corrections?'含 '+plan.corrections+' 个待订正词，先练容易错的。':'从已练过和自己标记的词中选出，先读再写。';
  if(!plan.seen)return '学完词卡标记“还想练”或“会读了”，也可以先做一次每日听写。';
  return Number.isFinite(plan.nextIn)?(plan.nextIn===1?'明天':plan.nextIn+' 天后')+'再来复习。':'今天的复习完成了。';
}
function reviewTabs(){
  const choices=[['smart','智能复习'],['week','周六复习'],['month','月度复习'],['term','全册回顾']];
  return '<div class="month-tabs" aria-label="复习范围">'+choices.map(([type,label])=>
    '<button data-action="review-type" data-type="'+type+'" aria-pressed="'+(reviewType===type)+'" class="'+(reviewType===type?'selected':'')+'">'+label+'</button>'
  ).join('')+'</div>';
}
function progressFor(group){
  return new ReviewProgress({owner:LOCAL_MODE?'guest':'user-'+account.username,courseId:data.id,group});
}
function activeGroup(){
  if(reviewType==='smart')return todayPlan();
  return reviewSet(data,reviewType,reviewType==='week'?reviewWeek:reviewType==='month'?reviewMonth:0);
}
function review(){
  const weekly=reviewType==='week',monthly=reviewType==='month',smart=reviewType==='smart';
  const group=activeGroup();
  if(!group)return catalog();
  const top=backLink('学习资料','#/library')+pageTop('周月复习',currentCourseLabel()+' · 看中文，先朗读，再默写。')+moduleNav('review')+reviewTabs();
  const path='review/'+reviewType+'/'+group.index;
  if(smart){
    currentView={type:'smart',stamp:planStamp()};
    const n=group.entryIds.length;
    const heading=n?'今天复习 '+n+' 个词':group.completed?'今天的复习完成啦':group.seen?'今天没有到期词':'先从学过的词开始';
    const action=n?'<a class="btn primary" href="'+courseHref(path+'/start')+'">开始智能复习'+I('arrow')+'</a>':
      '<a class="btn primary" href="'+lessonHash(safeDay(),state.lastIndex)+'">继续学习'+I('arrow')+'</a>';
    return top+'<section class="panel smart-plan"><div class="eyebrow">今天的计划</div><h2>'+heading+'</h2><p>'+planHint(group)+'</p>'+action+
      '<details><summary>这些词是怎么选的？</summary><p>只选本学期已标记或练过的词。每天最多 5 个常规词，另可补充 3 个错词。优先复习错词和“还想练”。</p>'+
      '<p>朗读和默写分别记录。按时答对后，间隔逐步延长到 1、3、7、14、30 天。答错的词隔天再练，同一天重复答对不会连续升级。到期词较多时分到以后几天，今天交卷后就可以休息。</p></details></section>';
  }
  const key=[data.id,group.type,group.index].join('/');
  if(reviewDeck?.key!==key){
    reviewDeck={key,ids:shuffleReview(group.entryIds)};
    revealed.clear();
  }
  const ids=reviewDeck.ids;
  currentView={type:'review',entryIds:ids};
  const w=data.weeks.find(w=>w.number===reviewWeek);
  const stories=weekly&&w?.storyIds?.length?'<section class="reading-week-links">本周短文 '+w.storyIds.map(id=>{
    const s=data.stories.find(s=>s.id===id);
    return '<a href="'+courseHref('story/'+id)+'">'+esc(s.title)+'</a>';
  }).join('')+'</section>':'';
  const selector=weekly?
    '<select id="review-week" aria-label="选择复习周次">'+data.weeks.map(x=>'<option value="'+x.number+'" '+(x.number===reviewWeek?'selected':'')+'>第'+x.number+'周 · '+esc(x.theme)+'</option>').join('')+'</select>':monthly?
    '<select id="review-month" aria-label="选择复习月份">'+data.monthlyReviews.map((x,n)=>'<option value="'+n+'" '+(n===reviewMonth?'selected':'')+'>'+esc(monthOptionLabel(data,n))+'</option>').join('')+'</select>':
    '<h2>'+esc(currentCourseLabel())+' · 全册 '+ids.length+' 词</h2>';
  const p=progressFor(group), next=Math.min(REVIEW_GROUP_SIZE,ids.length-p.finishedWords);
  const action=p.done?'<button class="btn primary" data-action="restart-group">重新分组练习</button>':
    '<a class="btn primary" data-review-start href="'+courseHref(path+'/start/'+(p.completed+1))+'">'+I('play')+
      (p.completed?'继续':'开始')+'第 '+(p.completed+1)+' 组 · '+next+' 词</a>';
  const whole=reviewType!=='term'&&p.total>1?
    '<a class="text-link" href="'+courseHref(path+'/all')+'">单独做整卷 · '+ids.length+' 词</a>':'';
  return top+'<section class="panel review-start"><div class="review-controls">'+selector+'</div>'+
    '<p>'+esc(group.selection)+'</p><div class="progress-label"><strong>'+(p.done?'全部完成':'已完成 '+p.completed+' / '+p.total+' 组')+'</strong><span>'+p.finishedWords+' / '+ids.length+' 词</span></div>'+
    '<progress value="'+p.finishedWords+'" max="'+ids.length+'" aria-label="已交卷词数"></progress>'+
    '<div class="group-actions">'+action+whole+'</div>'+
    '<p>每组最多 '+REVIEW_GROUP_SIZE+' 词，分组交卷。'+(p.saved?'本机记住已交的组，未交的组退出后需重做。':'本机暂时不能保存分组，刷新后进度可能丢失。')+(whole?'整卷单独计分，不改变分组进度。':'')+'</p></section>'+stories+
    '<details class="review-preview" '+(previewOpen?'open':'')+'><summary>复习词卡与示范音频 · '+ids.length+' 词</summary>'+
    '<div class="review-controls"><button class="btn secondary" data-action="review-audio">'+I('play')+'随机顺序听词</button>'+
    '<button class="btn secondary" data-action="reshuffle">重新打乱</button>'+
    '<label class="review-mode"><input id="hide-english" type="checkbox" '+(hideEnglish?'checked':'')+'>先看中文，自己回想</label></div>'+
    '<div class="accent-row" style="margin-bottom:17px"><span>当前声音</span>'+['us','uk'].map(a=>
      '<button data-action="accent" data-accent="'+a+'" class="'+(state.accent===a?'selected':'')+'" aria-pressed="'+(state.accent===a)+'">'+accentName(a)+'</button>').join('')+'</div>'+
    '<div class="review-grid">'+ids.map(id=>reviewCard(entries.get(id))).join('')+'</div></details>';
}
function reviewDrill(group,whole=false){
  reviewType=group.type;
  if(group.type==='week')reviewWeek=group.index;
  const back='review/'+group.type+'/'+group.index;
  let progress=null;
  if(group.type==='smart'){
    if(!group.entryIds.length)return review();
    group={...group,fixedOrder:true};
  }else if(!whole){
    progress=progressFor(group);
    group=progress.current();
    if(!group){
      history.replaceState(null,'',courseHref(back));
      return review();
    }
    const canonical=courseHref(back+'/start/'+group.groupNumber);
    if(location.hash!==canonical)history.replaceState(null,'',canonical);
  }
  currentView={type:'drill',review:group,progress,back};
  return '<div class="drill-shell">'+backLink('返回周月复习',courseHref(back))+'<div id="drill-root"></div></div>';
}
function afterGrading({retry,repeat,reviewGroup:group}){
  const {progress,back}=currentView;
  if(!group||retry)return '';
  if(group.type==='smart')return '<div class="group-next"><strong>今天的智能复习完成啦</strong><a class="text-link" href="#/home">回首页</a></div>';
  if(!progress)return '';
  if(!repeat&&!group.onComplete()){
    return '<div class="group-next"><strong>分组进度已在其他页面更新</strong><a class="text-link" href="'+courseHref(back)+'">查看最新进度</a></div>';
  }
  const p=progress;
  const target=p.done?back:back+'/start/'+(p.completed+1);
  return '<div class="group-next"><strong>已完成 '+p.completed+' / '+p.total+' 组</strong>'+
    '<a class="btn primary" href="'+courseHref(target)+'">'+(p.done?'查看复习进度':'继续第 '+(p.completed+1)+' 组')+I('arrow')+'</a></div>'+
    (p.saved?'':'<p class="quiet-note">分组进度只在当前页面有效，请勿刷新。</p>');
}
function selectReview(type,index){
  reviewType=type;
  if(type==='week')reviewWeek=index;
  else if(type==='month')reviewMonth=index;
  else index=0;
  previewOpen=false;
  routeTo(courseHref('review/'+type+'/'+index));
}
function readings(){currentView={type:'stories'};return `${backLink('学习资料','#/library')}${pageTop('学期短文复习',`${COURSE_INFO.find(c=>c.id===data.id)?.reviewPeriod||''} · 完整学习周每周2-3篇，读一读，再用学过的词说自己的话。`,`${data.stories.length}篇生活故事`)}${moduleNav('stories')}<div class="reading-grid">${data.stories.map(s=>`<article class="panel reading-summary"><span class="pill">${dateLabel(s.date)} · 第${s.number}篇</span><h2>${esc(s.title)}</h2><p>${esc(s.titleEn)}</p><small>约${s.wordCount}词 · 英美整篇与逐句听读</small><a class="btn primary" href="${courseHref(`story/${s.id}`)}">打开短文${I('arrow')}</a></article>`).join('')}</div>`;}
function storyView(storyId){
  const s=data.stories.find(s=>s.id===storyId);if(!s)return readings();
  const d=days.get(s.day);currentView={type:'story',storyId:s.id,day:d.id};rememberPosition(d.id,0);
  return `${backLink('短文目录',courseHref('stories'))}${pageTop(s.title,`${dateLabel(s.date)} · 第${s.number}篇 · 约${s.wordCount}词`)}${moduleNav('stories')}<section class="panel reading-controls"><div><h2>${esc(s.titleEn)}</h2><p>先听一遍，再自己读。也可以逐句跟读。</p></div><div class="reading-buttons">${['us','uk'].map(a=>`<button class="btn ${state.accent===a?'primary':'secondary'}" data-action="story-audio" data-entry="${s.id}" data-accent="${a}">${I('speaker')}整篇听${accentName(a)}</button>`).join('')}<button class="btn secondary" data-action="story-queue" data-story="${s.id}">${I('headphones')}逐句跟读</button></div>${speedPanel("story-rate")}</section><article class="panel reading-text soundtarget" data-sound-entry="${s.id}" data-sound-part="passage"><div class="reading-sentences">${s.sentences.map(sentence=>`<div class="reading-sentence"><p class="soundtarget" data-sound-entry="${sentence.id}" data-sound-part="sentence">${esc(sentence.text)}</p><button class="icon-button" data-action="play" data-entry="${sentence.id}" data-part="sentence" aria-label="听${accentName(state.accent)}句子：${esc(sentence.text)}">${I('speaker')}</button></div>`).join('')}</div>${s.glossary.length?`<p class="reading-glossary">小帮手：${s.glossary.map(([en,zh])=>`${esc(en)}（${esc(zh)}）`).join('；')}</p>`:''}</article><section class="panel reading-focus"><h2>文中重点词</h2><p>点开词卡听读，再回到故事里找一找。</p><div class="words-preview">${s.focusIds.map(id=>`<button class="word-chip" data-action="open-word" data-entry="${id}">${esc(entries.get(id).word)}</button>`).join('')}</div></section><section class="panel reading-focus"><h2>今日词汇回顾 · ${d.entryIds.length}词</h2><p>读英文，说中文；想听例句，点开词卡。</p><div class="words-preview">${d.entryIds.map(id=>`<button class="word-chip" data-action="open-word" data-entry="${id}">${esc(entries.get(id).word)}</button>`).join('')}</div><button class="text-link" data-action="story-review" data-day="${d.id}">打开本周词汇复习${I('arrow')}</button></section>${drillLinks(d,courseHref,'练习今天回顾的词')}<details class="panel reading-translation"><summary>中文参考</summary>${s.translation.map(p=>`<p>${esc(p)}</p>`).join('')}</details><section class="panel reading-questions"><h2>读懂了吗？</h2>${s.questions.map((q,index)=>`<div class="reading-question"><p>${index+1}. ${esc(q.en)}</p><small>${esc(q.zh)}</small><details><summary>核对答案</summary><p>${esc(q.answer)}</p></details></div>`).join('')}<h3>选词填空</h3>${s.cloze.map(q=>`<div class="reading-question"><p>${esc(q.question)}</p><details><summary>核对答案</summary><p>${esc(q.answer)}</p></details></div>`).join('')}<h3>说一说自己的生活</h3><p>${esc(s.oral)}</p><p class="reading-retell">复述线索：${s.retell.map(esc).join(' → ')}</p><details class="reading-oral-model"><summary>表达参考</summary><p>${esc(s.oralExample)}</p></details></section>`;
}
function lesson(d,index,back){
  if(d.storyId)return storyView(d.storyId);
  let content=legacyLesson(d,index,back);
  if(d.activity){const a=d.activity;const reading=data.stories.find(s=>s.number===a.story);content=content.replace('<div class="lesson-layout">',`<section class="panel recall-activity"><span class="pill">重读与表达日</span><h2>${esc(a.title)}</h2><p>重读第${a.story}篇，再试着说自己的句子。</p><a class="text-link" href="${courseHref(`story/${reading.id}`)}">${esc(reading.title)}${I('arrow')}</a><p>选词小练习：${a.bank.map(esc).join(' / ')}</p>${a.cloze.map(([q,answer])=>`<div class="reading-question"><p>${esc(q)}</p><details><summary>核对答案</summary><p>${esc(answer)}</p></details></div>`).join('')}<p>${esc(a.oral)}</p><details class="reading-oral-model"><summary>表达参考</summary><p>${esc(a.model)}</p></details></section><div class="lesson-layout">`);}
  return content;
}

function dailyOverview(d,plan){
  const current=d.storyId?data.stories.find(x=>x.id===d.storyId)?.titleEn:entries.get(d.entryIds[state.lastIndex])?.word;
  const count=d.entryIds.filter(id=>state.status[id]==='learned').length;
  const field=id=>drillSync.fields['d:'+id]?.value;
  const misses=data.entries.filter(e=>field(e.id)?.score===0||drillSync.fields['s:'+e.id]?.value?.score<80).length;
  const book=misses&&!data.entries.some(e=>field(e.id)?.score===0)?'mistakes/reading':'mistakes';
  const title=plan.completed?'今日复习完成啦':plan.entryIds.length?'今天复习 '+plan.entryIds.length+' 词':'今天没有到期词';
  return '<section class="daily-overview"><div class="continue-panel"><div class="eyebrow">'+currentCourseLabel()+' · 第 '+d.week+' 周 · Day '+d.id+'</div>'+
    '<h1>'+esc(current||'接着学一会儿')+'</h1><p>'+dateLabel(d.date)+' · '+(d.storyId?'短文跟读':'第 '+(state.lastIndex+1)+' / '+d.entryIds.length+' 个词 · 会读了 '+count+' 个')+'</p>'+
    '<div class="hero-actions"><a class="btn primary" href="'+lessonHash(d,state.lastIndex)+'">'+I('play')+'继续学习</a>'+
    '<a class="btn ghost" href="'+courseHref('english')+'">选择日期'+I('arrow')+'</a></div></div>'+
    '<div class="today-review"><div class="eyebrow">'+I('repeat')+' 智能复习</div><h2>'+title+'</h2><p>'+planHint(plan)+'</p>'+
    '<div class="today-links"><a class="btn secondary" href="'+courseHref('review/smart/0')+'">'+(plan.entryIds.length?'去复习':'查看计划')+I('arrow')+'</a>'+
    '<a class="text-link" href="'+courseHref(book)+'">待订正 '+misses+' 词</a></div></div></section>';
}
function legacyHome(){
  const d=safeDay(),w=data.weeks[d.week-1],learned=data.entries.filter(e=>state.status[e.id]==='learned').length;
  const plan=todayPlan();
  currentView={type:'home',stamp:planStamp()};
  const hero=plan.seen||d.id!==1||state.lastIndex!==0?dailyOverview(d,plan):`<section class="hero"><div class="hero-copy"><div class="eyebrow">每天五个词 · 英语听读手册</div><h1>听一听，<br><em>就会读。</em></h1><p>单词不会读？点一下就能听。<br>拿着你的手册，跟着声音慢慢来。</p><div class="hero-actions"><a class="btn primary" href="${lessonHash(d,Number(state.lastIndex)||0)}">${I('play')}继续学习</a><a class="btn ghost" href="#/english">选择日期${I('arrow')}</a></div><div class="hero-note">上次的位置：第${d.week}周 · Day ${d.id} · ${dateLabel(d.date)}</div></div><div class="hero-art" aria-hidden="true"><div class="art-circle"><svg viewBox="0 0 160 160"><path d="M39 73V62a41 41 0 0 1 82 0v11" stroke="#23695d" stroke-width="9"/><rect x="27" y="69" width="27" height="47" rx="12" fill="#23695d" stroke="#23695d"/><rect x="106" y="69" width="27" height="47" rx="12" fill="#23695d" stroke="#23695d"/><path d="M56 79q24-8 24 3 0-11 24-3v45q-24-8-24 3 0-11-24-3z" fill="#fffefb" stroke="#23695d"/><path d="M80 83v43M62 91l12 2M86 94l12-3M62 102l12 2M86 105l12-3" stroke="#23695d"/><path d="m124 25 3 9 9 3-9 3-3 9-3-9-9-3 9-3z" fill="#fffefb" stroke="#fffefb"/></svg></div><div class="art-float one"><div class="mini-wave"><i></i><i></i><i></i><i></i></div><span>英式 / 美式<br><small>两种声音都能听</small></span></div><div class="art-float two"><span><b>Hello!</b><small>每次进步一点点</small></span>🌿</div></div></section>
    <a class="first-review" href="${courseHref('review/smart/0')}">${I('repeat')}<strong>智能复习</strong><span>学完后，帮你挑出需要再练的词</span>${I('arrow')}</a>`;
  return hero+`<div class="section-heading"><div><h2>${plan.seen||d.id!==1?'本课内容':'从这里开始'}</h2><small>按自己的进度，跟着手册学。</small></div><a class="text-link" href="#/library">全部资料${I('arrow')}</a></div><div class="home-grid"><section class="panel lesson-preview"><div class="meta"><span class="pill">${esc(w.icon)} 第${d.week}周</span><span>Day ${d.id} · ${shortDate(d.date)}</span></div><h3>${esc(w.theme)}</h3><div class="words-preview">${d.entryIds.map((id,i)=>`<a class="word-chip" href="${d.storyId?courseHref('word/'+id):lessonHash(d,i)}" ${d.storyId?`data-action="open-word" data-entry="${id}"`:''}>${esc(entries.get(id).word)}</a>`).join('')}</div><div class="note">${I('headphones')}听单词，也听两句不同场景的例句。</div></section><section class="panel quick-links"><a class="quick-link" href="#/english"><span class="quick-icon">📅</span><span>按日期找<small>与纸质手册对照</small></span>${I('arrow')}</a><a class="quick-link" href="#/review"><span class="quick-icon">🔁</span><span>周月复习<small>把学过的再听一遍</small></span>${I('arrow')}</a><a class="quick-link" href="#/practice"><span class="quick-icon">🌱</span><span>再练词<small>${data.entries.filter(e=>state.status[e.id]==='practice').length}个词，慢慢练</small></span>${I('arrow')}</a></section></div>${drillLinks(d,courseHref,currentCourseLabel()+" · Day "+d.id+" 课后练习")}<div class="gentle-strip"><span class="strip-icon">✏️</span><div><strong>${learned?`你已经给 ${learned} 个词标了“会读了”。`:'看中文，先读再写，交卷后看成绩。'}</strong><p>忘了很正常，想听几遍就听几遍。</p></div></div>`;
}
function searchResults(query){
  const q=query.trim().toLowerCase();if(!q){$('#catalog-content').innerHTML=`<div class="week-grid">${data.weeks.map(weekCard).join('')}</div>`;return;}
  const matches=data.entries.filter(e=>e.word.toLowerCase().includes(q)||e.meaning.includes(q));
  $('#catalog-content').innerHTML=`<p class="search-results-count">找到 ${matches.length} 个词条</p>${matches.length?`<div class="search-results">${matches.map(e=>`<button class="search-result" data-action="open-word" data-entry="${e.id}"><strong>${esc(e.word)}</strong><span class="result-zh">${esc(e.meaning)}</span><small>第${e.week}周 · Day ${e.day} · ${dateLabel(e.date)}</small></button>`).join('')}</div>`:`<div class="empty"><span class="empty-icon">🔎</span><h2>这本手册里暂时没找到</h2><p>试试英文的一部分，或者换一个中文意思。</p></div>`}`;
}
const posName = p => ({'n.':'名词','v.':'动词','adj.':'形容词','adv.':'副词','pron.':'代词','det.':'限定词','num.':'数词','prep.':'介词','conj.':'连词'}[p] || p);
function exampleHtml(e,index){const x=e.examples[index],part=`ex${index+1}`;return `<section class="example"><div class="example-head"><span class="example-tag">例句 ${index?'② · 换个场景':'① · 先练这一句'}</span><button class="play-small" data-action="play" data-entry="${e.id}" data-part="${part}" aria-label="用${accentName(state.accent)}朗读例句${index+1}">${I('speaker')}听${accentName(state.accent)}</button></div><p class="example-en soundtarget" data-sound-entry="${e.id}" data-sound-part="${part}">${esc(x.en)}</p><p class="example-zh">${esc(x.zh)}</p><p class="example-scene">${I('chat')}${esc(x.scene)}</p></section>`;}
function legacyLesson(d,index,back){
  if(d.kind==='review'){reviewType='week';reviewWeek=d.week;return reviewDrill(reviewSet(data,'week',d.week));}
  if(d.kind==='rest'){currentView={type:'rest'};return `${backLink('周次 / 日期','#/english')}${pageTop(`Day ${d.id} · 周日休息`,`${d.date.slice(0,4)}年${dateLabel(d.date)} · 第${d.week}周`)}<section class="empty"><span class="rest-art">🌿</span><h2>今天，去玩一会儿吧。</h2><p>休息也是计划的一部分。想听学过的词，随时回来。</p><a href="#/practice" class="btn secondary">看看再练词${I('arrow')}</a></section>`;}
  index=Math.max(0,Math.min(d.entryIds.length-1,Number(index)||0));
  const e=entries.get(d.entryIds[index]),w=data.weeks[d.week-1];
  currentView={type:'lesson',day:d.id,index,entry:e.id,lookup:!!back};
  if(!back)rememberPosition(d.id,index);
  return `${backLink(back?'返回刚才的列表':'周次 / 日期',back||'#/english')}${pageTop(w.theme,`第${d.week}周 · Day ${d.id} · ${d.date.slice(0,4)}年${dateLabel(d.date)} ${weekdayName(d.weekday)}`)}<div class="lesson-layout${back?' lookup-layout':''}"><aside class="lesson-side"><p>${d.kind==='recall'?'今日回顾的词':'这一天的五个词'}</p><nav class="word-tabs" aria-label="这一天的单词">${d.entryIds.map((id,n)=>{const word=entries.get(id);return `<a class="word-tab ${n===index?'selected':''}" href="${lessonHash(d,n)}" ${n===index?'aria-current="page"':''}><span class="tab-number">${n+1}</span><span class="tab-word">${esc(word.word)}</span>${state.status[id]==='learned'?`<small>${I('check')}</small>`:''}</a>`;}).join('')}</nav><p class="day-note">先听一遍，再跟着读。<br>例句①学会了，再试例句②。<br>不用一下子背完。</p><div class="queue-buttons"><button class="btn secondary wide" style="margin-top:17px;font-size:12px" data-action="day-audio" data-day="${d.id}">${I('headphones')}听这天的${d.entryIds.length}个词</button><button class="btn secondary wide" style="margin-top:9px;font-size:12px" data-action="day-full" data-day="${d.id}">${I("play")}连听词和例句</button></div></aside><div class="lesson-main"><div class="lesson-meta"><span>看单词，听声音，再跟读。</span><span class="lesson-counter">第 ${index+1} / ${d.entryIds.length} 个</span></div><article class="word-card"><div class="word-title-row"><div><h2 class="word-heading">${esc(e.word)}</h2><p class="word-meaning"><span class="pos">${esc(posName(e.pos))}</span>${esc(e.meaning)}</p>${e.category?`<span class="word-source">${e.category==='core'?'教材词 · '+esc(e.sourceTag)+(e.source?.textbookPage?' · p.'+e.source.textbookPage:'')+(d.repeatedIds?.includes(e.id)?' · 本学期复现':''):'适龄拓展词'}</span>`:''}</div><button class="star-button ${state.status[e.id]==='practice'?'selected':''}" data-action="status" data-entry="${e.id}" data-status="practice" aria-pressed="${state.status[e.id]==='practice'}" aria-label="${state.status[e.id]==='practice'?'移出再练词':'加入再练词'}">${I('star')}</button></div><div class="pronunciation-grid soundtarget" data-sound-entry="${e.id}" data-sound-part="word">${['us','uk'].map(a=>`<button class="pronunciation ${state.accent===a?'active':''}" data-action="play" data-entry="${e.id}" data-part="word" data-accent="${a}" aria-label="听${accentName(a)}单词读音"><span><small>${accentName(a)} · ${a==='uk'?'UK':'US'}</small><span class="ipa">${esc(a==='uk'?e.ipaUK:e.ipaUS)}</span></span><span class="speaker">${I('speaker')}</span></button>`).join('')}</div>${e.ipaNote?`<p class="quiet-note">${esc(e.ipaNote)}</p>`:''}${exampleHtml(e,0)}<details id="example-two" class="second-example"><summary>${I('down')}例句② · 再换一个场景</summary>${exampleHtml(e,1)}</details><div class="practice-controls"><button class="btn primary" data-action="group" data-entry="${e.id}">${I('headphones')}听一组并跟读</button></div>${speedPanel("lesson-rate")}<div class="accent-row"><span>这次跟读：</span>${['us','uk'].map(a=>`<button data-action="accent" data-accent="${a}" class="${state.accent===a?'selected':''}" aria-pressed="${state.accent===a}">${accentName(a)}</button>`).join('')}<span>留 ${state.gap} 秒跟读</span></div></article><div class="word-actions"><div class="status-buttons"><button class="status-button learned ${state.status[e.id]==='learned'?'selected':''}" data-action="status" data-entry="${e.id}" data-status="learned" aria-pressed="${state.status[e.id]==='learned'}">${I('check')}会读了</button><button class="status-button practice ${state.status[e.id]==='practice'?'selected':''}" data-action="status" data-entry="${e.id}" data-status="practice" aria-pressed="${state.status[e.id]==='practice'}">${I('repeat')}还想练</button></div><div class="lesson-pagination">${back?`<a class="btn return-word" href="${esc(back)}">返回列表${I('arrow')}</a>`:`<button class="btn" data-action="previous" aria-label="上一个" ${index===0?'disabled':''}>${I('left')}<span>上一个</span></button>${index===d.entryIds.length-1?`<button class="btn" data-action="next-day" data-day="${d.id}"><span>学完这天，选</span>下一天${I('arrow')}</button>`:`<button class="btn" data-action="next">下一个${I('arrow')}</button>`}`}</div></div>${back?'':drillLinks(d,courseHref,index===d.entryIds.length-1?'学完了，来练一练':'Day '+d.id+' 课后练习')}<p class="tip">“会读了”是你给自己的标记。听过一次，也可以再练一练。</p></div></div>`;
}
function reviewCard(e){const concealed=hideEnglish&&!revealed.has(e.id);return `<article class="review-card" data-entry="${e.id}"><p class="review-zh">${esc(e.meaning)}</p>${concealed?`<button class="reveal-button" data-action="reveal" data-entry="${e.id}">点开核对英文</button>`:`<p class="review-en soundtarget" data-sound-entry="${e.id}" data-sound-part="word">${esc(e.word)}</p>`}<div class="review-card-bottom"><button class="text-link" data-action="open-word" data-entry="${e.id}">看例句${I('arrow')}</button><button class="icon-button" data-action="${concealed?'reveal-play':'play'}" data-entry="${e.id}" data-part="word" aria-label="${concealed?'核对并听':`听${accentName(state.accent)}`} ${esc(e.word)}">${I('speaker')}</button></div></article>`;}
function practice(){
  const ids=data.entries.filter(e=>state.status[e.id]==='practice').map(e=>e.id);currentView={type:'practice',entryIds:ids};
  return `${backLink('学习资料','#/library')}${pageTop('再练词','想听多少遍都可以，每次会一点。',`${ids.length}个词`)}${moduleNav('practice')}${ids.length?`<div class="practice-summary"><span>这些是你选的“还想练”。</span><button class="text-link" data-action="review-audio">${I('play')}顺序听一遍</button></div><div class="review-grid">${ids.map(id=>reviewCard(entries.get(id))).join('')}</div><p class="quiet-note">会读了？打开词卡，给它标一下“会读了”，它就会从这里移出。</p>`:`<section class="empty"><span class="empty-icon">🌱</span><h2>这里等着你想再练的词</h2><p>学习时点“还想练”或小星星，就能把单词放到这里。</p><a class="btn primary" href="${lessonHash(safeDay(),state.lastIndex)}">继续学五个词${I('arrow')}</a></section>`}`;
}
function legacySettings(){currentView={type:'settings'};return `${pageTop('按你喜欢的方式听',LOCAL_MODE?'声音、速度和学习记录保存在这台设备上。':'声音和速度记在本机；学习记录会同步到你的账号。')}<section class="panel account-panel"><div><strong>${LOCAL_MODE?'本机学习模式':'当前账号：'+esc(account.username)}</strong><p id="sync-status" role="status" aria-live="polite">${esc(syncMessage)}</p></div>${LOCAL_MODE?`<div class="export-row"><a class="btn secondary" href="${esc(learningModeUrl())}">账号登录</a></div>`:'<div class="export-row"><button class="btn secondary" data-action="sync-now">立即同步</button><button class="btn secondary" data-action="logout">退出登录</button></div>'}</section><div class="settings-grid"><section class="panel settings-list"><div class="field"><label for="set-accent">常用口音<small>单词和两句例句都有英式、美式。</small></label><select id="set-accent"><option value="us" ${state.accent==='us'?'selected':''}>美式 US</option><option value="uk" ${state.accent==='uk'?'selected':''}>英式 UK</option></select></div><div class="field speed-setting">${playbackSpeedControl('set-rate')}</div><div class="field"><label for="set-gap">留多久跟读<small>“听一组”和连续播放之间的停顿。</small></label><select id="set-gap">${[2,3,5,8].map(n=>`<option value="${n}" ${Number(state.gap)===n?'selected':''}>${n} 秒</option>`).join('')}</select></div><div class="field"><div><label>我的学习记录</label><small>会读了 ${Object.values(state.status).filter(s=>s==='learned').length} 词 · 再练 ${Object.values(state.status).filter(s=>s==='practice').length} 词<br>${LOCAL_MODE?'刷新后记录仍保留。登录后可同步学习标记。免登录的练习和错题单独保存，换设备或迁入账号可使用“保存记录”和“恢复记录”。签到仅在免登录设备间恢复，分组进度保留在原设备。':'登录同一账号即可在其他设备查看。网络中断时先保存在本机，联网后继续同步。练习成绩与错题随账号保存，录音不会上传。'}</small><div class="export-row"><button class="btn secondary" data-action="export">保存记录</button><label class="btn secondary" for="import-records" style="cursor:pointer">恢复记录</label><input id="import-records" type="file" accept="application/json,.json" hidden></div></div></div></section><aside class="panel about-panel"><h3>给家长的小提示</h3><p>网页与纸质手册按 Day、日期和词序对应。首页会继续上次的位置，不强制追赶日历。</p><p>音源：Microsoft 在线合成语音，英式 Sonia / 美式 Aria。正常音频保留完整句的语调；慢速用于辅助听清。听示范无需麦克风。每日听写、周月复习和智能复习都要先朗读再默写。点“开始朗读”才会请求麦克风权限。录音仅在本机处理，可在成绩页回听，离开练习或成绩页、刷新或重开一轮后清除。</p><p>单词与例句来自配套手册。“会读了”由孩子自己标记。轻量评分比较录音与示范音频，音素评分对照英美音标，分数只作参考。<a class="text-link" href="speech/v1/NOTICE.txt" target="_blank" rel="noopener">评分模型与授权</a></p><div class="install-note"><strong>像小应用一样打开</strong><br>把这个网页加入浏览器书签。iPhone 可在 Safari 的分享菜单中选择“添加到主屏幕”；安卓在支持的浏览器菜单中添加到桌面。外部聊天中的链接，可以选择用系统浏览器打开。</div><button class="btn secondary wide" data-action="copy-link" style="margin-top:18px">复制学习站链接${I('arrow')}</button></aside></div>`;}
function syncLessonToItem(item){
  if(currentView.type!=='lesson'||currentView.lookup)return;
  // A repeated textbook word or July recall belongs to the open day's queue.
  const d=days.get(currentView.day),idx=d?.entryIds.indexOf(item.entry)??-1;
  if(idx<0)return;
  if(idx!==currentView.index){history.replaceState(null,'',lessonHash(d,idx));renderRoute({stop:false,scroll:false});}
}
function renderRoute({stop=true,scroll=true}={}){
  const request=++routeId;
  if(!LOCAL_MODE&&!account){showLogin();return;}
  if(!initialized)return;
  if(stop&&scroll){clearTimeout(toastTimer);$('#toast').hidden=true;}
  drills?.dispose();drills=null;
  if(stop)player?.stop();
  const path=(location.hash||'#/home').replace(/^#\//,'').split('/');
  const course=courseForPath(path,state.courseId);
  if(!courseData.has(course)){
    currentView={type:'loading'};
    const label=COURSE_INFO.find(c=>c.id===course).label;
    $('#main').innerHTML='<div class="loading"><span class="spinner"></span><p>正在打开'+label+'…</p></div>';
    loadCourse(course).then(()=>{
      if(request===routeId)renderRoute();
    },()=>{
      if(request!==routeId)return;
      $('#main').innerHTML='<section class="empty"><h2>'+label+'暂时没打开</h2><p>连接网络后再试，或者先选择其他学期。</p>'+
        '<button class="btn primary" id="retry-load">再试一次</button></section>'+courseCards(true);
      $('#retry-load').addEventListener('click',()=>renderRoute());
    });
    return;
  }
  selectCourse(course);if(isCoursePrefix(path[0]))path.shift();
  const page=path[0]||'home';let html,nav='library';
  if(page!=='review'&&page!=='word'){reviewDeck=null;previewOpen=false;}
  currentView={};
  if(page==='home'){html=home();nav='home';}
  else if(page==='library')html=library();
  else if(page==='english')html=catalog();
  else if(page==='review'){
    const type=path[1],index=Number(path[2]);
    const group=type==='smart'&&index===0?todayPlan():reviewSet(data,type,index);
    if(group){
      reviewType=type;
      if(type==='week')reviewWeek=index;else if(type==='month')reviewMonth=index;
    }
    const whole=path[3]==='all'&&['month','week'].includes(type);
    html=group&&(path[3]==='start'||whole)?reviewDrill(group,whole):review();
  }
  else if(page==='practice')html=practice();
  else if(page==='mistakes'||page==='drill'){
    const isBook=page==='mistakes',d=isBook?safeDay():days.get(Number(path[1]));
    if(!isBook&&d?.kind==='review'&&!d.storyId)html=reviewDrill(reviewSet(data,'week',d.week));
    else if(!isBook&&(!d?.entryIds.length||(!d.storyId&&!['learn','recall'].includes(d.kind))))html=catalog();
    else{
      currentView={type:'drill',day:d.id};
      const back=isBook?backLink('周次 / 日期',courseHref('english')):backLink('返回这天的词卡',lessonHash(d,d.id===state.lastDay?state.lastIndex:0));
      html='<div class="drill-shell">'+back+'<div id="drill-root"></div></div>';
    }
  }
  else if(page==='stories'&&data.stories)html=readings();
  else if(page==='story'&&data.stories)html=storyView(path[1]);
  else if(page==='settings'){html=settings();nav='settings';}
  else if(page==='checkins'){nav='home';currentView={type:'checkins'};html='<div id="checkins-root"></div>';}
  else if(page==='feedback'){
    nav='settings';
    if(!feedbackUnlocked){html=settings();toast('该模块尚在开发');}
    else{currentView={type:'feedback'};html='<div id="feedback-root"></div>';}
  }
  else if(page==='day'&&days.has(Number(path[1])))html=lesson(days.get(Number(path[1])),path[2]);
  else if(page==='word'&&entries.get(path[1])?.courseId===data.id&&validWordId(path[1])){
    const entry=entries.get(path[1]),day=days.get(entry.day);
    html=lesson(day,day.entryIds.indexOf(entry.id),wordBack||courseHref('english'));
  }
  else html=`${pageTop('这页暂时找不到','回到目录，重新选择一个 Day 吧。')}<a class="btn primary" href="${courseHref('english')}">打开目录${I('arrow')}</a>`;
  document.body.classList.toggle('learning-word',currentView.type==='lesson');
  $('#main').innerHTML=`<div class="page-enter">${courseLinks(html)}</div>`;
  const restore=lookupReturn?.hash===(location.hash||'#/home')?lookupReturn:null;
  if(page!=='word'){lookupReturn=null;wordBack='';}
  if(restore?.query&&$('#word-search')){
    $('#word-search').value=restore.query;searchResults(restore.query);
  }
  if(currentView.type==='drill'){
    drills=new Drills({root:$('#drill-root'),course:data,day:days.get(currentView.day),reviewGroup:currentView.review,
      mode:currentView.review?'dictation':page==='mistakes'?path[1]:path[2],notebookView:page==='mistakes',href:courseHref,
      clips:audioMap.entries,sync:drillSync,accent:state.accent,rate:state.rate,toast,label:currentCourseLabel(),local:LOCAL_MODE,onGraded:afterGrading});
  }
  if(currentView.type==='checkins'){const owner=LOCAL_MODE?'local':account.username;if(!checkinBoard||checkinBoard.owner!==owner)checkinBoard=new CheckinBoard({localOnly:LOCAL_MODE,owner,api,toast});checkinBoard.mount($('#checkins-root'));}
  if(currentView.type==='feedback'){
    if(!feedbackBoard)feedbackBoard=new FeedbackBoard({toast,loginUrl:learningModeUrl()});
    feedbackBoard.mount($('#feedback-root'));
  }
  $$('[data-nav]').forEach(a=>{const active=a.dataset.nav===nav;a.classList.toggle('active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  const titles={library:'学习资料',english:'学习日历',review:'周月复习',practice:'再练词',mistakes:'错题本',
    drill:path[2]==='reading'?'开口读':'每日听写',settings:'设置',checkins:'签到',feedback:'留言板',stories:'短文复习',story:'短文复习'};
  const preview=$('.review-preview');
  if(preview)preview.ontoggle=()=>{if(preview.isConnected)previewOpen=preview.open;};
  const section=currentView.type==='lesson'?entries.get(currentView.entry).word:currentView.review?.title||titles[page];
  document.title='听听学堂 · '+(section||'每天五个词');
  if(scroll){window.scrollTo({top:restore?.y||0,behavior:'instant'});($('#spelling')||$('#main')).focus({preventScroll:true});}else player.highlight();
  const selected=$('.word-tab.selected');
  if(selected&&matchMedia('(max-width:760px)').matches){
    const strip=selected.parentElement;
    strip.scrollLeft=selected.offsetLeft-strip.offsetLeft-(strip.clientWidth-selected.clientWidth)/2;
  }
}

function setAccent(a){if(!['uk','us'].includes(a))return;player.stop();state.accent=a;persist();renderRoute({stop:false,scroll:false});}
function setStatus(id,status){if(!validWordId(id)||!entries.has(id)||!['learned','practice'].includes(status))return;if(state.status[id]===status)delete state.status[id];else state.status[id]=status;const saved=persist({[id]:state.status[id]||null});renderRoute({stop:false,scroll:false});if(!saved)return toast(recordSync.storageError);toast(state.status[id]==='learned'?'会读了，给自己一个小勾。':state.status[id]==='practice'?'放进再练词，下次再听。':'已取消这个标记。');}
// A one-off preview does not change the preferred accent for the next drill.
function one(id,part='word',accent){player.run([{entry:id,part,accent}],entries.get(id).word);}
document.addEventListener('click',event=>{
  if(!event.target.closest('[data-action="feedback-gate"]'))feedbackGate.reset();
  const button=event.target.closest('[data-action]');if(!button||!data||(!LOCAL_MODE&&!account))return;
  const a=button.dataset.action,id=button.dataset.entry;
  if(a==='feedback-gate'){if(feedbackGate.tap()){feedbackUnlocked=true;$('#toast').hidden=true;clearTimeout(toastTimer);try{sessionStorage.setItem('listening-feedback-open','1');}catch{}routeTo('#/feedback');}else toast('该模块尚在开发');}
  else if(a==='story-audio')one(id,'passage',button.dataset.accent);
  else if(a==='story-queue'){const story=data.stories.find(s=>s.id===button.dataset.story);player.run(story.sentences.map(s=>({entry:s.id,part:'sentence'})),story.titleEn);}
  else if(a==='story-review')selectReview('week',days.get(Number(button.dataset.day)).week);
  else if(a==='logout'){logout();}
  else if(a==='sync-now'){
    const settingsView=currentView;
    syncAll().then(()=>{if(account&&currentView===settingsView)renderRoute({stop:false,scroll:false});});
  }
  else if(a==='search'){routeTo('#/english');setTimeout(()=>$('#word-search')?.focus(),50);}
  else if(a==='play')one(id,button.dataset.part,button.dataset.accent);
  else if(a==='group')player.run(['word','ex1','ex2'].map(part=>({entry:id,part})),entries.get(id).word);
  else if(a==='day-audio'){const d=days.get(Number(button.dataset.day));player.run(d.entryIds.map(entry=>({entry,part:'word'})),`Day ${d.id} · ${d.entryIds.length}个词`);}
  else if(a==='day-full'){const d=days.get(Number(button.dataset.day));player.run(d.entryIds.flatMap(entry=>['word','ex1','ex2'].map(part=>({entry,part}))),`Day ${d.id} · 词和例句`);}
  else if(a==='review-audio')player.run(currentView.entryIds.map(entry=>({entry,part:'word'})),'顺序听单词');
  else if(a==='pause')player.toggle();
  else if(a==='stop')player.stop();
  else if(a==='accent')setAccent(button.dataset.accent);
  else if(a==='rate')setPlaybackRate(button.dataset.rate);
  else if(a==='status')setStatus(id,button.dataset.status);
  else if(a==='previous'||a==='next'){const d=days.get(currentView.day);routeTo(lessonHash(d,currentView.index+(a==='next'?1:-1)));}
  else if(a==='next-day'){const n=Number(button.dataset.day)+1;if(days.has(n))routeTo(lessonHash(days.get(n)));else routeTo('#/review');}
  else if(a==='open-word'){
    event.preventDefault();wordBack=location.hash||'#/home';
    lookupReturn={hash:wordBack,query:$('#word-search')?.value||'',y:scrollY};
    routeTo(`#/word/${id}`);
  }
  else if(a==='review-type')selectReview(button.dataset.type,button.dataset.type==='week'?reviewWeek:reviewMonth);
  else if(a==='restart-group'){
    const group=activeGroup(),p=progressFor(group);
    if(p.done){p.reset();renderRoute({scroll:false});}
  }
  else if(a==='reshuffle'&&reviewDeck){
    reviewDeck.ids=shuffleReview(reviewDeck.ids);revealed.clear();previewOpen=true;renderRoute({scroll:false});
  }
  else if(a==='reveal'||a==='reveal-play'){revealed.add(id);renderRoute({stop:false,scroll:false});if(a==='reveal-play')one(id);}
  else if(a==='export'){
    const checkins=LOCAL_MODE?localCheckinBackup():undefined;
    const blob=new Blob([JSON.stringify({checkins,format:'listening-station-v1',collection:data.id,savedAt:new Date().toISOString(),state,drills:drillBackup()})],{type:'application/json'});
    const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='听听学堂-学习记录.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast(checkins===null?'备份未包含签到，本机签到暂时无法读取。':'学习记录备份已准备好。');
  }else if(a==='copy-link'){
    const link=location.href.split('#')[0]+'#/home';navigator.clipboard?.writeText(link).then(()=>toast('链接已复制，可以收藏或发给家人。')).catch(()=>toast('请在浏览器菜单中收藏这个网页。'));
    if(!navigator.clipboard)toast('请在浏览器菜单中收藏这个网页。');
  }
});
let swipe=null;
document.addEventListener('touchstart',event=>{
  swipe=null;
  if(currentView.type!=='lesson'||currentView.lookup||event.touches.length!==1||
    !event.target.closest('.word-card')||event.target.closest('a,button,input,summary'))return;
  const finger=event.touches[0];
  if(finger.clientX>24&&finger.clientX<innerWidth-24)swipe={x:finger.clientX,y:finger.clientY,view:currentView};
},{passive:true});
document.addEventListener('touchend',event=>{
  const start=swipe;swipe=null;
  if(!start||start.view!==currentView||event.touches.length)return;
  const finger=event.changedTouches[0],dx=finger.clientX-start.x;
  if(Math.abs(dx)<64||Math.abs(dx)<2*Math.abs(finger.clientY-start.y))return;
  const d=days.get(currentView.day),idx=currentView.index+(dx<0?1:-1);
  if(idx>=0&&idx<d.entryIds.length)routeTo(lessonHash(d,idx));
},{passive:true});
document.addEventListener('input',event=>{
  if(event.target.id==='word-search')searchResults(event.target.value);
  else if(event.target.matches('[data-rate-slider]') && data && (LOCAL_MODE || account))setPlaybackRate(event.target.value);
});
document.addEventListener('submit',event=>{if(event.target.id==='day-jump'){event.preventDefault();const n=Number($('#jump-number').value);if(days.has(n))routeTo(lessonHash(days.get(n)));else toast(`请输入 Day 1 到 Day ${data.days.length}。`);}});
document.addEventListener('change',async event=>{
  const el=event.target;
  if(el.id==='review-week')selectReview('week',Number(el.value));
  else if(el.id==='review-month')selectReview('month',Number(el.value));
  else if(el.id==='hide-english'){hideEnglish=el.checked;revealed.clear();renderRoute();}
  else if(el.id==='set-accent')setAccent(el.value);
  else if(el.matches('[data-rate-slider]') && data && (LOCAL_MODE || account))setPlaybackRate(el.value);
  else if(el.id==='set-gap'){state.gap=Number(el.value);persist();}
  else if(el.id==='import-records'&&el.files[0]){
    try{
      if(el.files[0].size>1500000)throw Error('File too large');
      const imported=JSON.parse(await el.files[0].text());if(imported.format!=='listening-station-v1'||!COURSE_INFO.some(c=>c.id===imported.collection))throw Error('Format mismatch');
      const s=imported.state,valid={};if(!s||typeof s.status!=='object')throw Error('Missing state');
      for(const [id,value]of Object.entries(s.status))if(validWordId(id)&&['learned','practice'].includes(value))valid[id]=value;
      const changes={...valid};state.status={...state.status,...valid};for(const c of COURSE_INFO){const pos=s.positions?.[c.id]||(c.id===imported.collection?{lastDay:s.lastDay,lastIndex:s.lastIndex}:null);if(pos&&Number.isInteger(pos.lastDay)&&Number.isInteger(pos.lastIndex)&&pos.lastDay>=1&&pos.lastDay<=COURSE_LIMITS[c.id].days&&pos.lastIndex>=0&&pos.lastIndex<=COURSE_LIMITS[c.id].index){state.positions[c.id]=changes[positionField(c.id)]={lastDay:pos.lastDay,lastIndex:pos.lastIndex};}}syncPositionToState();
      const additions=Object.fromEntries(Object.entries(imported.drills||{}).filter(([k,v])=>validDrill(k,v)&&!drillSync.fields[k]));
      const signed=!LOCAL_MODE||restoreLocalCheckins(imported.checkins);
      if(LOCAL_MODE)checkinBoard=null;
      const drillsSaved=drillSync.changeMany(additions);
      const saved=persist(changes);renderRoute();
      toast(!signed||!saved||drillsSaved===false ? '浏览器未能保存全部记录，请保留原备份。':'记录已恢复，并保留了本机已有标记。');
    }catch{toast('这份文件不是本手册的学习记录，请重新选择。');}
  }
});
window.addEventListener('hashchange',event=>{
  if(drills?.hasUnsubmitted&&!window.confirm('这一组还没交卷，离开会清除本组作答和录音。已交的分组不会丢失。确定离开吗？')){
    history.replaceState(null,'',event.oldURL);
    return;
  }
  renderRoute();
});
window.addEventListener('beforeunload',event=>{
  if(drills?.hasUnsubmitted){event.preventDefault();event.returnValue=true;}
});
window.addEventListener('pagehide',()=>{player?.stop();drills?.pause();});
function updateSyncMessage(message){
  syncMessage=message;
  const el=$('#sync-status');if(el)el.textContent=message;
}
function setAuthChrome(loggedIn){
  document.body.classList.toggle('signed-out',!loggedIn);
  $$('.desktop-nav,.mobile-nav,.header-search').forEach(el=>el.hidden=!loggedIn);
}
function showLogin(message=''){
  initialized=false;routeId++;document.body.classList.remove('learning-word');
  document.title='听听学堂 · 登录';
  drills?.dispose();drills=null;drillSync?.stop();drillSync=null;
  player?.stop();setAuthChrome(false);currentView={type:'login'};
  $('#main').innerHTML=`<section class="login-card panel"><span class="login-mark">${I('headphones')}</span><div class="eyebrow">欢迎回到听听学堂</div><h1>登录，接着学。</h1><p class="login-description">用姓名拼音和六位学习码登录，换一台设备，也能找回学习记录。</p><form id="login-form"><label for="login-name">姓名拼音</label><input id="login-name" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="请输入姓名拼音" maxlength="40" required><label for="login-code">六位学习码</label><input id="login-code" name="password" type="password" inputmode="numeric" autocomplete="current-password" placeholder="请输入六位学习码" minlength="6" maxlength="6" pattern="[0-9]{6}" required><p id="login-error" class="login-error" role="alert">${esc(message)}</p><button class="btn primary wide" type="submit">登录并继续学习${I('arrow')}</button></form><p class="login-note">这台设备会记住登录 30 天。使用家长提供的原六位数字即可。</p><p class="login-note"><a class="btn secondary wide" href="${esc(learningModeUrl(true))}">暂时免登录学习</a><br>免登录时，记录保存在这台设备上；登录后可同步到账号。</p></section>`;
  try{$('#login-name').value=localStorage.getItem('listening-username')||'';}catch{}
  $('#login-form').addEventListener('submit',async event=>{
    event.preventDefault();const form=event.currentTarget,button=$('button',form);button.disabled=true;button.textContent='正在登录…';
    const username=$('#login-name').value.trim().toLowerCase(),password=$('#login-code').value;
    $('#login-error').textContent='';
    try{
      const {ticket}=await api('/api/login-ticket',{method:'POST',body:JSON.stringify({username,password})});
      const {proof}=await api('/auth/login',{method:'POST',body:JSON.stringify({username,password,ticket})});
      const user=await api('/api/login-complete',{method:'POST',body:JSON.stringify({proof})});
      $('#login-code').value='';try{localStorage.setItem('listening-username',username);}catch{}
      await signedIn(user);
    }catch(e){$('#login-error').textContent=e.message;$('#login-code').value='';button.disabled=false;button.innerHTML=`登录并继续学习${I('arrow')}`;}
  });
}
async function api(url,options={}){
  if(LOCAL_MODE)throw Error('本机学习模式暂未启用云端服务。');
  const response=await fetch(url,{...options,credentials:'same-origin',cache:'no-store',headers:{[options.method?'Content-Type':'Accept']:'application/json',...(account&&options.method?{'X-CSRF-Token':account.csrf}:{}),...options.headers}});
  let result;try{result=await response.json();}catch{throw Error('登录服务未启动，请联系家长完成部署。');}
  if(!response.ok){
    if(response.status===401&&account){
      account=null;authGeneration++;recordSync?.stop();
      if(drills?.hasUnsubmitted||drills?.view==='result'){
        // Continue only in this user's existing local queue until navigation.
        drillSync.localOnly=true;
        drillSync.message='登录已过期，本轮先保存在本机。请在离开后重新登录同步。';
        toast(drillSync.message);
      }else showLogin('登录已过期，请重新登录。');
    }
    throw Object.assign(new Error(result.error||'网络暂时无法连接，请稍后再试。'),{status:response.status});
  }
  return result;
}
async function signedIn(user){
  initialized=false;account=user;const generation=++authGeneration;setAuthChrome(true);
  $('#main').innerHTML='<div class="loading"><span class="spinner"></span><p>正在找回你的学习记录…</p></div>';
  recordSync?.stop();
  recordSync=new ProgressSync({api,apply:fields=>{
    if(generation!==authGeneration||!account)return;
    applyProgressFields(fields);
  },notify:updateSyncMessage});
  const legacy=structuredClone(state);await Promise.all([recordSync.start(legacy),startDrillSync()]);
  if(generation!==authGeneration||!account)return;
  initialized=true;if(data)reviewWeek=safeDay().week;renderRoute();
}
async function startLocalRecords(){
  recordSync?.stop();
  recordSync=new ProgressSync({localOnly:true,api,apply:fields=>{
    applyProgressFields(fields);
  },notify:updateSyncMessage});
  await Promise.all([recordSync.start(structuredClone(state)),startDrillSync()]);
  setAuthChrome(true);initialized=true;if(data)reviewWeek=safeDay().week;renderRoute();
}
async function restoreSession(){
  if(LOCAL_MODE)return startLocalRecords();
  try{await signedIn(await api('/api/session'));}
  catch(e){showLogin(e.status===401?'':e.message);}
}
async function logout(){
  await Promise.all([recordSync?.flush(),drillSync?.flush()]);
  if(!account)return;
  try{await api('/api/logout',{method:'POST',body:'{}'});}
  catch(e){toast('暂时无法退出，请联网后再试。');return;}
  recordSync?.stop();recordSync=null;account=null;authGeneration++;showLogin();
}
async function syncAll(){
  if(account)await Promise.all([recordSync,drillSync].map(async s=>{await s?.flush();await s?.pull();}));
}
window.addEventListener('online',syncAll);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){refreshPlan();syncAll();}});
setInterval(()=>{if(document.visibilityState==='visible')refreshPlan();},60000);
window.addEventListener('pagehide',()=>{for(const s of [recordSync,drillSync])s?.flush({keepalive:true});});
setInterval(()=>{if(account&&document.visibilityState==='visible'){recordSync?.pull();drillSync?.pull();}},65000);

// The login page and unrelated courses should never depend on all twelve JSON files.
function loadCourse(id){
  if(loadingCourses.has(id))return loadingCourses.get(id);
  const meta=COURSE_INFO.find(c=>c.id===id);
  const promise=courseAssets(meta).then(([collection,manifest])=>{
    for(const day of collection.days)day.courseId=id;
    for(const entry of [...collection.entries,...audioEntries(collection)]){
      entry.courseId=id;entries.set(entry.id,entry);
    }
    Object.assign(audioMap.entries,manifest.entries);
    courseData.set(id,collection);
  }).finally(()=>loadingCourses.delete(id));
  loadingCourses.set(id,promise);
  return promise;
}
function init(){
  state.status=Object.fromEntries(Object.entries(state.status).filter(([id,s])=>validWordId(id)&&['practice','learned'].includes(s)));
  player=new ClipPlayer();
  if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});
  restoreSession().catch(()=>{
    $('#main').innerHTML='<div class="empty"><h2>暂时无法打开学习记录</h2><button class="btn primary" id="retry-load">再试一次</button></div>';
    $('#retry-load').addEventListener('click',()=>location.reload());
  });
}
init();
