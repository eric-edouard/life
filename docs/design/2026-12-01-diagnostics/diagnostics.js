import { AskCard, EdgeView, QuestionBlock, StepsLine } from '../system/index.js';
import { esc, tick, pie } from '../system/parts.js';
import { byId, scenes, scenarios } from './states.js';

const variants = [
  ['a','What needs checking','Recommended · the main finding, the check action, then the readings that support it.'],
  ['b','One report','One report in a familiar fixed order, ready to check again or copy.'],
  ['c','Follow the audio','Separate the Mac from the audio path: pendant, phone, then server.']
];
const build = 'Build 20261201.1000 · iOS 26.1';
const group = html => '<div class="cluster">'+html+'</div>';
const stack = html => '<div class="reading-list">'+html+'</div>';
const quiet = text => '<p style="font-size:var(--text-body);color:var(--muted)">'+esc(text)+'</p>';
const heading = text => '<h2 style="font-size:var(--text-profile);font-weight:650;line-height:1.2">'+esc(text)+'</h2>';
const title = text => '<h3 style="font-size:var(--text-header);font-weight:650">'+esc(text)+'</h3>';
const label = text => '<h4 style="font-size:var(--text-title);font-weight:650">'+esc(text)+'</h4>';
const foot = text => '<p style="font-size:var(--text-line);color:var(--muted)">'+esc(text)+'</p>';
const button = (text,action,primary=false,busy=false) => QuestionBlock({answers:[text],recommended:primary?text:undefined,attrs:'data-action="'+esc(action)+'"'+(busy?' disabled aria-busy="true" style="opacity:.55"':'')});
const mark = state => state==='ok'?tick:state==='busy'?pie(0):state==='flag'?'<span class="td" aria-hidden="true" style="margin-right:.3rem">!</span>':'<span style="color:var(--muted);margin-right:.3rem" aria-hidden="true">●</span>';
const status = value => ['Works','Fine','Yes'].includes(value)?'ok':value==='Checking'?'busy':['No answer','Not paired','Failing'].includes(value)?'flag':'off';
const val = (value,state) => '<span style="color:var(--'+(state==='flag'?'flag':state==='off'||state==='busy'?'muted':'fg')+');font-weight:650">'+esc(value)+'</span>';
const readings = s => [
  ['life','Life answers',s.life,status(s.life)],
  ['server','Pendant server answers',s.server,status(s.server)],
  ['pendant','Pendant connected',s.pendant?'Yes':'No',s.pendant?'ok':'off'],
  ['uploads','Uploads',s.uploads??'Not available',s.uploads?status(s.uploads):'off'],
  ['audio','Audio waiting on the phone',s.audio??'Not available','off']
];
const row = ([,name,value,state]) => '<div class="reading"><span>'+esc(name)+'</span><span>'+mark(state)+val(value,state)+'</span></div>';
const marked = ([,name,value,state]) => '<div class="marked"><span>'+mark(state)+'</span><div>'+label(name)+'<p style="font-size:var(--text-body)">'+val(value,state)+'</p>'+'</div></div>';
const fact = (name,value) => '<div class="reading"><span style="color:var(--muted)">'+esc(name)+'</span><span>'+esc(value)+'</span></div>';
const problems = s => readings(s).filter(r=>r[3]==='flag'||r[0]==='pendant'&&r[2]==='No');
function outcome(s) {
  if(s.checking) return ['Checking your connections','The phone is checking whether Life and the pendant server answer. The other readings are unchanged until new data arrives.'];
  if(s.life==='No answer'&&s.server==='No answer') return ['Neither connection answers','The phone could not reach either connection. Check its network, then run the checks again.'];
  if(s.life==='Not paired'&&s.server==='Not paired') return ['Neither connection is paired','Ask “connection” to see how to pair this phone.'];
  const flags=problems(s);
  if(flags.length>1) return ['Several readings need attention','The readings below are separate. One failed reading does not mean the others failed.'];
  if(s.life==='No answer') return ['Life isn’t answering','The Mac did not answer the phone. It may be asleep or offline.'];
  if(s.life==='Not paired') return ['Life is not paired','This phone cannot read Life until it is paired. Ask “connection” to see the pairing steps.'];
  if(s.server==='No answer') return ['The pendant server isn’t answering','A connection check can be repeated. Audio may still be waiting on this phone.'];
  if(s.server==='Not paired') return ['The pendant server is not paired','Ask “connection” to see how to pair it.'];
  if(s.uploads==='Failing') return ['Uploads are failing','Audio is waiting on this phone. Running checks will not retry an upload.'];
  if(!s.pendant) return ['The pendant is not connected','The phone cannot confirm that the pendant is recording from this reading.'];
  if(s.life==='Checking'||s.server==='Checking') return ['Waiting for a connection reading','A connection has not returned its result yet.'];
  if(!s.uploads) return ['Upload status is unavailable','The connections answer, but the phone has no upload reading. That does not mean nothing is waiting.'];
  if(s.audio!=='None') return ['Audio is waiting on the phone','The last upload reading reports no error. This audio has not been sent yet.'];
  return ['The checks look good','Both connections answer, the pendant is connected, and no audio is waiting.'];
}
const checkButton = s => button(s.checking?'Checking…':'Run all checks','check',true,s.checking);
const copyButton = s => button(s.copied?'Copied':'Copy report','copy',false,s.checking);
const actions = s => group(checkButton(s)+copyButton(s));
const progress = s => s.checking?StepsLine({verb:'Checking',what:'both connections'}):s.completed?foot('Connection checks finished. The readings now reflect the result.'): '';
const reportInfo = s => group(foot(build)+foot('The report contains the build and available readings, without addresses or tokens.')+(s.debug?button('Capture dump','dump'): ''));
function diagnostics(s,v) {
  const r=readings(s), [head,why]=outcome(s);
  if(v==='a'){
    const attention=problems(s);
    const ids=new Set(attention.map(r=>r[0]));
    return group(heading(head)+quiet(why))+group(checkButton(s)+progress(s))+
      (attention.length?group(title('Needs attention')+stack(attention.map(marked).join(''))):'')+
      group(title(attention.length?'Other readings':'Readings')+stack(r.filter(x=>!ids.has(x[0])).map(row).join('')))+copyButton(s)+reportInfo(s);
  }
  if(v==='b') return group(heading(head)+quiet(why))+progress(s)+AskCard({body:stack(r.map(row).join(''))+foot(build),answers:actions(s)})+group(foot('The report contains the build and available readings, without addresses or tokens.')+(s.debug?button('Capture dump','dump'):''));
  return group(heading(head)+quiet(why))+
    group(title('Life on your Mac')+marked(r[0]))+
    group(title('Audio path')+stack([r[2],r[4],r[3],r[1]].map(marked).join('')))+
    group(actions(s)+progress(s))+reportInfo(s);
}

