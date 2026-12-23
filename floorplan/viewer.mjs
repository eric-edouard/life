// What Life changes in Floorplan's viewer: its words, and how it lays out a view.
// Each change replaces exact text of the viewer. The build stops when Floorplan changed that text.
import { GROUPS, PLACES } from "./how.mjs";

// Boxes that serve every other part of a view: their lines would cross all the others, so they stand in a row below.
// Opening one shows its connections. `hideUses` leaves out what the box uses outside: the front page shows it.
const VIEWS = {
  "n:host": { supporting: ["n:host.configuration", "n:host.operations", "n:host.foundations"], hideUses: true },
  "n:phone": { supporting: ["n:phone.interface", "n:phone.formats"] },
  "n:voice": { hideUses: true },
};

const rows = `  // Boxes without a line stand in rows under the others, from the first inner column.
  if (alone.length) {
    const inner = graph.children.filter((c) => !c.id.startsWith('x:'));
    const left = Math.min(...inner.map((c) => c.x)), right = Math.max(...inner.map((c) => c.x + c.width));
    const step = alone[0].width + 32;
    const columns = Math.min(alone.length, Math.max(3, Math.floor((right - left + 32) / step)));
    let y = graph.height + 24;
    for (let row = 0; row < alone.length; row += columns) {
      const cards = alone.slice(row, row + columns);
      cards.forEach((c, i) => graph.children.push({ ...c, x: left + i * step, y }));
      y += Math.max(...cards.map((c) => c.height)) + 32;
    }
    graph.height = y + 8;
    graph.width = Math.max(graph.width, left + columns * step + 8);
  }
  return graph;
}`;

// Product and How it works open with titled columns. A Product card also lists what is inside it.
const COLUMNS = {
  product: [
    { label: "Information", pages: ["capture", "memory"] },
    { label: "Conversation", pages: ["ask", "messaging"] },
    { label: "Work", pages: ["commitments", "agents"] },
    { label: "Control", pages: ["decisions", "autonomy", "privacy"] },
    { label: "Computer", pages: ["remote", "system"] },
  ],
  how: GROUPS,
};
const front = `async function layout(view) {
  if (view.container === 'root') {
    const children = [], heads = [];
    let left = 40, bottom = 0;
    for (const group of FRONT.groups) {
      const own = view.visible.filter((id) => group.pages.includes(id.slice(2)));
      if (!own.length) continue;
      const [width, base] = SIZES.node;
      let y = 70;
      for (const id of own) {
        const height = base + cardExtraH(id);
        children.push({ id, x: left, y, width, height });
        y += height + 20;
      }
      heads.push({ x: left, width, label: group.label });
      bottom = Math.max(bottom, y);
      left += width + 44;
    }
    return { id: 'g', children, edges: [], heads, width: left, height: bottom + 20 };
  }`;
const headings = `function drawColumns(g, view, res) {
  for (const head of res.heads || []) {
    const text = el('text', { x: head.x + 4, y: 44, style: 'text-anchor:start;font-size:15px;font-weight:600;fill:var(--text)' }, g);
    text.textContent = head.label;
  }`;
