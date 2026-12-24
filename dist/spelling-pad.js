// Keep the answer out of editable controls on touch devices. A third-party
// keyboard may still predict words for a normal field with autocorrect off.
export function useSpellingPad(device=navigator,screen=window){
  return device.maxTouchPoints>0||!!screen.matchMedia?.('(any-pointer: coarse), (max-width: 760px)').matches;
}

const rows=['qwertyuiop','asdfghjkl','zxcvbnm'];
const maxLength=40;
const printable=/^[A-Za-z '-]$/;
const commands=['Backspace','Delete','ArrowLeft','ArrowRight','Home','End'];
const icon=path=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>';
const key=(name,label,content=label)=>'<button type="button" data-letter="'+name+'" aria-label="'+label+'">'+content+'</button>';
const letters=row=>[...row].map(c=>key(c,c)).join('');
const keys='<div class="pad-keys" role="group" aria-label="英文键盘">'+
  '<div>'+letters(rows[0])+'</div><div>'+letters(rows[1])+'</div>'+
  '<div>'+key('Shift','下一个字母大写',icon('M12 3 2 13h6v8h8v-8h6Z'))+
  letters(rows[2])+key('Backspace','退格',icon('M21 5H9l-7 7 7 7h12zM12 9l6 6m0-6-6 6'))+'</div>'+
  '<div>'+key("'",'撇号',"'")+key('-','连字符','-')+key(' ','空格')+
  key('ArrowLeft','光标左移',icon('M20 12H4m7-7-7 7 7 7'))+
  key('ArrowRight','光标右移',icon('M4 12h16m-7-7 7 7-7 7'))+'</div></div>';

// The display is a focusable, non-editable surface, never a password input.
// No dictionary, word length, correct letters, or examples enter this module.
export function padMarkup(label,disabled){
  return '<div class="spelling-pad"><div class="pad-label" id="pad-label">'+label+'</div>'+
    '<div id="spelling" tabindex="0" lang="en" dir="ltr" inputmode="none" aria-labelledby="pad-label" aria-live="polite" aria-atomic="true"></div>'+
    (disabled?'':keys)+'</div>';
}

export function editSpelling(text,pos,key){
  pos=Math.max(0,Math.min(text.length,pos));
  if(printable.test(key)&&key.length===1&&text.length<maxLength){
    return {text:text.slice(0,pos)+key+text.slice(pos),pos:pos+1};
  }
  switch(key){
    case 'Backspace':if(pos>0)return {text:text.slice(0,pos-1)+text.slice(pos),pos:pos-1};break;
    case 'Delete':return {text:text.slice(0,pos)+text.slice(pos+1),pos};
    case 'ArrowLeft':pos=Math.max(0,pos-1);break;
    case 'ArrowRight':pos=Math.min(text.length,pos+1);break;
    case 'Home':pos=0;break;
    case 'End':pos=text.length;break;
  }
  return {text,pos};
}

export function mountPad(root,value,onChange,onNext){
  const pad=root.querySelector('.spelling-pad');
  if(!pad)return;
  const display=pad.querySelector('#spelling');
  let text=value||'',pos=text.length,shift=false;
  function paint(){
    const caret=document.createElement('span');
    caret.className='pad-caret';
    caret.setAttribute('aria-hidden','true');
    const cells=[...text].map((c,i)=>{
      const cell=document.createElement('span');
      cell.dataset.pos=i;cell.textContent=c;
      return cell;
    });
    cells.splice(pos,0,caret);
    display.replaceChildren(...cells);
    const x=caret.offsetLeft-display.scrollLeft;
    if(x<10||x>display.clientWidth-10)display.scrollLeft+=x-display.clientWidth/2;
  }
  paint();
  if(!pad.querySelector('.pad-keys'))return;
  display.addEventListener('click',event=>{
    const cell=event.target.closest('[data-pos]');
    if(cell){
      const rect=cell.getBoundingClientRect();
      pos=Number(cell.dataset.pos)+(event.clientX>=rect.left+rect.width/2?1:0);
    }else if(event.target===display){
      const first=display.querySelector('[data-pos]');
      pos=first&&event.clientX<first.getBoundingClientRect().left?0:text.length;
    }
    paint();
  });
  function setShift(on){
    shift=on;
    pad.querySelector('[data-letter="Shift"]').setAttribute('aria-pressed',String(on));
    for(const el of pad.querySelectorAll('[data-letter]')){
      const c=el.dataset.letter;
      if(/^[a-z]$/.test(c)){
        el.textContent=on?c.toUpperCase():c;
        el.setAttribute('aria-label',el.textContent);
      }
    }
  }
  function type(key){
    const next=editSpelling(text,pos,key);
    if(next.text!==text)onChange(next.text);
    text=next.text;pos=next.pos;
    paint();
  }
  setShift(false);
  pad.addEventListener('click',event=>{
    const key=event.target.closest('[data-letter]')?.dataset.letter;
    if(!key)return;
    if(key==='Shift')return setShift(!shift);
    if(shift&&/^[a-z]$/.test(key)){setShift(false);type(key.toUpperCase());}
    else type(key);
  });
  // iPads and touch laptops can also have a hardware keyboard attached.
  pad.addEventListener('keydown',event=>{
    if(event.altKey||event.metaKey||event.ctrlKey||event.isComposing)return;
    const key=event.key;
    if(event.target!==display&&(key==='Enter'||key===' '))return;
    if(key==='Enter'){event.preventDefault();onNext();return;}
    if(!printable.test(key)&&!commands.includes(key))return;
    event.preventDefault();type(key);
  });
}
