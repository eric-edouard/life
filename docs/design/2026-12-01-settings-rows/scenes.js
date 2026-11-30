import { LiveSettingsBlock, QuestionBlock } from "../system/index.js";
import { esc, tick } from "../system/parts.js";

const variants = [
  ["A", "Grouped controls", "Recommended · short labels, consistent groups and one place per setting."],
  ["B", "Explain the choice", "Each setting starts with its purpose; more reading, less ambiguity."],
  ["C", "Open list", "Labels and selected values sit directly in the thread, with no enclosing settings panel for choices."],
];

const base = {
  states: {}, face: true, appearance: 0, layout: 1, dictation: 0, transcribe: true,
  reminder: 0, battery: 2, storage: 2,
  permissions: ["allowed", "allowed", "allowed", "allowed", "asked"],
};
const scenes = [
  ["normal", "All settings"],
  ["needs", "Needs you · connections, credits, notifications"],
  ["unpaired", "Not paired · permissions not asked"],
  ["limited", "Limited permissions"],
  ["half", "Location half done · no pendant"],
  ["off", "Access off · Health unavailable"],
  ["health", "Health read missing"],
  ["waiting", "Offline · server values not known"],
  ["saving", "Change waiting to save"],
  ["saved", "Change saved"],
  ["refused", "Change refused · old value restored"],
  ["values", "Other selected values · custom threshold"],
  ["focused", "Focused setting · one switch"],
  ["focused-value", "Focused setting · one value"],
  ["focused-access", "Focused setting · notifications"],
  ["offer", "Offered setting · off"],
  ["offered", "Offered setting · asked"],
  ["asking", "Permission request in progress"],
];
const configuration = {
  needs: { needs: [["Life does not answer", "Last read at 9:12. The Mac may be asleep.", "Check"],
    ["Server does not answer", "Audio waits on this phone.", "Check"],
    ["ElevenLabs credits are out", "2 conversations wait for words. Top up ElevenLabs and they go on their own."],
    ["3 conversations waiting for your Mac", "They will transcribe when your Mac is reachable."],
    ["Notifications are off", "Cards can't reach you.", "Open"]], permissions: ["off","allowed","allowed","allowed","asked"] },
  unpaired: { needs: [["Not paired", "Inbox and Matters need Life on your Mac.", "Pair with Life"],
    ["Server is not paired", "Recording goes on; nothing is sent.", "Pair"],
    ["Notifications not allowed yet", "Cards can't reach you.", "Allow"]], permissions: ["notAsked","notAsked","notAsked","notAsked","notAsked"], unknown: true },
  limited: { permissions: ["quiet","off","approximate","off","asked"] },
  half: { permissions: ["allowed","skipped","half","allowed","asked"] },
  off: { needs: [["Notifications are off", "Cards can't reach you.", "Open"]], permissions: ["off","limited","whileOpen","off",null] },
  health: { permissions: ["allowed","allowed","allowed","allowed","off"] },
  offered: { offer: true },
  "focused-access": { permissions: ["notAsked",null,null,null,null] },
  waiting: { unknown: true, needs: [["Server does not answer", "Audio waits on this phone.", "Check"]] },
  saving: { transcribe: false, dictation: 1, reminder: 3, states: {transcribe:"saving",dictation:"saving",reminder:"saving"} },
  saved: { transcribe: false, dictation: 1, states: {transcribe:"saved",dictation:"saved"}, face: false, localSaved: true },
  refused: { states: {transcribe:"refused",dictation:"refused"}, dictation: 0, face: true },
  values: { face: false, appearance: 2, layout: 2, dictation: 1, transcribe: false, reminder: 4, battery: 3, customBattery: true, storage: 0 },
  asking: { permissions: ["allowed","allowed","off","notAsked","notAsked"], asking: true },
};

const permissionNames = ["Notifications", "Your pendant", "Location, always", "Microphone", "Apple Health"];
const permissionLines = [
  { allowed: "On · quiet during a Focus", notAsked: "Tell you when something needs you", quiet: "Delivered quietly · turn on Banners", off: "Off" },
  { allowed: "Paired", notAsked: "Keeps what it hears on this iPhone", skipped: "No pendant · skipped", off: "Bluetooth off · turn on in Settings", limited: "Bluetooth off · turn on in Settings" },
  { allowed: "Always · each conversation gets its place", notAsked: "iPhone asks twice: “While Using”, then “Always”", half: "Half done · when iPhone asks again, tap “Change to Always Allow”", approximate: "Approximate only · turn on Precise Location", whileOpen: "Only while the app is open · choose Always", off: "Off · choose Always in Settings" },
  { allowed: "On", notAsked: "Hold the mic and talk; Life writes what you say", off: "Off · turn on in Settings" },
  { asked: "Asked · first read tomorrow morning", notAsked: "Sleep and workouts", off: "Nothing came last night · check in Settings" },
];