const labels = `    for (const lab of re.labels || []) {
      const g = el('g', { class: 'line-label' }, gFx);
      el('rect', { x: lab.x, y: lab.y, width: lab.width, height: lab.height, rx: 9, style: 'fill:var(--bg)' }, g);
      el('text', { x: lab.x + lab.width / 2, y: lab.y + lab.height / 2 + .5, style: 'fill:var(--text-2);font:500 12px Inter,system-ui,sans-serif;text-anchor:middle;dominant-baseline:central' }, g).textContent = lab.text;
    }
`;
const inside = `const insideOf = (i) => FRONT.inside && i.type === 'node' && !i.n.parent ? (kids.get('n:' + i.n.id) || []).filter((k) => k.startsWith('n:')).map((k) => info(k).name).join(' · ') : '';
function cardExtraH(item) {`;
const frontChanges = (map) => [
  ["async function layout(view) {", `const FRONT = ${JSON.stringify({ groups: COLUMNS[map], inside: map === "product" })};\n${front}`],
  ["function drawColumns(g, view, res) {", headings],
  ["{ label: 'Apps people use', hint: 'what users and staff open', kinds: ['ui'] },", "...FRONT.groups.map((g) => ({ label: g.label, hint: '', kinds: [], pages: g.pages })),"],
  ["const items = tops.filter((t) => g.kinds.includes(info(t).kind));", "const items = tops.filter((t) => g.pages?.includes(t.slice(2)));"],
  ["function cardExtraH(item) {", inside],
  ["size = sub ? plural(sub, 'module')", `size = sub ? plural(sub, '${map === "how" ? "step" : "feature"}')`],
  ["return `<div class=\"card ${cls}\"", "if (i.type === 'node' && insideOf(i)) desc += `<div class=\"desc\" style=\"--lines:9;color:var(--text-3);font-size:12px;line-height:18px;margin-top:2px\">${h(insideOf(i))}</div>`;\n  return `<div class=\"card ${cls}\""],
];
// How it works: a page shows its steps in reading order, with labelled lines, and each card says where the step runs.
const howChanges = () => {
  const names = Object.fromEntries(Object.values(PLACES).map((place) => [place.kind, place.label]));
  const place = "(i.n.parent ? PLACE[i.kind] : 'How it works')";
  return [
    ["const ext = item.startsWith('n:') && nodes.get(item.slice(2)).kind === 'external';", "const ext = false;"],
    ["const FOOT_H =", `const PLACE = ${JSON.stringify(names)};\nconst FOOT_H =`],
    ["sources: [e.a], targets: [e.b] })),", "sources: [e.a], targets: [e.b], labels: [{ id: 'l' + e.id, text: e.links[0].labels?.[0] || ' ', width: textW(e.links[0].labels?.[0] || ' ', 12) + 14, height: 18 }] })),"],
    ["    const g = el('g', { class: `edge k-${e.k}`, style: `color:var(--k-${e.k})` }, gEdges);", `${labels}    const g = el('g', { class: \`edge k-\${e.k}\`, style: \`color:var(--k-\${e.k})\` }, gEdges);`],
    ["'elk.layered.spacing.nodeNodeBetweenLayers': '130'", "'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER', 'elk.layered.wrapping.strategy': 'MULTI_EDGE', 'elk.layered.wrapping.additionalEdgeSpacing': '24', 'elk.aspectRatio': '2.1', 'elk.layered.spacing.nodeNodeBetweenLayers': '36'"],
    ["if (i.type === 'node' && i.n.kind !== 'external') { const sub", "if (i.type === 'node' && i.n.parent) size = PLACE[i.n.kind];\n  else if (i.type === 'node') { const sub"],
    ["i.type === 'node' ? i.kind.charAt(0).toUpperCase() + i.kind.slice(1)", `i.type === 'node' ? ${place}`],
    ["const kind = i.type === 'node' ? i.kind : i.type === 'symbol' ? i.symKind : i.type === 'route' ? 'Endpoint'", `const kind = i.type === 'node' ? ${place} : i.type === 'symbol' ? i.symKind : i.type === 'route' ? 'Endpoint'`],
    ["const kind = i.type === 'node' ? i.kind : i.type === 'route'", `const kind = i.type === 'node' ? ${place} : i.type === 'route'`],
    ["text-transform: capitalize; }", "}"],
    ["call: 'Calls', rpc: 'Calls'", "call: 'Next step', rpc: 'Calls'"],
  ];
};

export const viewerChanges = (map) => [
  ...(COLUMNS[map] ? frontChanges(map) : []),
  ...(map === "how" ? howChanges() : []),
  ...commonChanges(map).filter(([from]) => !(COLUMNS[map] && from.includes("label: 'Apps people use'")) && !(map === "how" && from.includes("'elk.layered.spacing.nodeNodeBetweenLayers'"))),
];

