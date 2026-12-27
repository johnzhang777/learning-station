import {READING_PASS} from './course-schema.js';

// Days are integer Beijing calendar dates. No recordings or answers go into the schedule.
const INTERVALS = [1, 1, 3, 7, 14, 30];
export const studyDay = (now = Date.now()) => Math.floor((now + 8 * 3600000) / 86400000);

export function nextSchedule(old, passed, now, smart = false) {
  const day = studyDay(now);
  const previous = old?.stage || 0;
  // An early repeat does not advance a successful interval. A correction starts at one day.
  const advance = !previous || day >= old.day + INTERVALS[previous];
  const stage = passed ? Math.min(5, previous + Number(advance)) : 0;
  const scheduled = {day, stage};
  if (smart || (old?.smart && old.day === day)) scheduled.smart = true;
  return scheduled;
}

function dueOn(record) {
  if (record.day != null) return record.day + INTERVALS[record.stage];
  // Older records have no practice date. Use the last error time only for an outstanding error.
  return record.lastMiss && record.score < READING_PASS ? studyDay(record.lastMiss) + 1 : 0;
}

// Only marked or previously tested words qualify. Never infer attendance from the course calendar.
export function smartPlan(course, marks, fields, now = Date.now()) {
  const today = studyDay(now);
  let completed = 0, upcoming = Infinity, seen = 0;
  const due = [];
  for (const entry of course.entries) {
    const id = entry.id, mark = marks[id];
    const spelling = fields['d:' + id]?.value, speaking = fields['s:' + id]?.value;
    const records = [spelling, speaking].filter(Boolean);
    if (!records.length && !mark) continue;
    seen++;
    if (spelling?.day === today && spelling.smart) completed++;
    const missed = spelling?.score === 0 || speaking?.score < READING_PASS;
    const date = records.length ? Math.min(...records.map(dueOn)) : 0;
    if (date > today) { upcoming = Math.min(upcoming, date); continue; }
    due.push({id, missed, practice: mark === 'practice', date,
      misses: (spelling?.misses || 0) + (speaking?.misses || 0)});
  }
  // At most five regular words and three extra corrections per day, one submitted set.
  due.sort((a,b) => Number(b.missed)-Number(a.missed) || Number(b.practice)-Number(a.practice)
    || a.date-b.date || b.misses-a.misses || a.id.localeCompare(b.id));
  const extra = Math.min(3, due.filter(x=>x.missed).length);
  const selected = completed ? [] : due.slice(0, 5 + extra);
  return {
    type:'smart', index:0, title:'智能复习', period:'今日复习 · '+selected.length+' 词',
    entryIds:selected.map(x=>x.id), corrections:selected.filter(x=>x.missed).length,
    completed, seen, waiting:due.length-selected.length, nextIn:upcoming-today
  };
}
