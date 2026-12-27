import {Voice} from './voice.js';
import {useSpellingPad,padMarkup,mountPad} from './spelling-pad.js';
import {shuffleReview} from './review.js';
import {compareRound,phonemeRound} from './speech-round.js';
import {gradeDay,notebook,promptText,PASS} from './grading.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svg=path=>'<svg viewBox="0 0 24 24" aria-hidden="true">'+path+'</svg>';
const mic=svg('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>');
const speaker=svg('<path d="M4 9h4l5-4v14l-5-4H4zM17 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/>');
const book=svg('<path d="M4 19V5a2 2 0 0 1 2-2h14v18H6a2 2 0 0 1 0-4h14M9 3v14m4-9h3"/>');
const pencil=svg('<path d="m4 15 12-12 5 5-12 12-6 1 1-6Zm10-10 5 5M4 15l5 5"/>');
const names={dictation:'每日听写',reading:'开口读'};
const modeLabel=mode=>mode==='dictation'?'默写':'朗读';
const btn=(action,label,style='secondary',attrs='')=>'<button type="button" data-drill="'+action+'" class="btn '+style+'" '+attrs+'>'+label+'</button>';
const panelLink=(url,icon,title,sub)=>'<a href="'+url+'"><span>'+icon+'</span><div><strong>'+title+'</strong><small>'+sub+'</small></div></a>';

export function drillLinks(day,href,heading){
  const path='drill/'+day.id+'/';
  return '<section class="drill-links" aria-label="课后练习">'+(heading?'<h3>'+esc(heading)+'</h3>':'')+
    '<div>'+panelLink(href(path+'dictation'),pencil,'每日听写','先朗读再默写')+
    panelLink(href(path+'reading'),mic,'开口读','看中文读英文')+
    panelLink(href('mistakes'),book,'错题本','订正与复练')+'</div></section>';
}
const date=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
const tab=(label,active,attr)=>'<button type="button" '+attr+' aria-pressed="'+active+'">'+label+'</button>';

