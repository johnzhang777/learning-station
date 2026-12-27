// Shared by the browser and progress API; existing IDs and fields stay stable.
export const COURSE_LIMITS = {
  'english-2026': {prefix:'w',words:525,days:147,index:4,position:'position'},
  'english-2027-spring': {prefix:'s',words:325,days:153,index:14,position:'springPosition'},
  'english-2027-grade5-autumn': {prefix:'f',words:272,days:137,index:12,position:'grade5AutumnPosition'},
  'english-2028-grade5-spring': {prefix:'g',words:333,days:168,index:15,position:'grade5SpringPosition'},
  'english-2028-grade6-autumn': {prefix:'h',words:296,days:137,index:14,position:'grade6AutumnPosition'},
  'english-2029-grade6-spring': {prefix:'j',words:285,days:167,index:12,position:'grade6SpringPosition'}
};
export const MAX_PROGRESS_FIELDS = Object.values(COURSE_LIMITS).reduce((n,c)=>n+c.words+1,0);
export function wordCourse(id) {
  if(typeof id!=='string'||!/^\w\d{3}$/.test(id))return null;
  return Object.entries(COURSE_LIMITS).find(([,c])=>id[0]===c.prefix&&Number(id.slice(1))>=1&&Number(id.slice(1))<=c.words)?.[0]||null;
}
export const validWordId = id => wordCourse(id)!==null;
export const positionField = course => COURSE_LIMITS[course]?.position || 'position';
export const positionRule = field => Object.values(COURSE_LIMITS).find(c=>c.position===field);
export const isProgressField = name => validWordId(name)||!!positionRule(name);

// One independent result per word and skill. No recordings or transcripts.
export const MAX_DRILL_FIELDS = 2*(MAX_PROGRESS_FIELDS-Object.keys(COURSE_LIMITS).length);
export const READING_PASS=80;
export const isDrillField = name => typeof name==='string' && /^[ds]:/.test(name) && validWordId(name.slice(2));
export function validDrill(name,v){
  // A versioned removal allows a mistaken first reading score to be undone.
  if(v===null)return isDrillField(name)&&name.startsWith('s:');
  if(!isDrillField(name)||!v||typeof v!=='object'||Array.isArray(v))return false;
  const spell=name.startsWith('d:');
  // Pre-v1.3 records are valid without scheduling metadata.
  const scheduled = v.day !== undefined || v.stage !== undefined || v.smart !== undefined;
  if (scheduled && !(Number.isInteger(v.day) && v.day>=0 && v.day<=47482 &&
      Number.isInteger(v.stage) && v.stage>=0 && v.stage<=5 &&
      (v.stage>0)===(v.score>=(spell?100:READING_PASS)) &&
      (v.smart===undefined || (spell && v.smart===true)))) return false;
  return Object.keys(v).every(k=>['score','misses','lastMiss','spelling','day','stage','smart'].includes(k)) &&
    Number.isInteger(v.score)&&v.score>=0&&v.score<=100&&(!spell||v.score===0||v.score===100) &&
    Number.isInteger(v.misses)&&v.misses>=0&&v.misses<=99999 &&
    Number.isSafeInteger(v.lastMiss)&&v.lastMiss>=0&&v.lastMiss<4102444800000 &&
    (v.misses>0?v.lastMiss>0:v.lastMiss===0&&v.score>=(spell?100:READING_PASS)) &&
    (v.spelling===undefined||(spell&&v.misses>0&&typeof v.spelling==='string'&&/^[a-zA-Z '-]{1,40}$/.test(v.spelling)));
}
