// How the maps look: each box has an icon, a weight (main, normal or minor) and the colour of its area. See look.json.
import fs from "node:fs";
import path from "node:path";

import { mainPathOf } from "./how.mjs";

const here = import.meta.dirname;
const LOOK = JSON.parse(fs.readFileSync(path.join(here, "look.json"), "utf8"));
const font = () => fs.readFileSync(path.join(here, "../assets/fonts/DMSans.ttf")).toString("base64");

/** Life's own colours (assets/brand/tokens.css), for the dark and the light theme. */
const COLOURS = {
  rose: ["#ee8fb1", "#a3345e"], amber: ["#f2ad5b", "#8f5510"], sand: ["#e3c48f", "#7a5a24"], sage: ["#a7cf96", "#3f6b35"],
  teal: ["#6cd0c4", "#126e66"], sky: ["#86c5f0", "#1f5f8b"], orchid: ["#c59bf0", "#6a3ba6"], silver: ["#c4c7cf", "#555963"],
  indigo: ["#9aa8ec", "#33468f"], cream: ["#fff8ea", "#0d0e11"],
};
const AREAS = {
  product: {
    capture: "amber", memory: "orchid", ask: "sky", commitments: "rose", agents: "indigo", messaging: "sage", decisions: "sand",
    autonomy: "rose", privacy: "teal", remote: "sky", system: "silver",
  },
  technical: {
    phone: "sky", host: "orchid", voice: "amber", desktop: "sage", development: "silver",
    accounts: "rose", assistants: "teal", ai: "indigo", apple: "silver", github: "silver",
  },
};

/** The front page of a map, in rows of cards or in columns. The Technical front page has lines, so Floorplan lays it out. */
const FRONTS = {
  product: {
    title: "What Life does",
    rows: [
      { label: "Information and answers", ids: ["capture", "memory", "ask"], chain: true },
      { label: "Work and messages", ids: ["commitments", "agents", "messaging", "decisions"] },
      { label: "Control and setup", ids: ["autonomy", "privacy", "remote", "system"] },
    ],
  },
  technical: { title: "How Life is built" },
  how: { title: "How it works" },
};

/** Where a step runs gives its colour. The same colours as on the Technical map. */
export const PLACE_COLOURS = { owner: "cream", pendant: "rose", phone: "sky", computer: "orchid", voice: "amber", stored: "teal", outside: "silver", github: "sage" };

/** [icon, weight, colour] of every box of a map, and what is missing in look.json. */
export const lookOf = (map, ids, groups, pages) => {
  const colours = { ...AREAS[map] };
  const first = new Set();
  if (map === "how") {
    for (const group of groups) {
      first.add(group.pages[0]);
      for (const id of group.pages) colours[id] = group.colour;
    }
    for (const page of pages) for (const step of page.steps) colours[`${page.id}.${step.id}`] = PLACE_COLOURS[step.runs];
  }
  const missing = [], boxes = {};
  for (const id of ids) {
    const [icon, weight = "normal"] = LOOK[map][id]?.split(" ") ?? [];
    if (!icon) missing.push(`look.json: ${map} box "${id}" has no icon`);
    boxes[id] = [icon ?? "box", first.has(id) ? "main" : weight, colours[id] ?? colours[id.split(".")[0]] ?? "silver"];
  }
  // On a numbered page the large tiles and the main path are the same steps: no number, no tile; a number, no pill.
  for (const page of map === "how" ? pages : [])
    for (const step of page.numbers === false ? [] : page.steps) {
      const box = boxes[`${page.id}.${step.id}`], onPath = mainPathOf(page).includes(step.id);
      if (onPath ? box[1] === "minor" : box[1] === "main") box[1] = "normal";
    }
  for (const id of Object.keys(LOOK[map])) if (!ids.includes(id)) missing.push(`look.json: no ${map} box "${id}"`);
  return { boxes, missing };
};

/** The drawings of the icons in use. icons.json keeps them in the repo; new ones come from lucide-static (ISC licence). */
export const iconsOf = (names, root) => {
  const file = path.join(here, "icons.json");
  const kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const icons = {};
  for (const name of [...new Set(names)].sort()) {
    const source = path.join(root, "node_modules/lucide-static/icons", `${name}.svg`);
    if (!kept[name] && !fs.existsSync(source)) throw new Error(`No drawing for the icon "${name}". Run bun install, then build again.`);
    icons[name] = kept[name] ?? fs.readFileSync(source, "utf8").replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/gu, "").replace(/\s+/gu, " ").replace(/ \/> ?/gu, "/>").trim();
  }
  fs.writeFileSync(file, `${JSON.stringify(icons, null, 1)}\n`);
  return icons;
};

