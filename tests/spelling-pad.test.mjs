import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {COURSE_INFO} from '../dist/courses.js';
import {Drills} from '../dist/drills.js';
import {useSpellingPad,padMarkup,editSpelling} from '../dist/spelling-pad.js';

const read=file=>readFile(new URL('../dist/'+file,import.meta.url),'utf8');
const type=(keys,text='',pos=text.length)=>[...keys].reduce((state,key)=>
  editSpelling(state.text,state.pos,key),{text,pos});

test('touch, tablet and compact displays use the built-in pad while regular desktops keep native typing',()=>{
  const desktop={matchMedia:()=>({matches:false})};
  assert.equal(useSpellingPad({maxTouchPoints:0},desktop),false);
  assert.equal(useSpellingPad({maxTouchPoints:5},desktop),true);
  assert.equal(useSpellingPad({maxTouchPoints:0},{matchMedia:()=>({matches:true})}),true);
});
test('every course entry can be entered with the same fixed keyboard without word predictions',async()=>{
  const html=padMarkup('默写英文',false);
  const keys=new Set([...html.matchAll(/data-letter="([^"]+)"/g)].map(m=>m[1]));
  assert.equal(keys.size,33);
  assert.doesNotMatch(html,/contenteditable|<input|<textarea|<datalist|password/i);
  assert.match(html,/inputmode="none"/);
  let count=0;
  for(const {data} of COURSE_INFO){
    for(const {word} of JSON.parse(await read(data)).entries){
      assert.ok([...word.toLowerCase()].every(c=>keys.has(c)),word);
      assert.equal(type(word).text,word);count++;
    }
  }
  assert.equal(count,2036);
  assert.match(await read('sw.js'),/\.\/spelling-pad\.js/);
});
test('typing is one character per tap and editing respects bounds and the original length limit',()=>{
  assert.deepEqual(type(['Cl','clean','c','l','e','a','n']),{text:'clean',pos:5});
  assert.equal(type(['ArrowLeft','ArrowLeft','Backspace','ArrowRight','a'],'Claen').text,'Clean');
  assert.equal(type(['Home','ArrowLeft','Backspace','Delete','r','End','ArrowRight','Delete'],'boom').text,'room');
  assert.equal(type('a'.repeat(41)).text.length,40);
  assert.equal(type(['Backspace','x'],'a'.repeat(40)).text,'a'.repeat(39)+'x');
  assert.equal(type("it's T-shirt").text,"it's T-shirt");
});
test('touch dictation stays gated until recording, accepts edits and retains no editable controls',()=>{
  const ui=Object.assign(Object.create(Drills.prototype),{
    voice:{supported:true,phase:'ready'},mode:'dictation',combined:true,view:'quiz',touchPad:true,
    list:[{word:'clean',meaning:'打扫'}],answers:[null],takes:[null],index:0,updateDots(){}
  });
  ui.writeAnswer('foo');assert.equal(ui.answers[0],null);
  assert.doesNotMatch(ui.quiz(),/pad-keys|id="spelling"/);
  ui.takes[0]={};
  assert.match(ui.quiz(),/pad-keys/);
  assert.doesNotMatch(ui.quiz(),/clean|<input|<textarea|contenteditable/);
  ui.writeAnswer('cle');assert.equal(ui.answers[0],'cle');
  ui.voice.phase='recording';ui.writeAnswer('new');assert.equal(ui.answers[0],'cle');
  assert.doesNotMatch(ui.quiz(),/pad-keys/);
  ui.voice.phase='ready';ui.combined=false;ui.takes[0]=null;
  assert.match(ui.quiz(),/pad-keys/);
  ui.touchPad=false;assert.match(ui.quiz(),/<input id="spelling"[^>]*value="cle"/);
  ui.confirm=true;ui.writeAnswer('new');assert.equal(ui.answers[0],'cle');
});
