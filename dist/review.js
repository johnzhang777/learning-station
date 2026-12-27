export const REVIEW_GROUP_SIZE=10;
const RECALL_LIMIT=100;

function monthSet(course,index){
  const month=course.monthlyReviews[index];
  if(!month)return null;
  const prefix=month.year+'-'+String(month.month).padStart(2,'0')+'-';
  const days=course.days.filter(d=>d.date.startsWith(prefix));
  const learn=days.filter(d=>d.kind==='learn');
  const recall=days.filter(d=>d.kind==='recall');
  const ids=[...new Set((learn.length?learn:recall).flatMap(d=>d.entryIds))];
  if(!ids.length)return null;
  // Select before shuffling so previews and a resumed round cover the same words.
  // Include both ends of the month's original reading order.
  const sample=!learn.length&&ids.length>RECALL_LIMIT;
  const entryIds=sample?Array.from({length:RECALL_LIMIT},(_,i)=>ids[Math.round(i*(ids.length-1)/(RECALL_LIMIT-1))]):ids;
  const selection=learn.length
    ?'本月积累日共 '+ids.length+' 个不同词条。'+(recall.length?'回顾日的词不另计入。':'')
    :sample?'本月为回顾月，从 '+ids.length+' 个词中按原顺序均匀抽取 '+RECALL_LIMIT+' 个。'
      :'本月为回顾月，复习全部 '+ids.length+' 个回顾词。';
  return {type:'month',index,entryIds,title:'月度复习',period:month.year+'年'+month.month+'月',selection};
}

export function monthOptionLabel(course,index){
  const group=reviewSet(course,'month',index);
  return group?group.period+' · '+group.entryIds.length+'词':'';
}

export function reviewSet(course,type,index){
  if(!Number.isInteger(index)||index<0)return null;
  if(type==='month')return monthSet(course,index);
  if(type==='term'&&index===0){
    const entryIds=[...new Set(course.entries.map(e=>e.id))];
    if(!entryIds.length)return null;
    return {type,index,entryIds,title:'学期复习',period:'全学期',selection:'覆盖全学期 '+entryIds.length+' 个不同词条，每个词条只练一次。'};
  }
  if(type!=='week')return null;
  // Older courses store review IDs on Saturday, newer courses on the week.
  const item=course.weeks.find(w=>w.number===index);
  if(!item)return null;
  const ids=item.reviewIds??course.days.find(d=>d.kind==='review'&&d.week===index)?.entryIds;
  if(!ids?.length)return null;
  return {
    type,index,entryIds:[...new Set(ids)],title:'周六复习',
    period:'第 '+item.number+' 周 · '+item.theme,selection:'按本周复习词表练习。'
  };
}

export function shuffleReview(list,random=Math.random){
  const items=[...list];
  for(let i=items.length-1;i>0;i--){
    const j=Math.floor(random()*(i+1));
    [items[i],items[j]]=[items[j],items[i]];
  }
  // Avoid returning the original order, including very small sets.
  if(items.length>1&&items.every((item,i)=>item===list[i]))items.push(items.shift());
  return items;
}

// When browser storage is unavailable, keep the round across in-page navigation.
// No attempts, answers or recordings are part of a round checkpoint.
const inMemory=new Map();
export class ReviewProgress {
  constructor({owner,courseId,group,storage,random=Math.random}){
    this.group=group;
    this.random=random;
    this.key='listening-review-v1:'+ [owner,courseId,group.type,group.index].map(encodeURIComponent).join(':');
    this.total=Math.ceil(group.entryIds.length/REVIEW_GROUP_SIZE);
    try{this.storage=storage===undefined?globalThis.localStorage:storage;}catch{this.storage=null;}
    this.saved=!!this.storage&&!inMemory.has(this.key);
    this.state=this.read()||this.fresh();
  }
  get order(){return this.state.order;}
  get completed(){return this.state.completed;}
  get finishedWords(){return Math.min(this.order.length,this.completed*REVIEW_GROUP_SIZE);}
  get done(){return this.completed===this.total;}
  fresh(){
    return {round:crypto.randomUUID(),order:Object.freeze(shuffleReview(this.group.entryIds,this.random)),completed:0};
  }
  read(){
    let record=inMemory.get(this.key);
    if(!record&&this.storage){
      let raw;
      try{raw=this.storage.getItem(this.key);}catch{this.storage=null;this.saved=false;return null;}
      if(!raw)return null;
      try{record=JSON.parse(raw);}catch{return null;}
    }
    if(!record)return null;
    const {round,order,completed}=record;
    if(typeof round!=='string'||!round||!Number.isInteger(completed)||completed<0||completed>this.total)return null;
    // A revised word list must start a new round even if its length didn't change.
    const ids=new Set(this.group.entryIds);
    if(!Array.isArray(order)||order.length!==ids.size||!order.every(id=>ids.delete(id)))return null;
    return {round,order:Object.freeze(order),completed};
  }
  save(state){
    this.state=state;
    if(this.storage){
      try{
        this.storage.setItem(this.key,JSON.stringify(state));
        inMemory.delete(this.key);
        this.saved=true;
        return;
      }catch{}
    }
    this.saved=false;
    inMemory.set(this.key,state);
  }
  reset(){this.save(this.fresh());}
  current(){
    const existing=this.read();
    if(existing)this.state=existing;
    else this.save(this.state);
    if(this.done)return null;
    const {round,completed}=this.state;
    const groupNumber=completed+1,start=this.finishedWords;
    return {
      ...this.group,entryIds:this.order.slice(start,start+REVIEW_GROUP_SIZE),
      period:this.group.period+' · 第 '+groupNumber+'/'+this.total+' 组',
      groupNumber,groupCount:this.total,fixedOrder:true,
      onComplete:()=>{
        // A retried submission or an old tab must never advance a different group.
        this.state=this.read()||this.state;
        if(this.state.round!==round||this.completed!==completed)return false;
        this.save({...this.state,completed:completed+1});
        return true;
      }
    };
  }
}
