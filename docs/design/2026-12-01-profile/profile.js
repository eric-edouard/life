import { AskCard, EdgeView, ItemRow, QuestionBlock, StepsLine } from "../system/index.js";
import { esc, MARK, pie, tick } from "../system/parts.js";
import { scenes } from "./states.js";

const directions = [
  ["a","A person, not a dossier","Recommended · a recognizable face, open work, then the reading and details."],
  ["b","A compact contact brief","Small identity, compact expandable rows, contact access before the personal reading."],
  ["c","A portrait in words","An editorial name-first answer; the generated overview reads as a continuous story."],
];
const svg = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const mic = svg('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
const phone = svg('<path d="m5 3 4 1 2 5-2 2a14 14 0 0 0 4 4l2-2 5 2 1 4c-2 4-8 2-13-3S2 5 5 3Z"/>');
const close = svg('<path d="m6 6 12 12M18 6 6 18"/>');
const muted = text => `<p style="font-size:var(--text-body);color:var(--muted)">${esc(text)}</p>`;
const label = text => `<h4 style="font-size:var(--text-heading);font-weight:650;color:var(--muted)">${esc(text)}</h4>`;
const section = (title,body) => body ? `<section data-section>${title?label(title):""}${body}</section>` : "";
const action = (text,key,recommended=false) => QuestionBlock({answers:[text],recommended:recommended?text:undefined,attrs:`data-action="${esc(key)}"`});
const disc = (mark,label,attrs="") => `<button type="button" aria-label="${esc(label)}" ${attrs} style="background:var(--tint);border-radius:50%;width:2.75rem;height:2.75rem;display:grid;place-items:center;flex:none">${mark}</button>`;
const notices = {
  failed:["Life didn’t open it.","The profile could not be read. Ask again when you need it."],
  unreachable:["Your Mac isn’t answering.","This profile needs the memory on your Mac."],
  notPaired:["Not paired with Life.","Pair this iPhone with your Mac to read the profile."],
  stale:["Last reading · Tuesday, 9:10","Life couldn’t refresh this profile."],
  staleOffline:["Last reading · Tuesday, 9:10","Your Mac isn’t answering. These facts may have changed."],
  refreshing:["Last reading · Tuesday, 9:10","Looking for anything new…"],
};
const markDisc = mark => `<span aria-hidden="true" style="background:var(--tint);border-radius:50%;width:2.5rem;height:2.5rem;display:grid;place-items:center;flex:none"><span style="display:flex;width:1.25rem;height:1.25rem">${mark}</span></span>`;
const askMark = item => markDisc(item.ref==="lunch"||item.ref==="time"?MARK.cal:MARK.doc);
const notice = (title,message) => `<div style="display:flex;align-items:flex-start;gap:.75rem">${markDisc(svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5m0 4h.01"/>'))}<div data-section><strong>${esc(title)}</strong>${muted(message)}</div></div>`;

function portrait(party,v) {
  const size = v==="a"?"6rem":v==="b"?"4rem":"5rem";
  const initials = party.isOrganization ? party.name.split(/\s+/).filter(w=>w!=="&").slice(0,2).map(w=>w[0]).join("") : party.name[0];
  return party.picture
    ? `<img src="${esc(party.picture)}" alt="" style="width:${size};height:${size};border-radius:50%;flex:none">`
    : `<span aria-hidden="true" style="width:${size};height:${size};background:var(--tint);border-radius:50%;display:grid;place-items:center;flex:none;color:var(--muted);font-size:var(--text-profile);font-weight:650">${esc(initials)}</span>`;
}

function identity(party,v) {
  const head = `<div><h2 style="font-weight:650;line-height:1.22;letter-spacing:-.015em">${esc(party.name)}</h2>${party.line?muted(party.line):""}</div>`;
  const pic = portrait(party,v);
  return `<div data-identity="${v}">${v==="c"?head+pic:pic+head}</div>`;
}
function contacts(p,v) {
  const buttons = p.reach.flatMap(net=>net.accounts.map((account,i)=>{
    const mark = ["imessage","whatsapp","gmail"].includes(net.network) ? `<img src="${net.network}.svg" alt="">` : net.network==="phone"?phone:MARK.bubble;
    const name = `${net.label}, ${account.title??account.handle}`;
    return disc(mark,name,`data-action="contact:${esc(name)}" title="${esc(name)}"`);
  })).join("");
  return buttons ? section(v==="a"?"Reach them":"Contact",`<div data-contact style="justify-content:${v==="a"?"center":"flex-start"}">${buttons}</div>`) : "";
}
function details(p,v) {
  if (!p.details.length) return "";
  const values = p.details.map(d=>{
    const cut = d.text.indexOf(" · ");
    const key = cut<0?"":d.text.slice(0,cut);
    const value = cut<0?d.text:d.text.slice(cut+3);
    if (v==="a" || !key) return muted(d.text);
    return v==="b"?`<div${d.kind==="handles"?' style="grid-column:1/-1"':""}><dt style="color:var(--muted);font-size:var(--text-line)">${esc(key)}</dt><dd>${esc(value)}</dd></div>`:
      `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:1rem"><dt style="color:var(--muted)">${esc(key)}</dt><dd style="text-align:right">${esc(value)}</dd></div>`;
  }).join("");
  return section("Details",`<${v==="a"?"div":"dl"} data-details="${v}">${values}</${v==="a"?"div":"dl"}>`);
}
function situation(parts,v) {
  if (!parts.length) return "";
  const paragraph = part => `<p style="font-size:var(--text-body);color:var(--${part.inferred?"ai":"fg"})">${esc(part.markdown)}</p>`;
  if (v==="a") return parts.map(p=>section(p.heading,paragraph(p))).join("");
  if (v==="b") return section("Life’s reading",`<div style="display:grid;gap:1rem">${parts.map(p=>`<div data-section>${label(p.heading)}${paragraph(p)}</div>`).join("")}</div>`);
  return section("Life’s reading",parts.map((p,i)=>`<div data-section>${i===0?`<h3 style="font-weight:650;line-height:1.4;color:var(--${p.inferred?"ai":"fg"})">${esc(p.markdown)}</h3>`:`<p style="font-size:var(--text-body);color:var(--${p.inferred?"ai":"fg"})"><strong>${esc(p.heading)}.</strong> ${esc(p.markdown)}</p>`}</div>`).join(""));
}

function allAsks(s) { return [...s.profile.asks,...s.profile.open.flatMap(m=>m.checks)]; }
function byId(s,id){return allAsks(s).find(a=>a.ref===id);}
function answerBody(item,s) {
  const state = s.answers[item.ref];
  if(state==="Later") return "";
  if(state) return `<p role="status" style="color:var(--ok)">${tick} ${esc(state)}</p>`;
  const title = item.card.options[0].label;
  const other = item.card.options[1];
  return `<div data-section><p>${esc(item.card.context)}</p>
    ${action(title,"yes:"+item.ref,true)}
    ${s.answerError===item.ref?'<p role="status" style="color:var(--flag);font-size:var(--text-line)">Not confirmed · Life didn’t receive the answer. Try again.</p>':""}
    <div style="display:grid;grid-template-columns:repeat(${other?3:2},minmax(0,1fr));gap:.5rem">${action("Later","later:"+item.ref)}${other?action(other.label,"other:"+item.ref):""}${action("Tell Life","about:"+item.ref,s.about===item.ref)}</div></div>`;
}
function asks(items,s) {
  if (!items.length) return "";
  return items.map(item=>{
    const outcome = s.answers[item.ref], isOpen=s.askOpen.includes(item.ref)&&!outcome;
    if(item.state!=="needs_you"){
      const lines={queued:"Goes when you’re back",under_way:pie(.4)+" Under way",waiting_on_someone:"Waiting for a reply",settled:tick+" Done",outdated:"Replaced by a newer request"};
      const label=lines[item.state]??"";
      if(item.state==="under_way"||item.state==="queued"){
        return ItemRow({...item,title:item.card.title,mark:askMark(item),line:label,attrs:`data-action="ask:${item.ref}"`,isOpen})
          +(isOpen?`<div data-section>${muted(item.card.context)}${item.state==="under_way" ? action("Tell Life","about:"+item.ref,s.about===item.ref):""}</div>`:"");
      }
      return `<div style="display:flex;gap:.75rem;align-items:center;min-height:2.75rem;opacity:${item.state==="outdated"?".55":"1"}">${askMark(item)}<div><strong>${esc(item.card.title)}</strong><div style="color:var(--muted);font-size:var(--text-line)">${label}</div></div></div>`;
    }
    if(outcome) {
      const line=outcome==="Later"?"Later · parked":tick+" "+esc(outcome);
      return `<div style="display:flex;gap:.75rem;align-items:center;min-height:3rem">${askMark(item)}<div style="flex:1"><strong>${esc(item.card.title)}</strong><div style="font-size:var(--text-line);color:var(--muted)">${line}</div></div>${outcome==="Later"?`<button type="button" aria-label="Undo Later" data-action="undo:${item.ref}" style="min-height:2.75rem;min-width:2.75rem;padding:0 .75rem;background:var(--tint);border-radius:2rem">Undo</button>`:""}</div>`;
    }
    const body=answerBody(item,s);
    if(items.length===1 && isOpen) return AskCard({title:item.card.title,mark:askMark(item),line:esc(item.line),body,answers:""});
    const row=ItemRow({ ...item,isOpen:false,title:item.card.title,mark:askMark(item),line:esc(item.line),attrs:`data-action="ask:${item.ref}"`})
      .replace('aria-expanded="false"',`aria-expanded="${isOpen}"`);
    return row+(isOpen?AskCard({body,answers:""}):"");
  }).join("");
}

function matterBody(m,s,v) {
  const phase=s.matterPhase;
  if(phase==="loading") return `<div role="status">${StepsLine({verb:"Opening",what:m.name})}</div>`;
  if(["failed","unreachable","notPaired"].includes(phase)) return notice(notices[phase][0],phase==="failed"?"The matter could not be read.":phase==="unreachable"?"This matter needs the memory on your Mac.":"Pair this iPhone with your Mac to read the matter.");
  const old=phase==="stale"?notice("Last reading · Tuesday, 9:10","The Mac isn’t answering. This matter may have changed."):"";
  return old+asks(m.checks,s)+(m.situation.length?situation(m.situation,v):m.goal?`<p>${esc(m.goal.text)}</p>`:"");
}
function matters(p,s,v) {
  if (!p.open.length) return "";
  return section("Open matters",p.open.slice(0,3).map(m=>{
    const opened=m.id===s.matter;
    const flag=m.needsYou?'<span style="color:var(--flag);font-size:var(--text-line)">Needs you</span>':"";
    const row=v==="b"
      ?ItemRow({state:"needs_you",title:m.name,mark:markDisc(MARK.doc),line:flag,attrs:`data-action="matter:${m.id}"`,isOpen:opened})
      :`<button type="button" data-matter data-action="matter:${m.id}" aria-expanded="${opened}"><span><strong style="font-size:var(--text-title)">${esc(m.name)}</strong>${v==="a"?`<span style="display:block">${flag}</span>`:""}</span><span style="display:flex;align-items:center;gap:.5rem;color:var(--muted)">${v==="c"?flag:""}<span style="display:flex;transform:rotate(${opened?"180":"0"}deg)">${MARK.fold}</span></span></button>`;
    const body=opened?matterBody(m,s,v):"";
    return `<div>${row}${body?`<div data-open style="padding-left:1rem;background:var(--wash);border-radius:var(--block-radius);padding-right:1rem">${body}</div>`:""}</div>`;
  }).join(""));
}
function content(s,v) {
  const p=s.profile, party=p.row.party;
  if(s.phase==="loading") return `<div role="status" style="margin-top:3rem">${StepsLine({verb:"Opening",what:party.name+"’s profile"})}</div>`;
  if(["failed","unreachable","notPaired"].includes(s.phase)) return notice(...notices[s.phase]);
  const status=notices[s.phase]?notice(...notices[s.phase]):"";
  const needs=section(p.asks.some(a=>a.state==="needs_you")?"Needs you":"Asks",asks(p.asks,s));
  const open=matters(p,s,v);
  const reading=situation(p.situation,v), facts=details(p,v), reach=contacts(p,v);
  return status+identity(party,v)+needs+open+(v==="b"?reach+facts+reading:v==="c"?reading+reach+facts:reading+facts+reach);
}
const comparison=document.querySelector("#comparison"), selector=document.querySelector("#scene"), appearance=document.querySelector("#theme"), direction=document.querySelector("#direction");
selector.innerHTML=scenes.map(s=>`<option value="${s.id}">${esc(s.label)}</option>`).join("");
const params=new URLSearchParams(location.search);
for(const [el,key] of [[selector,"scene"],[appearance,"theme"],[direction,"direction"]]) {
  if([...el.options].some(o=>o.value===params.get(key))) el.value=params.get(key);
}
let states={};
function reset(){
  const scene=scenes.find(s=>s.id===selector.value);
  states=Object.fromEntries(directions.map(([v])=>[v,structuredClone({answers:{},askOpen:[],matter:null,matterPhase:"loaded",phase:"loaded",about:null,...scene})]));
}
function frame(v,name,desc,s) {
  const p=s.profile, active=s.about?byId(s,s.about):null;
  const count=allAsks(s).filter(a=>a.state==="needs_you"&&!s.answers[a.ref]).length;
  const caption=esc(p.row.party.name);
  const askCaption=active?`<div style="background:var(--glass);border-radius:var(--panel-radius);padding:.5rem .75rem"><div data-caption>${askMark(active)}<span style="flex:1;min-width:0"><small style="display:block;color:var(--muted)">Telling Life about</small><strong>${esc(active.card.title)}</strong></span>${disc(close,"Cancel Tell Life",'data-action="cancel"')}</div>`:"";
  return `<article data-specimen data-v="${v}">
    <header><h2>${v.toUpperCase()} · ${esc(name)}</h2><p>${esc(desc)}</p></header>
    <div data-phone class="life-system" style="position:relative;color-scheme:${appearance.value};background:var(--bg);border-radius:2rem;outline:.0625rem solid var(--line);--r:2rem">
      <div data-chrome><small>9:41</small><small aria-label="Signal and battery">▮▮▮ &nbsp; ▰</small></div>
      <div data-chrome>${disc(count,"Open asks",'disabled')}${disc('<span style="width:.65rem;height:.65rem;border-radius:50%;background:var(--fg)"></span>',"Pendant",'disabled')}</div>
      <div data-scroll tabindex="0" aria-label="Profile turn"><div data-stack>
        <div data-caption style="color:var(--muted);font-size:var(--text-line)"><span>${caption}</span></div>
        ${content(s,v)}
      </div></div>
      ${s.feedback?`<div role="status" style="font-size:var(--text-line);color:var(--muted)">${esc(s.feedback)}</div>`:""}
      ${askCaption}<div data-field style="background:var(--tint);border-radius:2rem">
        ${active?`<input aria-label="Tell Life about ${esc(active.card.title)}" placeholder="Tell Life about ${esc(active.card.title)}…" data-words>${disc(mic,"Microphone",'disabled')}${disc(MARK.up,"Send words to Life",'data-action="words"')}`:`<span style="flex:1;color:var(--muted)">Ask Life</span>${disc(mic,"Microphone",'disabled')}`}
      </div>${active?"</div>":""}
      <div data-home style="background:var(--muted);border-radius:1rem"></div>
      ${EdgeView({state:s.phase==="loading"?"working":["unreachable","staleOffline","notPaired"].includes(s.phase)?"still":"rest"})}
    </div>
  </article>`;
}
function render(keep=false) {
  document.documentElement.dataset.theme=appearance.value;
  const scrolls=Object.fromEntries([...comparison.querySelectorAll("[data-v]")].map(el=>[el.dataset.v,el.querySelector("[data-scroll]").scrollTop]));
  const focus=document.activeElement?.closest("[data-v]")?.dataset.v, actionKey=document.activeElement?.dataset.action;
  comparison.innerHTML=directions.filter(([v])=>direction.value==="all"||v===direction.value).map(([v,n,d])=>frame(v,n,d,states[v])).join("");
  if(keep) for(const el of comparison.querySelectorAll("[data-v]")){
    el.querySelector("[data-scroll]").scrollTop=scrolls[el.dataset.v]||0;
    if(el.dataset.v===focus&&actionKey) [...el.querySelectorAll("[data-action]")].find(b=>b.dataset.action===actionKey)?.focus({preventScroll:true});
  }
}
selector.addEventListener("change",()=>{reset();render();});
appearance.addEventListener("change",()=>render(true));
direction.addEventListener("change",()=>render(true));
comparison.addEventListener("click",e=>{
  const button=e.target.closest("[data-action]");
  if(!button) return;
  const scope=button.closest("[data-v]"), v=scope.dataset.v, s=states[v];
  const [act,...rest]=button.dataset.action.split(":"), key=rest.join(":");
  s.feedback="";
  if(act==="ask") s.askOpen=s.askOpen.includes(key)?s.askOpen.filter(x=>x!==key):[...s.askOpen,key];
  if(act==="matter") {s.matter=s.matter===key?null:key;s.matterPhase="loaded"; const item=s.profile.open.find(m=>m.id===key);if(s.matter&&item.checks.length===1&&!s.askOpen.includes(item.checks[0].ref))s.askOpen.push(item.checks[0].ref);}
  if(act==="yes"||act==="other"||act==="later"){
    if(s.answerError===key) s.answerError=null;
    s.answers[key]=act==="later"?"Later":byId(s,key).ref==="lunch"?"Confirmed":byId(s,key).card.options[act==="other"?1:0].label+" chosen";
    if(s.about===key)s.about=null;
  }
  if(act==="undo"){delete s.answers[key];if(!s.askOpen.includes(key))s.askOpen.push(key);}
  if(act==="contact")s.feedback=`Preview only · opens ${key}`;
  if(act==="about")s.about=s.about===key?null:key;
  if(act==="cancel")s.about=null;
  if(act==="words"){const words=scope.querySelector("[data-words]").value.trim();if(!words)return;s.feedback=`Your next turn: About ${byId(s,s.about).card.title}: ${words}`;s.about=null;}
  render(true);
  if(act==="about"&&s.about)comparison.querySelector(`[data-v="${v}"] [data-words]`)?.focus({preventScroll:true});
});
reset();render();