export class Drills {
  constructor({root,course,day,reviewGroup,mode,notebookView,href,clips,sync,accent,rate,toast,label,local,onGraded}){
    Object.assign(this,{root,course,day,reviewGroup,href,clips,sync,accent,rate,toast,label,local,onGraded});
    this.accent=accent==='uk'?'uk':'us';
    this.mode=mode==='reading'?'reading':'dictation';
    this.touchPad=useSpellingPad();
    this.entries=new Map(course.entries.map(e=>[e.id,e]));
    this.audio=new Audio();
    this.audio.onerror=()=>{if(!this.disposed){this.toast('示范音频暂时无法播放，联网后再试。');}};
    this.voice=new Voice(message=>{this.message=message;this.draw();});
    this.live=()=>{if(document.hidden)this.pause();};
    document.addEventListener('visibilitychange',this.live);
    root.addEventListener('click',event=>this.action(event));
    root.addEventListener('submit',event=>{event.preventDefault();this.next();});
    root.addEventListener('change',event=>{
      if(event.target.matches('[data-question]')&&this.view==='quiz'&&!this.busy)this.goto(Number(event.target.value));
    });
    root.addEventListener('input',event=>{
      if(!this.touchPad&&event.target.id==='spelling')this.writeAnswer(event.target.value);
    });
    if(notebookView)this.showBook();
    else this.begin((reviewGroup||day).entryIds.map(id=>this.entries.get(id)),this.mode,false);
  }
  pause(){
    this.stopAudio();
    if(['recording','request','processing'].includes(this.voice.phase)){
      this.voice.reset();this.message='这次录音已取消，准备好再读。';this.draw();
    }
  }
  dispose(){
    this.disposed=true;this.job?.abort();this.takes?.fill(null);
    document.removeEventListener('visibilitychange',this.live);
    this.stopAudio();this.voice.destroy();
  }
  refresh(){
    if(!this.disposed&&this.view==='book')this.draw();
  }
  begin(list,mode,retry,repeat=false){
    if(!list.length)return;
    this.takes?.fill(null);
    if(this.reviewGroup&&!this.reviewGroup.fixedOrder&&!retry)list=shuffleReview(list);
    this.mode=mode;this.view='quiz';this.retry=retry;this.repeat=repeat;this.resultHeader='';
    this.combined=mode==='dictation'&&!retry;
    this.list=list;
    this.answers=list.map(()=>null);
    this.takes=list.map(()=>null);
    this.method='light';this.failure='';this.rounds=null;
    this.goto(0);this.scroll();
  }
  get accentLabel(){return this.accent==='uk'?'英式':'美式';}
  get writing(){return this.mode==='dictation';}
  get oral(){return this.combined||!this.writing;}
  get busy(){return this.view==='marking'||this.voice.phase!=='ready';}
  get hasUnsubmitted(){
    return !this.disposed&&(this.view==='marking'||this.view==='quiz'&&(
      ['recording','processing'].includes(this.voice.phase)||
      this.takes.some(Boolean)||this.answers.some(text=>text?.trim())
    ));
  }
  canWrite(i){return this.writing&&(!this.oral||!!this.takes[i]);}
  writeAnswer(text){
    if(this.view!=='quiz'||this.confirm||this.busy||!this.canWrite(this.index))return;
    this.answers[this.index]=text;
    this.updateDots();
  }
  answered(i){
    return this.writing?!!this.answers[i]?.trim():!!this.takes[i];
  }
  goto(i){
    if(i<0||i>=this.list.length)return;
    this.stopAudio();this.voice.reset();
    this.index=i;this.message='';this.confirm=false;this.failure='';
    this.draw();
    if(this.canWrite(i))this.focusInput();
  }
  focusInput(){
    const field=this.root.querySelector('#spelling');
    field?.focus({preventScroll:true});
    if(!field||!this.touchPad)return;
    requestAnimationFrame(()=>{
      if(!field.isConnected)return;
      const card=field.closest('.drill-card');
      const bottom=document.querySelector('.mobile-nav')?.getBoundingClientRect().top||innerHeight;
      const end=card.getBoundingClientRect().bottom;
      const start=card.querySelector('.prompt').getBoundingClientRect().top;
      if(start<0)window.scrollBy(0,start-6);
      else if(end>bottom-10)window.scrollBy(0,Math.min(start-6,end-bottom+10));
    });
  }
  stopAudio(){
    this.playToken=(this.playToken||0)+1;
    this.voice.stopReplay();this.audio.pause();
  }
  play(e){
    this.stopAudio();
    const clip=this.clips[e.id]?.[this.accent]?.word;
    if(!clip){this.toast('没有找到这条示范音频。');return;}
    const token=this.playToken;
    this.audio.src=clip.src;this.audio.playbackRate=this.rate;
    this.audio.play().catch(error=>{
      if(this.playToken===token&&!this.disposed&&error.name!=='AbortError')this.toast('请检查网络，再点一次播放。');
    });
  }
  next(skip=false){
    if(this.view!=='quiz'||this.busy||this.confirm)return;
    if(this.writing&&!this.canWrite(this.index))return;
    if(!skip&&!this.answered(this.index)){
      this.toast(this.writing?'先写下英文，或选择“不会写”。':'请先读一遍，或选择跳过。');return;
    }
    if(skip&&this.writing)this.answers[this.index]='';
    if(this.index+1<this.list.length)return this.goto(this.index+1);
    if(this.requireMissing())return;
    this.stopAudio();this.voice.reset();
    this.confirm=true;this.draw();this.scroll();
  }
  requireMissing(){
    if(!this.combined)return false;
    // A jump to the final word must not bypass earlier prompts.
    const missing=this.list.findIndex((_,i)=>!this.takes[i]||this.answers[i]===null);
    if(missing<0)return false;
    this.goto(missing);this.toast('请先完成第 '+(missing+1)+' 题。');
    return true;
  }
  async submit(){
    if(this.view!=='quiz'||!this.confirm||this.busy||this.requireMissing())return;
    this.view='marking';this.stopAudio();this.voice.reset();
    const job=this.job=new AbortController();
    this.message='正在批改，请稍候…';this.draw();
    let scores=this.list.map(()=>null);
    try{
      if(this.oral&&this.takes.some(Boolean)){
        if(this.method==='phones'){
          scores=await phonemeRound(this.list,this.takes,job.signal,message=>{
            if(!job.signal.aborted){this.message=message;this.draw();}
          });
        }else{
          const timer=setTimeout(()=>job.abort(),30000+this.list.length*1200);
          try{scores=await compareRound(this.list,this.takes,this.clips,this.accent,job.signal,undefined,n=>{
            if(!job.signal.aborted){this.message='正在核对朗读 · '+n+' / '+this.list.length;this.draw();}
          });}
          finally{clearTimeout(timer);}
        }
      }
    }catch{
      if(this.disposed||job!==this.job)return;
      job.abort();
      this.failure=this.method==='phones'?'音素评分暂时不可用，可切换到轻量评分。':'示范音频暂时无法读取，请联网重试。';
      this.view='quiz';this.draw();return;
    }
    if(this.disposed||job.signal.aborted)return;
    this.job=null;
    this.before={...this.sync.fields};
    this.scores=scores;
    const {rounds,changes}=this.grade();
    this.rounds=rounds;
    this.sync.changeMany(changes);
    this.saved={...this.sync.fields};
    this.view='result';
    // Only a submission advances a group. Repainting or discarding a score
    // must keep the existing navigation without marking the group again.
    if(this.onGraded){
      const {list,retry,repeat,reviewGroup}=this;
      try{
        const header=this.onGraded({rounds,list,retry,repeat,reviewGroup,changes});
        this.resultHeader=typeof header==='string'?header:'';
      }catch{
        this.toast('本次成绩已生成，练习进度更新失败。');
      }
    }
    this.draw();this.scroll();
  }
  grade(){
    return gradeDay(this.list,this.writing?this.answers:null,this.oral?this.scores:null,this.before,
      Date.now(),this.reviewGroup?.type==='smart'&&!this.retry&&!this.repeat);
  }
  discard(i){
    if(this.view!=='result'||this.rounds.reading?.rows[i]?.ok!==false)return;
    const key='s:'+this.list[i].id;
    const saved=this.saved[key],current=this.sync.fields[key];
    if(saved?.clock!==current?.clock||saved?.actor!==current?.actor){
      return this.toast('这个词已有新记录，已保留最新一次练习。');
    }
    this.sync.changeMany({[key]:this.before[key]?.value??null});
    this.scores[i]=null;
    this.rounds=this.grade().rounds;
    this.draw();this.toast('本次朗读不计分，已保留之前的记录。');
  }
  showBook(){
    this.stopAudio();this.voice.reset();this.takes?.fill(null);this.view='book';
    this.corrected=false;this.draw();this.scroll();
  }
  scroll(){
    window.scrollTo({top:0,behavior:'instant'});
    this.root.querySelector('h1')?.focus({preventScroll:true});
  }
  updateDots(){
    this.root.querySelectorAll('[data-drill="jump"]').forEach(b=>{
      const i=Number(b.dataset.index);
      b.classList.toggle('done',this.answered(i)&&(!this.oral||!!this.takes[i]));
    });
  }
  action(event){
    const el=event.target.closest('[data-drill]');
    if(!el||el.disabled||this.disposed)return;
    const cmd=el.dataset.drill;
    if(this.busy&&!['finish','cancel'].includes(cmd))return;
    if(cmd==='finish')return this.voice.finish();
    if(cmd==='cancel'){
      if(this.view==='marking'){
        this.job.abort();this.job=null;this.view='quiz';this.failure='已取消批改，答案还在。';
      }else{
        this.voice.reset();this.message='录音已取消，可以再试。';
      }
      this.draw();return;
    }
    if(cmd==='sample')return this.play(this.entries.get(el.dataset.id));
    if(cmd==='listen-own'&&this.view==='result'){
      this.stopAudio();this.voice.play(this.takes[Number(el.dataset.index)]);return;
    }
    if(cmd==='again')return this.begin(this.list,this.mode,this.retry,true);
    if(cmd==='discard')return this.discard(Number(el.dataset.index));
    if(cmd==='missed'){
      const mode=el.dataset.mode;
      return this.begin(this.rounds[mode].missed.map(r=>r.entry),mode,true);
    }
    if(cmd==='book'){
      if(el.hash===location.hash){event.preventDefault();this.mode=el.dataset.mode;this.showBook();}
      return;
    }
    if(cmd==='filter'){this.corrected=!this.corrected;this.draw();return;}
    if(cmd==='review')return this.begin(this.items.slice(0,5).map(r=>r.entry),this.mode,true);
    if(cmd==='single')return this.begin([this.entries.get(el.dataset.id)],this.mode,true);
    if(this.view!=='quiz')return;
    const i=this.index;
    switch(cmd){
      case 'next':this.next();break;
      case 'skip':this.next(true);break;
      case 'prev':this.goto(i-1);break;
      case 'jump':this.goto(Number(el.dataset.index));break;
      case 'submit':this.submit();break;
      case 'check':{
        const missing=this.list.findIndex((_,n)=>!this.answered(n)||this.oral&&!this.takes[n]);
        this.goto(Math.max(0,missing));break;
      }
      case 'method':this.method=el.dataset.method;this.draw();break;
      case 'mic':
        this.stopAudio();
        this.voice.start(pcm=>{
          this.takes[i]=pcm;this.message='';
          this.draw();
          if(this.writing)this.focusInput();
        });
        break;
      case 'replay':this.stopAudio();this.voice.play(this.takes[i]);break;
    }
  }
  draw(){
    if(this.disposed)return;
    const {view}=this;
    const name=this.retry?(this.writing?'默写复练':'朗读复练'):this.reviewGroup?.title||names[this.mode];
    const title=view==='book'?'错题本':name+(view==='result'?' · 本次成绩':'');
    const sub=this.label+(view==='book'?'':this.retry?' · 复练':this.reviewGroup?' · '+this.reviewGroup.period:' · Day '+this.day.id+' · '+this.day.date);
    const marking='<section class="panel drill-card"><span class="spinner"></span><p class="voice-status" role="status">'+esc(this.message)+'</p><div class="drill-actions">'+btn('cancel','返回检查')+'</div></section>';
    this.root.innerHTML='<section class="drills"><div class="drill-title"><div><h1 tabindex="-1">'+title+'</h1><p>'+sub+'</p></div>'+
      (view==='quiz'&&!this.confirm?'<span class="pill">第 '+(this.index+1)+' / '+this.list.length+' 题</span>':'')+'</div>'+
      (view==='quiz'?this.quiz():view==='book'?this.book():view==='marking'?marking:this.result())+'</section>';
    if(view==='quiz'){
      this.updateDots();
      if(this.touchPad)mountPad(this.root,this.answers[this.index],text=>this.writeAnswer(text),()=>this.next());
    }
  }
  quiz(){
    const {list,index,answers}=this;
    const busy=this.busy?'disabled':'',write=this.canWrite(index);
    const start=list.length>10?Math.min(Math.max(0,index-2),list.length-5):0;
    const steps='<nav class="question-dots" aria-label="选择题号">'+list.slice(start,start+(list.length>10?5:10)).map((_,n)=>{
      const i=start+n;
      return '<button type="button" data-index="'+i+'" data-drill="jump" aria-label="第 '+(i+1)+' 题" '+busy+(index===i?' aria-current="step"':'')+'>'+(i+1)+'</button>';
    }).join('')+(list.length>10?'<select aria-label="跳到题号" data-question '+busy+'>'+list.map((_,i)=>
      '<option value="'+i+'" '+(i===index?'selected':'')+'>第 '+(i+1)+' 题'+(i===index?'':(this.takes[i]?' · 已读':'')+(answers[i]?.trim()?' · 已写':''))+'</option>').join('')+'</select>':'')+'</nav>';
    if(this.confirm)return this.review(steps);
    const label=this.combined?'第 2 步 · 默写英文':'默写英文';
    const field=this.touchPad?padMarkup(label,this.busy):
      '<form autocomplete="off"><label for="spelling">'+label+'</label><input id="spelling" type="text" lang="en" dir="ltr" placeholder="在这里输入" maxlength="40" spellcheck="false" autocorrect="off" autocapitalize="off" autocomplete="off" enterkeyhint="next" '+busy+' value="'+esc(answers[index])+'"></form>';
    const hint=this.combined?'看中文，先读出英文，再默写':this.oral?'看中文，读出英文':'看中文，默写英文';
    const next=index===list.length-1?'交卷前检查':'下一题';
    const demo=!this.writing&&!this.busy?'<div class="drill-actions">'+btn('sample',speaker+'听'+this.accentLabel+'示范','ghost','data-id="'+list[index].id+'"')+'</div>':'';
    return '<section class="panel drill-card'+(write&&this.touchPad?' pad-open':'')+'">'+steps+'<div class="prompt"><small>'+hint+'</small><h2>'+esc(promptText(list[index]))+'</h2></div>'+
      (this.oral?this.recorder():'')+demo+(write?field:'')+
      (this.combined&&!write&&index===0?'':'<div class="drill-bottom">'+btn('prev','上一题','secondary',busy+(index===0?' disabled':''))+
      (this.combined&&!write?'':
        ((this.writing||!this.takes[index])?btn('skip',this.writing?'不会写':'跳过','ghost',busy):'')+
        btn('next',next,'primary',busy+(!this.writing&&!this.takes[index]?' disabled':'')))+'</div>')+'</section>'+
      '<p class="drill-hint">交卷后统一评分。'+(this.oral?'录音可在成绩页回听，离开后清除。':this.touchPad?'用左右箭头移动光标。':'按回车进入下一题。')+'</p>';
  }
  recorder(){
    const {voice,index}=this,recorded=!!this.takes[index];
    const status='<p class="voice-status" role="status">'+esc(this.message)+'</p>';
    if(!voice.supported)return '<p class="drill-hint">当前设备无法录音。请用新版浏览器通过 HTTPS 打开，允许麦克风后再试。</p>';
    if(this.busy)return '<div class="drill-actions">'+(voice.phase==='recording'?btn('finish',mic+'读完了','primary listening'):'<span class="spinner"></span>')+
      btn('cancel','取消')+'</div>'+status;
    return (recorded?'<p class="voice-status" role="status">已录好'+(this.combined?'，请默写':'')+'</p>':'')+
      '<div class="drill-actions">'+btn('mic',mic+(recorded?'重读':this.combined?'第 1 步 · 开始朗读':'开始朗读'),recorded?'secondary':'primary')+
      (recorded?btn('replay',speaker+'听自己读'):'')+'</div>'+status;
  }
  review(steps){
    const n=this.list.length,spoken=this.takes.filter(Boolean).length,written=this.answers.filter(s=>s?.trim()).length;
    const advanced=!!(window.WebAssembly&&window.Worker);
    const method=(id,text)=>tab(text,this.method===id,'data-drill="method" data-method="'+id+'"');
    return '<section class="panel drill-card">'+steps+'<h2>交卷前检查</h2><div class="review-counts">'+
      (this.oral?'<p>已朗读 '+spoken+' / '+n+'</p>':'')+(this.writing?'<p>已默写 '+written+' / '+n+'</p>':'')+'</div>'+
      (this.oral&&spoken<n?'<p>未录音的 '+(n-spoken)+' 题不计朗读分。</p>':'')+
      (this.writing&&written<n?'<p class="retry">空白的 '+(n-written)+' 题会记入默写错题本。</p>':'')+
      (this.oral&&spoken?'<div class="grading-method">'+(advanced?'<div class="drill-toggle">'+method('light','轻量评分')+method('phones','音素评分')+'</div>':'')+
        '<p class="drill-hint">'+(this.method==='phones'?'首次下载约 82 MB，之后优先用本机缓存。对照英美音标，建议用 Wi-Fi。':
        '比较录音和'+this.accentLabel+'示范的相似度，只用本组单词音频，无需下载模型。')+'</p></div>':'')+
      (this.failure?'<p class="retry" role="alert">'+esc(this.failure)+'</p>':'')+
      '<div class="drill-actions">'+btn('check','回去检查')+btn('submit','确认交卷','primary')+'</div></section>';
  }
  result(){
    const {rounds,list}=this;
    const score=([mode,r])=>{
      const name=modeLabel(mode);
      const text=r.score===null?'未评分':r.score+' 分';
      return '<section><h3>'+name+'</h3><strong>'+text+'</strong><p>通过 '+(r.count-r.missed.length)+' / '+r.count+' 题'+
        (r.count<list.length?' · '+(list.length-r.count)+' 题未计分':'')+'</p></section>';
    };
    const actions=Object.entries(rounds).map(([mode,r])=>r.missed.length?btn('missed','复练'+modeLabel(mode)+'错词 · '+r.missed.length,'primary','data-mode="'+mode+'"'):'').join('');
    const toBook=Object.keys(rounds).map(mode=>'<a data-drill="book" data-mode="'+mode+'" class="btn secondary" href="'+this.href('mistakes/'+mode)+'">'+modeLabel(mode)+'错题本</a>').join('');
    const summary='<section class="panel drill-report"><div class="day-scores">'+Object.entries(rounds).reverse().map(score).join('')+'</div>'+
      (rounds.reading?'<p class="score-note">'+(this.method==='light'?'朗读按示范音频相似度估算':'朗读按音素匹配度估算')+'，'+PASS+' 分起通过。未听清不计分，误判可在下方取消。</p>':'')+
      '<div class="drill-actions">'+actions+btn('again','再来一轮',actions?'secondary':'primary')+toBook+'</div></section>';
    return (this.resultHeader||'')+summary+(this.takes.some(Boolean)?'<p class="drill-hint">录音仅在本机回放。离开本页或开始下一轮后，录音会清除。</p>':'')+
      '<div class="drill-list result-rows">'+list.map((e,i)=>{
      const s=rounds.reading?.rows[i],d=rounds.dictation?.rows[i];
      const spoken=s?'<div class="'+(s.ok===false?'retry':'')+'">朗读 · '+(s.score===null?'未评分':s.score+' 分')+
        (s.ok===false?btn('discard','识别有误，不计分','ghost','data-index="'+i+'"'):'')+'</div>':'';
      const written=d?'<div class="'+(d.ok?'':'retry')+'">我的默写 · <bdi class="my-answer" lang="en">'+
        (d.answer?.trim()?esc(d.answer):'（空白）')+'</bdi> · '+(d.ok?'正确':'需订正')+'</div>':'';
      const own=this.takes[i]?btn('listen-own',mic+'我的录音','secondary','data-index="'+i+'" aria-label="回听第 '+(i+1)+' 题我的录音"'):'';
      const demo=btn('sample',speaker+this.accentLabel+'示范','secondary','data-id="'+e.id+'" aria-label="听 '+esc(e.word)+' 的'+this.accentLabel+'示范"');
      return '<article><span class="row-no">'+(i+1)+'</span>'+this.word(e)+'<div class="row-grade">'+written+spoken+'</div>'+
        '<div class="result-audio">'+own+demo+'</div></article>';
    }).join('')+'</div>'+this.syncNote();
  }
  syncNote(){return '<p class="drill-hint" id="drill-sync" role="status">'+esc(this.sync?.storageError||(this.local?'本机学习模式 · 练习记录仅保存在此设备。':this.sync.message))+'</p>';}
  word(e){
    return '<div class="drill-word"><strong lang="en">'+esc(e.word)+'</strong><small>'+esc(e.meaning)+' · Day '+e.day+'</small></div>';
  }
  sample(e){
    return btn('sample',speaker,'secondary sample','data-id="'+e.id+'" aria-label="听 '+esc(e.word)+' 的'+this.accentLabel+'读音"');
  }
  book(){
    const {entries,mode,corrected}=this,words=[...entries.values()];
    const items=this.items=notebook(words,this.sync.fields,mode,corrected);
    const tabs=['dictation','reading'].map(m=>'<a href="'+this.href('mistakes/'+m)+'" '+(m===mode?'aria-current="page"':'')+'>'+
      modeLabel(m)+' · '+notebook(words,this.sync.fields,m,corrected).length+'</a>').join('');
    const filter=['待复练','已订正'].map((name,i)=>tab(name,!!i===corrected,!!i===corrected?'disabled':'data-drill="filter"')).join('');
    return '<section class="panel drill-library"><div class="book-controls"><nav class="drill-toggle">'+tabs+'</nav><div class="drill-toggle">'+filter+'</div></div>'+
      (items.length?'<div class="book-controls"><p>'+items.length+' 个词 · 最近出错的排在前面</p>'+
        btn('review',items.length>5?'复练前 5 个词':'复练这 '+items.length+' 个词','primary')+'</div><div class="drill-list">'+items.map(({entry:e,record:r})=>{
          const last=mode==='dictation'?'上次错拼 '+esc(r.spelling||'（空白或未保留）'):'最近得分 '+r.score;
          return '<article>'+this.word(e)+'<div class="row-grade">'+last+'<small>'+date(r.lastMiss)+' · 累计 '+r.misses+' 次</small></div>'+
            this.sample(e)+btn('single','再练','secondary','data-id="'+e.id+'"')+'</article>';
        }).join('')+'</div>':
        '<div class="drill-empty">'+book+'<h2>'+(corrected?'还没有已订正的词':'暂时没有待复练的词')+'</h2><p>在同一项练习里答对后，错词会移到“已订正”。</p>'+
        '<a class="btn primary" href="'+this.href('drill/'+this.day.id+'/'+mode)+'">练习 Day '+this.day.id+' 的词</a></div>')+
      '</section>'+this.syncNote();
  }
}
