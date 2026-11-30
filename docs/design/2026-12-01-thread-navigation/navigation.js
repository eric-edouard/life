import { AskCard, EdgeView, ItemRow, ItemsBlock, LiveSettingsBlock, StepsLine } from "../system/index.js";
import { esc, MARK, tick } from "../system/parts.js";
import { history, items, longAnswer, scenes } from "./states.js";

const $ = (id) => document.getElementById(id);
const modes = {
  a: ["A · Pager", "Recommended · One turn fills the viewing area."],
  b: ["B · Threaded", "A continuous reading sequence with previous turns in view."],
  c: ["C · Mix", "History flows; the latest turn has room of its own."],
};
const icons = {
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
  hand: '<path d="M6 13V8a2 2 0 0 1 4 0v3-6a2 2 0 0 1 4 0v6-4a2 2 0 0 1 4 0v6l1-1a2 2 0 0 1 3 2l-4 6H9l-5-6a2 2 0 0 1 2-3Z"/>',
  pendant: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
  signal: '<path d="M2 15v-3m4 3V9m4 6V6m4 9V3M19 8q5-4 10 0m-8 3q3-2 6 0m-4 3h2M34 5h11v11H34zM47 8v5"/><path d="M36 7h7v7h-7z" fill="currentColor"/>',
};
const icon = (name) => '<svg viewBox="0 0 ' + (name === "signal" ? "49 20" : "24 24") + '" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + "</svg>";
const button = (action, label, html, attrs = "") => `<button type="button" data-action="${action}" aria-label="${esc(label)}" ${attrs}>${html}</button>`;
const date = (text) => `<p data-date>${esc(text)}</p>`;
const words = (text, mode) => `<div data-words="${mode === "b" ? "bubble" : "title"}">${esc(text)}</div>`;
const headline = (text) => `<h2>${esc(text)}</h2>`;
const suggestions = (turn) => `<div data-suggestions>${turn===longAnswer ? button("ask-long","Is the delivery confirmed?","Is the delivery confirmed?") : button("ask-long","What’s on tomorrow?","What’s on tomorrow?")}${button("count","What’s waiting on me?","What’s waiting on me?")}</div>`;
const copy = (text) => `<p>${esc(text)}</p>`;
const fixture = (ref) => items.find((item) => item.ref === ref);

// The library accepts custom marks/body/answers. Use those seams for a neutral, token-based face
// and readable body in both themes; the shared default face and context still have dark-only literals.
const avatar = (name) => `<span data-face>${esc(name.charAt(0))}</span>`;
const cardBody = (item, state, single = false) => {
  const card = item.card, settled = state.settled.has(item.ref), later=state.later.has(item.ref);
  const main = card.options.find(o=>o.id===card.recommended);
  const rest = card.options.filter(o=>o!==main);
  return AskCard({
    ...(single ? {title:card.title,mark:avatar(card.head.name),line:esc(card.head.name)} : {}),
    body:settled ? `<p data-settled>${tick}Done</p>` : later ? copy("Later · tomorrow morning") : copy(card.context),
    answers:settled||later ? "" : `<div class="answers"><button type="button" class="prim">${esc(main.label)}</button><div class="two"><button type="button" class="sec" data-action="later">Later</button>${rest.map(o=>`<button type="button" class="sec" data-action="choose">${esc(o.label)}</button>`).join("")}</div></div>`,
  });
};
function row(ref, state) {
  const item = fixture(ref), open = state.open.has(ref), done=state.settled.has(ref);
  return `<div data-item="${ref}">${ItemRow({
    ...item, title:item.card.title, mark:avatar(item.card.head.name),
    line:done ? tick+"Done" : state.later.has(ref) ? "Later · tomorrow morning" : esc(item.card.head.name),
    attrs: `data-action="row" data-ref="${ref}"`, isOpen:open,
  })}${open ? cardBody(item,state) : ""}</div>`;
}
function opening(state) {
  const visible = state.scene === "quiet" || state.scene === "empty-count" ? [] : items.filter((item) => !state.settled.has(item.ref));
  const shown = state.more ? visible : visible.slice(0, 4);
  return `<section data-turn="home"><div data-greeting>Hi, Elowen</div>${visible.length ? copy("Here’s what’s waiting on you") : ""}${shown.map((item) => row(item.ref, state)).join("")}${visible.length > shown.length ? `<div data-return>${button("more","Show remaining asks",`${visible.length - shown.length} more`)}</div>` : ""}</section>`;
}

