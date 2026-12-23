// What Life changes in Floorplan's viewer: its words, and how it lays out a view.
// Each change replaces exact text of the viewer. The build stops when Floorplan changed that text.
import fs from "node:fs";
import path from "node:path";

import { PLACES } from "./how.mjs";

// Boxes that serve every other part of a view: their lines would cross all the others, so they stand in a row below.
// Opening one shows its connections. `hideUses` leaves out what the box uses outside: the front page shows it.
const VIEWS = {
  "n:host": { supporting: ["n:host.configuration", "n:host.operations", "n:host.foundations"], hideUses: true },
  "n:phone": { supporting: ["n:phone.interface", "n:phone.formats"] },
  "n:voice": { hideUses: true },
};

const rows = `  // Boxes without a line stand in rows under the others, the small ones last.
  if (alone.length) {
    const inner = graph.children.filter((c) => !c.id.startsWith('x:'));
    const left = Math.min(...inner.map((c) => c.x)), right = Math.max(left + 1000, ...inner.map((c) => c.x + c.width));
    graph.heads = [{ x: left, y: graph.height + 12, label: 'Also here' }];
    stack(alone, left, right, graph.height + 32).forEach((c) => graph.children.push(c));
    graph.height = Math.max(...graph.children.map((c) => c.y + c.height)) + 40;
    graph.width = Math.max(graph.width, ...graph.children.map((c) => c.x + c.width + 40));
  }
  return graph;
}`;

const layoutStart = `async function layout(view) {
  await Promise.all(['600 25px "DM Sans"', '500 14px "DM Sans"', '400 14px Inter'].map((f) => document.fonts.load(f)));
  if (view.container === 'root' && (FRONT.rows || FRONT.columns)) return frontLayout(view);
  if (view.visible.length && view.visible.every((id) => AT[id.slice(2)])) return gridLayout(view);
  if (fewLines(view)) return tiles(view);`;

const headings = `function drawColumns(g, view, res) {
  for (const head of res.heads || []) el('text', { class: 'front-label', x: head.x + 2, y: head.y, style: 'text-anchor:start;font:600 19px var(--display);fill:var(--text)' }, g).textContent = head.label;
  for (const d of res.links || []) el('path', { class: 'front-link', d, style: 'stroke:var(--text-3);stroke-width:4' }, g);`;

// A card: an icon and a name; then what it does, what is inside it, and where it runs.
const card = `function cardHTML(item) {
  if (isBox(item)) {
    const i = info(item), [, weight] = LOOK[item.slice(2)], front = state.container === 'root';
    const parts = front && !FRONT.columns ? boxesIn(item) : [];
    const inside = parts.length && weight !== 'minor' ? '<div class="parts">' + parts.map((k) => '<span data-open="' + hk(k) + '">' + icon(iconKey(info(k))) + h(info(k).name) + '</span>').join('') + '</div>' : '';
    const foot = !front && PLACES[i.kind] ? PLACES[i.kind] : boxesIn(item).length && !parts.length ? plural(boxesIn(item).filter((k) => !FRONT.columns || ORDER[k.slice(2)]).length || boxesIn(item).length, FRONT.columns && boxesIn(item).some((k) => ORDER[k.slice(2)]) ? 'step' : 'part') : '';
    const note = answerNote(item);
    return '<div class="card look ' + weight + '" style="--c:' + colorOf(i) + '"><div class="head"><span class="ico">' + icon(iconKey(i)) + '</span><div class="title">' + h(i.name) + '</div>' + (ORDER[i.n.id] ? '<b class="order">' + ORDER[i.n.id] + '</b>' : '') + '</div>'
      + (weight === 'minor' ? '' : '<div class="desc">' + h(i.desc) + '</div>' + inside)
      + (note ? '<div class="anote"><b>' + note.n + '</b><span>' + h(note.text) + '</span></div>' : '')
      + (foot && weight !== 'minor' ? '<div class="foot"><span class="meta">' + foot + '</span></div>' : '') + '</div>';
  }`;

