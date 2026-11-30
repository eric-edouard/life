import { AskCard, EdgeView, QuestionBlock, StepsLine } from "../system/index.js";
import { esc, MARK } from "../system/parts.js";
import { groups, scenes, example } from "./states.js";

// Proposed AskField / DictationField anatomy, local to this selection board until a direction is picked.
// Shared parts render unchanged. Direction changes the placement of the same keys and text, never their meaning.
const directions = [
  { id: "a", title: "A · Compact", note: "Recommended. One line at rest; the words grow above the fixed foot as needed." },
  { id: "b", title: "B · Writing space", note: "A dedicated full-width writing line over a stable right-hand control row." },
  { id: "c", title: "C · Voice first", note: "A prominent left microphone at rest; text and Send share the remaining width." },
];
const byId = new Map(scenes.map(s => [s.id, s]));
const state = document.querySelector("#state");
const theme = document.querySelector("#theme");
const variant = document.querySelector("#variant");
const glow = document.querySelector("#glow");
const comparison = document.querySelector("#comparison");
const params = new URLSearchParams(location.search);
const local = new Map();
state.innerHTML = groups.map(g => `<optgroup label="${esc(g.label)}">${g.scenes.map(s => `<option value="${s.id}">${esc(s.title)}</option>`).join("")}</optgroup>`).join("");
state.value = byId.has(params.get("state")) ? params.get("state") : "empty";
theme.value = params.get("theme") === "light" ? "light" : "dark";
variant.value = directions.some(d => d.id === params.get("variant")) ? params.get("variant") : "all";
glow.checked = params.get("glow") !== "off";

const svg = paths => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const marks = {
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  refused: svg('<path d="m3 3 18 18M9 9v2a3 3 0 0 0 5 2M15 8V6a3 3 0 0 0-5-2M5 11a7 7 0 0 0 12 5M19 11v1M12 18v3"/>'),
  stop: svg('<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>'),
  send: svg('<path d="M12 20V4M5 11l7-7 7 7"/>'),
  close: svg('<path d="m6 6 12 12M18 6 6 18"/>'),
  up: svg('<path d="m6 15 6-6 6 6"/>'),
  keyboard: svg('<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h1m4 0h1m4 0h1M6 13h1m4 0h1m4 0h1M8 16h8"/>'),
};
const pill = (word, action, rec = false) => QuestionBlock({ answers: [word], recommended: rec ? word : undefined, attrs: ` data-action="${action}"` });
const key = (label, mark, action, { fill = "var(--tint)", tone = "var(--fg)", disabled = false, busy = false } = {}) =>
  `<button type="button" class="field-key" data-action="${action}" aria-label="${label}" ${disabled ? "disabled" : ""} style="background:${fill};color:${tone};border-radius:50%">${busy ? '<i class="spin" aria-hidden="true"></i>' : marks[mark]}</button>`;
const solid = { fill: "var(--fg)", tone: "var(--on)" };
const muted = { fill: "var(--wash)", tone: "var(--muted)" };
const emblem = (mark) => `<span style="display:grid;place-items:center;width:2.75rem;height:2.75rem;background:var(--tint);border-radius:50%;flex:none;font-weight:650"><span style="display:grid;width:1.25rem;height:1.25rem;place-items:center">${mark}</span></span>`;
const surface = "background:var(--glass);border-radius:var(--panel-radius);padding:.5rem";
const para = (words, size = "body", color = "fg") => `<p style="font-size:var(--text-${size});color:var(--${color})">${esc(words)}</p>`;
const headline = words => `<h2 style="font-size:var(--text-profile);line-height:1.2;font-weight:650">${esc(words)}</h2>`;
const caption = words => para(words, "line", "muted");
const actionPill = (word, action) => `<button type="button" data-action="${action}" style="min-height:2.75rem;border-radius:2rem;background:var(--tint);padding:.5rem .875rem;text-align:center;font-weight:600;font-size:var(--text-body)">${esc(word)}</button>`;

