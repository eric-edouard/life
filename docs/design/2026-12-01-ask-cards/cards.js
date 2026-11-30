import { AskCard, CardNotification, DraftBlock, EdgeView, ItemRow, PhraseBlock, PlaceBlock, WhichPersonBlock } from "../system/index.js";
import { esc, MARK, pie, tick } from "../system/parts.js";
import { fixtures, scenes } from "./states.js";

const $ = id => document.getElementById(id);
const directions = [
  ["a", "Decision first", "Recommended · one compact card, short facts in pairs and the decision immediately below."],
  ["b", "Evidence in hand", "An object-shaped preview precedes the context; grouped facts make the decision tangible."],
  ["c", "Read it naturally", "A large, left-aligned headline and generous reading space. Consequence and evidence flow like a letter."],
];
const svg = p => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+p+'</svg>';
const mic = svg('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
const pendant = svg('<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M10 8h4"/>');
const play = svg('<path d="m9 5 11 7-11 7z"/>');
const close = svg('<path d="m6 6 12 12M18 6 6 18"/>');
const pillStyle = 'min-height:2.75rem;padding:.65rem 1rem;border-radius:3rem;font-weight:650;font-size:var(--text-body);';
const button = (label, key, primary=false, disabled=false) => '<button type="button" data-action="'+esc(key)+'" '+(disabled?'disabled aria-disabled="true"':'')+' style="'+pillStyle+'background:var(--'+(primary?'fg':'tint')+');color:var(--'+(primary?'on':'fg')+');'+(disabled?'opacity:.55':'')+'">'+esc(label)+'</button>';
const icon = (html,label,key) => '<button type="button" data-icon aria-label="'+esc(label)+'" data-action="'+esc(key)+'" style="background:var(--tint);border-radius:50%">'+html+'</button>';
const bodyText = t => '<p style="font-size:var(--text-body);line-height:1.5">'+esc(t)+'</p>';
const small = (t,color="muted") => '<p style="font-size:var(--text-line);color:var(--'+color+');line-height:1.45">'+esc(t)+'</p>';
const header = (t,size="header") => '<h3 style="font-size:var(--text-'+size+');font-weight:650;line-height:1.17;letter-spacing:-.015em">'+esc(t)+'</h3>';
const section = (html,gap=".5rem") => '<div data-section style="gap:'+gap+'">'+html+'</div>';
const stack = (html,gap="1rem") => '<div data-stack style="gap:'+gap+'">'+html+'</div>';
const box = html => '<div style="padding:1rem;border-radius:var(--block-radius);background:var(--tile)">'+html+'</div>';
const mark = (f,size="2.5rem") => '<span aria-hidden="true" style="width:'+size+';height:'+size+';border-radius:50%;background:var(--tint);display:grid;place-items:center;flex:none;font-weight:650">'+(f.who?esc(f.who.split(" ").map(w=>w[0]).slice(0,2).join("")):'<span style="width:1.25rem;height:1.25rem;display:flex">'+(MARK[f.mark]??MARK.doc)+'</span>')+'</span>';
const due = f => f.due ? '<span style="color:var(--'+(["today","tonight"].includes(f.due)?"flag":"muted")+')">'+esc(f.due)+'</span>' : "";
const meta = f => [f.who?esc(f.who):"",due(f)].filter(Boolean).join(" · ");
const facts = (pairs,v) => pairs.length ? '<dl data-facts="'+v+'">'+pairs.map(([k,val])=>'<div data-fact><dt style="font-size:var(--text-line);color:var(--muted)">'+esc(k)+'</dt><dd style="font-weight:600;min-width:0;overflow-wrap:anywhere;'+(v==="a"?"text-align:right":"")+'">'+esc(val)+'</dd></div>').join("")+'</dl>' : "";
const copy = (label,value) => '<div data-line><div>'+small(label)+bodyText(value)+'</div>'+icon(MARK.doc,"Copy "+label,"copy:"+label)+'</div>';
const currency = n=>n.value.toLocaleString("en-GB")+" "+n.currency;
const dateWords = iso=>new Date(iso).toLocaleString("en-GB",{timeZone:"Asia/Bangkok",weekday:"short",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
const initialsAvatar = name => "data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><text x="20" y="25" fill="white" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="bold">'+esc(name.split(" ").map(w=>w[0]).slice(0,2).join(""))+'</text></svg>');
const chat = (draft, recent=[], state="open") => {
  const extras = [["From",draft.from],["Subject",draft.subject],["CC",draft.cc],["Reply to",draft.onMessage?"Message shown above":null],["Mentions",draft.mentions?.map(m=>m.name).join(", ")]].filter(([,v])=>v);
  const text = draft.text??draft.reaction;
  const isSent = ["sent","sent-final","delete","deleting","deleted","delete-failed","away","already","rating","batch-sent"].includes(state);
  // The library only draws dashed drafts. Once known sent, draw the exact words as a sent message; never imply delivery from a tap.
  const shown = isSent ? [...recent,{sender:{ref:"me"},text:state==="deleted"?"This message was deleted":[text,draft.file?.split("/").at(-1)].filter(Boolean).join("\n"),at:"10:02"}] : recent;
  return section(facts(extras,"c")+DraftBlock({...draft,face:initialsAvatar(draft.to),text:isSent?undefined:text,file:isSent?undefined:draft.file,recent:shown})+
    (draft.file&&!isSent?small("form.pdf · 42 KB"): ""));
};

function evidence(f,v,state) {
  const c=f.card, needs=c.needs??[], pairs=[], blocks=[];
  const amt=needs.find(n=>n.kind==="amount"), acct=needs.find(n=>n.kind==="account"), qr=needs.find(n=>n.kind==="qr");
  if(amt) {
    const total='<div style="font-size:var(--text-idea);font-weight:650;letter-spacing:-.035em;line-height:1.14">'+esc(currency(amt))+'</div>';
    if(acct) { pairs.push(["To",acct.holder],["Bank",acct.bank]); }
    blocks.push(section(total+facts(pairs.splice(0),v)+(!qr&&acct?copy(acct.scheme==="iban"?"IBAN":"Account",acct.number):"")));
  }
  for (const n of needs) {
    switch(n.kind) {
      case "amount": case "account": break;
      case "text": blocks.push(n.copy?copy(n.label,n.text):n.label==="What to say"?section(small("What to say")+PhraseBlock({text:n.text,lang:"en"})):section(small(n.label)+bodyText(n.text))); break;
      case "app": blocks.push(button("Open "+n.name,"open-app")); break;
      case "link": blocks.push(section(facts([["Website",new URL(n.url).host]],v)+button(n.vendor??"Open website","open-link"))); break;
      case "place": blocks.push(PlaceBlock({name:n.name,address:n.address})); break;
      case "event": blocks.push(section(header(dateWords(n.start),"profile")+bodyText(dateWords(n.end).split(", ").at(-1)+" end · "+n.place)+facts([["Reminders",n.reminders.map(m=>m===1440?"1 day":m+" min").join(", ")]],v))); break;
      case "apify": blocks.push(section(bodyText(n.what)+facts([["Estimated","US$"+n.estimateUsd.toFixed(2)],["Maximum","US$"+n.maxUsd.toFixed(2)]],v))); break;
      case "access": blocks.push(section(...[n.steps.map((s,i)=>'<div data-line><span style="color:var(--'+(state==="fix-progress"&&i===0?"ok":"muted")+')">'+(state==="fix-progress"&&i===0?tick:"○")+'</span><div>'+bodyText(s.text)+'</div></div>').join("")])); break;
      case "qr": blocks.push(section(state==="qr-ready"?section('<img src="./demo-qr.svg" alt="Fictional, non-payment QR code" style="width:9rem;height:9rem;justify-self:center;background:white">'+small("Code saved to Photos · demo, not payable")):small("Code from "+n.source)+button("Open message","source"))); break;
    }
  }
  if(f.clip) blocks.unshift(section('<div data-line>'+icon(play,"Play recorded words","play")+'<div>'+bodyText("“"+f.clip+"”")+'</div></div>'));
  if(f.guess) blocks.push(section(small("Life’s guess","ai")+header(f.guess,"profile")));
  if(f.people) {
    if(f===fixtures.guessed){blocks.push(WhichPersonBlock({people:f.people.map((p,i)=>({...p,face:'<img alt="" style="width:100%;height:100%" src="'+initialsAvatar(p.name)+'">',attrs:'data-action="person:'+i+'"'}))}));}
    else blocks.push(section(f.people.map(p=>'<div data-line>'+mark({who:p.name})+'<div>'+bodyText(p.name)+small(p.line)+'</div></div>').join("")));
  }
  if(f.choices) blocks.push(section(f.choices.map((o,i)=>'<button type="button" data-action="choice:'+i+'" aria-pressed="'+(i===(f.selected??0))+'" style="text-align:left;padding:1rem;border-radius:var(--block-radius);background:var(--tile);min-height:4rem;color:var(--fg)">'+bodyText(o.text)+small(o.sub)+(o.best?small("Life’s pick","ai"):"")+((f.selected??0)===i?'<span data-selected>'+small("Selected","ok")+'</span>':"")+'</button>').join("")));
  if(c.draft||c.drafts) {
    const drafts=c.drafts??[c.draft];
    if(state==="edited") blocks.unshift(box(section(small("Earlier draft")+small(f.earlierText??c.draft.text))));
    blocks.push(...drafts.map((d,i)=>chat(d,f.recent??[],state==="partial"&&i===0?"sent":state)));
    if(c.edits&&["open","editing","edited","failed","cancelled"].includes(state)) blocks.push('<div data-pills>'+c.edits.map(e=>button(state==="editing"&&e==="Warmer"?"Changing…":e,"edit",false,state==="editing")).join("")+'</div>');
  }
  if(c.plan) blocks.push(section(small("After your yes")+c.plan.map(s=>'<div data-line><span style="color:var(--muted)">○</span><div>'+bodyText(s.text)+small((s.by==="owner"?"You · ":"")+(s.when??""))+'</div></div>').join("")+(c.gathered?button(c.gathered.text,"source"):"")));
  if(c.onSilence) blocks.push(small("If you leave it: "+c.onSilence));
  return blocks.length ? stack(blocks.map(b=>v==="b"&&!b.startsWith('<div data-pills')?box(b):b).join(""),v==="c"?"1.2rem":".75rem") : "";
}

const settled = {
  sent:"Sent to Mira Vale", "sent-final":"Sent", "batch-sent":"Both invitations sent", deleted:"Deleted for both of you",
  uncertain:"Send unconfirmed · do not resend", partial:"1 sent · 1 not sent", later:"Later · tomorrow 9:00",
  skipped:"Skipped", queued:"Queued · goes when you’re back", "queue-conflict":"Not sent · Mira wrote since",
  underway:"About 10 min left", stopped:"Stopped", waiting:"Waiting on the studio · Monday", outdated:"Replaced · the visit moved to Sunday",
  settled:"Done", "calendar-done":"In your calendar · Sat, 10:00", seen:"Payment found · 85 EUR", rated:"Thanks", away:"Sent to Mira Vale", already:"Already answered",
};
const errors = {
  failed:"It did not go. Nothing was sent. You can tap Send again.",
  "action-failed":"Nothing was changed. Try again when ready.", stale:"Mira wrote since. This draft cannot be sent.",
  contested:"Another draft for this chat needs an answer first.", stalled:"The search stopped responding. No results yet.",
  "not-found":"No matching payment yet. Life will look again.", cancelled:"Cancelled before sending. Nothing went out.",
  "queue-conflict":"Mira wrote since. Life dropped the queued send; nothing went out.", "delete-failed":"Life could not confirm deletion. The message may still be visible.",
};
const active = new Set(["open","fix-progress","qr-ready","note","editing","edited","tell","telling","failed","action-failed","cancelled","stalled","not-found"]);
function answers(f,state) {
  const c=f.card, best=c.options.find(o=>o.id===c.recommended)??c.options[0];
  if(state==="held") return section(small("Held briefly. Nothing has left yet.")+button("Cancel send","cancel",true));
  if(state==="sending") return section(button("Sending…","none",true,true)+small("Waiting for confirmation"));
  if(state==="busy"||state==="looking") return section(button(state==="looking"?(f===fixtures.fix?"Checking your Mac…":"Checking bank…"):"Adding…","none",true,true));
  if(state==="delete") return section(bodyText("Mira may have read it. She will see that a message was deleted.")+'<div data-pills>'+button("Keep it","keep")+button("Delete for both","delete",true)+'</div>');
  if(state==="deleting") return section(button("Deleting…","none",true,true)+small("Waiting for confirmation"));
  if(state==="sent") return section(small(settled.sent,"ok")+button("Delete for both","confirm-delete"));
  if(state==="underway") return "";
  if(state==="stalled") return button("Tell Life","tell");
  if(state==="editing") return button("Send","none",true,true);
  if(state==="rating") return section(small("Sent","ok")+bodyText("How am I doing?")+'<div data-pills>'+["Helpful","Not helpful","Skip"].map(t=>button(t,"rate")).join("")+'</div>');
  if(state==="later") return button("Undo","undo-later");
  if(state==="queued") return button("Cancel queued send","cancel");
  if(state==="stale"||state==="queue-conflict") return button("Prepare new draft","edit");
  if(state==="uncertain"||state==="partial"||settled[state]||state==="contested"||state==="delete-failed") return "";
  if(!active.has(state)) return "";
  if(f===fixtures.guessed) return button("Tell Life","tell");
  const takes=c.options.find(o=>o.takes==="note");
  const taking=takes?'<label style="display:grid;gap:.35rem;font-size:var(--text-line);color:var(--muted)">Your words<input data-note style="font:inherit;color:var(--fg);background:var(--tint);border:0;min-height:2.75rem;border-radius:var(--control-radius);padding:.65rem" value="'+(state==="note"?(f===fixtures.name?"Spring exhibition":"Rowan Reed"):"")+'" placeholder="Type here"></label>':"";
  const opts=c.options.filter(o=>o!==best);
  const answerButtons=f.binary?
    '<div data-pills>'+[...opts,best].map(o=>button(o.label,"answer:"+o.id,o===best,o.takes==="note"&&state!=="note")).join("")+'</div>':
    button(best.label,"answer:"+best.id,true,best.takes==="note"&&state!=="note")+'<div data-pills>'+[button("Later","later"),...opts.map(o=>button(o.label,"answer:"+o.id,false,o.takes==="note"&&state!=="note"))].join("")+'</div>';
  return '<div data-actions>'+taking+answerButtons+(f.binary?'<div data-pills>'+button("Later","later")+button(state==="telling"?"Telling Life…":"Tell Life","tell",state==="tell",state==="telling")+'</div>':button(state==="telling"?"Telling Life…":"Tell Life","tell",state==="tell",state==="telling"))+'</div>';
}

function status(f,state) {
  if(state==="underway") return '<span style="color:var(--muted)">'+pie(.55)+' About 10 min left</span>';
  if(state==="outdated") return esc(settled[state]);
  if(settled[state]) return '<span style="font-size:var(--text-line);color:var(--'+(["sent","sent-final","batch-sent","settled","calendar-done","seen","deleted","away"].includes(state)?"ok":"muted")+')">'+esc(settled[state])+'</span>';
  return "";
}
function detail(f,v,state) {
  const noBody = ["later","skipped","stopped","waiting","outdated","settled","calendar-done","seen","rated","already"].includes(state);
  const context=bodyText(f.card.context);
  const proof=noBody?"":evidence(f,v,state);
  const err=errors[state]?small(errors[state],["failed","action-failed","stale","stalled","queue-conflict","delete-failed"].includes(state)?"flag":"muted"):"";
  const receipt=state==="partial"?section(small("Mira Vale · Sent","ok")+small("Rowan Reed · Not sent","flag")+small("No automatic retry. Ask for a new draft if needed.")):"";
  const result=["sent","partial","queue-conflict"].includes(state)?"":status(f,state);
  const control=answers(f,state);
  const content = noBody ? result+control :
    v==="a" ? stack(context+proof+err+receipt+result+control,".75rem") :
    v==="b" ? stack(proof+context+err+receipt+result+control,"1rem") :
    stack(context+proof+err+receipt+result+control,"1.25rem");
  return content;
}
function card(f,v,state,arrival=false) {
  const title=f.card.title;
  const hasDraft=!!(f.card.draft||f.card.drafts);
  const line=hasDraft?due(f):meta(f);
  const face=hasDraft?"":mark(f,"3rem");
  const pre=arrival?small("While you were away, a reply came in."):"";
  const folded=["later","skipped","stopped","waiting","outdated","settled","calendar-done","seen","rated","already"].includes(state);
  if(folded){
    const result=state==="settled"&&f===fixtures.ending?"Closed · all steps done":settled[state];
    const good=["settled","calendar-done","seen"].includes(state);
    const row='<div data-line style="min-height:3rem;padding-block:'+(v==="a"?".25rem":v==="b"?".65rem":"1rem")+'">'+mark(f)+'<div>'+header(title,v==="c"?"header":"title")+small(result,good?"ok":"muted")+'</div>'+(state==="later"?button("Undo","undo-later"):"")+'</div>';
    return stack(pre+row);
  }
  const own=detail(f,v,state);
  const plain={body:own,mark:face,title,line};
  if(v==="a") return stack(pre+AskCard(plain));
  if(v==="b") return stack(pre+section('<div data-identity>'+face+'<div>'+header(title,"profile")+'<div style="font-size:var(--text-line);color:var(--muted)">'+line+'</div></div></div>')+AskCard({body:own}),"1rem");
  return stack(pre+section(header(title,"question")+(line?'<div data-identity>'+(hasDraft?'':mark(f))+'<div style="font-size:var(--text-line);color:var(--muted)">'+line+'</div></div>':""))+AskCard({body:own}),"1.5rem");
}

const initialList=["fix","message","payment","task","event","plan","voice","choice","ending"];
function list(scene,v,s) {
  const ids=scene.state==="long"?[...initialList,"qr","search","call","name","same","organization","newmatter","clip","link","batch","mail"]:initialList;
  if(scene.state==="empty-list") return stack(header("Nothing waiting on you","profile"));
  const keys=scene.state==="opening"?ids.slice(0,4):ids;
  const rows=keys.map((key,i)=>{
    const f=fixtureOf(s,key), state=s.rows[key]??"open", isOpen=s.open.has(key), line=state==="open"?meta(f):status(f,state);
    const title=scene.state==="long"&&i===3?"Sign the workshop accessibility and reservation agreement":f.card.title;
    return '<div data-row-key="'+key+'">'+ItemRow({title,mark:mark(f),line,attrs:'data-action="row:'+key+'"',isOpen,state})+
      (isOpen?'<div style="padding:'+(v==="b"?"0 0 1rem 3.25rem":"0 0 1rem")+'">'+AskCard({body:detail(f,v,state),inner:v!=="c"})+'</div>':"")+
      (!isOpen&&state==="later"?'<div style="display:flex;justify-content:flex-end">'+button("Undo","undo-later")+'</div>':"")+
      (!isOpen&&f.outside&&state==="open"?'<div style="display:flex;justify-content:flex-end">'+button("Later","later:"+key)+'</div>':"")+'</div>';
  });
  const greeting=scene.state==="opening"?header("Hi, Alex","greeting"):"";
  const headline=scene.state==="opening"?greeting+small("Your Mac needs one thing first."):header("Waiting on you","profile");
  const rest=scene.state==="opening"?button("5 more","count"):"";
  if(v==="a") return stack(headline+'<div data-list>'+rows.join("")+'</div>'+rest,".5rem");
  if(v==="b") return stack(headline+section(small("Needs fixing")+rows[0])+section(small("Your decisions")+rows.slice(1).join(""))+rest,"1.3rem");
  return stack(headline+rows.map(r=>'<div style="margin-block:.3rem">'+r+'</div>').join("")+rest,"1.25rem");
}
const contentOf = (scene,v,s) => {
  const f=fixtureOf(s,scene.key), state=s.state;
  if(["opening","list","multi","long","empty-list"].includes(state))return list({...scene,state},v,s);
  if(state==="empty")return header("Hi, Alex","greeting");
  if(state==="notice")return stack(header("Bank connection unavailable","profile")+bodyText("Life cannot read new payments since Monday at 16:00.")+small("There is nothing you need to do. Life will check again."));
  if(state==="arrival-held")return stack(header("What’s on Saturday?","question")+bodyText("10:00 · Sketch workshop"));
  if(state==="scrolled")return stack(header("What’s on Saturday?","question")+bodyText("10:00 · Sketch workshop")+bodyText("14:00 · Library")+button("↓ New ask","arrive"));
  if(state==="told")return stack(header("About "+f.card.title+": "+s.lastWords,"question")+bodyText("I’ll use that when I follow up on the form."));
  if(state==="notification")return stack('<div style="text-align:center;padding:3rem 0">'+header("10:02","greeting")+small("Tuesday, 1 December")+'</div>'+'<div style="color-scheme:dark">'+CardNotification(f.card)+'</div>'+small("Tap notification to open the exact ask in Life."));
  if(state==="away"||state==="already")return stack(card(f,v,state,false)+(state==="away"?small("Answered while you were away","ok"):""));
  return card(f,v,state,scene.arrival);
};

const warm = "Saturday at 10 sounds lovely. I’ll bring the sketches!";
const stateFor = scene=>({
  state:scene.state,open:new Set(scene.state==="multi"?["message","payment"]:[]),
  rows:{},drafts:scene.state==="edited"?{[scene.key]:warm}:{},field:"",
  lastWords:scene.state==="told"?"I signed it this morning.":"",activeKey:scene.key,
});
function fixtureOf(s,key) {
  const base=fixtures[key], f=s.state==="qr-ready"&&key==="qr"?{...base,card:{...base.card,needs:base.card.needs.map(n=>n.kind==="qr"?{...n,payload:"Fictional non-payment design example"}:n)}}:base, edited=s.drafts[key];
  return edited&&f.card.draft ? {...f,earlierText:f.card.draft.text,card:{...f.card,draft:{...f.card.draft,text:edited}}}:f;
}
let current= scenes[0], models={};
function countFor(s){return ["empty","empty-list","notice","arrival-held","rating","delete","deleting","delete-failed"].includes(s.state)?0:["list","multi","long","opening"].includes(s.state)?(s.state==="long"?20:initialList.length)-Object.values(s.rows).filter(x=>Object.hasOwn(settled,x)).length:Object.hasOwn(settled,s.state)?0:1;}
function phone(v,s) {
  const sc={...current,key:s.activeKey,state:s.state};
  const f=fixtures[sc.key], count=countFor(s);
  const tell=["tell","telling"].includes(s.state)||Object.values(s.rows).includes("tell");
  const frame='<div data-phone class="life-system" style="color-scheme:inherit;background:var(--bg);border-radius:2rem;--r:2rem">'+
    '<div data-chrome style="font-size:var(--text-meta);font-weight:650;padding:0 .5rem"><span>9:41</span><span aria-label="Signal and battery" style="display:flex;gap:.2rem;align-items:center"><span style="width:1.25rem;height:1rem;display:flex">'+svg('<path d="M3 18v-3m6 3v-7m6 7V7m6 11V3"/>')+'</span><span style="width:1.5rem;height:1rem;display:flex">'+svg('<rect x="2" y="6" width="18" height="12" rx="3"/><path d="M22 10v4M5 9h12v6H5z"/>')+'</span></span></div>'+
    (s.state==="notification"?"":'<div data-chrome>'+icon(String(count),count+" asks waiting","count")+icon(pendant,"Pendant recording","pendant")+'</div>')+
    '<div data-scroll tabindex="0">'+contentOf(sc,v,s)+'</div>'+
    (sc.state==="notification"?"":'<div style="background:var(--tint);border-radius:var(--panel-radius)">'+(tell?'<div data-line style="padding:.25rem 1rem"><div>'+small("About "+f.card.title)+'</div>'+icon(close,"Cancel Tell Life","cancel-tell")+'</div>':"")+
      '<div data-dock><input aria-label="Ask Life" placeholder="'+esc(tell?"About "+f.card.title+"…":"Ask Life…")+'" value="'+esc(s.field)+'">'+icon(mic,"Speak to Life","speak")+icon(MARK.up,"Send words","words")+'</div></div>')+
    '<div data-home aria-hidden="true" style="background:var(--fg);border-radius:2rem"></div>'+
    ($("glow").checked?EdgeView({state:"idle"}):"")+'</div>';
  return frame;
}
function render() {
  const selected=$("direction").value;
  $("description").textContent=current.label+" · Every tap stays in this thread; answers are mock outcomes.";
  $("comparison").innerHTML=directions.filter(([v])=>selected==="all"||selected===v).map(([v,name,desc])=>'<section data-specimen="'+v+'"><header><h2>'+v.toUpperCase()+" · "+name+'</h2><p>'+desc+'</p></header>'+phone(v,models[v])+'</section>').join("");
}
function reset() {current=scenes.find(s=>s.id===$("scene").value)??scenes[0];models=Object.fromEntries(directions.map(([v])=>[v,stateFor(current)]));render();}
function rerender(v,sectionEl) {
  const scroll=sectionEl.querySelector("[data-scroll]")?.scrollTop??0;
  sectionEl.querySelector("[data-phone]").outerHTML=phone(v,models[v]);
  sectionEl.querySelector("[data-scroll]").scrollTop=scroll;
}
function transition(s,key,f) {
  const next={stop:"stopped",cancel:"cancelled", "confirm-delete":"delete",keep:"sent",delete:"deleting", "undo-later":"open",tell:"tell","cancel-tell":"open",edit:"editing",rate:"rated",arrive:"open",later:"later",words:"telling"};
  if(key.startsWith("answer:")){
    const o=f.card.options.find(x=>x.id===key.split(":")[1]);
    if(!o)return;
    return o.outgoing?"held":o.adds?"busy":o.runs?"underway":o.looks?"looking":o.id==="drop"||o.id==="no"?"skipped":"settled";
  }
  if(key.startsWith("person:"))return "settled";
  return next[key]??s.state;
}
$("comparison").addEventListener("click",e=>{
  const spec=e.target.closest("[data-specimen]");if(!spec)return;
  const v=spec.dataset.specimen,s=models[v],a=e.target.closest("[data-action]");
  const link=e.target.closest("a");if(link)e.preventDefault();
  if(s.state==="notification"&&e.target.closest(".nban")){s.state="open";rerender(v,spec);return;}
  if(s.state==="notification"&&e.target.closest(".nacts button")){s.state=e.target.textContent==="Later"?"later":"away";rerender(v,spec);return;}
  if(!a||a.disabled)return;
  const key=a.dataset.action;
  if(key==="words"&&!s.field.trim())return;
  if(key==="count"){s.state=countFor(s)===0?"empty-list":"list";s.open.clear();}
  else if(key.startsWith("row:")){
    const r=key.split(":")[1];s.activeKey=r;s.open.has(r)?s.open.delete(r):s.open.add(r);
  } else if(key.startsWith("later:")){s.rows[key.split(":")[1]]="later";}
  else if(key.startsWith("choice:")){const late=key.endsWith(":1");const panel=a.closest("[data-row-key]")??spec;const main=panel.querySelector('button[data-action="answer:early"]'),alt=panel.querySelector('button[data-action="answer:late"]');if(main&&alt){const mainFilled=main.style.background==='var(--fg)';if(mainFilled===late){main.dataset.action="answer:late";main.textContent="Choose late";alt.dataset.action="answer:early";alt.textContent="Choose early";}else if(!mainFilled&&!late){alt.dataset.action="answer:late";alt.textContent="Choose late";main.dataset.action="answer:early";main.textContent="Choose early";}}a.parentNode.querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",String(x===a)));a.parentNode.querySelectorAll("[data-selected]").forEach(x=>x.remove());a.insertAdjacentHTML("beforeend",'<span data-selected>'+small("Selected","ok")+'</span>');return;}
  else if(key.startsWith("copy:")||["open-app","open-link","source","play","pendant","speak"].includes(key)){
    a.setAttribute("aria-pressed","true");a.title="Local preview only";if(key.startsWith("copy:")){a.innerHTML=MARK.check;a.setAttribute("aria-label","Copied in preview");}if(key==="play"){a.innerHTML=MARK.check;a.setAttribute("aria-label","Recording preview (no audio)");}return;
  } else {
    const row=a.closest("[data-row-key]")?.dataset.rowKey??s.activeKey;
    const f=fixtureOf(s,row),n=transition(s,key,f);
    if(key==="words"){s.lastWords=s.field;s.field="";}
    if(key==="edit")s.pendingDraft=a.textContent==="Shorter"?"Saturday at 10 works!":warm;
    if(["list","multi","long","opening"].includes(s.state)){s.rows[row]=n;s.open.add(row);
      if(["later","skipped","settled","stopped"].includes(n))s.open.delete(row);
      const nextRow={editing:"edited",busy:"calendar-done",deleting:"deleted",looking:"not-found",held:"sending",sending:"sent"}[n];
      if(nextRow)setTimeout(()=>{if(s.rows[row]===n&&models[v]===s){s.rows[row]=nextRow;if(nextRow==="edited")s.drafts[row]=s.pendingDraft??warm;rerender(v,spec);if(nextRow==="sending")setTimeout(()=>{if(s.rows[row]==="sending"&&models[v]===s){s.rows[row]=f.card.drafts?"batch-sent":f.card.draft?.channel==="whatsapp"?"sent":"sent-final";rerender(v,spec);}},900);}},1300);}
    else s.state=n;
  }
  rerender(v,spec);
  if(s.state==="editing"||s.state==="busy"||s.state==="deleting"||s.state==="looking"){
    const from=s.state,to={editing:"edited",busy:"calendar-done",deleting:"deleted",looking:s.activeKey==="fix"?"fix-progress":"not-found"}[from];
    setTimeout(()=>{if(s.state===from&&models[v]===s){s.state=to;if(to==="edited")s.drafts[s.activeKey]=s.pendingDraft??warm;rerender(v,spec);}},900);
  }
  if(s.state==="telling")setTimeout(()=>{if(s.state==="telling"&&models[v]===s){s.state="told";rerender(v,spec);}},1200);
  if(s.state==="held")setTimeout(()=>{if(s.state==="held"&&models[v]===s){s.state="sending";rerender(v,spec);setTimeout(()=>{if(s.state==="sending"&&models[v]===s){s.state=fixtures[s.activeKey].card.drafts?"batch-sent":fixtures[s.activeKey].card.draft?.channel==="whatsapp"?"sent":"sent-final";rerender(v,spec);}},900);}},1800);
});
$("comparison").addEventListener("input",e=>{
  const spec=e.target.closest("[data-specimen]");if(!spec)return;
  if(e.target.matches("[data-note]"))(e.target.closest("[data-row-key]")??spec).querySelectorAll('button[data-action^="answer:save"],button[data-action^="answer:other"]').forEach(b=>{b.disabled=!e.target.value.trim();b.style.opacity=b.disabled?".55":"1";b.setAttribute("aria-disabled",String(b.disabled));});
  if(e.target.matches("[data-dock] input"))models[spec.dataset.specimen].field=e.target.value;
});
$("scene").innerHTML=scenes.map(s=>'<option value="'+s.id+'">'+esc(s.label)+'</option>').join("");
$("scene").addEventListener("change",reset);
$("theme").addEventListener("change",()=>{document.documentElement.dataset.theme=$("theme").value;render();});
$("direction").addEventListener("change",render);
$("glow").addEventListener("change",render);
reset();