function content(turn, state, { one = false, latest = false } = {}) {
  return `${one ? `<div data-idea>${esc(turn.headline)}</div>` : headline(turn.headline)}${copy(turn.body)}${turn.events ? `<div data-stack>${turn.events.map(([time,title,where])=>ItemsBlock({rows:[{title:time+" · "+title,line:esc(where),face:`<span data-mark>${MARK.cal}</span>`}]})).join("")}</div>` : ""}${turn.item ? row(turn.item,state) : ""}${latest ? suggestions(turn) : ""}`;
}
function historyTurn(turn, state, mode, isOld = false) {
  return `<section data-turn="past" ${isOld ? "data-old" : ""}>${date(turn.date)}${words(turn.words, mode)}${content(turn, state)}</section>`;
}
function current(state, mode) {
  const s = state.scene;
  const pager = mode === "a";
  const page = pager || mode === "c";
  if (["quiet","opening","more","opened","return"].includes(s)) return { html: opening(state) };
  if (s === "working" || s === "slow") return {
    html: `<section data-turn="${page ? "work" : "past"}">${page ? headline(state.words) : words(state.words,mode)}${StepsLine({verb:"Looking at",what:s === "slow" ? "your messages again" : "your calendar"})}</section>`
  };
  if (s === "failed") return { caption: pager ? state.words : "", html: `<section data-turn="${page ? "page" : "past"}">${pager ? "" : words(state.words,mode)}${headline("Your last saved appointment is at 4 pm.")}${copy("I couldn’t refresh your calendar.")}<div data-return>${button("retry","Ask again","Try again")}</div></section>` };
  if (s === "short") {
    const turn = history[2];
    return { caption:pager ? turn.words : "", html:`<section data-turn="${page ? "one" : "past"}">${pager ? "" : words(turn.words,mode)}${content(turn,state,{one:page,latest:true})}</section>` };
  }
  if (["long","long-bottom","resume"].includes(s)) return { caption:pager ? longAnswer.words : "",html:`<section data-turn="${page ? "page" : "past"}">${pager ? "" : words(longAnswer.words,mode)}${content(longAnswer,state,{latest:true})}</section>` };
  if (s === "count" || s === "decided" || s === "empty-count" || s === "urgent") {
    const question = s==="urgent"?"What’s important?":"What’s waiting on me?";
    const left = s==="urgent"?Number(!state.settled.has("fix")&&!state.later.has("fix")):items.length - state.settled.size - state.later.size;
    return {caption:pager ? question : "",html:`<section data-turn="${page ? "page" : "past"}">${pager ? "" : words(question,mode)}${headline(left===1 ? "One thing needs you." : left ? `${left} things need you.` : "Nothing is waiting on you.")}${s==="empty-count"?"":s==="urgent"?row("fix",state):items.map((item)=>row(item.ref,state)).join("")}</section>`};
  }
  if (s === "brought" || s === "focused") {
    const item = fixture(s === "brought" ? "visit" : "ticket");
    return {html:`<section data-turn="${page ? "brought" : "past"}">${headline(s === "brought" ? "The studio needs your answer." : "The rail service needs a time.")}<div data-item="${item.ref}">${cardBody(item,state,true)}</div></section>`};
  }
  if (s === "late") return {html:`<section data-turn="${page ? "brought" : "past"}">${headline("Your delivery is confirmed.")}${copy("The courier confirmed 3–5 pm tomorrow.")}<div data-return>${button("origin","Go to the original turn",`${MARK.up} Did the courier reply?`)}</div></section>`};
  if (s === "local") {
    const title = state.warning ? "Connection" : "Thread layout";
    return {caption:pager ? title : "",html:`<section data-turn="${page ? "page" : "past"}">${pager ? "" : words(title,mode)}${state.warning ? headline(title) : ""}${state.warning ? copy("Your Mac hasn’t answered since 9:35. Open Life on your Mac and check its connection.") : LiveSettingsBlock({rows:[{title:"Thread layout",key:"layout",values:["Pager","Threaded","Mix"],value:["a","b","c"].indexOf(mode)}]})}${state.warning?copy("Your saved answers are still here."):""}</section>`};
  }
  if (s === "offline" || s === "back") return {html:`<section data-turn="${page ? "brought" : "past"}"><div class="fr"><span data-face ${s==="offline"?"data-fault":"data-settled"}>${s==="offline"?"!":MARK.check}</span><span class="tx"><b>${s==="offline"?"Life is out of reach":"Back online"}</b><small>${s==="offline"?"Your Mac hasn’t answered since 9:35. You can still read earlier turns.":"Your saved work is available again."}</small></span></div></section>`};
  return { html: "" };
}

