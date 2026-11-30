import { AskCard, LiveSettingsBlock, QuestionBlock, StepsLine } from "../system/index.js";
import { esc, pie, tick } from "../system/parts.js";
import { groups, scenes } from "./states.js";

const directions = [
  { id: "a", title: "A · At a glance", description: "Recommended. A recognizable pendant face, with status and the immediate control together." },
  { id: "b", title: "B · In context", description: "The state reads like a concise page in Life. Recovery and decisions sit with their explanations." },
  { id: "c", title: "C · Within reach", description: "Compact status at the top; the immediate switch or next action lives at the bottom." },
];
const byId = new Map(scenes.map(s => [s.id, s]));
const state = document.querySelector("#state");
const theme = document.querySelector("#theme");
const direction = document.querySelector("#direction");
const display = document.querySelector("#display");
const params = new URLSearchParams(location.search);
const columnStates = new Map();
const previousIncidents = new Map();
state.innerHTML = groups.map(g => `<optgroup label="${esc(g.name)}">${g.scenes.map(s => `<option value="${s.id}">${esc(s.label)}</option>`).join("")}</optgroup>`).join("");
state.value = byId.has(params.get("state")) ? params.get("state") : "recording";
theme.value = params.get("theme") === "light" ? "light" : "dark";
direction.value = directions.some(d => d.id === params.get("variant")) ? params.get("variant") : "all";

const btn = (label, action, recommended = false) => QuestionBlock({
  answers: [label], recommended: recommended ? label : undefined, attrs: ` data-action="${esc(action)}"`
});
const choices = (labels, recommended) => labels.length === 2
  ? QuestionBlock({ answers: labels, recommended, attrs: ' data-action="choice"' })
  : btn(labels[0], "primary", true);
const note = words => words ? `<p style="color:var(--muted)">${esc(words)}</p>` : "";
const flag = words => words ? `<p class="td">${esc(words)}</p>` : "";
const done = words => words ? `<p role="status">${tick}${esc(words)}</p>` : "";
const closeMark = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>';