const commonChanges = (map) => [
  // Words: group headings as in NAMING.md, and no explanations of common words written for web shops.
  ["label: 'Apps people use', hint: 'what users and staff open'", "label: 'Apps', hint: ''"],
  ["label: 'Behind the scenes', hint: 'servers, background work, shared code'", `label: '${map === "product" ? "Capabilities" : "Programs"}', hint: ''`],
  ["label: 'Outside services', hint: 'other companies your app relies on'", "label: 'Outside services', hint: ''"],
  ["label: 'Developer tools', hint: 'scripts, tests, deployment'", "label: 'Development', hint: ''"],
  ["(() => {\n  const SC = window.Floorplan;\n  if (!SC) return;\n\n  // [display name", "(() => {\n  return;\n  const SC = window.Floorplan;\n  // [display name"],

  // Lines run from the source to the reader, so the columns and lists say where from and where to.
  ["[[span(ins), 'Used by']", "[[span(ins), 'From']"],
  ["[span(outs), 'Uses']", "[span(outs), 'To']"],
  ["listSec('Used by', c.inn) + listSec('Depends on', c.out)", "listSec('From', c.inn) + listSec('To', c.out)"],

  // Lines: one per pair of boxes and direction, whatever its kinds. Imports from and to the outside are in the side panel.
  ["  const add = (a, b, l, w = l.w) => {\n    const key = `${a}>${b}>${l.k}`;", "  const add = (a, b, l, w = l.w) => {\n    const key = `${a}>${b}`;\n    const seen = agg.get(key);\n    if (seen?.k === 'import') seen.k = l.k;"],
  ["function buildView(container) {", `const VIEWS = ${JSON.stringify(VIEWS)};\nfunction buildView(container) {`],
  [
    "if (!pa || !pb) continue;\n    if (pa.item && pb.item)",
    "if (!pa || !pb) continue;\n    if (VIEWS[container]?.supporting?.some((id) => id === pa.item || id === pb.item)) continue;\n    if (VIEWS[container]?.hideUses && pb.outside) continue;\n    if (l.k === 'import' && (pa.outside || pb.outside)) continue;\n    if (pa.item && pb.item)",
  ],

  // Cards: narrower, and as high as their whole description.
  ["node: [300, 128]", "node: [256, 71]"],
  [
    "  return (cardFoot(item) ? FOOT_H : 0) +",
    "  const lines = i.type === 'node' ? Math.min(5, Math.max(2, Math.ceil((textW(i.n.summary || '', 13, 400) * 1.1) / (w - 36)))) : 0;\n  const list = typeof insideOf === 'function' && i.type === 'node' ? insideOf(i) : '';\n  return (list ? Math.ceil((textW(list, 12, 400) * 1.08) / (w - 36)) * 18 + 10 : 0) + lines * 19 + (cardFoot(item) ? FOOT_H : 0) +",
  ],
  ["desc = dsc(n.summary, 3);", "desc = dsc(n.summary, 5);"],
  ["k >= 0.42 && k < 0.65", "k >= 0.42 && k < 0.5"],

  // Columns: closer together, with everything outside the box in the first and last one.
  ["150, 320), height", "130, 280), height"],
  ["'elk.layered.spacing.nodeNodeBetweenLayers': '130'", "'elk.layered.spacing.nodeNodeBetweenLayers': '64'"],
  ["'elk.separateConnectedComponents': 'true'", "'elk.separateConnectedComponents': String(!view.connectors.length)"],
  [
    "  return elk.layout({\n    id: 'g', children,",
    "  const alone = view.edges.length ? children.filter((c) => !deg.has(c.id)) : [];\n  const graph = await elk.layout({\n    id: 'g', children: children.filter((c) => !alone.includes(c)),",
  ],
  ["'elk.padding': '[top=40,left=40,bottom=40,right=40]',\n    },\n  });\n}", `'elk.padding': '[top=40,left=40,bottom=40,right=40]',\n    },\n  });\n${rows}`],
];
