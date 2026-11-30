import { AskCard, DocumentBlock, EdgeView, ItemRow, LiveSettingsBlock, PhraseBlock, PlaceBlock, QuestionBlock, StepsLine, WhichPersonBlock } from "../system/index.js";
import { esc, MARK, pie, tick } from "../system/parts.js";
import { scenes } from "./scenes.js";

const variants = [
  ["a","Direct","Recommended · answer, block, then useful context. No outer enclosure."],
  ["b","Together","A compact brief. Related evidence and context travel together on a quiet surface."],
  ["c","Room to read","A large result, generous rhythm and full-width reading. Best when showing something to someone."],
];
const byId = new Map(scenes.map(s=>[s.id,s]));
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const grouped = new Map();
for (const scene of scenes) {
  const key = scene.kind === "failure" || scene.kind === "working" ? "Read states" : scene.kind === "parties" ? "Pictures · current app" : scene.kind;
  if (!grouped.has(key)) grouped.set(key,[]);
  grouped.get(key).push(scene);
}
$("scene").innerHTML = [...grouped].map(([group,list])=>`<optgroup label="${esc(group)}">${list.map(s=>`<option value="${s.id}">${esc(s.label)}</option>`).join("")}</optgroup>`).join("");
$("scene").value = byId.has(query.get("scene")) ? query.get("scene") : "mixed";
$("theme").value = query.get("theme")==="light"?"light":"dark";
$("direction").value = variants.some(v=>v[0]===query.get("direction"))?query.get("direction"):"all";
$("glow").checked = query.get("glow")!=="off";