const block = (html) => LiveSettingsBlock({rows:[{html}]});
const action = (label, key, selected = true) => QuestionBlock({answers:[label], recommended: selected ? label : undefined, attrs: key ? `data-demo="${key}"` : ""});
const rows = (items) => LiveSettingsBlock({rows:items.flat().map(item => typeof item === "string" ? {html:item} : item)});
const group = (title, items, v) => `<section data-stack><h3>${esc(title)}</h3>${v === "A" ? rows(items) : items.flat().join("")}</section>`;
const status = (state) => ({
  saving: "Waiting to save…",
  saved: `${tick} Saved`,
  refused: '<span class="td">Not saved · the server refused the change. Previous value restored.</span>',
  asking: "Waiting for iPhone…",
})[state] || "";

function pills(key, values, selected) {
  return `<div data-pills="${values.length}">${values.map((v, i) => action(v, `${key}:${i}`, i === selected)).join("")}</div>`;
}
function heading(title, line = "") {
  return `<h4>${esc(title)}</h4>${line ? `<p><small>${esc(line)}</small></p>` : ""}`;
}
function valueRow(v, key, title, choices, selected, explanation = "", state = "") {
  const description = v === "B" ? explanation : "";
  const body = heading(title, description) + pills(key, choices, selected) + (state ? `<small role="status">${status(state)}</small>` : "");
  if (v === "B") return block(`<div data-content>${body}</div>`);
  return `<div data-content>${body}</div>`;
}
function switchRow(v, key, title, on, explanation = "", state = "") {
  const value = key === "offer" ? (on ? "Asked Life" : "Not asked") : on ? "On" : "Off";
  const row = {key, title, value:on, sub: v === "B" ? value + " · " + explanation : value};
  const feedback = state ? `<small role="status">${status(state)}</small>` : "";
  return v === "A" ? [row, feedback] : LiveSettingsBlock({rows:[row]}) + feedback;
}
function dictation(v, data) {
  if (data.unknown) return block(`<div data-content>${heading("Where your words are heard", "Not yet known · waiting for the server")}</div>`);
  const choices = [
    ["On your Mac", "Words appear when you pause, heard on your Mac."],
    ["Instant (ElevenLabs)", "Words appear as you speak. Your audio goes to ElevenLabs."],
  ];
  return choices.map(([title, detail], i) => {
    const selected = data.dictation === i;
    const content = `<div data-content>${action(title, `dictation:${i}`, selected)}<p><small>${esc(detail)}${selected ? " · Selected" : ""}</small></p></div>`;
    return block(content);
  }).join("") + (data.states.dictation ? `<small role="status">${status(data.states.dictation)}</small>` : "");
}
function permissions(v, data) {
  return data.permissions.flatMap((state, i) => {
    if (state === null) return [];
    const detail = permissionLines[i][state] + (v === "B" && i === 0 && state === "notAsked" ? ". Life only notifies you when something needs your attention." : "");
    const name = permissionNames[i];
    const listed = i === 0 && ["off","notAsked"].includes(state) && data.needs;
    const button = listed || (data.asking && i === 3) ? "" : state === "notAsked" ? i === 1 ? "Pair" : "Allow"
      : ["quiet","off","limited","approximate","whileOpen"].includes(state) ? "Settings" : "";
    const content = `<div data-content>${heading(name, detail)}${data.asking && i === 3 ? `<small role="status">${status("asking")}</small>` : button ? action(button, `permission:${i}`) : ""}</div>`;
    if (v === "C" || v === "A") return content;
    return block(content);
  });
}
function needRows(v, data) {
  if (!data.needs) return "";
  return group("Needs you", data.needs.map(([name, detail, button], i) => {
    const content = `<div data-content><h4 class="td">${esc(name)}</h4><p>${esc(detail)}</p>${button ? action(button, `need:${i}`) : ""}</div>`;
    return v === "C" || v === "A" ? content : block(content);
  }), v);
}
const focused = (v, content) => v === "A" ? rows([content]) : content;
function renderTurn(v, data, id) {
  if (id === "focused") return focused(v, switchRow(v, "face", "Face ID before Send", data.face, "Unlock with Face ID before sending a message.", data.localSaved ? "saved" : ""));
  if (id === "focused-value") return focused(v, valueRow(v,"battery","Warn me at low battery",["Off","10%","20%","30%"],data.battery,"When your pendant reaches this battery level."));
  if (id === "focused-access") return focused(v, permissions(v,data).join(""));
  if (id === "offer" || id === "offered") return focused(v, switchRow(v, "offer", "Tell me when a delivery is late", data.offer || false, "Turning this on asks Life. It is not saved as a phone setting.", ""));
  const value = (key, title, choices, explanation) => valueRow(v,key,title,choices,data[key],explanation);
  const battery = data.customBattery ? ["Off","10%","20%","25%","30%"] : ["Off","10%","20%","30%"];
  const sending = [
    switchRow(v,"face","Face ID before Send",data.face,"Unlock with Face ID before a message goes out.",data.localSaved ? "saved" : ""),
    value("appearance","Appearance",["Auto","Dark","Light"],"Auto follows your iPhone."),
    value("layout","Thread",["Threaded","Pager","Mix"],"Read one turn at a time, a continuous thread, or both."),
  ];
  const pendant = [
    data.unknown ? block(`<div data-content>${heading("Transcribe what it hears","Not yet known · waiting for the server")}</div>`) :
      switchRow(v,"transcribe","Transcribe what it hears",data.transcribe,"Keep turning recorded speech into words.",data.states.transcribe),
    ...data.unknown ? [] : [valueRow(v,"reminder","Remind me to open the app",["Off","10 min","15 min","30 min","60 min"],data.reminder,"After this long away from Life.",data.states.reminder)],
    value("battery","Warn me at low battery",battery,"When your pendant reaches this battery level."),
    value("storage","Warn me when storage fills",["Off","70%","80%","90%"],"When your pendant reaches this storage level."),
  ];
  return needRows(v,data) + group("Sending",sending,v) + group("Dictation",[dictation(v,data)]) +
    group("Pendant",pendant,v) + group("This phone allows",permissions(v,data),v) +
    group("Help",[v === "C" ? heading("Build","1.0 (example)") : block(`<div data-content>${heading("Build","1.0 (example)")}</div>`),
      QuestionBlock({answers:["Diagnostics","Backup"],attrs:'data-demo="help"'})]);
}