// Proposed composition of the existing pendant light / StateDot: no invented device or new navigation.
// The recording/paused dot remains about recording, never a progress meter. Coral is reserved for action needed.
function light(s, size) {
  const color = s.tone === "flag" ? "var(--flag)" : s.tone === "ok" ? "var(--ok)" : "var(--fg)";
  const filled = s.recording === true || s.tone === "flag" || s.tone === "ok";
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true" style="color:${color};flex:none;${s.recording === true && s.tone !== "flag" ? "animation:breathe 3s ease-in-out infinite;--bo:1" : ""}"><circle cx="24" cy="24" r="17" fill="${filled ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2.5"/>${s.tone === "ok" ? '<path d="m15 24 6 6 12-13" stroke="var(--on)" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' : s.tone === "flag" ? '<path d="M24 15v11m0 6v1" stroke="var(--on)" stroke-width="3" stroke-linecap="round"/>' : ""}</svg>`;
}
function identity(s, d) {
  const large = d === "a";
  const mode = large ? "centered" : d === "b" ? "compact" : "";
  const glyph = s.surface === "Replace" && !s.tone ? "" : light(s, large ? 88 : 48);
  const heading = `<h2 style="font-size:var(--text-profile);line-height:1.25;font-weight:650">${esc(s.title)}</h2>`;
  return `<div class="identity ${mode}">${d === "c" ? `<div class="chrome">${heading}${glyph}</div>` : glyph + heading}</div>`;
}
const steps = (words, count, failed) => `<div class="box" aria-label="Progress">${words.map((word, i) => {
  const passed = i < count;
  const error = i === failed;
  const current = i === count && failed === undefined;
  const outcome = passed ? "Done" : error ? "Not done" : current ? "In progress" : "Waiting";
  const mark = passed ? tick : error ? '<span class="td" aria-hidden="true">!</span>' : pie(0);
  return `<div class="step-row">${mark}<div><b>${esc(word)}</b><br><small style="color:${error ? "var(--flag)" : "var(--muted)"}">${outcome}</small></div></div>`;
}).join("")}</div>`;
const checksOf = s => s.checks !== undefined
  ? steps(["Found", "Paired with this phone", s.checks === 3 ? "First sync, 12:51" : "First sync"], s.checks, s.failed)
  : s.replaceChecks !== undefined ? steps(["Uploading what is left", "Forgetting this pendant"], s.replaceChecks) : "";
const switchOf = s => typeof s.recording === "boolean" ? `<div data-toggle-row>${LiveSettingsBlock({ rows: [{ key: "pendant", title: "Pendant records", sub: s.recording ? undefined : "Off", value: s.recording }] })}</div>` : "";
const recoveryOf = s => s.recovery ? btn(s.recovery, "recover", true) : "";
const detailsOf = s => [note(s.detail), s.fix ? `<p><strong>${esc(s.fix)}</strong></p>` : "", flag(s.result), done(s.success), note(s.extra)].join("");
const busyOf = text => text ? `<div role="status" aria-live="polite">${StepsLine({ verb: text })}</div>` : "";
const mainAction = s => {
  if (s.busy) return busyOf(s.busy) + (s.cancel ? btn("Cancel", "cancel") : "");
  if (s.primary) return choices(s.cancel ? ["Cancel", s.primary] : [s.primary], s.primary);
  return recoveryOf(s) || switchOf(s);
};
const replaceLink = s => s.surface === "Pendant" && !s.noReplace ? `<div class="quiet-action">${btn("Replace pendant", "replace")}</div>` : "";

function incidentCard(i, d) {
  if (!i) return "";
  const choice = i.choices.map(word => btn(word, `incident:${word}`)).join("");
  const parts = `<div class="body-stack">${note(i.detail)}${flag(i.error)}${busyOf(i.busy)}${note(i.evidence)}${choice}</div>`;
  // One opened item, never a new thread turn or a generated layout. B uses the existing card anatomy
  // with its heading inline and the evidence attached to that exact decision.
  return d === "b"
    ? AskCard({ title: i.title, body: parts })
    : `<div class="box"><h3 style="font-size:var(--text-title)">${esc(i.title)}</h3>${parts}</div>`;
}
const extraFault = s => s.second ? `<div class="body-stack"><h3 style="font-size:var(--text-title)">${esc(s.second.title)}</h3>${note(s.second.detail)}${btn(s.second.recovery, "recover", true)}</div>` : "";

function entryOf(s) {
  const label = s.tone === "flag" ? "Pendant needs you" : s.recording === true ? "Pendant, recording" : s.recording === false ? "Pendant, paused" : "Pendant, checking";
  const count = '<span style="font-weight:650;padding:.65rem;min-width:2.75rem;text-align:center;border-radius:50%;background:var(--tint)">2</span>';
  const dot = `<button class="close-target" type="button" data-action="primary" aria-label="${label}">${light(s, 24)}</button>`;
  return `<div class="chrome">${s.duo ? "<span></span><div style='display:flex;align-items:center'>" + count + dot + "</div>" : count + dot}</div>
    <div class="content"><div class="scroll-region"><p style="color:var(--muted)">What's next?</p><h2 style="font-size:var(--text-question);font-weight:650">Lunch at 1:00</h2><p>You have time to walk there.</p></div><div class="box"><p style="color:var(--muted)">Ask Life</p></div></div>`;
}
function renderDevice(s, d) {
  if (s.surface === "Confirmation") {
    // OutsideThread.confirm is the iOS alert. Its arrangement is fixed; the three underlying pages differ.
    const under = previousIncidents.get(d) ?? s.back;
    return `<div class="confirm-frame"><div inert>${renderDevice(byId.get(under), d)}</div>
      <div class="confirmation life-system" style="background:color-mix(in srgb,var(--bg) 70%,transparent);border-radius:var(--panel-radius);color-scheme:${theme.value}" role="alertdialog" aria-modal="true" aria-label="${esc(s.title)}">
        <div class="box" style="text-align:center;background:var(--card)"><h2 style="font-size:var(--text-header)">${esc(s.title)}</h2>${note(s.detail)}${mainAction(s)}</div>
      </div></div>`;
  }
  const start = `<section class="device life-system" style="background:var(--sheet);border-radius:var(--panel-radius);color-scheme:${theme.value}" aria-label="${esc(s.surface)} — ${esc(s.label)}">`;
  if (s.surface === "Thread") return start + entryOf(s) + "</section>";
  const main = mainAction(s);
  const auxiliary = extraFault(s) + incidentCard(s.extraIncident, d) + incidentCard(s.incident, d);
  const details = detailsOf(s);
  const checks = checksOf(s);
  const footer = replaceLink(s);
  let content, bottom;
  if (d === "a") {
    content = identity(s, d) + `<div class="body-stack">${details}${checks}${main}</div>${auxiliary}`;
    bottom = footer;
  } else if (d === "b") {
    content = identity(s, d) + (details ? `<div class="box">${details}${s.recovery ? main : ""}</div>` : "") + checks + (s.recovery && details ? "" : main) + auxiliary;
    bottom = footer;
  } else {
    // The primary control is fixed at the bottom; incident decisions remain within their own evidence.
    content = identity(s, d) + `<div class="body-stack">${details}${s.second ? recoveryOf(s) : ""}${checks}</div>${auxiliary}`;
    bottom = `<div class="body-stack">${s.second ? "" : main}${footer}</div>`;
  }
  const label = s.surface === "Pair" ? "Pair pendant" : s.surface === "Replace" ? "Replace pendant" : "Pendant";
  return `${start}<div class="chrome"><strong>${label}</strong>${s.locked ? "" : `<button class="close-target" type="button" data-action="close" aria-label="Close">${closeMark}</button>`}</div>
    <div class="content"><div class="scroll-region">${content}</div>${bottom}</div></section>`;
}
function sample(s, d, interactive = true) {
  return `<article class="sample" data-direction="${d.id}" data-scene="${s.id}"><div class="caption"><strong>${d.title}</strong><p>${s.surface === "Thread" ? "The entry and placement are fixed by the 28 November pick." : d.description}</p></div>${renderDevice(s, d.id)}${interactive && s.returnTo ? `<button type="button" data-action="advance">Advance example →</button>` : ""}</article>`;
}
function selected() { return directions.filter(d => direction.value === "all" || d.id === direction.value); }
function draw() {
  document.documentElement.dataset.theme = theme.value;
  display.innerHTML = `<h2 class="scene-heading">${esc(byId.get(state.value).label)}</h2><div class="comparison">${selected().map(d => sample(byId.get(columnStates.get(d.id) ?? state.value), d)).join("")}</div>`;
}
function reset() {
  columnStates.clear();
  previousIncidents.clear();
  draw();
}
state.addEventListener("change", reset);
theme.addEventListener("change", draw);
direction.addEventListener("change", draw);
display.addEventListener("click", e => {
  const article = e.target.closest("[data-direction]");
  if (!article) return;
  const d = article.dataset.direction;
  const s = byId.get(article.dataset.scene);
  const button = e.target.closest("button");
  const action = button?.dataset.action;
  let next;
  if (e.target.closest("[data-toggle-row]")) next = s.recording ? "pausing" : "resuming";
  else if (action === "advance") next = s.returnTo;
  else if (action === "replace") next = "replace-held";
  else if (action === "recover") next = s.recovery === "Open Settings" || s.second ? s.id : s.recovery === "Try again" ? "reconnecting" : "recovering";
  else if (action === "primary" || action === "choice" && button.dataset.i === "1") next = s.next;
  else if (action === "cancel" || action === "close" || action === "choice") {
    if (s.surface === "Confirmation") next = previousIncidents.get(d) ?? s.back;
    else if (s.surface === "Pair") next = "none";
    else if (s.surface === "Replace") next = "recording";
    else next = s.tone === "flag" ? "entry-needs" : s.recording === true ? "entry-recording" : s.recording === false ? "entry-paused" : "entry-checking";
  }
  else if (action?.startsWith("incident:")) {
    previousIncidents.set(d, s.id);
    const choice = action.slice(9);
    next = choice === "Keep saved copy" ? "confirm-saved" : choice === "Use new copy" ? "confirm-new" : choice === "Accept as gaps" ? "confirm-gaps" : "confirm-gap";
  }
  if (next && byId.has(next)) { columnStates.set(d, next); draw(); }
});
reset();