function setup(scene) {
  return {scene, more:scene==="more",open:new Set(scene==="opened"?["parcel"]:scene==="long-bottom"?["parcel"]:[]),
    settled:new Set(scene==="decided"||scene==="late"?["parcel"]:scene==="empty-count"?items.map(i=>i.ref):[]),
    later:new Set(),warning:scene==="offline",words:"Is there time to visit the library?",faceid:true,glow:true,
    reading:["history","older","older-long","arrival"].includes(scene)};
}

function render(phone, state, mode) {
  const s = state.scene, pager = mode === "a", reading = state.reading;
  const hasHistory = s !== "quiet";
  const count = s === "quiet" ? 0 : items.length - state.settled.size - state.later.size;
  const duo = $("posture").value === "duo" || s==="urgent";
  const busy = ["working","slow"].includes(s);
  const turn = current(state,mode);
  const top = button(state.warning?"connection":"count",state.warning?"Life is out of reach":`Waiting on you: ${count}`,state.warning?"!":duo?`${icon("hand")} ${count}`:count,`data-count="${state.warning?"warning":"normal"}" ${count||state.warning?"":"data-empty disabled"}`);
  const pend = button("pendant","Pendant, recording (separate pendant design)",icon("pendant"),'data-pendant="recording" disabled');
  const urgent = duo && count && !state.settled.has("fix") && !state.later.has("fix") ? button("urgent","Important asks: 1","! 1",'data-count="warning"') : "";
  let nav = "", body = "", caption = "", snap = false;
  const older = [history[0], {...history[1], ...(state.origin?{item:"parcel"}:{})}, history[2], {...longAnswer,date:"Today, 9:18"}];
  if (reading) {
    snap = pager;
    body = (!pager ? `<div data-return>${button("show-earlier","Show earlier","Show earlier")}</div>` : "") + (state.moreHistory ? historyTurn({date:"Monday, 16:20",words:"Can I renew my books?",headline:"Yes, online.",body:"Both are eligible for renewal."},state,mode) : "") + older.map((t)=>historyTurn(t,state,mode)).join("");
    if (!pager) body += opening(state);
    nav = pager ? `<div data-nav>${button("older","Earlier turn",MARK.up)}${button("newer","Later turn",MARK.fold)}</div>` : "";
  } else {
    caption = turn.caption ? `<div data-caption>${esc(turn.caption)}</div>` : "";
    if (hasHistory && pager) nav = `<div data-nav>${button("history","Pull down for earlier turns",`${MARK.up} ${["opening","return","more","opened"].includes(s)?esc(history.at(-1).words):"Pull down for earlier turns"}`)}</div>`;
    if (hasHistory && !pager) body = history.slice(0, s==="short"?2:3).map(t=>historyTurn(t,state,mode,true)).join("");
    body += `<div data-current>${turn.html}</div>`;
  }
  phone.innerHTML = `${state.glow?EdgeView({state:state.warning?"still":busy?"working":"rest"}):""}<div data-status><span>9:41</span>${icon("signal")}</div><div data-top="${duo?"duo":"regular"}">${duo?pend+top+urgent:top+pend}</div>${nav}${caption}
    <div data-scroll="${snap?"snap":"flow"}"><div data-track="${snap?"snap":"flow"}">${body}</div></div>
    ${reading ? `<div data-return>${button("latest","Return to latest turn",`${MARK.fold} ${s==="arrival"?"New answer":"Latest"}`)}</div>` : ""}
    <form data-field><input aria-label="Ask Life" placeholder="Ask Life or hold to talk" autocomplete="off">${button(busy?"stop":"mic",busy?"Stop":"Hold to talk",icon(busy?"stop":"mic"))}${button("send","Send words",MARK.up,'data-send="off" data-hidden')}</form><div data-homebar></div>`;
  const scroll = phone.querySelector("[data-scroll]");
  const currentEl = phone.querySelector("[data-current]");
  if (currentEl && (mode!=="b" || ["quiet","opening","more","opened","return","empty-count"].includes(s))) {
    currentEl.querySelector("[data-turn]").style.minHeight = scroll.clientHeight+"px";
  }
  if (reading) {
    const pages = [...scroll.querySelectorAll("[data-turn='past']")];
    const index = (state.moreHistory?1:0) + (s==="older" ? 0 : s==="older-long" || s==="history" && !state.origin ? 3 : s==="arrival" || state.origin ? 1 : 2);
    scroll.scrollTop += pages[index].getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    if (s==="older-long") scroll.scrollTop += 120;
  } else if (currentEl && !pager) {
    scroll.scrollTop = currentEl.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
  }
  if (s==="long-bottom") scroll.scrollTop=scroll.scrollHeight;
  if (s==="resume") scroll.scrollTop+=scroll.clientHeight/3;
  if (state.savedScroll!==undefined) {scroll.scrollTop=state.savedScroll;delete state.savedScroll;}
  const field = phone.querySelector("input"), send = phone.querySelector("[data-action=send]");
  field.addEventListener("input",()=>{send.toggleAttribute("data-hidden",!field.value.trim());send.dataset.send="on";if(busy)phone.querySelector("[data-action=stop]").toggleAttribute("data-hidden",!!field.value.trim());});
  phone.querySelector("form").onsubmit = e=>{e.preventDefault();ask(field.value.trim());};
  function change(next) {if(next==="history"&&!state.reading)state.previous=s;Object.assign(state,{scene:next,reading:["history","older","older-long","arrival"].includes(next)});render(phone,state,mode);}
  function ask(text) {
    if(!text)return;
    if (/thread layout|settings|connection/i.test(text)) {change("local");return;}
    state.words=text;change("working");
  }
  phone.onclick = (e)=>{
    const b=e.target.closest("button");if(!b)return;
    const action=b.dataset.action;
    if(action==="row"){const ref=b.dataset.ref;state.open.has(ref)?state.open.delete(ref):state.open.add(ref);state.savedScroll=scroll.scrollTop;render(phone,state,mode);}
    else if(action==="more"){state.more=true;render(phone,state,mode);}
    else if(action==="count")change("count");
    else if(action==="urgent")change("urgent");
    else if(action==="connection"){state.warning=true;change("local");}
    else if(action==="history")change("history");
    else if(action==="latest")change(s==="arrival"?"brought":state.previous||"short");
    else if(action==="origin"){state.origin=true;state.open.add("parcel");change("history");}
    else if(action==="show-earlier"){state.moreHistory=true;const anchor=scroll.querySelector("[data-turn='past']");const before=anchor.getBoundingClientRect().top;render(phone,state,mode);const nextScroll=phone.querySelector("[data-scroll]"),same=nextScroll.querySelectorAll("[data-turn='past']")[1];nextScroll.scrollTop+=same.getBoundingClientRect().top-before;}
    else if(action==="older"||action==="newer"){scroll.scrollBy({top:(action==="older"?-1:1)*scroll.clientHeight,behavior:"auto"});}
    else if(action==="ask-long"){if(b.textContent.includes("delivery")){state.words=b.textContent;change("working");}else change("long");}
    else if(action==="retry")change("working");
    else if(action==="stop")change("failed");
    else if(action==="send")ask(field.value.trim());
    else if(action==="mic"){field.value="What’s on tomorrow?";field.dispatchEvent(new Event("input"));field.focus();}

    else if(b.closest("[data-item]") && (b.classList.contains("prim")||action==="choose"||action==="later")){
      const ref=b.closest("[data-item]").dataset.item;if(action==="later"){state.later.add(ref);state.open.delete(ref);}else state.settled.add(ref);state.savedScroll=scroll.scrollTop;render(phone,state,mode);
    } else if(b.dataset.set==="faceid"||b.dataset.set==="glow"){state[b.dataset.set]=!state[b.dataset.set];render(phone,state,mode);}
    else if(b.dataset.setv==="layout"){const next=["a","b","c"][Number(b.dataset.i)];phone.dataset.mode=next;render(phone,state,next);}
    else if(b.dataset.setv==="appearance"){$("theme").value=Number(b.dataset.i)===2?"light":"dark";document.documentElement.dataset.theme=$("theme").value;render(phone,state,mode);}
  };
  scroll.addEventListener("wheel",e=>{if(!pager)return;if(!reading&&e.deltaY<0&&scroll.scrollTop<2)change("history");else if(reading&&e.deltaY>0&&scroll.scrollTop+scroll.clientHeight>=scroll.scrollHeight-2)change(state.previous||"short");},{passive:true});
  let startY=0;
  scroll.addEventListener("touchstart",e=>{startY=e.touches[0].clientY;},{passive:true});
  scroll.addEventListener("touchend",e=>{const dy=e.changedTouches[0].clientY-startY;if(pager&&!reading&&scroll.scrollTop<2&&dy>60)change("history");else if(pager&&reading&&scroll.scrollTop+scroll.clientHeight>=scroll.scrollHeight-2&&dy<-60)change(state.previous||"short");},{passive:true});
}

function display() {
  const scene = $("scene").value;
  document.documentElement.dataset.theme = $("theme").value;
  const list = $("mode").value==="all" ? Object.keys(modes):[$("mode").value];
  $("board").innerHTML = list.map(m=>`<article data-specimen><header><h2>${modes[m][0]}</h2><p>${modes[m][1]}</p></header><div class="life-system" data-phone data-mode="${m}"></div></article>`).join("");
  $("board").querySelectorAll("[data-phone]").forEach(phone=>render(phone,setup(scene),phone.dataset.mode));
  $("explanation").textContent=scenes.find(s=>s[0]===scene)[2];
}
$("scene").innerHTML = scenes.map(([id,label])=>`<option value="${id}">${esc(label)}</option>`).join("");
const params = new URLSearchParams(location.search);
$("scene").value=scenes.some(s=>s[0]===params.get("scene"))?params.get("scene"):"opening";
if(["dark","light"].includes(params.get("theme"))) $("theme").value=params.get("theme");
if(["all","a","b","c"].includes(params.get("mode"))) $("mode").value=params.get("mode");
for(const id of ["scene","theme","mode","posture"]) $(id).addEventListener("change",display);
display();
