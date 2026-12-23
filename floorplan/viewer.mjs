// What Life changes in Floorplan's viewer: its words, and how it lays out a view.
// Each change replaces exact text of the viewer. The build stops when Floorplan changed that text.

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

export const viewerChanges = (map) => [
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
    "  const lines = i.type === 'node' ? Math.min(5, Math.max(2, Math.ceil((textW(i.n.summary || '', 13, 400) * 1.1) / (w - 36)))) : 0;\n  return lines * 19 + (cardFoot(item) ? FOOT_H : 0) +",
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
