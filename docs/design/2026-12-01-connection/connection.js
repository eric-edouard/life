import { AskCard, QuestionBlock } from '../system/index.js';
import { esc, pie, tick } from '../system/parts.js';
import { scenes } from './states.js';

const directions = [
  ['a','What to do','Recommended · the consequence and next action, then the evidence.'],
  ['b','What happened','One complete reading per connection, with the checks before its controls.'],
  ['c','Both at a glance','Both readings together at the top; the controls and evidence follow in matching groups.'],
];
const names = {life:'Life',server:'Pendant server'};
const host = {life:'The Mac',server:'The server'};
const targetAddress = {life:'new-studio.example.test',server:'new-audio.example.test'};
const oldAddress = {life:'studio.example.test',server:'audio.example.test'};
const svg = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const macMark = svg('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>');
const serverMark = svg('<rect x="4" y="3" width="16" height="8" rx="2"/><rect x="4" y="13" width="16" height="8" rx="2"/><path d="M7.5 7h.01M7.5 17h.01M11 7h5M11 17h5"/>');
const offlineMark = svg('<path d="m3 3 18 18M2 8a16 16 0 0 1 4-2M10 5a16 16 0 0 1 12 3M5 12a11 11 0 0 1 5-2M15 11a11 11 0 0 1 4 1M9 16a5 5 0 0 1 6 0M12 20h.01"/>');
const mic = svg('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
const disc = mark => `<span class="disc" style="background:var(--tint)">${mark}</span>`;
const quiet = text => `<p style="color:var(--muted);font-size:var(--text-body)">${esc(text)}</p>`;
const heading = (text, size='profile') => `<h2 style="font-size:var(--text-${size});font-weight:650;line-height:1.18;letter-spacing:-.025em">${esc(text)}</h2>`;
const group = (html) => `<div class="section-stack">${html}</div>`;
const tile = html => `<div class="box">${html}</div>`;
const label = text => `<h3 style="font-size:var(--text-title);font-weight:650">${esc(text)}</h3>`;
const fact = (name,value) => `<div class="facts-row"><span style="color:var(--muted)">${esc(name)}</span><span>${esc(value)}</span></div>`;
const button = (text,action,primary=false,busy=false) => QuestionBlock({answers:[text],recommended:primary?text:undefined,attrs:`data-action="${esc(action)}"${busy?' disabled aria-busy="true"':''}`});
const choices = (left,right,action,primary=true) => QuestionBlock({answers:[left,right],recommended:primary?right:undefined,attrs:`data-action="${esc(action)}"`});
const issues = link => ['unreachable','notPaired','unreadable'].includes(link.outcome);
const words = link => ({works:'Connected',checking:'Checking',unreachable:'No answer',notPaired:'Not paired',unreadable:'Thread unreadable'})[link.outcome];
const mark = (state) => state==='passed'?tick:state==='running'?pie(.4):state==='failed'?'<span class="td" aria-hidden="true">×</span>':'<span style="color:var(--muted)" aria-hidden="true">○</span>';
const check = (text,state) => `<div class="check-row"><span>${mark(state)}</span><span style="color:var(--${state==='failed'?'flag':state==='waiting'?'muted':'fg'})">${esc(text)}</span><span style="margin-left:auto;text-align:right;font-size:var(--text-line);color:var(--muted)">${{passed:'Passed',running:'Checking',failed:'Failed',waiting:'Not checked'}[state]}</span></div>`;
function lines(labels,passed,failedAt=-1,running=false) {
  return labels.map((text,i)=>check(text,i===failedAt?'failed':i<passed?'passed':running&&i===passed?'running':'waiting')).join('');
}
function reason(link,offline) {
  if (!link.address) return link.kind==='life'?'Inbox and Matters need Life on your Mac.':'Recording goes on; nothing is sent.';
  if (link.outcome==='checking') return 'Waiting for a fresh reading.';
  if (link.outcome==='notPaired') return `${host[link.kind]} does not know this phone any more. Pair again.`;
  if (link.outcome==='unreadable') return link.reason;
  if (link.outcome==='unreachable') return offline ? (link.kind==='life'?'This phone has no network connection.':'Audio waits on this phone.') : (link.kind==='life'?'The Mac did not answer. It may be asleep or offline.':'The server did not answer. Audio waits on this phone.');
  return '';
}
function status(link,offline,compact=false) {
  const state = link.outcome==='works'?tick:link.outcome==='checking'?pie(.4):'<span class="td" aria-hidden="true">!</span>';
  return `<div class="status-row">${disc(link.kind==='life'?macMark:serverMark)}<div>${label(names[link.kind])}<p style="color:var(--${issues(link)?'flag':'fg'});font-weight:650">${state} ${words(link)}</p>${!compact&&reason(link,offline)?quiet(reason(link,offline)):''}</div></div>`;
}
function checks(link) {
  if (!link.address || (!link.show && link.outcome==='works')) return '';
  const names = [`${host[link.kind]} answers`,'It knows this phone',...(link.kind==='life'?['Your thread reads']:[])];
  const fail = ({unreachable:0,notPaired:1,unreadable:2})[link.outcome] ?? -1;
  return group(lines(names,fail>=0?fail:link.outcome==='works'?names.length:0,fail,link.outcome==='checking'));
}
function waiting(link) {
  if (!link.address || link.kind!=='server') return '';
  const pending = (link.waiting??[]).map(([name,value])=>fact(name,value)).join('');
  const error = link.uploadError ? `<p class="td">Upload failing</p>${quiet(link.uploadError)}`:'';
  const edits = (link.refused??[]).map(([title,why],i)=>group(label(title)+quiet(why)+button('OK',`dismiss:${i}`))).join('');
  return (pending||error?group(label('Waiting')+tile(pending+error)):'')+(edits?group('<h3 class="td" style="font-size:var(--text-title)">Refused by the server</h3>'+edits):'');
}
function evidence(link) {
  if (!link.address) return '';
  return group(checks(link)+tile(fact('Address',link.address)+(link.checked?fact(link.outcome==='works'?'Checked':'Last reading',link.checked):'')));
}
function actions(link,layout) {
  if (!link.address) return button('Pair',`pair:${link.kind}`,true);
  const busy = link.outcome==='checking';
  const checkWord = issues(link)?'Try again':'Check now';
  if (link.outcome==='notPaired') return group(button('Pair again',`pair:${link.kind}`,true)+button('Try again',`check:${link.kind}`));
  if ((layout!=='a' || !issues(link)) && !busy) return choices('Pair again',checkWord,`both:${link.kind}`,issues(link));
  return group(button(busy?'Checking…':checkWord,`check:${link.kind}`,issues(link),busy)+button('Pair again',`pair:${link.kind}`,false,busy));
}
function answerHeadline(s) {
  const [life,server] = s.links;
  if (s.offline) return 'This phone is offline';
  if (issues(life)&&issues(server)) return 'Both connections need attention';
  if (issues(life)) return life.outcome==='unreadable'?'Your thread did not read':life.outcome==='notPaired'?'Pair with Life':'Your Mac isn’t answering';
  if (issues(server)) return server.outcome==='notPaired'?'Pair the pendant server':'The server isn’t answering';
  if (s.links.some(l=>l.outcome==='checking')) return 'Checking your connection';
  if (server.refused?.length) return 'Some edits weren’t accepted';
  if (server.uploadError) return 'Audio is waiting to upload';
  return 'Your two connections';
}
function connection(s,v) {
  const urgency = l => issues(l)?3:l.refused?.length||l.uploadError?2:l.waiting?.length?1:0;
  const links = v==='a'?[...s.links].sort((a,b)=>urgency(b)-urgency(a)):s.links;
  if(v==='a') return heading(answerHeadline(s))+links.map(link=>group(status(link,s.offline)+(issues(link)?actions(link,v)+evidence(link)+waiting(link):waiting(link)+actions(link,v)+evidence(link)))).join('');
  if(v==='b') return heading('Your connection')+links.map(link=>group(AskCard({title:names[link.kind],mark:disc(link.kind==='life'?macMark:serverMark),line:`<span style="color:var(--${issues(link)?'flag':'fg'})">${esc(words(link))}</span>`,body:group((reason(link,s.offline)?quiet(reason(link,s.offline)):'')+evidence(link)+waiting(link)),answers:actions(link,v)}))).join('');
  return heading('Your connection')+tile(links.map(link=>status(link,s.offline,true)).join(''))+links.map(link=>group(label(names[link.kind])+(reason(link,s.offline)?quiet(reason(link,s.offline)):'')+actions(link,v)+waiting(link)+evidence(link))).join('');
}
function pairContent(s,v) {
  const isStart=s.phase==='start', isConfirm=s.phase==='confirm', isRunning=s.phase==='running';
  const title=isStart||isConfirm?'Pair with your Mac':isRunning?'Pairing':s.phase==='done'?'Paired':s.errors?.some(e=>!e)?'Partly paired':'Not paired';
  const addresses=s.targets.map(k=>fact(names[k],targetAddress[k])).join('');
  const old=s.targets.filter(k=>!s.first&&(!s.original||s.original[k]));
  const replacement=old.length?`This replaces ${old.map(k=>`${names[k]} at ${s.original?.[k]??oldAddress[k]}`).join(' and ')}. Pair only if it moved to the address above.`:'This connects this iPhone to the addresses shown.';
  const setup=`<ol class="pair-steps"><li>Open Life on your Mac.</li><li>Scan the code on its last step with the iPhone Camera.</li></ol>${s.invalid?'<p class="td" role="status">That isn’t a pairing link.</p>':''}`;
  const progress=s.targets.map((key,i)=>{
    const labels=['The link is valid',`${host[key]} accepts this phone`,...(key==='life'?['Your thread reads']:[])];
    const passed=s.passed?.[i]??0, error=s.errors?.[i], kept=s.kept?.[i]??(passed===labels.length);
    const active=isRunning && s.targets.slice(0,i).every((k,j)=>s.passed[j]===(k==='life'?3:2));
    if(error) labels[passed]=['The link did not work',`${host[key]} did not accept this phone`,'Your thread did not read'][passed];
    return group(label(names[key])+lines(labels,passed,error?passed:-1,active)+(error?quiet(error+(!kept&&old.includes(key)?' Your old pairing is unchanged.':'')):'')+(kept&&!error?quiet('Pairing kept.') :''));
  }).join('');
  const body=isStart?setup:isConfirm?tile(addresses)+quiet(replacement):tile(addresses)+progress;
  const main=isStart?button('Paste link','paste',true):isConfirm?button('Pair this phone','confirm',true):isRunning?button('Pairing…','none',true,true):button(s.phase==='done'?'Done':s.errors?.some(e=>e?.includes('Make a new'))?'New link':'Try again',s.phase==='done'?'done':'retry',true);
  const cancel=isConfirm||s.phase==='failed'?button('Cancel','cancel'):'';
  const alternate=isStart?quiet('Already have the link? Paste it instead of scanning.'):'';
  const controls=group(main+cancel+alternate);
  if(v==='a') return heading(title)+group(body)+controls;
  if(v==='b') return heading(title)+AskCard({mark:disc(macMark),title:isStart?'Connect this phone':isConfirm?'Check where it will connect':isRunning?'Checking the link':'Pairing result',body:group(body),answers:controls});
  return heading(title)+tile(`<div class="status-row">${disc(macMark)}<div>${label(isStart?'Your Mac':isConfirm?'New pairing':isRunning?'Checking':'Pairing result')}${quiet(isStart?'Connect once, then ask Life here.':isConfirm?'Only the listed connections change.':isRunning?'The checks update in place.':s.phase==='done'?'Check the result below.':'See what was kept below.')}</div></div>`)+group(body)+controls;
}
function notice(s) {
  // This header-only, non-interactive notice is already picked; the three layouts deliberately share it.
  return `<div class="status-row" role="status">${disc(s.offline?offlineMark:macMark)}<div>${label(s.title)}<p style="color:var(--muted)">${s.settled?tick:''}${esc(s.line)}</p></div></div>`;
}
const scene=document.querySelector('#scene'), theme=document.querySelector('#theme'), direction=document.querySelector('#direction'), compare=document.querySelector('#comparison');
const byId = id => structuredClone(scenes.find(s=>s.id===id)??scenes[0]);
scene.innerHTML=scenes.map(s=>`<option value="${s.id}">${esc(s.label)}</option>`).join('');
const params=new URLSearchParams(location.search);
if(scenes.some(s=>s.id===params.get('scene'))) scene.value=params.get('scene');
if(['dark','light'].includes(params.get('theme'))) theme.value=params.get('theme');
if(['a','b','c'].includes(params.get('direction'))) direction.value=params.get('direction');
let states={}, previous={};
function phone(s,v) {
  const life=s.links?.[0], out=s.kind==='notice'&&!s.settled || life?.outcome==='unreachable'||life?.outcome==='unreadable';
  const first=s.kind==='pair'&&s.first;
  const top=first?'':`<div class="phone-chrome"><button style="border-radius:100vw;background:var(--tint);${out?'color:var(--flag)':''}" aria-label="${out?'Life is out of reach':'Waiting on you: 2'}" ${out?'data-action="connection"':'disabled'}>${out?'!':'2'}</button><button style="border-radius:100vw;background:var(--tint)" aria-label="Pendant recording" disabled>●</button></div>`;
  const caption=s.kind==='connection'?quiet('Connection'):s.kind==='pair'&&!first?quiet('Pair'):'';
  const content=s.kind==='connection'?connection(s,v):s.kind==='pair'?pairContent(s,v):notice(s);
  return `<div class="phone-frame life-system" style="color-scheme:inherit;background:var(--bg);border-radius:2.5rem" data-phone="${v}"><div class="phone-chrome"><small>9:41</small><small aria-label="Cell signal and battery">▮▮▮ &nbsp; ▰</small></div>${top}<div class="turn-scroll" tabindex="0" aria-label="${esc(s.label)}"><div class="turn-stack">${caption}${content}</div></div>${first?'':`<div class="ask-bar" style="background:var(--tint);border-radius:100vw"><span style="color:var(--muted)">Ask Life</span><button aria-label="Microphone (preview)" disabled>${mic}</button></div>`}<div class="home-line" style="background:var(--fg);border-radius:100vw"></div></div>`;
}
function render(reset=false) {
  document.documentElement.dataset.theme=theme.value;
  if(reset) {previous={};states=Object.fromEntries(directions.map(([v])=>[v,byId(scene.value)]));}
  compare.innerHTML=directions.filter(([v])=>direction.value==='all'||direction.value===v).map(([v,name,desc])=>`<article class="specimen" data-variant="${v}"><header><h2>${v.toUpperCase()} · ${esc(name)}</h2><p class="variant-caption">${esc(desc)}</p></header>${phone(states[v],v)}</article>`).join('');
}
function replace(v,s,keepScroll=false) {
  const node=compare.querySelector(`[data-phone="${v}"]`), scroll=node.querySelector('.turn-scroll').scrollTop;
  states[v]=s; node.outerHTML=phone(s,v);
  const updated=compare.querySelector(`[data-phone="${v}"] .turn-scroll`);
  if(keepScroll) updated.scrollTop=scroll;
  updated.focus({preventScroll:true});
}
scene.addEventListener('change',()=>render(true)); theme.addEventListener('change',()=>render()); direction.addEventListener('change',()=>render());
compare.addEventListener('click',event=>{
  const button=event.target.closest('button[data-action]'); if(!button||button.disabled)return;
  const v=button.closest('[data-phone]').dataset.phone, s=states[v];
  let [action,key]=button.dataset.action.split(':');
  if(action==='both') action=button.dataset.i==='0'?'pair':'check';
  if(action==='check') {
    const index=s.links.findIndex(l=>l.kind===key); const result=structuredClone(s.links[index]);
    replace(v,{...s,links:s.links.map(l=>l.kind===key?{...l,outcome:'checking',checked:null,show:true}:l)},true);
    // A fixed fictional reading, not a network operation or an estimate of real latency.
    const processing=states[v]; setTimeout(()=>{if(states[v]!==processing)return; replace(v,{...s,links:s.links.map(l=>l.kind===key?{...result,show:true,checked:result.outcome==='works'?'just now':result.checked}:l)},true);},1000);
  } else if(action==='dismiss') {const l=s.links[1];l.refused.splice(Number(key),1);replace(v,s,true);}
  else if(action==='pair') {previous[v]=structuredClone(s);replace(v,{...byId('pair-again'),targets:[key],original:Object.fromEntries(s.links.map(l=>[l.kind,l.address]))});}
  else if(action==='paste') replace(v,{...byId('pair-confirm'),first:s.first,targets:s.targets,original:s.original});
  else if(action==='retry'&&s.errors?.some(e=>e?.includes('Make a new'))) replace(v,{...s,phase:'start',invalid:false});
  else if(action==='confirm'||action==='retry') {
    const running={...s,phase:'running',passed:s.targets.map((_,i)=>i===0?1:0),errors:undefined,kept:undefined}; replace(v,running);
    setTimeout(()=>{if(states[v]!==running)return;replace(v,{...running,phase:'done',passed:s.targets.map(k=>k==='life'?3:2)});},1200);
  } else if(action==='cancel') replace(v,previous[v]??byId(s.first?'pair-first':'pair-again'));
  else if(action==='done') {const next=previous[v]??byId('healthy');next.links=next.links.map(l=>{const i=s.targets.indexOf(l.kind);return i<0?l:{...l,address:targetAddress[l.kind],outcome:s.errors?.[i]?'unreadable':'works',reason:s.errors?.[i],checked:s.errors?.[i]?null:'just now',show:true};});replace(v,next);}
  else if(action==='connection'&&s.kind==='notice') replace(v,byId(s.offline?'offline':'mac-away'));
});
render(true);