// The line ends in an arrow. A line between main boxes is the main path; one to a small box is a side branch.
const line = `    const from = info(e.a.startsWith('x:') ? connEntity(e.a) : e.a), role = roleOf(e);
    const last = pts[pts.length - 1], before = pts[pts.length - 2], size = { path: 13, normal: 9, side: 8, quiet: 8 }[role];
    const far = Math.hypot(last.x - before.x, last.y - before.y) || 1, ux = (last.x - before.x) / far, uy = (last.y - before.y) / far;
    const base = { x: last.x - ux * size * 1.2, y: last.y - uy * size * 1.2 };
    const d = roundedPath([...pts.slice(0, -1), base], 18);
    const arrow = 'M' + last.x + ' ' + last.y + 'L' + (base.x - uy * size * .7) + ' ' + (base.y + ux * size * .7) + 'L' + (base.x + uy * size * .7) + ' ' + (base.y - ux * size * .7) + 'Z';`;
const lineLabels = `  for (const lab of res.labels || []) {
    const g = el('g', { class: 'line-label ' + lab.role }, gFx);
    lab.rows.forEach((row, i) => { el('text', { x: lab.flat ? lab.x + lab.w / 2 : lab.side < 0 ? lab.x + lab.w : lab.x, y: lab.y + 10 + i * 19, style: 'text-anchor:' + (lab.flat ? 'middle' : lab.side < 0 ? 'end' : 'start') }, g).textContent = row; });
  }
  // cards rise in left-to-right, a few ms apart`;