// Debug-only examples: all figures and raw strings are invented. These are not public diagnostics readings.
function capture(s) {
  const sc=s.scenario;
  const disconnected=['offlineBacklog','busyElsewhere','bluetoothOff','disconnectMidDrain','neverSetUp','outOfRange'].includes(sc);
  const storage=sc==='full'?'3000 / 3000 pages (fresh)':'20 / 3000 pages (fresh)';
  const paused=sc==='paused'||sc==='full';
  const unknown=sc==='neverSetUp'||sc==='bluetoothOff';
  return [
    ['Availability',sc==='bluetoothOff'?'poweredOff':'available'],
    ['Connection',sc==='neverSetUp'?'scanning':disconnected?'notReady':'ready'],
    ['Recording',unknown?'unknown':paused?'paused':'recording'],
    ['Last known recording',unknown?'unknown':'recording (last known)'],
    ['Sync',sc==='disconnectMidDrain'?'interrupted':disconnected?'waiting':'idle'],
    ['Backlog',unknown?'unknown':sc==='offlineBacklog'?'600 pages (last known)':sc==='full'?'3000 pages (fresh)':'20 pages (fresh)'],
    ['Battery',unknown?'unknown':sc==='lowBattery'?'12% (fresh)':'76% (fresh)'],
    ['Charging',unknown?'unknown':sc==='lowBattery'?'false (fresh)':'true (fresh)'],
    ['Pendant storage',unknown?'unknown':storage],
    ['Last contact',unknown?'never':disconnected?'09:30:12 (last known)':'09:41:00 (fresh)'],
    ['Last button',unknown?'never':'09:28:00 (last known)'],
    ['Last ACK',unknown?'none':'184'],
    ['Incidents',sc==='corruptPage'?'corrupt page':sc==='full'?'storage full':'None'],
    ['Phone free','18 GB']
  ];
}
const debugFacts = rows => stack(rows.map(([k,v])=>fact(k,v)).join(''));
function dump(s,v) {
  const fake=s.scenario!==null;
  const statusRows=capture(s);
  const statusSection=group(title('Status')+debugFacts(statusRows));
  const groupedStatus=group(title('Pendant status')+debugFacts(statusRows.filter(([k])=>!['Sync','Backlog','Last ACK','Phone free'].includes(k))))+group(title('Sync and phone')+debugFacts(statusRows.filter(([k])=>['Sync','Backlog','Last ACK','Phone free'].includes(k))));
  const wakes=group(title('Background wakes')+debugFacts([
    ['Wakes logged',s.emptyWakes?'0':'2'],
    ['File','/example/Library/Capture/wakes.jsonl'],
    ...s.emptyWakes?[]:[['Dec 1, 09:40:13','1.2 s · 20 pushed, 0 pulled, 0 dup · 32 KB'],['Dec 1, 09:31:00','0.5 s · 0 pushed, 0 pulled, 2 dup · 0 KB']]
  ])+(s.emptyWakes?quiet('No background wakes logged yet.'): ''));
  const intents=group(title('Intents')+button('Pause recording','intent:Pause')+button('Resume recording','intent:Resume')+button('Sync now','intent:Sync')+button('Reconnect','intent:Reconnect')+(fake?button('Press in 3s','intent:Press once'): '')+(s.feedback&&!s.simulationFeedback?foot(s.feedback):''));
  const simulation=group(title('Simulated Pendant')+
    '<label class="scenario-select">Scenario<select data-scenario style="background:var(--tint);color:var(--fg);border:0;border-radius:var(--control-radius);padding:.5rem"><option value="real"'+(!fake||s.relaunch?' selected':'')+'>Real Pendant</option>'+
    scenarios.map(([id,name])=>'<option value="'+id+'"'+(id===s.scenario&&!s.relaunch?' selected':'')+'>'+esc(name)+'</option>').join('')+'</select></label>'+
    (fake?quiet('Returning to the real pendant requires relaunching the app.')+button('Toggle recording','intent:Toggle recording')+button('Record 100 pages','intent:Record 100 pages'):'')+
    (s.relaunch?foot('Real pendant selected. Relaunch before using the real transport.'): '')+
    (s.feedback&&s.simulationFeedback?foot(s.feedback): ''));
  const compose = section => AskCard({body:section});
  return group(heading('Capture dump')+quiet('Developer build only. These are fictional capture readings and simulated intents.'))+
    (v==='a'?simulation+intents+statusSection+wakes:v==='b'?compose(statusSection+wakes)+intents+simulation:groupedStatus+wakes+intents+simulation)+button('Diagnostics','back');
}
const svg = paths => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths+'</svg>';
const mic=svg('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
function phone(s,v) {
  const unreachable=s.life==='No answer';
  return '<div class="phone life-system" data-phone="'+v+'" style="color-scheme:inherit;background:var(--bg);border-radius:2.5rem;--r:2.5rem">'+EdgeView({state:unreachable?'still':'rest'})+
    '<div class="chrome"><small>9:41</small><small aria-label="Signal and battery">▮▮▮ &nbsp; ▰</small></div>'+
    '<div class="chrome"><button style="border-radius:100vw;background:var(--tint);'+(unreachable?'color:var(--flag)':'')+'" aria-label="'+(unreachable?'Life out of reach':'Waiting on you: 2')+'" disabled>'+(unreachable?'!':'2')+'</button><button style="border-radius:100vw;background:var(--tint)" aria-label="Pendant status (preview)" disabled>●</button></div>'+
    '<div class="turn" tabindex="0" aria-label="'+esc(s.label)+'"><div class="stack"><p style="color:var(--muted);font-size:var(--text-line)">Diagnostics'+(s.dump?' / Capture dump':'')+'</p><div class="stack" aria-live="polite">'+(s.dump?dump(s,v):diagnostics(s,v))+'</div></div></div>'+
    '<div class="field" style="background:var(--tint);border-radius:100vw"><span style="color:var(--muted)">Ask Life</span><button aria-label="Microphone (preview)" disabled>'+mic+'</button></div><div class="home" style="background:var(--fg);border-radius:100vw"></div></div>';
}
const scene=document.querySelector('#scene'), theme=document.querySelector('#theme'), direction=document.querySelector('#direction'), compare=document.querySelector('#comparison');
scene.innerHTML=scenes.map(s=>'<option value="'+s.id+'">'+esc(s.label)+'</option>').join('');
scene.value=scenes[0].id;theme.value='dark';direction.value='all';
let states={};
function render(reset=false){
  document.documentElement.dataset.theme=theme.value;
  if(reset) states=Object.fromEntries(variants.map(([v])=>[v,byId(scene.value)]));
  compare.innerHTML=variants.filter(([v])=>direction.value==='all'||direction.value===v).map(([v,name,desc])=>'<article class="specimen"><header><h2>'+v.toUpperCase()+' · '+esc(name)+'</h2><p>'+esc(desc)+'</p></header>'+phone(states[v],v)+'</article>').join('');
}
function replace(v,s,keep=true){
  const node=compare.querySelector('[data-phone="'+v+'"]');
  const scroll=node?.querySelector('.turn').scrollTop??0;
  states[v]=s;
  if(!node)return;
  node.outerHTML=phone(s,v);
  const updated=compare.querySelector('[data-phone="'+v+'"] .turn');
  if(keep)updated.scrollTop=scroll;
  updated.focus({preventScroll:true});
}
scene.onchange=()=>render(true);theme.onchange=()=>render();direction.onchange=()=>render();
compare.addEventListener('click',e=>{
  const b=e.target.closest('button[data-action]');if(!b||b.disabled)return;
  const v=b.closest('[data-phone]').dataset.phone,s=states[v],action=b.dataset.action;
  if(action==='check'){
    const pending={...s,life:'Checking',server:'Checking',checking:true,copied:false,completed:false};
    replace(v,pending);
    setTimeout(()=>{if(states[v]===pending)replace(v,{...s,checking:false,copied:false,completed:true,life:s.life==='Checking'?'Works':s.life,server:s.server==='Checking'?'Works':s.server});},1100);
  }else if(action==='copy'){
    const copied={...s,copied:true};replace(v,copied);
    setTimeout(()=>{if(states[v]===copied)replace(v,{...s,copied:false});},1500);
  }else if(action==='dump')replace(v,byId('dump-real'),false);
  else if(action==='back')replace(v,byId('debug-entry'),false);
  else if(action.startsWith('intent:'))replace(v,{...s,feedback:action.slice(7)+' requested in this example.',simulationFeedback:['intent:Toggle recording','intent:Record 100 pages'].includes(action)});
});
compare.addEventListener('change',e=>{
  if(!e.target.matches('[data-scenario]'))return;
  const v=e.target.closest('[data-phone]').dataset.phone, s=states[v], key=e.target.value;
  if(key==='real')replace(v,{...s,relaunch:!!s.scenario});
  else if(key===s.scenario)replace(v,{...s,relaunch:false});
  else replace(v,{...byId('dump-'+key),feedback:'Scenario selected in this example.',simulationFeedback:true});
});
render(true);