const svg = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const mic = svg('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
const pendant = svg('<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 7v2"/>');
const stop = svg('<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>');
const battery = svg('<rect x="3" y="7" width="17" height="10" rx="2"/><path d="M21 10v4M6 10h11v4H6z"/>');
const icon = (label, mark, action) => `<button type="button" aria-label="${esc(label)}" data-action="${action}" style="width:2.75rem;height:2.75rem;background:var(--tint);border-radius:50%;display:grid;place-items:center;flex:none">${mark}</button>`;
const para = (word,tone="fg",size="body") => word ? `<p style="font-size:var(--text-${size});color:var(--${tone});line-height:1.55">${esc(word)}</p>` : "";
const heading = (text,v) => `<h2 style="font-size:var(--text-${v==="c"?"question":v==="b"?"header":"profile"});font-weight:650;letter-spacing:-.025em;line-height:1.22;text-align:left">${esc(text)}</h2>`;
const pill = (text,key,fill=false) => `<button type="button" data-action="${key}" style="min-height:2.75rem;padding:.55rem 1rem;border-radius:2rem;background:var(--${fill?"fg":"tint"});color:var(--${fill?"on":"fg"});font-weight:650;text-align:center">${esc(text)}</button>`;
const stack = (html,tight=false) => `<div data-${tight?"tight":"stack"}>${html}</div>`;
const surface = html => `<div data-stack style="background:var(--wash);border-radius:var(--block-radius);padding:1rem">${html}</div>`;
const state = new Map();
const initials = name => name.split(/\s+/).slice(0,2).map(word=>word[0]).join("");
const face = name => `<span style="width:2.75rem;height:2.75rem;border-radius:50%;background:var(--glass);color:var(--fg);display:grid;place-items:center;flex:none;font-weight:650">${esc(initials(name))}</span>`;

const taskCards = {
  bike: {title:"Confirm the bike repair",head:{name:"Juniper Workshop"},context:"They can finish the repair on Friday. Can they go ahead?",options:[{id:"yes",label:"Confirm"},{id:"no",label:"Not yet"}],recommended:"yes"},
  library: {title:"Return the library books",head:{name:"Northbridge Library"},context:"Two books are due tomorrow.",options:[{id:"yes",label:"Returned"},{id:"no",label:"Not yet"}],recommended:"yes"},
  parcel: {title:"Collect the parcel",head:{name:"Parcel desk"},context:"The parcel is ready until Saturday.",options:[{id:"yes",label:"Collected"},{id:"no",label:"Not yet"}],recommended:"yes"},
  room: {title:"Room booking",head:{name:"Willow Inn"}},
  repair: {title:"Old repair estimate",head:{name:"Juniper Workshop"}},
  keys: {title:"Collect spare keys",head:{name:"Key desk"}},
};
const itemId = ref=>ref.split(":").at(-1);
function itemBlock(refs,s,local,v) {
  return refs.map((ref,i)=>{
    const id=itemId(ref), card=taskCards[id], phase=local.items?.[id]??s.states?.[i]??"needs_you";
    const open = local.open?.includes(id)??false;
    const lines={needs_you:esc(card.head.name),settled:tick+"Done",later:"Later · tomorrow",under_way:pie(.55)+"Under way",waiting_on_someone:"Waiting on "+esc(card.head.name),outdated:"Replaced by the current estimate",queued:"Goes when you’re back"};
    const answers=stack(pill(card.options?.[0].label??"Done","item-done:"+id,true)+`<div style="display:grid;grid-template-columns:1fr 1fr;gap:.5rem">${pill("Later","item-later:"+id)}${pill("Not yet","item-no:"+id)}</div>`);
    const body=para(card.context);
    if (refs.length===1 && open && phase==="needs_you") return AskCard({title:card.title,mark:face(card.head.name),line:esc(card.head.name),body,answers});
    const row=ItemRow({ref:ref.slice(5),title:card.title,mark:face(card.head.name),line:lines[phase],state:phase,isOpen:open&&phase==="needs_you",attrs:`data-action="item:${id}"`});
    return row+(open&&phase==="needs_you"?AskCard({body,answers}):phase==="later"?pill("Undo","item-no:"+id):"");
  }).join(v==="c"?'<div style="height:.75rem"></div>':"");
}
function documentBlock(body,v) {
  if(v==="b") return DocumentBlock(body);
  const title=`<div data-tight>${para(body.kind[0].toUpperCase()+body.kind.slice(1),"muted","heading")}<h3 style="font-size:var(--text-${v==="c"?"profile":"header"});font-weight:650">${esc(body.title)}</h3></div>`;
  const lines=body.lines.map(line=>para(String(line),"fg",v==="c"?"title":"body")).join("");
  const total=body.total===undefined?"":`<div style="font-size:var(--text-${v==="c"?"question":"header"});font-weight:650;font-variant-numeric:tabular-nums">${esc(body.total)}</div>`;
  const contents=title+stack(lines,true)+total;
  return v==="a"?surface(contents):stack(contents);
}
// Local proposal for the existing Swift TableBlock's spacing-only rows. The HTML library has legacy rules.
// Columns and cells are the wire body; no regrouping or calculated layout-specific values.
function tableBlock({columns,rows,total},v) {
  const pad = v==="c"?".65rem":v==="b"?".35rem":".5rem";
  const cells=(row,tag)=>row.map((c,i)=>`<${tag} style="text-align:${i?"right":"left"};padding:${pad} .2rem;vertical-align:top;${tag==="th"?"color:var(--muted);font-size:var(--text-heading);font-weight:600":""}">${esc(c)}</${tag}>`).join("");
  const sum=total===undefined?"":columns.length===1?`<tr><td style="padding:${pad} .2rem;font-weight:650">Total ${esc(total)}</td></tr>`:`<tr><td style="padding:${pad} .2rem;font-weight:650">Total</td><td colspan="${columns.length-1}" style="text-align:right;font-weight:650">${esc(total)}</td></tr>`;
  return `<table style="width:100%;border-spacing:0;font-variant-numeric:tabular-nums;font-size:var(--text-${v==="c"?"title":"body"})"><thead><tr>${cells(columns,"th")}</tr></thead><tbody>${rows.map(row=>`<tr>${cells(row,"td")}</tr>`).join("")}${sum}</tbody></table>`;
}
function questions(body,s,local) {
  const chosen=local.chosen??s.chosen;
  if(chosen) return `<div role="status" style="display:flex;align-items:center;justify-content:center;gap:.5rem;background:var(--fg);color:var(--on);min-height:2.75rem;border-radius:2rem;padding:.5rem">${MARK.check.replace("<svg",'<svg width="18" height="18"')}<strong>${esc(chosen)}</strong></div>`;
  if(s.variantKind==="value"||body.answers.length===3)return QuestionBlock({answers:body.answers,kind:s.variantKind==="value"?"value":"confirm",attrs:'data-action="question"'});
  const order=[...body.answers.filter(a=>a!==body.recommended),...body.answers.filter(a=>a===body.recommended)];
  const pairs=Array.from({length:Math.ceil(order.length/2)},(_,i)=>order.slice(i*2,i*2+2));
  return stack(pairs.map(answers=>QuestionBlock({answers,recommended:body.recommended,attrs:'data-action="question"'})).join("")+(s.failed?para("Your answer didn’t go through. Tap again when ready.","flag"):""),true);
}
function personBlock(body,s,local) {
  const chosen=local.chosen??s.chosen;
  return stack(Array.from({length:Math.ceil(body.people.length/2)},(_,i)=>WhichPersonBlock({people:body.people.slice(i*2,i*2+2).map(p=>({...p,face:`<span style="color:${document.documentElement.dataset.theme==="light"?"var(--bg)":"var(--fg)"}">${esc(initials(p.name))}</span>`,attrs:`data-action="person:${esc(p.name)}" aria-label="${esc(p.name+", "+p.line)}" aria-pressed="${chosen===p.name}"${chosen?` disabled style="opacity:${chosen===p.name?1:.35}"`:""}`}))})).join("")+(chosen?para("Chosen","muted","line"):""),true);
}
const settings = [
  {key:"faceid",title:"Face ID before Send",value:true},
  {key:"appear",title:"Appearance",value:0,values:["Auto","Dark","Light"]},
  {key:"layout",title:"Thread layout",value:0,values:["Pager","Thread","Mix"]},
  {key:"dictation",title:"Dictation",value:0,values:["Live","Private"]},
  {key:"pendant",title:"Pendant",sub:"Recording",act:true},
  {key:"allows",title:"Phone access",sub:"Notifications, microphone, location",act:true},
  {key:"help",title:"Help",sub:"Connection, diagnostics, backup",act:true}
];
function settingBlock(body,local,v,s) {
  const rows=settings.filter(r=>body.keys===undefined||body.keys.includes(r.key)).map(r=>({...r,value:local.settings?.[r.key]??r.value}));
  if(body.offer) rows.push({key:body.offer.key,title:body.offer.label,value:!!local.chosen,sub:local.chosen?"Asked Life":"Off"});
  const attention=s.needs?AskCard({body:pill("Open settings","settings-open",true)}):"";
  return stack(attention+rows.map(row=>LiveSettingsBlock({rows:[row]})).join(""),v==="b");
}
const photoNames = ["Garden path","Flower bed","Garden shed"];
function photoBlock(refs,s,local,v) {
  const names = s.id==="pictures-one"?["Bike at the workshop"]:photoNames;
  const image=(ref,i,large=false)=>`<button type="button" data-action="photo:${i}" aria-label="${esc(names[i])}, show photo" style="width:100%;min-width:0;text-align:left;display:grid;gap:.3rem"><img src="sample-${s.id==="pictures-one"?"bike":i}.svg" alt="${esc(names[i])}" style="border-radius:var(--block-radius);aspect-ratio:${large?"4/3":"1/1"}"><span style="font-size:var(--text-line);color:var(--muted)">${esc(names[i])}</span></button>`;
  const photos = refs.map((ref,i)=>({ref,i})).filter(({i})=>!s.missing?.includes(i));
  if(local.photo!==undefined) return stack(`<div data-photo>${image(refs[local.photo],local.photo,true)}</div>`+pill("Back to photos","photo-back"));
  if(v==="b"&&photos.length>1) return `<div data-photo-grid>${photos.map(({ref,i})=>image(ref,i)).join("")}</div>`;
  if(v==="c") return `<div data-photo style="display:grid;gap:1rem">${photos.map(({ref,i})=>image(ref,i,true)).join("")}</div>`;
  return `<div data-photo>${image(photos[0].ref,photos[0].i,true)}</div>${photos.length>1?`<div data-photo-grid>${photos.slice(1).map(({ref,i})=>image(ref,i)).join("")}</div>`:""}`;
}
function block(kind,body,s,local,v) {
  switch(kind) {
    case "document": return documentBlock(body,v);
    case "items": return itemBlock(body,s,local,v);
    case "phrase": return PhraseBlock(body);
    case "pictures": return photoBlock(body,s,local,v);
    case "parties": return `<div data-people>${body.map(p=>`<button type="button" data-action="profile:${esc(p.name)}" style="display:grid;justify-items:center;gap:.3rem;max-width:6rem">${face(p.name)}${para(p.name,"muted","line")}</button>`).join("")}</div>`;
    case "place": return PlaceBlock(body);
    case "question": return questions(body,s,local);
    case "which_person": return personBlock(body,s,local);
    case "settings": return settingBlock(body,local,v,s);
    case "table": return tableBlock(body,v);
    case "mixed": return stack(s.blocks.map(b=>v==="b"&&b.kind!=="items"?surface(block(b.kind,b.body,s,local,v)):block(b.kind,b.body,s,local,v)).join(""));
    default: return "";
  }
}
function content(s,local,v) {
  if(local.stopped)return stack(heading(s.ask,v)+para("Stopped","muted"));
  if(s.kind==="working"||local.retry) return `<div data-stack style="min-height:65%;align-content:center;text-align:center"><h2 style="font-size:var(--text-question);line-height:1.2;font-weight:650">${esc(s.ask)}</h2>${StepsLine({verb:s.slow?"Still reading":"Reading",what:"your receipts"})}</div>`;
  if(local.show) return `<button type="button" data-action="phrase-back" lang="${esc(s.body.lang)}" style="width:100%;min-height:100%;display:grid;align-content:center;gap:1.5rem;text-align:left;padding:.5rem"><span style="font-size:var(--text-${v==="a"?"question":v==="b"?"profile":"idea"});font-weight:650;line-height:1.35">${esc(s.body.text)}</span>${para("Tap to return","muted","line")}</button>`;
  const caption = `<button type="button" data-action="retry" aria-label="Ask again: ${esc(s.ask)}" style="text-align:left;min-height:2.75rem;color:var(--muted);font-size:var(--text-line)">${esc(s.ask)}</button>`;
  const title=heading(s.headline,v), explanation=para(s.context,"muted");
  const body=block(s.kind,s.body,s,local,v);
  // Keep items as bare rows; a single item already owns its surface. Never put choices inside another screen.
  const groupable=["table","document","pictures","phrase","place","failure","parties","question","which_person","settings"].includes(s.kind);
  let answer;
  if(v==="b") answer=groupable?surface(title+explanation+body):title+stack(explanation+body,true);
  else if(v==="c") answer=title+`<div data-stack style="gap:1.5rem">${explanation}${body}</div>`;
  else answer=title+stack(["question","which_person","settings","failure"].includes(s.kind)?explanation+body:body+explanation);
  if(local.notice) answer+=para(local.notice,"muted");
  return stack(caption+answer);
}
function phone(s,v,local) {
  const chrome=`<div data-chrome><span style="font-size:var(--text-line);font-weight:650">9:41</span>${battery}</div><div data-chrome>${icon("What’s waiting on me?",s.kind==="items"?String(s.body.filter((r,i)=>(local.items?.[itemId(r)]??s.states?.[i]??"needs_you")==="needs_you").length):s.kind==="mixed"&&(!local.items?.bike||local.items.bike==="needs_you")?"1":"0","count")}${icon("Pendant",pendant,"pendant")}</div>`;
  const working=!local.stopped&&(s.kind==="working"||local.retry);
  const field=`<div data-field style="background:var(--tint);border-radius:2rem"><span style="flex:1;color:var(--muted);font-size:var(--text-body)">Ask Life or hold to talk</span>${working?icon("Stop",stop,"stop"):icon("Microphone",mic,"mic")}</div>`;
  return `<div data-phone class="life-system" style="color-scheme:inherit;background:var(--bg);border-radius:2.75rem;position:relative;--r:2.75rem">${local.show?"":chrome}<div data-scroll>${content(s,local,v)}</div>${local.show?"":field}<div data-home style="background:var(--fg);border-radius:1rem"></div>${$("glow").checked&&!local.show?EdgeView({state:working?"working":s.id==="offline"?"still":"rest"}):""}</div>`;
}
function draw() {
  const s=byId.get($("scene").value);
  document.documentElement.dataset.theme=$("theme").value;
  $("note").textContent=s.label+(s.kind==="pictures"?" · Proposed file-photo renderer, not built.":"");
  $("comparison").innerHTML=variants.filter(v=>$("direction").value==="all"||$("direction").value===v[0]).map(([v,title,description])=>{
    const key=s.id+v;
    if(!state.has(key)) state.set(key,{open:s.open??(s.kind==="mixed"?["bike"]:[]),chosen:s.chosen,show:!!s.show,photo:s.photo});
    return `<article data-specimen="${v}"><header><h2>${v.toUpperCase()} · ${title}</h2><p>${description}</p></header>${phone(s,v,state.get(key))}</article>`;
  }).join("");
}
for(const id of ["scene","theme","direction","glow"]) $(id).addEventListener("change",()=>{state.clear();draw();});
$("comparison").addEventListener("click",e=>{
  const specimen=e.target.closest("[data-specimen]");
  if(!specimen)return;
  const s=byId.get($("scene").value), v=specimen.dataset.specimen, local=state.get(s.id+v);
  const button=e.target.closest("button,a");
  if(!button){if(e.target.closest(".xsay")){local.show=true;draw();}return;}
  if(button.tagName==="A"){e.preventDefault();local.notice="Maps would open this address.";draw();return;}
  const [action,id]= (button.dataset.action??"").split(":");
  if(action==="item") local.open=local.open.includes(id)?local.open.filter(x=>x!==id):[...local.open,id];
  else if(action.startsWith("item-")){local.items??={};local.items[id]=action==="item-done"?"settled":action==="item-later"?"later":"needs_you";local.open=local.open.filter(x=>x!==id);}
  else if(action==="question")local.chosen=button.textContent.trim();
  else if(action==="person")local.chosen=id;
  else if(action==="photo")local.photo=local.photo===Number(id)?undefined:Number(id);
  else if(action==="photo-back")delete local.photo;
  else if(action==="phrase-back")local.show=false;
  else if(button.closest(".xsay")){if(button.getAttribute("aria-label")==="Say it")local.notice="Phrase pronunciation would play on request.";else local.show=true;}
  else if(button.dataset.set){const key=button.dataset.set;if(s.body.offer?.key===key){if(!local.chosen)local.chosen="Asked";}else{local.settings??={};local.settings[key]=button.getAttribute("aria-checked")!=="true";}}
  else if(button.dataset.setv){local.settings??={};local.settings[button.dataset.setv]=Number(button.dataset.i);}
  else if(action==="retry"){local.retry=true;local.stopped=false;}
  else if(action==="stop"){local.stopped=true;local.retry=false;}
  else if(action==="profile")local.notice=`Life would answer about ${id} in this thread.`;
  else if(button.dataset.seta||["count","pendant","mic","settings-open"].includes(action))local.notice="This control belongs to its own picked design; no action is taken in this comparison.";
  const offset=specimen.querySelector("[data-scroll]").scrollTop;
  draw();
  document.querySelector(`[data-specimen="${v}"] [data-scroll]`).scrollTop=offset;
});
draw();
