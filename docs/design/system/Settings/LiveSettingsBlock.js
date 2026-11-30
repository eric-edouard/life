// LiveSettingsBlock (Settings/LiveSettingsBlock.swift): Life's settings in the thread, each acting in place: a switch,
// a value as pills, or a row that opens something. Props: the `settings` block (`keys`: only those, none: all; `offer`:
// one more switch, off, whose tap says its question to Life), or `rows` a page composes itself: a group's title
// (`{group}`), its own markup (`{html}`), or a setting `{key, title, sub?, value?, values?, act?}`, its taps going out
// as `data-set`/`data-setv`/`data-seta` on that key.
import { esc, MARK } from "../parts.js";

// The settings the prototype draws, by key: a title, then on/off or its values (the first chosen).
const SETTINGS = {
  appear: ["Appearance", ["Auto", "Dark", "Light"]],
  faceid: ["Face ID before Send", true],
  needs: ["Notify me for", ["Every ask", "Only urgent"]],
  pendant: ["Pendant records", true],
  quiet: ["Hold asks while you’re busy", true],
};
const ALL = ["needs", "faceid", "appear", "pendant"];

const rowOf = (title, value, key) => {
  const hook = key ? ` data-sk="${esc(key)}"` : "";
  const label = `${esc(title)}<span class="svd">${MARK.check}</span>`;
  if (Array.isArray(value)) {
    return `<div class="setr v"${hook}><span class="sl"><b>${label}</b></span><span class="vals">${value.map((v, i) => `<button type="button"${key ? ` data-setv="${esc(key)}" data-i="${i}"` : ""} aria-pressed="${i === 0}">${esc(v)}</button>`).join("")}</span></div>`;
  }
  return `<div class="setr"${hook}><span class="sl"><b>${label}</b></span><button type="button" class="sw" role="switch"${key ? ` data-set="${esc(key)}"` : ""} aria-checked="${value}" aria-label="${esc(title)}"></button></div>`;
};

/** A row a page composed: a group's title, its own markup, or a setting by its key. */
const composedOf = (row) => {
  if (row.group !== undefined) {
    return `<div class="setg">${esc(row.group)}</div>`;
  }
  if (row.html !== undefined) {
    return row.html;
  }
  const key = row.key ? esc(row.key) : "";
  const hook = key ? ` data-sk="${key}"` : "";
  const saved = `<span class="svd">${MARK.check}</span>`;
  const line = row.sub ? `<small>${esc(row.sub)}</small>` : row.act ? "<small></small>" : "";
  const control = row.act
    ? `<button type="button" class="sgo"${key ? ` data-seta="${key}"` : ""} aria-label="${esc(row.title)}">${MARK.open}</button>`
    : row.values
      ? `<span class="vals">${row.values.map((v, i) => `<button type="button"${key ? ` data-setv="${key}" data-i="${i}"` : ""} aria-pressed="${row.value === i}">${esc(v)}</button>`).join("")}</span>`
      : `<button type="button" class="sw" role="switch"${key ? ` data-set="${key}"` : ""} aria-checked="${row.value}" aria-label="${esc(row.title)}"></button>`;
  return `<div class="setr${row.values ? " v" : ""}"${hook}><span class="sl"><b>${esc(row.title)}${saved}</b>${line}</span>${control}</div>`;
};

export function render(props = {}) {
  if (props.rows) {
    return `<div class="setb">${props.rows.map(composedOf).join("")}</div>`;
  }
  const { keys, offer } = props;
  const rows = (keys ?? ALL).map((k) => rowOf(...(SETTINGS[k] ?? [k, false]), k));
  return `<div class="setb">${rows.join("")}${offer ? rowOf(offer.label, false) : ""}</div>`;
}