const theme = (index) => Object.entries(COLOURS).map(([name, pair]) => `--c-${name}: ${pair[index]};`).join(" ");
export const css = () => `
@font-face { font-family: "DM Sans"; font-weight: 400 700; src: url(data:font/ttf;base64,${font()}) format("truetype"); }
:root { ${theme(0)}
  --bg: #000; --bg-rgb: 0, 0, 0; --ink: 255, 248, 234; --text: #fff8ea; --text-2: #c9c3b7; --text-3: #a09b91; --text-4: #85817a;
  --surface: #131416; --surface-hover: #1a1c20; --raise: #16171a; --raise-2: #1f2024; --elev: rgba(16, 17, 19, .96); --on-c: #000; --mix: 15%; --mix-hover: 24%;
  --shadow-card: none; --shadow-lift: none; --shadow-float: none; --display: "DM Sans", Inter, system-ui, sans-serif; }
:root[data-theme="light"] { ${theme(1)}
  --bg: #f3f4f5; --bg-rgb: 243, 244, 245; --ink: 13, 14, 17; --text: #0d0e11; --text-2: #46433f; --text-3: #5f5c57; --text-4: #6c6964;
  --surface: #e8e9eb; --surface-hover: #dfe0e3; --raise: #e8e9eb; --raise-2: #dcdde0; --elev: rgba(251, 251, 250, .97); --on-c: #fff; --mix: 13%; --mix-hover: 22%;
  --shadow-card: none; --shadow-lift: none; --shadow-float: none; }
#stage { background-image: none; }
#filters-btn .badge { display: none; }
header { grid-template-columns: minmax(0, 1fr) auto auto; } #crumbs button { max-width: 420px; }
.xtag { display: none; }
@media (min-width: 701px) { #search-btn { width: min(300px, 22vw); } }
@media (min-width: 1000px) { #context { max-width: min(760px, calc(100% - 480px)); } }
#context::before { display: none; }
#context h1 { font: 600 40px/1.1 var(--display); letter-spacing: 0; margin: 8px 0 8px; }
#context p { font-size: 15px; text-wrap: balance; }
#context .k { font-size: 13px; }
#context .k .ico { width: 34px; height: 34px; border-radius: 12px; background: var(--c); color: var(--on-c); }
#context .k .ico svg { width: 19px; height: 19px; }
.pt { font-family: var(--display); font-size: 24px; }
.ph .ico { background: var(--c); color: var(--on-c); }

/* Safari draws anything inside a card that has opacity, a position, a transform or a transition in the corner of the page.
   So nothing inside a card uses them: paler text is a mixed colour, and fading is done on the drawing around the card. */
/* Boxes. Main: a full tile of its colour. Normal: a dark tint of it. Minor: a small quiet pill. */
.node .card, .node:hover .card, .node .card.external { box-shadow: none; transform: none; }
.card { animation: none; transition: none; position: static; } .edges, .cols { animation: none; }
#svg { overflow: visible; } #panel { transition-duration: .22s, .16s; background: color-mix(in srgb, var(--text) 7%, var(--bg)); backdrop-filter: none; -webkit-backdrop-filter: none; }
.card.look { gap: 8px; background: color-mix(in srgb, var(--c) var(--mix), var(--bg)); border-radius: 20px; padding: 16px 18px; }
.node:hover .card.look { background: color-mix(in srgb, var(--c) var(--mix-hover), var(--bg)); }
.look .ico { width: 24px; height: 24px; background: none; border-radius: 0; }
.look .ico svg { width: 22px; height: 22px; }
.look .title { font: 600 17px/1.22 var(--display); letter-spacing: -.012em; -webkit-line-clamp: 3; }
.look .desc { font-size: 14px; line-height: 19.5px; -webkit-line-clamp: 6; max-height: none; }
.order { font: 600 22px/1 var(--display); color: color-mix(in srgb, var(--text) 75%, var(--bg)); margin-left: auto; align-self: flex-start; padding-top: 0; } :is(.main, .hero).look .order { grid-area: 1 / 2; font-size: 32px; padding: 4px 0 0; color: color-mix(in srgb, var(--on-c) 55%, var(--c)); }
.look .foot { min-height: 0; padding-top: 2px; }
.look .meta { background: none; padding: 0; font-size: 14px; font-weight: 500; color: var(--c); }
.card:is(.main, .hero).look { background: var(--c); color: var(--on-c); border-radius: 28px; padding: 22px 24px; gap: 10px; }
.node:hover .card:is(.main, .hero).look { background: color-mix(in srgb, var(--c) 88%, var(--text)); }
:is(.main, .hero).look .head { display: grid; grid-template-columns: 1fr auto; justify-items: start; gap: 12px 8px; } :is(.main, .hero).look .title { grid-column: 1 / -1; }
:is(.main, .hero).look .ico, :is(.main, .hero).look .meta { color: inherit; }
:is(.main, .hero).look .ico { width: 36px; height: 36px; } :is(.main, .hero).look .ico svg { width: 36px; height: 36px; stroke-width: 1.75; }
:is(.main, .hero).look .title { flex: none; font-size: 25px; line-height: 1.12; letter-spacing: -.025em; }
:is(.main, .hero).look .desc { color: color-mix(in srgb, var(--on-c) 82%, var(--c)); font-size: 15px; line-height: 21px; }
.card.look.minor { border-radius: 999px; padding: 11px 18px 11px 14px; justify-content: center; background: color-mix(in srgb, var(--c) 9%, var(--bg)); }
.look.minor .head { gap: 9px; } .look.minor .ico { width: 18px; height: 18px; } .look.minor .ico svg { width: 17px; height: 17px; }
.look.minor .title { font: 500 14px/1.25 var(--display); letter-spacing: 0; color: var(--text-2); }
.parts { display: grid; grid-template-columns: 1fr 1fr; gap: 1px 10px; margin: 6px -8px -4px; }
.parts span { display: flex; align-items: flex-start; gap: 7px; padding: 5px 8px; border-radius: 10px; font-size: 13px; line-height: 17px; color: var(--text-2); }
.parts svg { width: 15px; height: 15px; margin-top: 1px; flex: none; fill: none; stroke: var(--c); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.parts span:hover { background: rgba(var(--ink), .1); color: var(--text); }
:is(.main, .hero) .parts { margin-top: 10px; } :is(.main, .hero) .parts span { color: inherit; font-size: 14px; font-weight: 500; line-height: 18px; }
:is(.main, .hero) .parts svg { stroke: currentColor; } :is(.main, .hero) .parts span:hover { background: color-mix(in srgb, var(--on-c) 12%, transparent); color: inherit; }
.card.look.hero { padding: 28px 30px; border-radius: 34px; gap: 12px; } .card.look.hero .title { font-size: 34px; } .card.look.hero .ico, .card.look.hero .ico svg { width: 46px; height: 46px; } .card.look.hero .desc { font-size: 17px; line-height: 24px; } .card.look.hero .parts span { font-size: 15.5px; padding: 7px 8px; } .card.look.hero .order { font-size: 40px; }
.card.connector { background: none; padding: 0 12px 0 8px; } .node:hover .card.connector { background: color-mix(in srgb, var(--c) 12%, transparent); }
.card.connector .ico { background: none; } .card.connector .ico svg { width: 17px; height: 17px; }
.card.dir, .card.module { background: var(--surface); }
.node.sel .card, .node.sel .card.external { box-shadow: 0 0 0 4px var(--bg), 0 0 0 7px var(--text); }
foreignObject { transition: opacity .18s; } html:root svg.dim .node:not(.hl) foreignObject { opacity: .5; } svg.dim .node:not(.hl) .card > * { opacity: 1; transition: none; }
svg.dim .node:not(.hl) .card:is(.main, .hero).look { background: color-mix(in srgb, var(--c) 30%, var(--bg)); color: var(--text); } svg.dim .node:not(.hl) .card:is(.main, .hero).look :is(.desc, .order) { color: var(--text); }
svg.lod-low .look .title { font-size: 24px; } svg.lod-low :is(.main, .hero).look .title { font-size: 34px; } svg.lod-low .look.minor .title { font-size: 17px; }
svg.lod-mid .look .desc { -webkit-line-clamp: 6 !important; max-height: none; }
#ruler { position: absolute; left: 0; top: 0; visibility: hidden; pointer-events: none; } #ruler .card { height: auto; animation: none; }

/* Lines: the main path is thick, side branches are thin. The colour is that of the box a line starts from. */
.edge .trace { stroke-opacity: 1; } .edge .tip { fill: currentColor; } .edge { transition: opacity .18s; }
.edge.path { opacity: 1; } .edge.normal { opacity: .75; } .edge.side { opacity: .5; } .edge.quiet { opacity: .3; } .edge.near { opacity: 1; }
.edge.hl { opacity: 1; } svg.dim .edge:not(.hl) { opacity: .12; } svg.dim .line-label { opacity: .3; }
.front-label { font: 600 19px var(--display); fill: var(--text); letter-spacing: -.01em; } .front-link { fill: none; stroke: var(--text-3); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.line-label text { fill: var(--text-2); font: 500 16px Inter, system-ui, sans-serif; dominant-baseline: central; } .line-label.path text { fill: var(--text); }
#madewith { left: auto; right: 20px; bottom: 14px; transform: none; padding: 0; background: none; backdrop-filter: none; -webkit-backdrop-filter: none; font-size: 12px; opacity: .8; } #madewith .x { display: none; }
body:not(.no-panel) #madewith { display: none; }
@media (max-width: 700px) { #context h1 { font-size: 28px; } header #zoom { display: none; } #madewith { padding: 6px 12px; border-radius: 999px; background: var(--bg); } }
`;

export const frontOf = (map, groups) => ({ ...FRONTS[map], ...(map === "how" ? { columns: groups } : {}) });
