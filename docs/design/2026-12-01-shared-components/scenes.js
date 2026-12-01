import { QuestionBlock, LiveSettingsBlock, StepsLine, WhichPersonBlock, TableBlock } from "../system/index.js";
import { esc, MARK, pie, tick } from "../system/parts.js";

const muted = (s) => '<small style="color:var(--muted)">'+esc(s)+'</small>';
const mark = (name, label) => '<span data-icon style="background:var(--tint);border-radius:50%" aria-label="'+esc(label)+'">'+MARK[name]+'</span>';
const initials = (s) => '<span style="display:grid;place-items:center;width:100%;height:100%;border-radius:50%;background:var(--fg);color:var(--on)">'+esc(s)+'</span>';
const play = (isPlaying=false,label="Play recording") => '<button type="button" data-play data-icon aria-label="'+esc(label)+'" aria-pressed="'+isPlaying+'" style="background:var(--tint);border-radius:50%"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'+(isPlaying?'<path d="M7 5h3v14H7zm7 0h3v14h-3z"/>':'<path d="M8 5v14l11-7z"/>')+'</svg></button>';
const title = (s) => '<strong>'+esc(s)+'</strong>';
const pill = (s, primary=false) => QuestionBlock({answers:[s],recommended:primary?s:undefined});
const choices = (answers, recommended) => QuestionBlock({answers,recommended});
const input = (label, value="", type="text") => '<label data-stack>'+esc(label)+'<input type="'+type+'" value="'+esc(value)+'" autocomplete="off" style="font:inherit;color:var(--fg);background:var(--tile);border:0;border-radius:var(--block-radius);padding:.85rem;min-width:0;min-height:3rem;width:100%"></label>';
const line = (state, detail) => {
  const color = state==="Saved" || state==="Passed"?"ok":state==="Failed" || state==="Refused"?"flag":"muted";
  return '<span style="color:var(--'+color+');font-size:var(--text-body)">'+(color==="ok"?tick:state==="Saving"||state==="Checking"?pie(.55):"")+esc(state)+(detail?" · "+esc(detail):"")+'</span>';
};
const box = (html) => '<div data-stack style="background:var(--card);border-radius:var(--block-radius);padding:1rem">'+html+'</div>';
const row = (a,b) => '<div data-row><div>'+a+'</div><div>'+b+'</div></div>';
const stack = (...parts) => '<div data-stack>'+parts.join("")+'</div>';
const cases = [
  {name:"Controls and choices",question:"How should I tell you?",intro:"Choose how Life reaches you.",items:[
    ["Primary and quiet", "One recommended action", choices(["Later","Allow"],"Allow"),"check"],
    ["Value and selected", "Appearance",LiveSettingsBlock({rows:[{title:"Appearance",values:["Auto","Dark","Light"],value:1}]}),"full"],
    ["Switch on and off","Notification settings",LiveSettingsBlock({rows:[{title:"Urgent asks",value:true},{title:"Daily summary",value:false}]}),"bubble"],
    ["Disabled and working","A local change is still being saved",'<button disabled style="width:100%;min-height:2.75rem;border-radius:2rem;background:var(--tint);color:var(--muted)">'+pie(.5)+' Saving…</button>',"check"],
    ["Done","The change took effect",line("Saved"),"check"],
    ["Quiet action and source","Open a source or copy a value",choices(["Copy","Open app"]),"open"],
    ["Non-action status","No tap needed",muted("Wi-Fi only"),"doc"]
  ]},
  {name:"Rows and results",question:"Check this phone",intro:"Only the failed row needs you.",items:[
    ["Known","Notifications",row(muted("Allowed"),mark("check","Allowed")),"bubble"],
    ["Asking","Location",line("Checking"),"pin"],
    ["Saving","Appearance",line("Saving"),"full"],
    ["Saved","Face ID before Send",line("Saved"),"check"],
    ["Refused","Microphone",stack(line("Refused","Microphone is off"),pill("Open settings",true)),"speak"],
    ["Menu / value","Read answers",LiveSettingsBlock({rows:[{title:"Thread",values:["Pager","Threaded","Mix"],value:0}]}),"doc"],
    ["Action row","Diagnostics",pill("Check now"),"open"],
    ["Marked row","Needs your attention",line("Failed","Not connected"),"bubble"]
  ]},
  {name:"Checks and state marks",question:"Is everything reaching me?",intro:"The result of a connection check, not an all-well notice.",items:[
    ["Passed","Life responds",line("Passed"),"check"],
    ["Running","Checking the phone",line("Checking"),"doc"],
    ["Waiting","Read your thread",line("Waiting"),"bubble"],
    ["Failed","Mac is not reachable",stack(line("Failed","Last seen 10 minutes ago"),pill("Check again",true)),"open"],
    ["Off","Location access",line("Off"),"pin"],
    ["Limited","Location while using app",line("Limited","Not always"),"pin"],
    ["Long work","Preparing your export",stack(pie(.65)+" 2 of 3 steps complete",muted("About a minute left")),"doc"],
    ["Quiet work","One line until the answer lands",StepsLine({verb:"Looking at",what:"your calendar"}),"cal"]
  ]},
  {name:"Fields and credentials",question:"Connect an app",intro:"Credentials stay inside the authorized sign-in sheet. Other fields are thread turns.",sheet:true,items:[
    ["Empty field","Name",input("Your name"),"person"],
    ["Entered text","Name",input("Your name","Mira Vale"),"person"],
    ["Email","Sign-in",input("Email","mira@example.invalid","email"),"person"],
    ["Password","Sign-in",input("Password","example-only","password"),"doc"],
    ["Phone","Sign-in",input("Phone number","","tel"),"person"],
    ["One-time code","Sign-in",input("Code","","text"),"doc"],
    ["Username / token","Sign-in",input("Username","example-user"),"person"],
    ["Invalid entry","Code expired",stack(input("Code"),line("Failed","Request a new code"),pill("Try again",true)),"doc"]
  ]},
  {name:"Read-along and playback",question:"What did we agree on?",intro:"A clip is its words. No waveform or duration.",items:[
    ["Ready","Earlier today",row(play(),muted("We agreed to bring the spare key on Friday.")),"speak"],
    ["Loading","Earlier today",row(pie(.35),muted("We agreed to bring the spare key on Friday.")),"speak"],
    ["Playing","Earlier today",row(play(true,"Pause"),title("We agreed to bring")+" "+muted("the spare key on Friday.")),"speak"],
    ["Paused","Earlier today",row(play(false,"Resume"),title("We agreed to bring")+" "+muted("the spare key on Friday.")),"speak"],
    ["Failed","Earlier today",stack(muted("We agreed to bring the spare key on Friday."),line("Failed","Couldn't load recording"),pill("Try again")),"speak"],
    ["No timings","Earlier today",row(play(),title("We agreed to bring the spare key on Friday.")),"speak"],
    ["No audio","Written note",muted("Bring the spare key on Friday."),"doc"]
  ]},
  {name:"Links and identity",question:"Where is the appointment?",intro:"The destination is clear before a tap.",items:[
    ["Known destination with key fact","Apple Maps",box(stack(row(mark("pin","Maps"),muted("Apple Maps")),title("Thursday at 9:30"),"14 Cedar Lane",pill("Maps"))),"pin"],
    ["Known destination without key fact","Calendar",box(stack(title("Calendar"),"Studio visit",pill("Open app"))),"cal"],
    ["Unknown destination","example.invalid",box(stack(row(mark("doc","Website"),title("example.invalid")),muted("Workshop booking"),pill("Open link"))),"open"],
    ["People / initials","Which Morgan?",WhichPersonBlock({people:[{name:"Morgan Reed",line:"Studio",face:initials("MR")},{name:"Morgan Fox",line:"Neighbour",face:initials("MF")}]}),"person"],
    ["Network fallback","Phone",row(mark("bubble","Phone"),muted("Phone")),"bubble"],
    ["Source link","Where this came from",row(title("Meeting note"),mark("open","Open source")),"doc"],
    ["Duration","Time spent reading",TableBlock({columns:["Activity","Time"],rows:[["Call","58 min"],["Reading","42 sec"]]}),"doc"]
  ]},
  {name:"Headers and feedback",question:"Replace this pendant?",intro:"The existing pendant sheet is the only sheet in this example.",sheet:true,items:[
    ["Sheet header","Replace pendant",row(title("Replace pendant"),'<button data-icon aria-label="Close" style="background:var(--tint);border-radius:50%">×</button>'),"doc"],
    ["Section label","Before you replace it",muted("Your old pendant will stop recording."),"doc"],
    ["Confirmation","Replace the old pendant?",choices(["Keep it","Replace"],"Replace"),"check"],
    ["Count badge","Three asks waiting",row(mark("doc","Waiting asks"),title("3")),"doc"],
    ["Rating","Was this useful?",choices(["Not useful","Useful"]),"check"],
    ["Rating kept","Feedback received",line("Saved"),"check"],
    ["Reaction","A chat that supports reactions",choices(["Like","Thanks"]),"bubble"],
    ["Separated groups","Earlier and later",stack(muted("Earlier draft"),"I can bring the key.",muted("Replaced by a newer draft")),"doc"]
  ]}
];

