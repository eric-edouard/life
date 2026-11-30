import { render as StepsLine } from '../system/DesignSystem/StepsLine.js';
import { esc, MARK, tick } from '../system/parts.js';
import { colours,modes,standard,stateKnobs,groups,scenes,copy,same,get,set,sample } from './fixtures.js';
import { edge,paint } from './preview.js';

const $=id=>document.getElementById(id);
const scene=$('scene'),theme=$('theme'),direction=$('direction'),comparison=$('comparison');
const directions=[['a','A · Just enough','Colour and the essential controls; more only when you open it.'],['b','B · Every detail','A single, complete continuous list; nothing tucked away.'],['c','C · Tune by part','Choose the part of the halo to adjust; one focused set at a time.']];
const memory=new Map();
const muted='font-size:var(--text-body);color:var(--muted)';
const tile='background:var(--card);border-radius:var(--block-radius);padding:.875rem';
const mark=(m,size=20)=>`<span style="display:inline-flex;width:${size/16}rem;height:${size/16}rem;flex:none">${m}</span>`;
const mic='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>';
const pendant='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="5" width="8" height="14" rx="4"/><path d="M12 2v3M12 19v3"/></svg>';
const button=(label,action,{selected=false,disabled=false,extra='',style=''}={})=>`<button type="button" data-do="${esc(action)}" ${disabled?'disabled':''} ${extra} style="min-height:2.75rem;min-width:2.75rem;border-radius:2rem;padding:.5rem .75rem;background:var(--${selected?'fg':'tint'});color:var(--${selected?'on':'fg'});font-weight:650;line-height:1.25;${disabled?'opacity:.45;':''}${style}">${esc(label)}</button>`;
const section=(title,html)=>`<div data-group><h3 style="font-size:var(--text-header);font-weight:650">${esc(title)}</h3>${html}</div>`;
// Missing AuraBlock/AuraKnobs library counterparts: compose native interactive controls with Life's tokens.
// The entire switch row is its 44pt target (the old LiveSettingsBlock switch is only 30pt high).
const toggle=(label,checked,action,disabled=false)=>`<button type="button" role="switch" aria-checked="${checked}" data-do="${esc(action)}" ${disabled?'disabled':''} data-spread style="width:100%;min-height:2.75rem;text-align:left;${disabled?'opacity:.45':''}"><strong>${esc(label)}</strong><span aria-hidden="true" style="display:flex;align-items:center;justify-content:${checked?'flex-end':'flex-start'};width:3.25rem;height:2rem;padding:.25rem;border-radius:2rem;background:var(--${checked?'fg':'glass'});"><span style="height:1.5rem;width:1.5rem;border-radius:50%;background:var(--${checked?'on':'fg'})"></span></span></button>`;
const groupNames=Object.fromEntries(groups.map(([key,label])=>[key,label]));
const modeName=s=>modes.find(([key])=>key===s.mode)[1];
const modeDescription=s=>modes.find(([key])=>key===s.mode)[2];
const dirty=s=>!same(s.saved,s.draft);
const busy=s=>s.phase==='saving';
function palette(s,d="a") {
  const named=s.kind==='palette'||(s.kind==='colour'&&d!=='a');
  const list=d==='c'&&named;
  return `<div data-group><div data-spread>${d==='c'&&s.kind==='controls'?'':'<strong>Colour</strong>'}<span style="${muted}" data-colour-name>${esc(colours[s.draft.colour][0])}</span></div><div data-palette${list?' style="grid-template-columns:repeat(2,minmax(0,1fr));justify-items:stretch"':''}>${colours.map(([name,token],i)=>`<button type="button" aria-label="${name}" title="${name}" aria-pressed="${s.draft.colour===i}" data-do="colour:${i}" ${busy(s)?'disabled':''} style="display:${list?'flex':'grid'};${list?'align-items:center;gap:.5rem;padding:.5rem;background:var(--tint);border-radius:var(--control-radius);width:100%;text-align:left':'place-items:center;width:3.5rem'};max-width:100%;min-height:2.75rem;${busy(s)?'opacity:.45':''}"><span style="display:grid;place-items:center;width:2rem;height:2rem;flex:none;border-radius:50%;background:var(--${token});color:var(--on)">${s.draft.colour===i?mark(MARK.check,18):''}</span>${named?`<span style="font-size:var(--text-line);line-height:1.3;${list?'overflow-wrap:anywhere;':'padding-top:.2rem'}">${name}</span>`:''}</button>`).join('')}</div></div>`;
}
function picker(s,d){
  if(d==='c')return `<div data-group>${modes.map(([key,label,description])=>`<button type="button" data-do="mode:${key}" aria-pressed="${s.mode===key}" ${busy(s)?'disabled':''} style="display:flex;align-items:center;justify-content:space-between;gap:.75rem;min-height:2.75rem;padding:.55rem .75rem;text-align:left;border-radius:var(--block-radius);background:var(--${s.mode===key?'fg':'tint'});color:var(--${s.mode===key?'on':'fg'})"><span><b>${label}</b><br><small style="font-size:var(--text-line)">${description}</small></span>${s.mode===key?mark(MARK.check):''}</button>`).join('')}</div>`;
  return `<div data-group><strong>Preview</strong><div data-state-grid="${d==='a'?'compact':'normal'}">${modes.map(([key,label])=>button(label,`mode:${key}`,{selected:s.mode===key,disabled:busy(s),extra:`aria-pressed="${s.mode===key}"`,style:d==='a'?'padding-inline:.25rem;font-size:var(--text-line)':''})).join('')}</div><p style="${muted}">${modeDescription(s)}</p></div>`;
}
function knob(s,[key,title,min,max,unit],base=''){
  let path=base?`${base}.${key}`:key;
  const value=get(s.draft,path);
  if(key==='clockwise')return toggle(title,value,`flip:${path}`,busy(s));
  if(key==='peak')max=Math.max(.01,get(s.draft,`${base}.end`)-.01);
  if(key==='end')min=Math.min(1,get(s.draft,`${base}.peak`)+.01);
  const num=(n)=>Number(n.toFixed(2))+unit;
  return `<label data-knob><span data-spread><span style="font-weight:600">${title}</span><output data-readout="${path}" style="${muted};font-variant-numeric:tabular-nums">${num(value)}</output></span><input type="range" aria-label="${title}" aria-valuetext="${num(value)}" data-knob-path="${path}" min="${min}" max="${max}" step="any" value="${value}" ${busy(s)?'disabled':''} style="accent-color:var(--fg)"><span data-spread style="${muted};font-size:var(--text-line)"><span data-range-min>${num(min)}</span><span data-range-max>${num(max)}</span></span></label>`;
}
function groupBody(s,key){
  const [, ,knobs]=groups.find(g=>g[0]===key);
  const base=key==='rings'?'':key;
  const note=key==='arc'?'Visible in Working.':key.startsWith('lights')?'Visible in Idle and You speak.':'Applies to all four states.';
  return `<div data-group><p style="${muted}">${note}</p>${knobs.map(k=>knob(s,k,base)).join('')}</div>`;
}
function fold(s,key,label,html,{exclusive=false,description=''}={}){
  const isOpen=exclusive?s.part===key:s.open.includes(key);
  return `<div data-group><button type="button" data-fold data-do="${exclusive?'part':'fold'}:${key}" aria-expanded="${isOpen}" style="font-weight:650;padding:.5rem .75rem;border-radius:var(--control-radius);background:var(--tint)" ${busy(s)?'disabled':''}><span>${label}${description?`<br><small style="font-size:var(--text-line);font-weight:450;color:var(--muted)">${description}</small>`:''}</span><span style="display:flex;transform:${isOpen?'rotate(180deg)':'none'}">${mark(MARK.fold)}</span></button>${isOpen?html:''}</div>`;
}
function actions(s){
  const feedback={saving:'',saved:`${tick} Saved`,failed:'Not saved. Your Mac isn’t answering. Try again when it’s back.',refused:'Not saved. Life did not confirm the change. Try again.'}[s.phase];
  return `<div data-group data-save-region><span style="${muted};display:${dirty(s)&&!busy(s)?'block':'none'}" data-dirty>${busy(s)?'':dirty(s)?'Changes not saved':''}</span><div data-actions>${button('Default','default',{disabled:busy(s)})}${button('Undo','undo',{disabled:busy(s)||!dirty(s)})}${button(busy(s)?'Saving…':'Save','save',{selected:true,disabled:busy(s)||!dirty(s),extra:busy(s)?'aria-busy="true"':''})}</div>${feedback?`<p role="status" style="font-size:var(--text-body);color:var(--${s.phase==='saved'?'ok':s.phase==='saving'?'muted':'flag'})">${feedback}</p>`:''}</div>`;
}
function controls(s,d){
  const switchRow=toggle('Halo',s.on,'halo',busy(s));
  if(!s.on){const note=`<p style="${muted}">${dirty(s)?'The edge is hidden. Turn it on to keep editing your draft.':'The edge is hidden. Your saved look stays as it is.'}</p>`;return d==='a'?`<div data-group>${switchRow}${note}</div>`:d==='b'?`<div data-group style="${tile}">${switchRow}${note}</div>`:`<div data-stack>${note}${switchRow}</div>`;}
  const state=s.mode, base=`states.${state}`, knobs=(start,end)=>stateKnobs.slice(start,end).map(k=>knob(s,k,base)).join('');
  const settings=groups.map(([key,label])=>fold(s,key,label,groupBody(s,key))).join('');
  if(d==='a')return `<div data-stack>${switchRow}${palette(s)}${picker(s,d)}${actions(s)}${knobs(0,2)}${fold(s,'detail','More preview controls',knobs(2))}${settings}</div>`;
  if(d==='b')return `<div data-stack><div data-group style="${tile}">${switchRow}${actions(s)}</div><div data-group style="${tile}">${palette(s)}${picker(s,d)}${section(modeName(s),knobs(0))}</div>${groups.map(([key,label])=>`<div style="${tile}">${section(label,groupBody(s,key))}</div>`).join('')}</div>`;
  const parts=[['colour','Colour',palette(s,'c'),'One colour across the edge'],['state','State',picker(s,d)+section(modeName(s),knobs(0)),'Preview and tune each of the four states'],...groups.map(([key,label])=>[key,label,groupBody(s,key),key==='arc'?'Working':key.startsWith('lights')?'Idle and you speak':'All states'])];
  return `<div data-stack style="gap:.5rem">${switchRow}${actions(s)}${parts.map(([key,label,body,description])=>fold(s,key,label,body,{exclusive:true,description})).join('')}</div>`;
}
function verbal(s,d){
  if(s.kind==='work')return `<div role="status">${StepsLine({verb:'Changing',what:'your halo'})}</div>`;
  if(s.kind==='off')return controls(s,d);
  if(s.kind==='failure')return `<div data-group>${button('Try again','spoken-retry',{selected:true})}</div>`;
  if(s.kind==='colour'||s.kind==='palette'){
    if(d==='a')return `<div data-stack>${palette(s)}${actions(s)}${button('All controls','all-controls')}</div>`;
    if(d==='b')return `<div data-stack><div data-group style="${tile}">${palette(s,d)}${actions(s)}</div>${button('All controls','all-controls')}</div>`;
    return `<div data-stack>${actions(s)}${palette(s,d)}${button('All controls','all-controls')}</div>`;
  }
  return controls(s,d);
}
function phone(s,d){
  const question=`<p style="font-size:var(--text-line);font-weight:600;color:var(--muted)">${esc(s.ask)}</p>`;
  const heading=s.kind==='work'?'':`<h2 style="font-size:var(--text-profile);font-weight:650;line-height:1.2;overflow-wrap:anywhere">${esc(s.answer)}</h2>`;
  return `<section data-phone class="life-system" style="color-scheme:${theme.value};background:var(--bg);border-radius:3rem;--r:3rem" aria-label="${esc(s.answer)}"><div data-chrome><span aria-label="No pending asks" style="width:2.75rem;height:2.75rem;border-radius:50%;background:var(--tint);display:grid;place-items:center;font-weight:650">0</span><span aria-label="Pendant recording" style="width:2.75rem;height:2.75rem;border-radius:50%;background:var(--tint);display:grid;place-items:center">${mark(pendant)}</span></div><div data-scroll tabindex="0" aria-label="Halo answer"><div data-stack>${question}${heading}${verbal(s,d)}</div></div><div data-field style="border-radius:2rem;background:var(--tint);color:var(--muted)"><span>Ask Life</span>${mark(mic,24)}</div>${edge(s.mode)}</section>`;
}
function render({keep=false,only}={}){
  document.documentElement.dataset.theme=theme.value;
  const scroll=new Map([...comparison.querySelectorAll('[data-specimen]')].map(n=>[n.dataset.specimen,n.querySelector('[data-scroll]').scrollTop]));
  for(const [d,title,caption] of directions){
    if(!memory.has(d))memory.set(d,sample(scene.value));
    const s=memory.get(d);
    let n=comparison.querySelector(`[data-specimen="${d}"]`);
    if(direction.value!=='all'&&direction.value!==d){n?.remove();continue;}
    if(only&&only!==d&&n)continue;
    if(!n){n=document.createElement('article');n.dataset.specimen=d;comparison.append(n);}
    n.innerHTML=`<header><h2>${title}</h2><p>${caption}</p></header>${phone(s,d)}`;
    paint(n.querySelector('[data-phone]'),s);
    if(keep)n.querySelector('[data-scroll]').scrollTop=scroll.get(d)??0;
    else if(groups.some(([key])=>key===scene.value)||scene.value==='detail'){
      const key=scene.value, selector=d==='a'?`[data-do="fold:${key}"]`:d==='c'?`[data-do="part:${key==='detail'?'state':key}"]`:null;
      const scrollRegion=n.querySelector('[data-scroll]'), target=selector?n.querySelector(selector):[...n.querySelectorAll('h3')].find(h=>h.textContent===(groupNames[key]??modeName(s)));
      if(target)scrollRegion.scrollTop=target.getBoundingClientRect().top-scrollRegion.getBoundingClientRect().top+scrollRegion.scrollTop-8;
    }
  }
}
function refresh(d){render({keep:true,only:d});}
function updateDirty(n,s){
  for(const region of n.querySelectorAll('[data-save-region]')){
    const old=region.querySelector('[data-dirty]');old.textContent=dirty(s)?'Changes not saved':'';old.style.display=dirty(s)?'block':'none';
    const status=region.querySelector('[role=status]');if(status)status.remove();
    for(const action of ['undo','save']){const btn=region.querySelector(`[data-do="${action}"]`);btn.disabled=!dirty(s);btn.style.opacity=btn.disabled?'.45':'';}
  }
}
function focusAgain(n,action){n.querySelector(`[data-do="${CSS.escape(action)}"]`)?.focus({preventScroll:true});}
comparison.addEventListener('click',e=>{
  const btn=e.target.closest('[data-do]');if(!btn||btn.disabled)return;
  const n=btn.closest('[data-specimen]'),d=n.dataset.specimen,s=memory.get(d),action=btn.dataset.do,[op,...args]=action.split(':'),arg=args.join(':');
  if(busy(s))return;
  if(op==='halo'){s.on=!s.on;if(s.id==='spoken-on'||s.id==='spoken-off')s.answer=`Your halo is ${s.on?'on':'off'}.`;}
  if(op==='mode'){s.mode=arg;}
  if(op==='colour'){s.draft.colour=Number(arg);s.phase='known';s.mode='working';}
  if(op==='fold'){s.open=s.open.includes(arg)?s.open.filter(v=>v!==arg):[...s.open,arg];}
  if(op==='part'){s.part=s.part===arg?'':arg;}
  if((op==='part'||op==='fold')&&arg==='arc')s.mode='working';
  if((op==='part'||op==='fold')&&arg.startsWith('lights.'))s.mode='rest';
  if(op==='flip'){set(s.draft,arg,!get(s.draft,arg));s.phase='known';}
  if(op==='default'){s.draft=copy(standard);s.phase='known';}
  if(op==='undo'){s.draft=copy(s.saved);s.phase='known';}
  if(op==='all-controls'){s.kind='controls';s.answer='Your halo';s.part='state';}
  if(op==='spoken-retry'){s.kind='work';s.mode='working';refresh(d);setTimeout(()=>{if(memory.get(d)!==s)return;s.kind='colour';s.phase='known';s.mode='working';s.saved.colour=6;s.draft=copy(s.saved);s.answer='Your halo is teal now.';refresh(d);},700);return;}
  if(op==='save'){
    s.phase='saving';refresh(d);
    setTimeout(()=>{if(memory.get(d)!==s)return;s.saved=copy(s.draft);s.phase='saved';if(s.kind==='colour')s.answer=`Your halo is ${colours[s.saved.colour][0].toLowerCase()} now.`;refresh(d);setTimeout(()=>{if(memory.get(d)===s&&s.phase==='saved'){s.phase='known';refresh(d);}},2000);},700);return;
  }
  refresh(d);focusAgain(comparison.querySelector(`[data-specimen="${d}"]`),action);
});
comparison.addEventListener('input',e=>{
  const input=e.target.closest('[data-knob-path]');if(!input)return;
  const n=input.closest('[data-specimen]'),s=memory.get(n.dataset.specimen),path=input.dataset.knobPath;
  set(s.draft,path,Number(input.value));s.phase='known';
  const output=n.querySelector(`[data-readout="${path}"]`),unit=output.textContent.replace(/^[\d.]+/,'');output.textContent=Number(Number(input.value).toFixed(2))+unit;
  input.setAttribute('aria-valuetext',output.textContent);updateDirty(n,s);paint(n.querySelector('[data-phone]'),s);
});
comparison.addEventListener('change',e=>{
  const input=e.target.closest('[data-knob-path]');if(!input)return;
  const path=input.dataset.knobPath,n=input.closest('[data-specimen]'),s=memory.get(n.dataset.specimen);
  const [key,...rest]=path.split('.').reverse();if(key!=='peak'&&key!=='end')return;
  const base=rest.reverse().join('.'),other=key==='peak'?'end':'peak',bound=key==='peak'?'min':'max';
  const partner=n.querySelector(`[data-knob-path="${base}.${other}"]`);if(!partner)return;
  const value=key==='peak'?Math.min(1,get(s.draft,path)+.01):Math.max(.01,get(s.draft,path)-.01);
  partner[bound]=value;partner.closest('[data-knob]').querySelector(`[data-range-${bound}]`).textContent=Number(value.toFixed(2));
});
scene.innerHTML=scenes.map(([id,label])=>`<option value="${id}">${esc(label)}</option>`).join('');
const params=new URLSearchParams(location.search);
scene.value=scenes.some(([id])=>id===params.get('state'))?params.get('state'):'idle';
theme.value=params.get('theme')==='light'?'light':'dark';
direction.value=directions.some(([id])=>id===params.get('direction'))?params.get('direction'):'all';
scene.addEventListener('change',()=>{memory.clear();render();});
theme.addEventListener('change',()=>render({keep:true}));
direction.addEventListener('change',()=>render({keep:true}));
render();
