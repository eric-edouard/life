// LiveSettingsBlock (Settings/LiveSettingsBlock.swift): Life's settings in the thread, each acting in place: a switch,
// or a value as pills. Props: the `settings` block (`keys`: only those, none: all; `offer`: one more switch, off, whose
// tap says its question to Life).
// Inputs: keys, offer
import { esc } from "../parts.js";

// The settings the prototype draws, by key: a title, then on/off or its values (the first chosen).
const SETTINGS = {
  appear: ["Appearance", ["Auto", "Dark", "Light"]],
  faceid: ["Face ID before Send", true],
  needs: ["Notify me for", ["Every ask", "Only urgent"]],
  pendant: ["Pendant records", true],
  quiet: ["Hold asks while you’re busy", true],
};
const ALL = ["needs", "faceid", "appear", "pendant"];

const rowOf = (title, value) =>
  Array.isArray(value)
    ? `<div class="setr v"><span class="sl"><b>${esc(title)}</b></span><span class="vals">${value.map((v, i) => `<button type="button" aria-pressed="${i === 0}">${esc(v)}</button>`).join("")}</span></div>`
    : `<div class="setr"><span class="sl"><b>${esc(title)}</b></span><button type="button" class="sw" role="switch" aria-checked="${value}" aria-label="${esc(title)}"></button></div>`;

export function render({ keys, offer } = {}) {
  const rows = (keys ?? ALL).filter((k) => Object.hasOwn(SETTINGS, k)).map((k) => rowOf(...SETTINGS[k]));
  return `<div class="setb">${rows.join("")}${offer ? rowOf(offer.label, false) : ""}</div>`;
}
