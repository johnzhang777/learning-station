import {Voice} from './voice.js';
import {gradeRound,recordRound,notebook,promptText,PASS} from './grading.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const svg=path=>'<svg viewBox="0 0 24 24" aria-hidden="true">'+path+'</svg>';
const mic=svg('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>');
const speaker=svg('<path d="M4 9h4l5-4v14l-5-4H4zM17 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/>');
const book=svg('<path d="M4 19V5a2 2 0 0 1 2-2h14v18H6a2 2 0 0 1 0-4h14M9 3v14m4-9h3"/>');
const pencil=svg('<path d="m4 15 12-12 5 5-12 12-6 1 1-6Zm10-10 5 5M4 15l5 5"/>');
const names={dictation:'单词听写',reading:'开口读'};
const modeLabel=mode=>mode==='dictation'?'听写':'朗读';
const other=mode=>mode==='dictation'?'reading':'dictation';
const btn=(action,label,style='secondary',attrs='')=>'<button type="button" data-drill="'+action+'" class="btn '+style+'" '+attrs+'>'+label+'</button>';
const panelLink=(url,icon,title,sub)=>'<a href="'+url+'"><span>'+icon+'</span><div><strong>'+title+'</strong><small>'+sub+'</small></div></a>';

export function drillLinks(day,href,heading){
  const path='drill/'+day.id+'/';
  return '<section class="drill-links" aria-label="课后练习">'+(heading?'<h3>'+esc(heading)+'</h3>':'')+
    '<div>'+panelLink(href(path+'dictation'),pencil,'单词听写','听音写英文')+
    panelLink(href(path+'reading'),mic,'开口读','看中文读英文')+
    panelLink(href('mistakes'),book,'错题本','订正与复练')+'</div></section>';
}
const date=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
const tab=(label,active,attr)=>'<button type="button" '+attr+' aria-pressed="'+active+'">'+label+'</button>';