function turn(s) {
  const question = s.words ?? (s.turn === "followup" ? "Can I return books after closing?" : example.text);
  if (s.turn === "item" || s.turn === "telling") {
    const telling = s.turn === "telling";
    const answers = pill("Mark as done", "demo", true) + `<div class="field-row" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">${actionPill("Later", "demo")}${actionPill("Hand over", "demo")}${actionPill("Drop", "demo")}<button data-action="tell" type="button" aria-pressed="${!!s.telling}" ${telling ? "disabled" : ""} style="min-height:2.75rem;border-radius:2rem;padding:.5rem .875rem;font-weight:600;font-size:var(--text-body);background:${s.telling ? "var(--fg)" : "var(--tint)"};color:${s.telling ? "var(--on)" : "var(--fg)"}">${telling ? '<i class="spin sm" aria-hidden="true"></i> Telling Life…' : "Tell Life"}</button></div>`;
    return (s.keyboard && s.telling ? "" : caption("Anything to do this week?") + headline("One thing to check.")) + AskCard({ title: example.item, line: "Still yours to do?", mark: emblem(MARK.cal), body: para("I haven't seen it marked done."), answers });
  }
  if (s.turn === "own-words") return caption("When should I remind you?") + headline("What time works?") + QuestionBlock({ answers: ["Tomorrow", "This evening"] }) + caption("Or use your own words below.");
  if (s.turn === "name-voice") return headline("Who is speaking?") + AskCard({ title: "Unrecognised voice", line: "Yesterday, 3:18 pm", mark: emblem(MARK.person), body: para("Who is it? Type or say their name below."), answers: (s.text?.trim() ? pill(s.text.trim(), "name-voice") : "") + QuestionBlock({ answers: ["Back", "Leave unnamed"], attrs: ' data-action="back-name"' }) });
  if (s.turn === "named") return headline("Voice named.") + AskCard({ title: s.words || "Morgan", line: "Yesterday, 3:18 pm", mark: emblem(esc((s.words || "Morgan")[0])), body: para("Name saved.") });
  if (s.turn === "told") return caption(`About ${example.item}: ${example.tell}`) + headline("Moved to Thursday at 10.") + para("Your bike service is now marked for Thursday, 3 Dec.");
  if (s.turn === "answer") return caption(question) + headline("It closes at 6 pm.") + para("The library is open from 10 am to 6 pm on Saturdays.") + `<div class="field-stack" style="align-items:flex-start;margin-top:1rem">${actionPill("Can I return books after closing?", "followup")}${actionPill("How do I get there?", "directions")}</div>`;
  if (["working", "slow", "followup"].includes(s.turn)) return `<h2 style="font-size:var(--text-question);line-height:1.2;font-weight:650;text-align:center">${esc(question)}</h2><div role="status">${StepsLine({ verb: s.turn === "slow" ? "Still looking up" : "Checking", what: s.turn === "followup" ? "book returns" : "library hours" })}</div>`;
  if (s.turn === "offline") return headline(question) + caption("Waiting to reach your Mac. Your ask will go when it reconnects.");
  if (s.turn === "failed") return headline(question) + para("I couldn't find the library hours. The source did not respond.") + pill("Try again", "retry");
  if (s.turn === "stopped") return headline(question) + caption("Stopped");
  return `<div style="margin-top:2rem"><h2 style="font-size:var(--text-greeting);line-height:1.08;letter-spacing:-.035em;font-weight:650">Hi, Sam</h2></div>`;
}