const lookChanges = (map, look) => [
  ["const icon = (k) =>", `Object.assign(P, ${JSON.stringify(look.icons)});\nconst LOOK = ${JSON.stringify(look.boxes)};\nconst FRONT = ${JSON.stringify(look.front)};\nconst PLACES = ${JSON.stringify(map === "how" ? Object.fromEntries(Object.values(PLACES).map((place) => [place.kind, place.label])) : {})};\nconst AT = ${JSON.stringify(look.places)};\nconst ORDER = ${JSON.stringify(look.order)};\nconst THICK = new Set(${JSON.stringify(look.thick)});\nconst icon = (k) =>`],
  ["const colorOf = (i) => i.type === 'route' ? methodVar(i.r.m) : `var(--n-${i.type === 'node' ? i.kind : i.type === 'symbol' ? 'symbol' : i.type})`;",
    "const colorOf = (i) => { const own = LOOK[i.n?.id ?? i.f?.n ?? (state.container.startsWith('n:') ? state.container.slice(2) : '')]; return i.type === 'route' ? methodVar(i.r.m) : `var(--c-${own ? own[2] : 'silver'})`; };"],
  ["const iconKey = (i) => i.type === 'node' ? i.kind", "const iconKey = (i) => i.type === 'node' && LOOK[i.n.id] ? LOOK[i.n.id][0] : i.type === 'node' ? i.kind"],
  ["async function layout(view) {", `${fs.readFileSync(path.join(import.meta.dirname, "draw.js"), "utf8")}\n${layoutStart}`],
  ["function drawColumns(g, view, res) {", headings],
  ["function cardHTML(item) {", card],
  ["    const d = roundedPath(pts, 14);", line],
  ["  // cards rise in left-to-right, a few ms apart", lineLabels],
  ["    const g = el('g', { class: `edge k-${e.k}`, style: `color:var(--k-${e.k})` }, gEdges);\n    const width = 1.3 + Math.min(4, Math.log2(e.w + 1)) * 0.5;",
    "    const g = el('g', { class: `edge ${role} k-${e.k}`, style: `color:${colorOf(from)}` }, gEdges);\n    const width = { path: 6, normal: 3, side: 2.25, quiet: 2.25 }[role];"],
  ["    el('path', { class: 'flow', d }, g);", "    el('path', { class: 'flow', d }, g);\n    el('path', { class: 'tip', d: arrow }, g);"],
  ["    el('circle', { class: 'port', cx: s.startPoint.x, cy: s.startPoint.y, r: 3.4 }, pg);\n    el('circle', { class: 'port', cx: s.endPoint.x, cy: s.endPoint.y, r: 3.4 }, pg);\n", ""],
  ["    const [w, hh] = SIZES[info(item).type] || SIZES.file;", "    if (isBox(item)) { const s = sizeOf(item); children.push({ id: item, width: s.width, height: Math.max(s.height, (deg.get(item) || 0) * 9 + 28) }); continue; }\n    const [w, hh] = SIZES[info(item).type] || SIZES.file;"],

  // The heading: the front page says what the map is about.
  ["`<div class=\"k\">${badge}${h(kind)}</div><h1>${h(i.name)}</h1>", "`${state.container === 'root' ? '' : `<div class=\"k\">${badge}</div>`}<h1>${h(state.container === 'root' ? FRONT.title : i.name)}</h1>"],

  // The guided tour starts only from its button: it dims the map.
  ["  SC.on('ready', maybeAuto);\n  if (SC.state.layout) maybeAuto();\n", ""],

  // Motion: the next page is laid out before anything moves (see the end of draw.js).
  ["  draw(view, res);\n  renderContext();", "  if (opts.before) { await opts.before(); if (token !== renderToken) return; } else moving?.cancel();\n  draw(view, res);\n  renderContext();"],
  ["const stageRect = () => svg.getBoundingClientRect();", "const stageRect = () => $('#stage').getBoundingClientRect();"],
  ["  state.t = t;\n  if (animate) { vp.classList.add('anim'); requestAnimationFrame(applyTransform); setTimeout(() => vp.classList.remove('anim'), 520); } else applyTransform();",
    "  const from = state.t;\n  state.t = t;\n  applyTransform();\n  if (animate && from) glide(from, t);"],
  ["  const changed = container !== state.container;\n", "  const changed = container !== state.container, old = state.container;\n"],
  ["  if (c) {\n    const r = stageRect();\n    const k = Math.min(r.width / c.width, r.height / c.height) * 0.6;\n    setT({ k, x: r.width / 2 - (c.x + c.width / 2) * k, y: r.height / 2 - (c.y + c.height / 2) * k }, true);\n    vp.style.opacity = '0';\n    await new Promise((ok) => setTimeout(ok, 260));\n  }\n  vp.classList.remove('anim'); vp.style.opacity = '0';\n  await render({ after: () => { vp.classList.add('anim'); requestAnimationFrame(() => { vp.style.opacity = '1'; }); setTimeout(() => vp.classList.remove('anim'), 340); renderPanel(); if (after) after(); } });",
    "  let above = parentOf.get(old);\n  while (above && above !== container) above = parentOf.get(above);\n  await render({ before: () => leave(c, above ? -1 : 1), after: () => { renderPanel(); arrive(); if (after) after(); } });"],

  // A phone starts at a size that can be read, from the top left, and the map moves under the finger.
  ["  const k = Math.min(a.w / (b.w + 40), a.h / (b.h + 20), 1.1);\n  setT({ k, x: a.x + (a.w - b.w * k) / 2 - b.x * k,",
    "  const front = state.container === 'root' && (FRONT.rows || FRONT.columns);\n  if (front && !isPhone()) a.h -= 44; // the zoom buttons stay clear of the cards\n  const k = Math.max(Math.min(a.w / (b.w + 40), a.h / (b.h + 20), 1.1), isPhone() ? (front ? a.w / b.w : 0.5) : 0);\n  setT({ k, x: a.x + Math.max(0, (a.w - b.w * k) / 2) - b.x * k,"],

  // Pointing at a box brings out its lines.
  ["g.addEventListener('mouseenter', (ev) => tipSoon(ev, () => cardTip(c.id)));", "g.addEventListener('mouseenter', (ev) => { for (const x of state.edgeEls.values()) x.g.classList.toggle('near', x.e.a === c.id || x.e.b === c.id); tipSoon(ev, () => cardTip(c.id)); });\n    g.addEventListener('mouseleave', () => { for (const x of state.edgeEls.values()) x.g.classList.remove('near'); });"],
  ["<span class=\"st\">Search files, routes, modules</span>", "<span class=\"st\">Search this map</span>"],

  // One click opens a box that has boxes inside; other boxes show their details. The details stay closed until then.
  ["g.addEventListener('click', (ev) => { ev.stopPropagation(); select(c.id); });",
    "g.addEventListener('click', (ev) => { ev.stopPropagation(); if (ev.detail > 1) return; const part = ev.target.closest?.('[data-open]'); if (part) reveal(part.dataset.open); else if (isBox(c.id) && boxesIn(c.id).length) open(c.id); else select(c.id); });"],
  ["if (sel && isPhone() && document.body.classList.contains('no-panel'))", "if (!sel && !document.body.classList.contains('no-panel')) { if (!isPhone()) setPanel(false); if (state.t === shifted.to) setT(shifted.from, true); }\n  if (sel && document.body.classList.contains('no-panel'))"],
  // A note for whoever maintains the map, not for its readers.
  ["${undescribed ? `<div class=\"callout\">", "${false ? `<div class=\"callout\">"],
  // Only the Technical map has files to count.
  ['<div class="stats" style="margin-top:14px">', `<div class="stats" style="margin-top:14px\${G.files.length ? '' : ';display:none'}">`],
  ['<div class="sec"><div class="stats"><div><b>${fmt(s.files)}</b>', `<div class="sec"><div class="stats"\${s.files ? '' : ' style="display:none"'}><div><b>\${fmt(s.files)}</b>`],
  // The map moves aside for the details, and back when they close.
  ["function bringIntoView(item) {", "let shifted = {};\nfunction bringIntoView(item) {"],
  ["  if (dx || dy) setT({ k, x: x + dx, y: y + dy }, true);", "  if (dx || dy) { const from = state.t; setT({ k, x: x + dx, y: y + dy }, true); shifted = { from, to: state.t }; }"],
  // The details of a box close when its page is left. Going back shows the whole page, not one box of it.
  ["  state.container = container; state.selected = sel;\n", "  if (!sel && state.selected) { if (!isPhone()) setPanel(false); if (!changed && state.t === shifted.to) setT(shifted.from, true); }\n  state.container = container; state.selected = sel;\n"],
  ["go(item, { select: path[idx + 1] || null })", "go(item)"],
  ["go(parentOf.get(from) || 'root', { select: from }); }", "go(parentOf.get(from) || 'root'); }"],
  ["  if (!isPhone()) store.set('panel', on);\n  if (was !== on && !isPhone()) fit(true);\n", ""],
  ["isPhone() || !store.get('panel', true)", "true"],
  ["if (matchMedia('(max-width: 700px)').matches && !/[#&]s=/.test(location.hash))", "if (!/[#&]s=/.test(location.hash))"],
  ["if (init.s && isPhone()) {", "if (init.s) {"],
];