const selectedScene = document.querySelector("#scene");
const theme = document.querySelector("#theme");
const comparison = document.querySelector("#comparison");
selectedScene.innerHTML = scenes.map(([id,label]) => `<option value="${id}">${esc(label)}</option>`).join("");
const params = new URLSearchParams(location.search);
if (scenes.some(([id]) => id === params.get("scene"))) selectedScene.value = params.get("scene");
if (["dark","light"].includes(params.get("theme"))) theme.value = params.get("theme");

let data;
function show(reset = true) {
  document.documentElement.dataset.theme = theme.value;
  const id = selectedScene.value;
  if (reset) data = structuredClone({...base,...configuration[id]});
  const previous = [...comparison.querySelectorAll("[data-scroll]")];
  const scrolls = previous.map(el => el.scrollTop);
  const focusedPanel = previous.findIndex(el => el.contains(document.activeElement));
  const focusedKey = document.activeElement?.dataset.set || document.activeElement?.dataset.demo;
  const captions = {
    focused: ["Face ID before I send?", "Before you send"],
    "focused-value": ["Warn me when the battery is low", "Pendant battery warning"],
    "focused-access": ["Can you notify me?", "Notify me"],
    offer: ["Tell me when a delivery is late", "Delivery reminders"],
    offered: ["Tell me when a delivery is late", "Delivery reminders"],
  };
  const [caption, title] = captions[id] ?? ["Settings", "Your settings"];
  comparison.innerHTML = variants.map(([v,name,desc]) => `<article>
    <header><h2>${v} · ${esc(name)}</h2><p>${esc(desc)}</p></header>
    <div data-phone aria-label="${esc(name)} preview">
      <div data-chrome><small>9:41</small><small aria-label="Signal and battery">▮▮▮  ▰</small></div>
      <div data-chrome><button aria-label="Waiting on you">2</button><button aria-label="Pendant">●</button></div>
      <div data-scroll tabindex="0" aria-label="Settings turn">
        <p><small>${caption}</small></p>
        <h2>${v === "C" && id === "focused" ? (data.face ? "Face ID is on" : "Face ID is off") : v === "C" && ["offer","offered"].includes(id) ? (data.offer ? "Life has your request" : "Ask for a reminder") : title}</h2>
        ${renderTurn(v,data,id)}
      </div>
      <div data-field><span>Ask Life</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-label="Microphone"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/></svg></div>
    </div></article>`).join("");
  for (const panel of comparison.querySelectorAll("[data-scroll]")) {
    for (const control of panel.querySelectorAll("[data-demo]")) {
      const [key,index] = control.dataset.demo.split(":");
      if (key in data && index !== undefined) control.setAttribute("aria-pressed", String(data[key] === Number(index)));
    }
  }
  if (!reset) [...comparison.querySelectorAll("[data-scroll]")].forEach((el,i) => {
    el.scrollTop = scrolls[i];
    if (i === focusedPanel && focusedKey) [...el.querySelectorAll("button")].find(b => (b.dataset.set || b.dataset.demo) === focusedKey)?.focus({preventScroll:true});
  });
}
selectedScene.addEventListener("change", () => show());
theme.addEventListener("change", () => show(false));
comparison.addEventListener("click", (event) => {
  const button = event.target.closest("button") || event.target.closest("[data-sk]")?.querySelector("[data-set]");
  if (!button) return;
  const row = button.dataset.set;
  const [key,index] = (button.dataset.demo || "").split(":");
  if (row === "offer") { data.offer = true; show(false); }
  else if (row in data) { data[row] = !data[row]; data.localSaved = row === "face"; if (row === "transcribe") data.states[row] = "saving"; show(false); }
  else if (key in data && index !== undefined) { data[key] = Number(index); if (["dictation","reminder"].includes(key)) data.states[key] = "saving"; show(false); }
});
show();