function textField(s, d, full = false) {
  const placeholder = s.telling ? `Tell Life about ${s.telling}…` : "Ask Life or hold to talk";
  const words = s.text ?? "";
  const width = full ? 295 : d === "c" ? 190 : 200;
  const rows = Math.min(5, Math.max(1, Math.ceil(Math.max(words.length, s.telling ? placeholder.length : 0) / (width / 7))));
  return `<div style="flex:1;min-width:0;position:relative"><textarea class="field-text" aria-label="${esc(placeholder)}" rows="${rows}" style="display:block;font:450 var(--text-body)/1.5 var(--sans);color:var(--fg);background:transparent;padding:.65rem .25rem;border:0;min-height:2.75rem;max-height:8rem;overflow:auto">${esc(words)}</textarea><span data-placeholder ${words ? "hidden" : ""} aria-hidden="true" style="position:absolute;inset:.65rem .25rem auto;pointer-events:none;color:var(--fg);opacity:.8;font-size:var(--text-body);line-height:1.5">${esc(placeholder)}</span></div>`;
}
function context(s) {
  return s.telling ? `<div class="field-row" style="padding:.25rem .25rem .5rem;gap:.5rem">${emblem(esc(s.telling[0]))}<div style="flex:1;min-width:0">${caption("Telling Life about")}<strong style="font-size:var(--text-body);font-weight:650;overflow-wrap:anywhere">${esc(s.telling)}</strong></div>${key("Cancel context", "close", "cancel-tell")}</div>` : "";
}
function problem(s) {
  return s.problem ? `<div class="field-stack" role="alert" style="padding:.25rem .5rem">${para(s.problem, "body", "flag")}${s.fix ? `<div style="align-self:flex-start">${actionPill(s.fix, "fix")}</div>` : ""}</div>` : "";
}
function bars(s) {
  if (!s.speaking) return '<div class="voice-levels" aria-label="No speech" style="min-height:2rem"></div>';
  return `<div class="voice-levels" aria-label="Speech level">${[3,5,8,17,11,6,21,25,12,9,25,30,18,7,13,21,10,16,24,11,4,8,17,26,12,5,9].map(n => `<i style="height:${n / 16}rem;width:.15rem;border-radius:1rem;background:var(--fg)"></i>`).join("")}</div>`;
}
function liveField(s, d) {
  const writing = s.phase === "writing";
  const heard = s.insert ? `When does the library close <span style="opacity:.85;animation:ink .4s ease-out">${esc(s.heard)}</span>?` : [esc(s.text), `<span style="animation:ink .4s ease-out">${esc(s.heard)}</span>`].filter(Boolean).join(" ");
  const words = s.text || s.heard ? `<div role="status" style="font-size:var(--text-body);padding:.5rem;max-height:8rem;overflow:auto;${s.held && d === "c" ? "padding-bottom:1.5rem" : ""}">${heard}</div>` : "";
  const mic = writing
    ? key("Final words arriving", "mic", "pause", { ...muted, disabled: true, busy: !s.sending })
    : key(s.armed ? "Release to send" : "Pause dictation", s.armed ? "send" : "stop", s.armed ? "send" : "pause", solid);
  const send = key("Send", "send", "send", writing ? { ...(s.sending ? solid : muted), disabled: true, busy: s.sending } : s.armed ? { ...muted, disabled: true } : solid);
  const cancel = key("Cancel dictation", "close", "cancel-voice", { fill: "transparent", tone: "var(--muted)" });
  const micControl = `<div style="position:relative">${s.held ? `<span style="position:absolute;bottom:100%;left:.6rem;color:var(--muted)">${marks.up}</span>` : ""}${mic}</div>`;
  const foot = `<div class="field-row">${d === "c" ? micControl + bars(s) + cancel : cancel + bars(s) + micControl}${send}</div>`;
  const writingSpace = d === "b" ? `<div style="min-height:3rem">${words}</div>` : words;
  return `<div class="field-stack" style="${d === "b" ? "padding:.25rem" : d === "c" ? "padding:.25rem;background:var(--wash);border-radius:var(--block-radius)" : ""}">${writingSpace}${foot}</div>`;
}
function field(s, d) {
  const working = ["working", "slow", "followup"].includes(s.turn);
  const hasWords = !!s.text?.trim();
  const stop = working && !hasWords;
  const mic = key(s.refused ? "Microphone permission refused" : "Dictate", s.refused ? "refused" : "mic", "mic", { fill: d === "c" ? "var(--glass)" : "var(--tint)", tone: s.refused ? "var(--muted)" : "var(--fg)" });
  const send = key("Send", "send", "send", hasWords ? solid : { ...muted, disabled: true });
  const stopKey = key("Stop", "stop", "stop", solid);
  let body;
  if (s.phase) body = liveField(s, d);
  else if (d === "b") body = `<div class="field-stack">${textField(s, d, true)}<div class="field-actions">${stop ? stopKey : mic + send}</div></div>`;
  else if (d === "c" && !stop) body = `<div class="field-row" style="align-items:flex-end"><span style="padding:.125rem">${mic}</span>${textField(s, d)}${send}</div>`;
  else body = `<div class="field-row" style="align-items:flex-end">${textField(s, d)}${stop ? stopKey : mic + send}</div>`;
  return `<div style="${surface}${s.problem ? ";background:var(--card)" : ""}">${context(s)}<div style="${s.telling ? "background:var(--tint);border-radius:var(--block-radius);padding:.25rem" : ""}">${problem(s)}${body}</div></div>`;
}