const variants = [
  ["A · In line (recommended)","A compact reading row; action immediately below only when needed."],
  ["B · Grouped","One contained object per state, with controls next to its meaning."],
  ["C · Read first","A generous reading hierarchy, then an independent full-width control."]
];
const family = document.querySelector("#family");
const theme = document.querySelector("#theme");
const focus = document.querySelector("#focus");
family.innerHTML = cases.map((c,i)=>'<option value="'+i+'">'+esc(c.name)+'</option>').join("");
const board = document.querySelector("#board");
function specimen(item, direction) {
  const [state, label, control, icon] = item;
  const words = stack(title(label), muted(state));
  if(direction===0) return control.startsWith("<span") || control.startsWith("<small") ? row(words,control) : stack(row(words,mark(icon,state)),control);
  if(direction===1) return box(stack('<div data-row style="justify-content:flex-start">'+mark(icon,state)+words+'</div>',control));
  return stack('<h3 style="font-size:var(--text-header)">'+esc(label)+'</h3>',muted(state),control);
}
function fillFocus(){
 focus.innerHTML = '<option value="all">All states</option>'+cases[Number(family.value)].items.map(([name],i)=>'<option value="'+i+'">'+esc(name)+'</option>').join("");
}
function render(){
  const c = cases[Number(family.value)];
  document.documentElement.dataset.theme=theme.value;
  board.innerHTML=variants.map(([name,desc],i)=>'<article><header><h2>'+name+'</h2><p>'+desc+'</p></header><div data-phone class="life-system" style="color-scheme:'+theme.value+';background:var(--sheet);border-radius:var(--panel-radius);outline:1px solid var(--line)"><div data-top><b>9:41</b><span>•••</span></div><div data-top>'+ (c.sheet?title(c.name):row(mark("doc","3 waiting"),title("3"))) +(c.sheet?'<button data-icon aria-label="Close" style="background:var(--tint);border-radius:50%">×</button>':mark("bubble","Pendant"))+'</div><div data-scroll><h2 style="font-size:var(--text-question);line-height:1.15">'+esc(c.question)+'</h2><p>'+esc(c.intro)+'</p>'+c.items.filter((_,n)=>focus.value==="all"||Number(focus.value)===n).map(item=>'<section data-case>'+specimen(item,i)+'</section>').join("")+'</div><div data-field style="background:var(--tint);border-radius:2rem">'+(c.sheet?muted("Close returns to the thread"):muted("Ask Life"))+(c.sheet?'<span data-icon>'+MARK.check+'</span>':'<span data-icon>'+MARK.speak+'</span>')+'</div></div></article>').join("");
}
family.addEventListener("change",()=>{fillFocus();render()});
focus.addEventListener("change",render);
theme.addEventListener("change",render);
board.addEventListener("click",e=>{
 const button=e.target.closest("button");
 if(!button||button.disabled) return;
 if(button.hasAttribute("data-play")) {
  const playing=button.getAttribute("aria-pressed")==="true";
  button.outerHTML=play(!playing,playing?"Resume":"Pause");
 } else if(button.getAttribute("role")==="switch") button.setAttribute("aria-checked",button.getAttribute("aria-checked")!=="true");
 else if(button.hasAttribute("aria-pressed")) {
  button.parentElement.querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",b===button));
 }
});
fillFocus();
render();
