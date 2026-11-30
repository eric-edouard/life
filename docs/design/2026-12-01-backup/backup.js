import { AskCard, QuestionBlock } from '../system/index.js';
import { MARK, esc, pie, tick } from '../system/parts.js';
import { scenes, file, folder, previous } from './states.js';

const directions = [
  ['a','Next step','Recommended · an answer, its consequence, then the next useful action.'],
  ['b','The copy','The ZIP or the restored folder is the object you work with.'],
  ['c','Two jobs','Create and restore stay in the same places as their states change.'],
];
const mic = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg>';
const group = (html, cls='group') => `<div class="${cls}">${html}</div>`;
const p = (text, muted=false) => `<p style="font-size:var(--text-body);color:var(--${muted?'muted':'fg'})">${esc(text)}</p>`;
const h = (text, size='profile') => `<h2 style="font-size:var(--text-${size});line-height:1.16;font-weight:650;letter-spacing:-.025em">${esc(text)}</h2>`;
const label = text => `<h3 style="font-size:var(--text-title);font-weight:650">${esc(text)}</h3>`;
const mark = kind => `<span class="disc" style="background:var(--tint)">${MARK[kind]}</span>`;
const act = (word, action, filled=false, disabled=false) => QuestionBlock({answers:[word],recommended:filled?word:undefined,attrs:`data-action="${action}"${disabled?' disabled style="opacity:.45"':''}`});
const fact = (name,value) => `<div class="fact"><span style="color:var(--muted)">${esc(name)}</span><b>${esc(value)}</b></div>`;
const box = html => `<div class="box">${html}</div>`;
const status = (text, good=false) => `<p style="color:var(--${good?'ok':'flag'});font-size:var(--text-title);font-weight:650">${good?tick:''}${esc(text)}</p>`;
const contents = 'Raw recordings, your library, edits waiting to sync and timeline. Playback audio is rebuilt. Upload history stays out.';
const restoreHelp = 'Unzip a Life backup in Files first. Life checks the folder and restores a copy without replacing your library.';
const privateCopy = 'This file contains private recordings and library data. Keep it somewhere safe, off this phone.';
const work = {create:'Backing up your phone',restore:'Checking and restoring your backup',switch:'Preparing the restored library'};
const headline = s => ({
  idle:'Back up this phone',
  ready:'Your backup is ready',
  working:work[s.job],
  restored:s.already?'This backup is already restored':'Your backup is restored',
  scheduled:'Switch scheduled',
  failed:s.job==='create'?'Couldn’t create a backup':s.job==='restore'?'Couldn’t restore the backup':'Couldn’t prepare the switch',
})[s.phase];
const reportFacts = s => (s.already?'':fact('Conversations','84')+fact('Recorded pages','1,250'));
const omissions = s => (s.unsupported??[]).map(item=>group(status('Not restored: '+item.what)+p(item.reason,true))).join('');
const reportMeaning = s => s.last==='recovery'?'The separate restored copy is ready. Your previous library remains in its folder.':s.already?'The separate copy already exists. Nothing was written again. Your current library is still in use.':'Life checked the backup and restored it into a separate folder. Your current library is unchanged.';
const nextLaunch = 'Close Life from the app switcher, then open it again. Your current library stays in use until then.';
const switchDisclosure = 'On the next launch, the restored library replaces your current library. The current one is kept in a previous folder and never deleted. Recordings and changes made since the backup will remain only in that previous folder. Playback audio will be rebuilt.';
function lastSwitch(s) {
  if (!s.last) return '';
  const options={
    switched:[true,'Using the restored library','The library it replaced is kept in '+previous+'.'],
    first:[true,'Using the restored library','There was no previous library to keep.'],
    failed:[false,'Couldn’t switch libraries','The restored folder is missing. Your current library is still in use. Restore an intact backup to try again.'],
    recovery:[false,'Couldn’t put your library back','The switch failed. Your previous library is kept in '+previous+'. It could not be moved back into place.'],
  };
  const [good,title,body]=options[s.last];
  return group(status(title,good)+p(body));
}
function createAction(disabled=false, primary=true) {
  return act('Create backup','create',primary,disabled);
}
function restoreAction(disabled=false, primary=false) {
  return act('Restore backup','pick',primary,disabled);
}
function fileTile() {
  return box(`<div class="row">${mark('doc')}<div>${label('Life backup · 30 Nov')}${p('ZIP · 1.2 GB',true)}</div></div>`);
}
function restoreTile(s) {
  return box(label('Separate copy')+p(folder,true)+reportFacts(s));
}
function safeFailure(s) {
  if(s.last==='recovery')return 'Your previous library folder was not changed.';
  return s.job==='create'?'No backup is ready to share.':s.job==='restore'?'Your current library is unchanged.':'Your current library is still in use.';
}
function progress(s) {
  const line=s.job==='create'?'Making the ZIP file':s.job==='restore'?'Checking the selected folder':'Readying the restored copy';
  // BackupStore reports the operation, not bytes or elapsed time; no made-up percentage or ETA.
  return group(`<p style="color:var(--muted)">${pie(0)} ${esc(line)}</p>`+p(s.job==='create'?'Your recordings and library remain in place.':s.job==='restore'?'Your current library stays in use while this copy is checked.':'Your current library stays in use while the new one is prepared.',true)+act('Cancel','cancel'));
}
function result(s,layout) {
  switch(s.phase) {
    case 'working':return progress(s);
    case 'ready':return group((layout==='b'?'':fileTile())+p(privateCopy)+act('Share backup','share',true));
    case 'restored':return group(p(reportMeaning(s))+(layout==='b'?'':restoreTile(s))+omissions(s)+p('Use this copy to replace this phone’s library at the next launch.',true)+act('Use restored copy','confirm',true));
    case 'scheduled':return group(p(nextLaunch)+p('Recordings and changes since the backup will remain in the previous folder.',true));
    case 'failed':return group(p(s.reason)+p(safeFailure(s),true)+act('OK','reset'));
    default:return '';
  }
}
function otherActions(s) {
  if(s.phase==='scheduled'||s.phase==='working'||s.last==='recovery')return '';
  if(s.phase==='failed')return '';
  return group(
    s.job==='create'?act('New backup','create')+p('Unzip your backup in Files before restoring.',true)+restoreAction()
      :act('Restore another','pick')+createAction(false,false)
  );
}
function recovery(s,v) {
  const body=p('Keep that folder. Your previous library is not open.')+
    p('If you have an intact backup, unzip it in Files and restore a separate copy.',true)+restoreAction(false,true);
  return v==='b'?AskCard({title:'Recover a library',mark:mark('doc'),body,answers:''}):group(h('Recover your library',v==='a'?'question':'profile')+body);
}
function nextStep(s) {
  if(s.last==='recovery'&&s.phase==='idle')return recovery(s,'a');
  if(s.phase==='idle') return group(h(headline(s),'question')+p('Make one ZIP file you can keep somewhere safe, or bring back a backup you already have.')+p(contents,true)+createAction())+
    group(label('Have a backup already?')+p(restoreHelp,true)+restoreAction());
  return group(h(headline(s),'question')+result(s,'a'))+otherActions(s);
}
function copyFirst(s) {
  const card=(title,line,body,answers,kind='doc')=>AskCard({title,line,mark:mark(kind),body,answers});
  if(s.last==='recovery'&&s.phase==='idle')return recovery(s,'b');
  if(s.phase==='idle')return h('Backup and restore','question')+
    card('A backup file','ZIP of this phone',p(contents,true),createAction())+
    card('A restored copy','From a folder in Files',p(restoreHelp,true),restoreAction());
  const isCreate=s.job==='create';
  const title=isCreate?(s.phase==='ready'?'Life backup · 30 Nov':'Backup file'):'Restored library';
  const line=s.phase==='ready'?'ZIP · 1.2 GB':s.phase==='restored'?esc(folder):s.phase==='working'?'In progress':s.phase==='scheduled'?'Next launch': 'Not completed';
  return h(headline(s),'profile')+card(title,line,group((s.phase==='restored'&&!s.already?reportFacts(s):'')+result(s,'b')),'')+otherActions(s);
}
function twoJobs(s) {
  if(s.last==='recovery'&&s.phase==='idle')return h('Backup and restore','profile')+group(group(label('Create a backup')+p('Your previous library is not open.',true)+createAction(true,false))+group(label('Restore a backup')+p('Keep the previous folder. If you have an intact backup, unzip it in Files and restore a separate copy.')+restoreAction(false,true)),'jobs');
  const busy=s.phase==='working'||s.phase==='scheduled', active=s.job==='create'?'create':'restore';
  const section=(kind,title,intro,compact) => {
    const selected=s.phase!=='idle'&&active===kind;
    const summary=label(title);
    if(!selected&&s.phase!=='idle')return group(compact);
    return group((selected?summary:group(`<div class="row">${mark(kind==='create'?'doc':'open')}<div>${summary}${p(kind==='create'?'Save a ZIP of this phone':'Bring back a saved copy',true)}</div></div>`))+
      (selected?group(h(headline(s),'header')+result(s,'c')+
        (s.phase==='ready'?act('New backup','create'):s.phase==='restored'?act('Restore another','pick'):'')):
        intro));
  };
  return h('Backup and restore','profile')+group(
    section('create','Create a backup',p(contents,true)+createAction(false,false),createAction(busy||s.last==='recovery',false))+
    section('restore','Restore a backup',p(restoreHelp,true)+restoreAction(),p('Unzip in Files first.',true)+restoreAction(busy))
  ,'jobs');
}
function native(s) {
  if(!s.native)return '';
  const x=s.native;
  // These are intentionally schematic: iOS owns actual appearance, available shares and picker contents.
  const title=x==='share'?'iOS share sheet':x==='picker'?'iOS Files picker':'Use this restored library?';
  const body=x==='share'?p(file)+p('Choose a destination in the system share sheet. Closing it does not tell Life a copy was saved.',true)+act('Close sheet','close-native')
    :x==='picker'?p('Select the unzipped backup folder, not the ZIP file.')+box(label('Life backup 2026-11-30 1432')+p('Folder in Files',true))+act('Select folder','select',true)+act('Cancel','close-native')
    :p(switchDisclosure)+p('If the switch fails, Life tries to put the current library back. If that fails too, it tells you where the previous library is kept.',true)+QuestionBlock({answers:['Cancel','Use next launch'],recommended:'Use next launch',attrs:'data-action="consent"'});
  return `<div class="native" style="background:var(--glass)" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div style="background:var(--sheet);border-radius:var(--panel-radius)">${group(p(x==='confirm'?'System confirmation':'System handoff · illustration',true)+h(title,'header')+body)}</div></div>`;
}
function phone(s,v) {
  const inside=v==='a'?nextStep(s):v==='b'?copyFirst(s):twoJobs(s);
  return `<div class="phone life-system" data-phone="${v}" style="background:var(--bg);color-scheme:inherit;border-radius:2.5rem">
    <div class="chrome"><small>9:41</small><small aria-label="Signal and battery">▮▮▮ &nbsp; ▰</small></div>
    <div class="chrome"><button disabled aria-label="Waiting on you: 2" style="background:var(--tint);border-radius:100vw">2</button><button disabled aria-label="Pendant recording" style="background:var(--tint);border-radius:100vw">●</button></div>
    <div class="turn" tabindex="0" aria-label="${esc(s.label)}" ${s.native?'inert':''}>${group(p('Backup',true)+lastSwitch(s)+inside,'stack')}</div>
    <div class="field" style="background:var(--tint);border-radius:100vw"><span style="color:var(--muted)">Ask Life</span><button disabled aria-label="Microphone (preview)">${mic}</button></div>
    <div class="home" style="background:var(--fg);border-radius:100vw"></div>${native(s)}
  </div>`;
}
const scene=document.querySelector('#scene'), theme=document.querySelector('#theme'), direction=document.querySelector('#direction'), board=document.querySelector('#comparison');
const byId = id => structuredClone(scenes.find(s=>s.id===id)??scenes[0]);
scene.innerHTML=scenes.map(s=>`<option value="${s.id}">${esc(s.label)}</option>`).join('');
const params=new URLSearchParams(location.search);
if(scenes.some(s=>s.id===params.get('scene')))scene.value=params.get('scene');
if(['dark','light'].includes(params.get('theme')))theme.value=params.get('theme');
if(['a','b','c'].includes(params.get('direction')))direction.value=params.get('direction');
let states={};
function draw(reset=false) {
  document.documentElement.dataset.theme=theme.value;
  if(reset) states=Object.fromEntries(directions.map(([v])=>[v,byId(scene.value)]));
  board.innerHTML=directions.filter(([v])=>direction.value==='all'||direction.value===v).map(([v,name,desc])=>`<article class="specimen"><header>${h(v.toUpperCase()+' · '+name,'header')}<p>${esc(desc)}</p></header>${phone(states[v],v)}</article>`).join('');
}
function replace(v,s, focus=true) {
  states[v]=s; board.querySelector(`[data-phone="${v}"]`).outerHTML=phone(s,v);
  if(focus)board.querySelector(`[data-phone="${v}"] ${s.native?'.native button':'.turn'}`).focus({preventScroll:true});
}
function run(v,id,done) {
  const s={...byId(id),last:states[v].last};replace(v,s);
  setTimeout(()=>{if(states[v]===s)replace(v,{...byId(done),last:s.last});},1200);
}
scene.addEventListener('change',()=>draw(true));theme.addEventListener('change',()=>draw());direction.addEventListener('change',()=>draw());
board.addEventListener('click',event=>{
  const button=event.target.closest('button[data-action]');if(!button||button.disabled)return;
  const v=button.closest('[data-phone]').dataset.phone,s=states[v];
  switch(button.dataset.action){
    case 'create':run(v,'creating','ready');break;
    case 'pick':replace(v,{...s,native:'picker'});break;
    case 'select':run(v,'restoring','restored');break;
    case 'share':replace(v,{...s,native:'share'});break;
    case 'confirm':replace(v,{...s,native:'confirm'});break;
    case 'consent':if(button.dataset.i==='1')run(v,'preparing','scheduled');else replace(v,{...s,native:undefined});break;
    case 'close-native':replace(v,{...s,native:undefined});break;
    case 'cancel':case 'reset':replace(v,{...byId('idle'),last:s.last});break;
  }
});
draw(true);