// Static rendering of the native keyboard; demo keys are not a second text input. The real textarea is editable.
function keyboard(s) {
  if (!s.keyboard) return "";
  const letter = word => `<span style="display:grid;place-items:center;flex:1;min-width:0;height:2.25rem;background:var(--glass);color:var(--fg);border-radius:.375rem;font-size:var(--text-title)">${word}</span>`;
  return `<div aria-hidden="true" class="field-stack" style="background:var(--tile);border-radius:var(--block-radius);padding:.5rem .25rem;gap:.375rem">${["qwertyuiop", "asdfghjkl", "zxcvbnm"].map(row => `<div class="key-row">${[...row].map(letter).join("")}</div>`).join("")}<div class="key-row">${letter("123")}<span style="flex:4;border-radius:.375rem;background:var(--glass);text-align:center;padding:.5rem">space</span>${letter("return")}</div></div>`;
}
function phone(s, d) {
  const edge = s.speaking ? "speaking" : ["working", "slow", "followup"].includes(s.turn) ? "working" : s.turn === "offline" ? "still" : "rest";
  return `<section class="life-system phone-frame" style="background:var(--bg);border-radius:var(--panel-radius);--r:var(--panel-radius);color-scheme:${theme.value}" aria-label="${esc(s.title)}">
    <div class="status-bar" style="font-size:var(--text-line);font-weight:650"><span>9:41</span><span>5G <svg viewBox="0 0 28 12" width="28" height="12" aria-hidden="true"><rect x="1" y="1" width="23" height="10" rx="2" stroke="currentColor" fill="none"/><rect x="3" y="3" width="17" height="6" rx="1" fill="currentColor"/><path d="M26 4v4" stroke="currentColor" stroke-width="2"/></svg></span></div>
    <div class="top-actions"><button type="button" class="field-key" aria-label="Two items waiting" style="background:var(--tint);border-radius:50%;font-weight:650" data-action="count">2</button><button type="button" class="field-key" aria-label="Pendant recording" data-action="pendant" style="background:var(--tint);border-radius:50%"><span style="width:.8rem;height:.8rem;border-radius:50%;background:var(--fg)"></span></button></div>
    <div class="turn-area">${turn(s)}</div>
    <div class="dock-area">${field(s, d)}${keyboard(s)}<div aria-hidden="true" style="height:.25rem;width:8rem;border-radius:1rem;background:var(--fg);opacity:.65;align-self:center;margin-top:.5rem"></div></div>
    ${glow.checked ? EdgeView({ state: edge }) : ""}
  </section>`;
}
function sceneOf(d) { return local.get(d) ?? byId.get(state.value); }
function draw() {
  document.documentElement.dataset.theme = theme.value;
  const s = byId.get(state.value);
  document.querySelector("#scene-title").textContent = s.title;
  document.querySelector("#scene-note").textContent = s.note;
  comparison.innerHTML = directions.filter(d => variant.value === "all" || variant.value === d.id).map(d => {
    const sample = sceneOf(d.id);
    return `<article class="specimen" data-direction="${d.id}"><header><strong>${d.title}</strong><p style="min-height:3rem;color:var(--muted);font-size:var(--text-body)">${d.note}</p></header>${phone(sample, d.id)}<p style="font-size:var(--text-line);color:var(--muted)" aria-live="polite">${esc(sample.title)}</p></article>`;
  }).join("");
  // When the keyboard reduces the turn's height, keep its opened item and selected pill in view.
  for (const sample of comparison.querySelectorAll("[data-direction]")) {
    const s = sceneOf(sample.dataset.direction);
    if (s.keyboard && s.telling) {
      const area = sample.querySelector(".turn-area");
      area.scrollTop = area.scrollHeight;
    }
  }
}
state.addEventListener("change", () => { local.clear(); draw(); });
for (const control of [theme, variant, glow]) control.addEventListener("change", draw);
function next(d, id, extra = {}) {
  local.set(d, { ...byId.get(id), ...extra });
  draw();
}
comparison.addEventListener("input", e => {
  if (!e.target.matches("textarea")) return;
  const article = e.target.closest("[data-direction]");
  const d = article.dataset.direction;
  const s = sceneOf(d);
  const words = e.target.value;
  e.target.parentElement.querySelector("[data-placeholder]").hidden = !!words;
  local.set(d, { ...s, text: words });
  const working = ["working", "slow", "followup"].includes(s.turn);
  const hasWords = !!words.trim();
  if (working && hasWords !== !!s.text?.trim()) {
    draw();
    const input = comparison.querySelector(`[data-direction="${d}"] textarea`);
    input.focus();
    input.setSelectionRange(words.length, words.length);
  } else {
    const send = article.querySelector('[data-action="send"]');
    if (send) {
      send.disabled = !hasWords;
      send.style.background = hasWords ? "var(--fg)" : "var(--wash)";
      send.style.color = hasWords ? "var(--on)" : "var(--muted)";
    }
    e.target.rows = 1;
    while (e.target.scrollHeight > e.target.clientHeight && e.target.rows < 5) e.target.rows++;
  }
});
comparison.addEventListener("click", e => {
  const button = e.target.closest("button");
  const d = button?.closest("[data-direction]")?.dataset.direction;
  if (!d || button.disabled) return;
  const s = sceneOf(d);
  const text = s.text ?? "";
  switch (button.dataset.action) {
    case "mic": next(d, s.telling ? "tell-voice" : s.refused ? "refused" : "speech", { telling: s.telling, text, turn: s.turn }); break;
    case "pause": next(d, s.telling ? "tell-typed" : "landed", { text: s.insert ? "When does the library close on Saturday?" : [text, s.heard].filter(Boolean).join(" "), telling: s.telling, turn: s.turn, keyboard: false }); break;
    case "cancel-voice": next(d, s.telling ? "tell-empty" : "cancel", { text, telling: s.telling, turn: s.turn }); break;
    case "send": {
      const words = [text, s.heard].filter(Boolean).join(" ");
      if (s.turn === "name-voice") { next(d, "voice-named", { words }); break; }
      next(d, s.telling ? "tell-working" : "working", { words: s.telling ? `About ${s.telling}: ${words}` : words });
      break;
    }
    case "stop": next(d, "stopped"); break;
    case "tell": next(d, "tell-empty", { text }); break;
    case "cancel-tell": next(d, "tell-cancel", { text }); break;
    case "fix": if (s.fix !== "Open Settings") next(d, s.fix === "Try again" ? "landing" : "speech", { text }); break;
    case "followup": next(d, "suggestion"); break;
    case "directions": next(d, "suggestion", { words: "How do I get there?" }); break;
    case "retry": next(d, "working"); break;
    case "name-voice": next(d, "voice-named", { words: text }); break;
    case "back-name": next(d, "empty"); break;
  }
});
draw();