// How it works: the steps in reading order, with labelled lines.
const howChanges = () => {
  const place = "(i.n.parent ? PLACES[i.kind] : 'How it works')";
  return [
    ["const kind = i.type === 'node' ? i.kind : i.type === 'symbol' ? i.symKind : i.type === 'route' ? 'Endpoint'", `const kind = i.type === 'node' ? ${place} : i.type === 'symbol' ? i.symKind : i.type === 'route' ? 'Endpoint'`],
    ["const kind = i.type === 'node' ? i.kind : i.type === 'route'", `const kind = i.type === 'node' ? ${place} : i.type === 'route'`],
    ["text-transform: capitalize; }", "}"],
    ["plural(l.calls.length, 'call') : KIND_LABEL[l.k]", "plural(l.calls.length, 'call') : l.labels?.[0] || KIND_LABEL[l.k]"],
    ["call: 'Calls', rpc: 'Calls'", "call: 'Next step', rpc: 'Calls'"],
  ];
};

export const viewerChanges = (map, look) => [
  ...lookChanges(map, look),
  ...(map === "how" ? howChanges() : []),
  ...commonChanges(map),
];

const commonChanges = (map) => [
  // Words: group headings as in NAMING.md, and no explanations of common words written for web shops.
  ["label: 'Apps people use', hint: 'what users and staff open'", "label: 'Apps', hint: ''"],
  ["label: 'Behind the scenes', hint: 'servers, background work, shared code'", `label: '${map === "product" ? "Capabilities" : "Programs"}', hint: ''`],
  ["label: 'Outside services', hint: 'other companies your app relies on'", "label: 'Outside services', hint: ''"],
  ["label: 'Developer tools', hint: 'scripts, tests, deployment'", "label: 'Development', hint: ''"],
  ["(() => {\n  const SC = window.Floorplan;\n  if (!SC) return;\n\n  // [display name", "(() => {\n  return;\n  const SC = window.Floorplan;\n  // [display name"],

  // Lines run from the source to the reader, so the columns and lists say where from and where to.
  ["[[span(ins), 'Used by'], [span(mid), `Inside ${info(state.container).name}`], [span(outs), 'Uses']]", "[[span(ins), 'From', 'end'], [span(outs), 'To', 'start']]"],
  ["for (const [s, label] of cols) {", "for (const [s, label, side] of cols) {\n    if (s) el('text', { x: side === 'end' ? s[1] - 12 : s[0] + 8, y: Math.min(...(side === 'end' ? ins : outs).map((c) => c.y)) - 16, style: `text-anchor:${side};font:600 17px var(--display);fill:var(--text)` }, g).textContent = label;\n    continue;"],
  ["listSec('Used by', c.inn) + listSec('Depends on', c.out)", "listSec('From', c.inn) + listSec('To', c.out)"],

  // Lines: one per pair of boxes and direction, whatever its kinds. Imports from and to the outside are in the side panel.
  ["  const add = (a, b, l, w = l.w) => {\n    const key = `${a}>${b}>${l.k}`;", "  const add = (a, b, l, w = l.w) => {\n    const key = `${a}>${b}`;\n    const seen = agg.get(key);\n    if (seen?.k === 'import') seen.k = l.k;"],
  ["function buildView(container) {", `const VIEWS = ${JSON.stringify(VIEWS)};\nfunction buildView(container) {`],
  [
    "if (!pa || !pb) continue;\n    if (pa.item && pb.item)",
    "if (!pa || !pb) continue;\n    if (VIEWS[container]?.supporting?.some((id) => id === pa.item || id === pb.item)) continue;\n    if (VIEWS[container]?.hideUses && pb.outside) continue;\n    if (l.k === 'import' && (pa.outside || pb.outside)) continue;\n    if (pa.item && pb.item)",
  ],

  // Columns: closer together, with everything outside the box in the first and last one.
  ["150, 320), height", "130, 280), height"],
  ["'elk.layered.spacing.nodeNodeBetweenLayers': '130'", "'elk.layered.spacing.nodeNodeBetweenLayers': '52'"],
  ["'elk.separateConnectedComponents': 'true'", "'elk.separateConnectedComponents': String(!view.connectors.length)"],
  [
    "  return elk.layout({\n    id: 'g', children,",
    "  const alone = view.edges.length ? children.filter((c) => !deg.has(c.id)) : [];\n  const graph = await elk.layout({\n    id: 'g', children: children.filter((c) => !alone.includes(c)),",
  ],
  ["'elk.padding': '[top=40,left=40,bottom=40,right=40]',\n    },\n  });\n}", `'elk.padding': '[top=40,left=40,bottom=40,right=40]',\n    },\n  });\n${rows}`],
];
