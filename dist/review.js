// A week can start midweek or end before Saturday. Older courses store
// review IDs on the Saturday itself, newer ones include them on the week.
export function reviewSet(course,type,index){
  const month=type==='month',item=month?course.monthlyReviews[index]:course.weeks.find(w=>w.number===index);
  if(!item)return null;
  const ids=month?item.entryIds:item.reviewIds??course.days.find(d=>d.kind==='review'&&d.week===index)?.entryIds;
  if(!ids?.length)return null;
  return {
    type,index,entryIds:[...new Set(ids)],title:month?'月度复习':'周六复习',
    period:month?item.year+'年'+item.month+'月':'第 '+item.number+' 周 · '+item.theme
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