export class Drills {
  constructor({root,course,day,mode,notebookView,href,clips,sync,accent,rate,toast,label,local}){
    Object.assign(this,{root,course,day,href,clips,sync,accent,rate,toast,label,local});
    this.mode=mode==='reading'?'reading':'dictation';
    this.entries=new Map(course.entries.map(e=>[e.id,e]));
    this.audio=new Audio();
    this.audio.onended=()=>this.setPlaying(false);
    this.audio.onerror=()=>{if(!this.disposed){this.setPlaying(false);this.toast('示范音频暂时无法播放，联网后再试。');}};
    this.voice=new Voice(message=>{this.message=message;this.draw();});
    this.live=()=>{if(document.hidden)this.pause();};
    document.addEventListener('visibilitychange',this.live);
    root.addEventListener('click',event=>this.action(event));
    root.addEventListener('submit',event=>{event.preventDefault();this.next();});
    root.addEventListener('input',event=>{
      if(event.target.id==='spelling'){
        this.answers[this.index]=event.target.value;
        this.updateDots();
      }
    });
    if(notebookView)this.showBook();
    else this.begin(day.entryIds.map(id=>this.entries.get(id)),this.mode,false);
  }
  pause(){
    this.stopAudio();
    if(['recording','request'].includes(this.voice.phase)){
      this.voice.reset();this.message='这次录音已取消，准备好再读。';this.draw();
    }
  }
  dispose(){
    this.disposed=true;
    document.removeEventListener('visibilitychange',this.live);
    this.stopAudio();this.voice.destroy();
  }
  refresh(){
    if(!this.disposed&&this.view==='book')this.draw();
  }
  begin(list,mode,retry){
    if(!list.length)return;
    this.mode=mode;this.view='quiz';this.retry=retry;
    this.list=list;this.answers=Array(list.length).fill(null);
    window.scrollTo({top:0,behavior:'instant'});
    this.goto(0);
  }
  goto(i){
    if(i<0||i>=this.list.length)return;
    this.stopAudio();this.voice.reset();
    this.index=i;this.message='';this.reveal=false;this.confirm=false;
    this.draw();
    if(this.mode==='dictation'){
      this.root.querySelector('#spelling').focus({preventScroll:true});
      this.play(this.list[i],true);
    }
  }
  stopAudio(){
    this.playToken=(this.playToken||0)+1;
    this.voice.stopReplay();
    this.audio.pause();
    this.setPlaying(false);
  }
  setPlaying(playing){
    this.root.querySelector('[data-drill="listen"]')?.classList.toggle('sounding',playing);
  }
  play(e,auto=false){
    this.stopAudio();
    const clip=this.clips[e.id]?.[this.accent]?.word;
    if(!clip){this.toast('没有找到这条示范音频。');return;}
    const token=this.playToken;
    this.audio.src=clip.src;this.audio.playbackRate=this.rate;
    this.setPlaying(true);
    this.audio.play().catch(error=>{
      if(this.playToken!==token||this.disposed)return;
      this.setPlaying(false);
      if(auto&&error.name==='NotAllowedError')this.toast('点“听读音”开始播放。');
      else if(error.name!=='AbortError')this.toast('请检查网络，再点一次播放。');
    });
  }
  next(skip=false){
    if(this.view!=='quiz'||this.busy)return;
    if(!skip&&!this.answered(this.index)){
      this.toast(this.mode==='reading'?'请先读一遍，或选择跳过。':'请写下英文，或点“不会写”。');return;
    }
    if(skip)this.answers[this.index]=this.mode==='reading'?null:'';
    if(this.index+1<this.list.length)return this.goto(this.index+1);
    if(this.answers.some((_,i)=>!this.answered(i))){
      this.confirm=true;this.draw();return;
    }
    this.submit();
  }
  submit(){
    if(this.view!=='quiz'||this.busy)return;
    this.stopAudio();
    this.round=gradeRound(this.mode,this.list,this.answers);
    this.sync.changeMany(recordRound(this.mode,this.round,this.sync.fields));
    this.voice.reset();
    this.view='result';this.draw();this.scroll();
  }
  showBook(){
    this.stopAudio();this.voice.destroy();this.view='book';
    this.corrected=false;this.draw();this.scroll();
  }
  scroll(){
    window.scrollTo({top:0,behavior:'instant'});
    this.root.querySelector('h1')?.focus({preventScroll:true});
  }
  get busy(){return ['request','recording','scoring','loading'].includes(this.voice.phase);}
  answered(i){return this.mode==='dictation'?!!this.answers[i]?.trim():this.answers[i]!==null;}
  updateDots(){
    this.root.querySelectorAll('[data-index]').forEach((b,i)=>b.classList.toggle('done',this.answered(i)));
  }
  action(event){
    const el=event.target.closest('[data-drill]');
    if(!el||el.disabled||this.disposed)return;
    const cmd=el.dataset.drill;
    if(this.busy&&!['finish','cancel'].includes(cmd))return;
    if(cmd==='finish')return this.voice.finish();
    if(cmd==='cancel'){
      if(this.voice.phase==='loading')this.voice.destroy();
      else this.voice.reset();
      this.message='已取消，本次不计分。';this.draw();return;
    }
    if(cmd==='sample')return this.play(this.entries.get(el.dataset.id));
    if(cmd==='again')return this.begin(this.list,this.mode,this.retry);
    if(cmd==='other')return this.begin(this.list,other(this.mode),this.retry);
    if(cmd==='missed')return this.begin(this.round.missed.map(r=>r.entry),this.mode,true);
    if(cmd==='book'){
      if(el.hash===location.hash){event.preventDefault();this.showBook();}
      return;
    }
    if(cmd==='filter'){this.corrected=!this.corrected;this.draw();return;}
    if(cmd==='review')return this.begin(this.items.slice(0,5).map(r=>r.entry),this.mode,true);
    if(cmd==='single')return this.begin([this.entries.get(el.dataset.id)],this.mode,true);
    if(this.view!=='quiz')return;
    const e=this.list[this.index];
    switch(cmd){
      case 'next':this.next();break;
      case 'skip':this.next(true);break;
      case 'prev':this.goto(this.index-1);break;
      case 'jump':this.goto(Number(el.dataset.index));break;
      case 'submit':this.submit();break;
      case 'check':this.goto(this.answers.findIndex((_,i)=>!this.answered(i)));break;
      case 'listen':this.play(e);break;
      case 'accent':this.accent=el.dataset.accent;this.draw();this.play(e);break;
      case 'reveal':this.reveal=!this.reveal;this.draw();break;
      case 'load':this.stopAudio();this.voice.prepare();break;
      case 'mic':
        this.stopAudio();
        this.voice.start(score=>{
          this.message=score===null?'没听清，请靠近麦克风再读一次。未听清不计分。':
            score>=PASS?'读得清楚！可以继续下一题。':'听一听示范，再试一次吧。';
          if(score!==null)this.answers[this.index]=score;
          this.draw();
        },e);
        break;
      case 'discard':
        this.stopAudio();this.voice.reset();this.answers[this.index]=null;
        this.message='已取消这次分数。可以重读或跳过。';this.draw();break;
      case 'replay':this.stopAudio();this.voice.play();break;
    }
  }
  draw(){
    if(this.disposed)return;
    const {mode,view}=this;
    const title=view==='book'?'错题本':names[mode]+(view==='result'?' · 本次成绩':'');
    const sub=this.label+(view==='book'?'':this.retry?' · 复练':' · Day '+this.day.id+' · '+this.day.date);
    this.root.innerHTML='<section class="drills"><div class="drill-title"><div><h1 tabindex="-1">'+title+'</h1><p>'+sub+'</p></div>'+
      (view==='quiz'?'<span class="pill">第 '+(this.index+1)+' / '+this.list.length+' 题</span>':'')+'</div>'+
      (view==='quiz'?this.quiz():view==='book'?this.book():this.result())+'</section>';
    if(view==='quiz')this.updateDots();
  }
  quiz(){
    const {list,index,answers,mode,voice,accent}=this;
    const e=list[index],speak=mode==='reading',busy=this.busy?'disabled':'';
    const left=answers.filter((_,i)=>!this.answered(i)).length;
    const steps='<nav class="question-dots" aria-label="选择题号">'+list.map((_,i)=>
      '<button type="button" data-index="'+i+'" data-drill="jump" aria-label="第 '+(i+1)+' 题" '+busy+(index===i?' aria-current="step"':'')+'>'+(i+1)+'</button>').join('')+'</nav>';
    if(this.confirm)return '<section class="panel drill-card">'+steps+'<h2>还有 '+left+' 题'+(speak?'没评分':'没写')+'</h2><p>'+
      (speak?'未评分的词不计入总分，也不会记错。':'空着的词会记入听写错题本。')+'</p><div class="drill-actions">'+btn('check','回去看看','primary')+
      btn('submit',speak&&left===list.length?'结束本轮':'确认交卷')+'</div></section>';
    const listen='<div class="drill-actions">'+btn('listen',speaker+(speak?'听示范':'听读音'),'secondary listen',busy)+
      '<div class="drill-toggle" aria-label="示范口音">'+['uk','us'].map(a=>tab(a==='uk'?'英式':'美式',accent===a,'data-drill="accent" data-accent="'+a+'" '+busy)).join('')+'</div></div>';
    const field='<form autocomplete="off"><label for="spelling">写出你听到的英文</label><input id="spelling" type="text" lang="en" dir="ltr" placeholder="在这里输入" maxlength="40" spellcheck="false" autocorrect="off" autocapitalize="off" autocomplete="off" enterkeyhint="next" value="'+esc(answers[index])+'"></form>';
    const english=this.reveal?'<div class="drill-answer" lang="en">'+esc(e.word)+'</div><p>'+esc(accent==='uk'?e.ipaUK:e.ipaUS)+'</p>':'';
    const reveal=btn('reveal',this.reveal?'收起英文':'看看英文','ghost',busy);
    return '<section class="panel drill-card">'+steps+'<div class="prompt">'+
      '<small>'+(speak?'看中文，读出英文':'听读音，想一想')+'</small><h2>'+esc(promptText(e))+'</h2>'+english+'</div>'+
      (speak?this.recorder(voice)+listen+reveal:listen+field)+
      '<div class="drill-bottom">'+btn('prev','上一题','secondary',busy+(index===0?' disabled':''))+
      (!this.answered(index)||!speak?btn('skip',speak?'跳过':'不会写','ghost',busy):'')+
      btn('next',index===list.length-1?'交卷评分':'下一题','primary',busy)+'</div></section>'+
      '<p class="drill-hint">'+(speak?'取最后一次有效朗读，与英美音标对照，'+PASS+' 分起算通过。短词和相近读音可能误判，分数仅供参考。':'大小写和首尾空格不影响评分。按回车进入下一题，交卷后统一核对。')+'</p>';
  }
  recorder(voice){
    const score=this.answers[this.index];
    const status='<p class="voice-status" role="status">'+esc(this.message)+'</p>';
    const grade=score===null?'':'<strong class="take-score '+(score>=PASS?'':'retry')+'">本题 '+score+' 分</strong>';
    if(!voice.supported)return '<p class="drill-hint">当前浏览器无法评分。请用新版浏览器通过 HTTPS 打开，或先听示范跟读。</p>';
    if(voice.phase==='idle')return '<div class="drill-actions">'+btn('load',mic+'准备评分','primary')+'</div>'+status+
      '<p class="drill-hint">首次约 82 MB，建议用 Wi-Fi。点“开始朗读”才会使用麦克风。录音仅在本机评分，换题即清除。</p>';
    if(this.busy)return '<div class="drill-actions">'+(voice.phase==='recording'?btn('finish',mic+'读完了','primary listening'):'<span class="spinner"></span>')+
      (voice.phase==='scoring'?'':btn('cancel','取消'))+'</div>'+status;
    return grade+'<div class="drill-actions">'+btn('mic',mic+(score===null?'开始朗读':'再读一次'),'primary')+
      (voice.take?btn('replay','听自己读'):'')+'</div>'+status+
      (score!==null&&score<PASS?btn('discard','识别有误，这次不计分','ghost'):'');
  }
  result(){
    const {round,mode}=this,speak=mode==='reading';
    const headline=round.score===null?'本轮未评分':round.score+' 分';
    const summary=(speak?'朗读平均分':'听写正确率')+' · 通过 '+(round.count-round.missed.length)+' / '+round.count+' 题'+
      (round.count<round.rows.length?' · '+(round.rows.length-round.count)+' 题未计分':'');
    return '<section class="panel drill-report"><div class="score-line"><strong>'+headline+'</strong><p>'+summary+'</p></div>'+
      '<p>'+(round.missed.length?'有 '+round.missed.length+' 个词已记入'+modeLabel(mode)+'错题本。':!round.count?'麦克风准备好后可以再试。':'这次评分的词都通过了！')+'</p>'+
      '<div class="drill-actions">'+btn('other',(speak?pencil:mic)+'接着练'+modeLabel(other(mode)),'primary')+
      (round.missed.length?btn('missed','只练这次错词'):'')+btn('again','再来一轮')+
      '<a data-drill="book" class="btn secondary" href="'+this.href('mistakes/'+mode)+'">错题本</a></div></section>'+
      '<div class="drill-list">'+round.rows.map(({entry:e,score,answer,ok},i)=>{
        const detail=speak?(score===null?'未评分':score+' 分'):(ok?'拼写正确':'你写的是 '+esc(answer?.trim()||'（空白）'));
        return '<article><span class="row-no">'+(i+1)+'</span>'+this.word(e)+
          '<div class="row-grade '+(ok===false?'retry':'')+'">'+detail+(speak&&ok===false?' · 再读读':'')+'</div>'+this.sample(e)+'</article>';
      }).join('')+'</div>'+this.syncNote();
  }
  syncNote(){return '<p class="drill-hint" id="drill-sync" role="status">'+esc(this.local?'本机学习模式 · 练习记录仅保存在此设备。':this.sync.message)+'</p>';}
  word(e){
    return '<div class="drill-word"><strong lang="en">'+esc(e.word)+'</strong><small>'+esc(e.meaning)+' · Day '+e.day+'</small></div>';
  }
  sample(e){
    return btn('sample',speaker,'secondary sample','data-id="'+e.id+'" aria-label="听 '+esc(e.word)+' 的读音"');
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
