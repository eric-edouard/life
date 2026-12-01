// CatalogComponent (DesignSystem/Blocks/CatalogComponent.swift): one component of the design catalog, drawn from the
// tree in `design-catalog.json` (card, list_item, stack, row, text, icon). Props: `tree` the component's tree, `data`
// each param's value by name.
import { esc, MARK } from "../../parts.js";

const GAP = { l: "16px", m: "12px", s: "8px", xl: "24px", xs: "4px" };
const TEXT = {
  body: `<p>`,
  caption: `<p class="hline">`,
  secondary: `<p class="hline">`,
  title: `<p class="htitle">`,
};

/** A slot's value (`$name`), or its literal text. */
const value = (text, data) =>
  text.startsWith("$") ? (data[text.slice(1)] ?? "") : text;

const mark = (symbol) => MARK[symbol] ?? MARK.doc;

function node(n, data) {
  switch (n.block) {
    case "card":
      return `<div class="box">${n.children
        .map((child) => node(child, data))
        .join("")}</div>`;
    case "text":
      return `${TEXT[n.style ?? "body"]}${esc(value(n.text, data))}</p>`;
    case "icon":
      return `<span class="disc">${mark(n.symbol)}</span>`;
    case "list_item":
      return `<div class="fr settled">${
        n.icon ? `<span class="disc">${mark(n.icon.symbol)}</span>` : ""
      }<span class="tx"><b>${esc(value(n.title, data))}</b>${
        n.subtitle ? `<small>${esc(value(n.subtitle, data))}</small>` : ""
      }</span>${
        n.trailing ? `<em class="lt">${esc(value(n.trailing.text ?? "", data))}</em>` : ""
      }${n.children.map((child) => node(child, data)).join("")}</div>`;
    case "row":
    case "stack":
      return `<div style="display:flex;flex-direction:${
        n.block === "row" ? "row" : "column"
      };align-items:flex-start;gap:${GAP[n.gap ?? "m"]}">${n.children
        .map((child) => node(child, data))
        .join("")}</div>`;
    default:
      // The locked draft draws with DraftBlock: no component arranges it.
      return "";
  }
}

export function render({ data = {}, tree }) {
  return node(tree, data);
}
