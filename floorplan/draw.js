// Runs inside the map: how big a box is, where the boxes of a front page and of a "How it works" page stand,
// and how lines go around them. build.mjs puts LOOK, FRONT, PLACES and AT (see look.mjs and place.mjs) in front of it.
const WIDTH = { hero: 390, main: 310, normal: 262, minor: 250 };
const isBox = (id) => id.startsWith('n:') && !!LOOK[id.slice(2)];
const weightOf = (id) => (isBox(id) ? LOOK[id.slice(2)][1] : id.startsWith('x:') ? 'minor' : 'normal');
const boxesIn = (id) => (kids.get(id) || []).filter(isBox);
const FRONT_WIDTH = { hero: 500, main: 430, normal: 310 };

/** The size of a box: its weight gives the width, its text gives the height, measured on the page. */
function sizeOf(item, width) {
  const ruler = document.getElementById('ruler') || Object.assign(document.body.appendChild(document.createElement('div')), { id: 'ruler' });
  const weight = weightOf(item);
  const own = weight === 'minor' ? Math.min(WIDTH.minor, Math.ceil(textW(info(item).name, 14, 500) * 1.04) + 62)
    : state.container === 'root' ? FRONT_WIDTH[weight] : WIDTH[weight];
  ruler.innerHTML = `<div style="width:${width || own}px">${cardHTML(item)}</div>`;
  return { width: width || own, height: Math.ceil(ruler.firstChild.offsetHeight) };
}

/** How much a line matters: the main path, a normal line, a side branch, or one of many that shows when its box is pointed at. */
function roleOf(e) {
  const a = e.a.slice(2), b = e.b.slice(2), ends = [weightOf(e.a), weightOf(e.b)];
  if (AT[a]) return ORDER[a] ? (THICK.has(`${a}>${b}`) ? 'path' : ends.includes('minor') ? 'side' : 'normal') : 'side';
  if (state.container === 'n:host') return HOST_PATH.has(`${a}>${b}`) ? 'path' : 'quiet';
  if (ends.includes('minor')) return state.container !== 'root' && state.view?.edges.length > 14 ? 'quiet' : 'side';
  return ends.includes('main') || ends.includes('hero') ? 'path' : 'normal';
}
const HOST_PATH = new Set(['sources>jobs', 'jobs>memory', 'memory>commitments', 'commitments>agents', 'agents>requests', 'connectivity>agents'].map((pair) => pair.split('>').map((id) => `host.${id}`).join('>')));

/** Cards side by side from left to right, on as many rows as they need, the small ones last. */
function stack(cards, left, right, top) {
  const rank = { hero: 0, main: 0, normal: 1, minor: 2 };
  let x = left, y = top, high = 0, last;
  return cards.slice().sort((a, b) => rank[weightOf(a.id)] - rank[weightOf(b.id)]).map((c) => {
    if (x > left && (x + c.width > right || weightOf(c.id) !== last)) { x = left; y += high + 24; high = 0; }
    const placed = { ...c, x, y };
    x += c.width + 24; high = Math.max(high, c.height); last = weightOf(c.id);
    return placed;
  });
}

function frontLayout(view) {
  const children = [], heads = [], links = [], gap = 22;
  const seen = (ids) => ids.map((id) => `n:${id}`).filter((id) => view.visible.includes(id));
  if (isPhone()) {
    // A phone shows one column: large cards over the full width, the other pages of a group two by two.
    const total = 480;
    let y = 0;
    for (const group of FRONT.rows || FRONT.columns) {
      const own = seen(group.ids || group.pages);
      heads.push({ x: 0, y: y + 16, label: group.label });
      y += 40;
      while (own.length) {
        const row = own.splice(0, group.ids || weightOf(own[0]) !== 'normal' ? 1 : 2);
        const width = row.length > 1 || (group.pages && weightOf(row[0]) === 'normal') ? (total - gap) / 2 : total;
        const height = Math.max(...row.map((id) => sizeOf(id, width).height));
        row.forEach((id, i) => children.push({ id, x: i * (width + gap), y, width, height }));
        y += height + gap;
      }
      y += 24;
    }
    return { id: 'g', children, edges: [], heads, links, width: total, height: y - 46 };
  }
  if (FRONT.rows) {
    const total = 1480;
    let y = 0;
    for (const row of FRONT.rows) {
      const own = seen(row.ids), space = row.chain ? 46 : gap;
      const width = (total - space * (own.length - 1)) / own.length;
      const height = Math.max(...own.map((id) => sizeOf(id, width).height));
      heads.push({ x: 0, y: y + 16, label: row.label });
      own.forEach((id, i) => {
        const x = i * (width + space);
        children.push({ id, x, y: y + 40, width, height });
        if (row.chain && i) links.push(`M${x - space / 2 - 5} ${y + 40 + height / 2 - 11}l11 11-11 11`);
      });
      y += height + 72;
    }
    return { id: 'g', children, edges: [], heads, links, width: total, height: y - 30 };
  }
  // Columns: the first card of a group is its large one. A long group takes two columns.
  const width = 304, groups = FRONT.columns.map((group) => {
    const [head, ...rest] = seen(group.pages);
    const across = rest.length > 5 ? 2 : 1;
    return { label: group.label, head, rest, across, wide: across * width + (across - 1) * gap };
  }).filter((group) => group.head);
  const large = Math.max(...groups.map((group) => sizeOf(group.head, group.wide).height));
  const deep = Math.max(...groups.map((group) => Math.ceil(group.rest.length / group.across)));
  const high = Array.from({ length: deep }, (_, row) => Math.max(...groups.flatMap((group) => group.rest.slice(row * group.across, (row + 1) * group.across)).map((id) => sizeOf(id, width).height)));
  const top = high.map((_, row) => 40 + large + gap + high.slice(0, row).reduce((sum, one) => sum + one + gap, 0));
  let left = 0;
  for (const group of groups) {
    heads.push({ x: left, y: 16, label: group.label });
    children.push({ id: group.head, x: left, y: 40, width: group.wide, height: large });
    group.rest.forEach((id, i) => {
      const row = Math.floor(i / group.across);
      children.push({ id, x: left + (i % group.across) * (width + gap), y: top[row], width, height: high[row] });
    });
    left += group.wide + gap + 12;
  }
  return { id: 'g', children, edges: [], heads, width: left - gap - 12, height: top[deep - 1] + high[deep - 1] };
}

/** A page whose boxes are hardly joined shows them as tiles: large ones first, small ones last. */
const fewLines = (view) => {
  const inner = view.edges.filter((e) => isBox(e.a) && isBox(e.b));
  return view.container !== 'root' && view.visible.length > 1 && view.visible.every(isBox) && inner.length < 2;
};
function tiles(view) {
  const children = [], gap = 22, total = 1180;
  let y = 24;
  for (const weight of ['main', 'normal', 'minor']) {
    const own = view.visible.filter((id) => weightOf(id) === weight || (weight === 'main' && weightOf(id) === 'hero'));
    const across = weight === 'main' ? 2 : 3;
    for (let row = 0; row < own.length; row += weight === 'minor' ? own.length : across) {
      const cards = weight === 'minor' ? own : own.slice(row, row + across);
      const width = weight === 'minor' ? 0 : (total - gap * (cards.length - 1)) / cards.length;
      const sizes = cards.map((id) => sizeOf(id, width)), height = Math.max(...sizes.map((s) => s.height));
      let x = 0;
      cards.forEach((id, i) => { children.push({ id, x, y, width: sizes[i].width, height }); x += sizes[i].width + gap; });
      y += height + gap;
    }
  }
  return { id: 'g', children, edges: [], width: total, height: y };
}

/** A "How it works" page: each step at its place of the grid, then lines that go around the boxes. */
const CELL = 12;
function gridLayout(view) {
  const snap = (n) => Math.round(n / CELL) * CELL;
  const spots = view.visible.map((id) => ({ id, at: AT[id.slice(2)], ...sizeOf(id) }));
  // Boxes of the same weight in a row have the same height.
  for (const s of spots) s.high = Math.max(...spots.filter((o) => o.at[1] === s.at[1] && weightOf(o.id) === weightOf(s.id)).map((o) => o.height));
  const gapX = 138, gapY = 92, edge = 36;
  const span = (axis, size) => { const out = []; for (const s of spots) out[s.at[axis]] = Math.max(out[s.at[axis]] || 0, s[size]); return Array.from(out, (n) => n || 0); };
  const wide = span(0, 'width'), high = span(1, 'high');
  const start = (list, gap, n) => list.slice(0, n).reduce((sum, one) => sum + one + gap, edge);
  const children = spots.map((s) => {
    const cx = snap(start(wide, gapX, s.at[0]) + wide[s.at[0]] / 2), cy = snap(start(high, gapY, s.at[1]) + high[s.at[1]] / 2);
    const width = snap(s.width / 2 + 5) * 2, height = Math.ceil(s.high / 2 / CELL) * CELL * 2;
    return { id: s.id, width, height, x: cx - width / 2, y: cy - height / 2 };
  });
  const width = start(wide, gapX, wide.length) - gapX + edge, height = start(high, gapY, high.length) - gapY + edge;
  const { edges, labels } = routeLines(view.edges, new Map(children.map((c) => [c.id, c])), width, height);
  return { id: 'g', children, edges, labels, width, height };
}

/** Shortest way on a fine grid, with few corners, away from the boxes and from the lines already drawn. */
function routeLines(lines, boxes, width, height) {
  const W = Math.ceil(width / CELL) + 1, H = Math.ceil(height / CELL) + 1;
  const wall = new Uint8Array(W * H), across = new Uint8Array(W * H), down = new Uint8Array(W * H);
  for (const b of boxes.values())
    for (let y = b.y / CELL - 1; y <= (b.y + b.height) / CELL + 1; y += 1)
      for (let x = b.x / CELL - 1; x <= (b.x + b.width) / CELL + 1; x += 1) {
        const inside = x >= b.x / CELL && x <= (b.x + b.width) / CELL && y >= b.y / CELL && y <= (b.y + b.height) / CELL;
        if (x >= 0 && y >= 0 && x < W && y < H) wall[y * W + x] = inside ? 2 : Math.max(1, wall[y * W + x]);
      }
  const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  const used = new Set();
  // The places where a line can leave or enter a box: the middle of each side first, then beside it.
  // Two lines that join the same boxes in both directions leave room for their words.
  const doors = (b, twin) => {
    const cx = (b.x + b.width / 2) / CELL, cy = (b.y + b.height / 2) / CELL, out = [];
    for (const shift of [0, -2, 2, -4, 4, -6, 6]) {
      if (Math.abs(shift) * CELL <= b.height / 2 - 16) out.push([(b.x + b.width) / CELL, cy + shift, 0, Math.abs(shift) || twin], [b.x / CELL, cy + shift, 2, Math.abs(shift) || twin]);
      if (Math.abs(shift) * CELL <= b.width / 2 - 26) out.push([cx + shift, (b.y + b.height) / CELL, 1, (Math.abs(shift) || twin) + 3], [cx + shift, b.y / CELL, 3, (Math.abs(shift) || twin) + 3]);
    }
    return out.filter(([x, y]) => !used.has(`${x},${y}`));
  };
  const centre = (id) => { const b = boxes.get(id); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const reach = (e) => { const a = centre(e.a), b = centre(e.b); return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]); };
  const taken = [...boxes.values()].map((b) => [b.x - 4, b.y - 4, b.x + b.width + 4, b.y + b.height + 4]);
  const edges = [], labels = [];
  for (const e of lines.slice().sort((a, b) => (roleOf(b) === "path") - (roleOf(a) === "path") || reach(a) - reach(b))) {
    const twin = lines.some((o) => o.a === e.b && o.b === e.a) ? 90 : 0;
    const goal = new Map(doors(boxes.get(e.b), twin).map(([x, y, side, cost]) => [(y + STEP[side][1]) * W + x + STEP[side][0], [x, y, side, cost]]));
    const best = new Map(), from = new Map(), heap = [], box = boxes.get(e.b);
    const near = [box.x / CELL - 1, box.y / CELL - 1, (box.x + box.width) / CELL + 1, (box.y + box.height) / CELL + 1];
    const ahead = (cell) => { const x = cell % W, y = (cell - x) / W; return Math.max(0, near[0] - x, x - near[2]) + Math.max(0, near[1] - y, y - near[3]); };
    const push = (cost, cell, dir) => { heap.push([cost + ahead(cell), cell, dir, cost]); let i = heap.length - 1; while (i) { const up = (i - 1) >> 1; if (heap[up][0] <= heap[i][0]) break; [heap[up], heap[i]] = [heap[i], heap[up]]; i = up; } };
    const pop = () => { const top = heap[0], end = heap.pop(); if (heap.length) { heap[0] = end; let i = 0; for (;;) { let low = i; for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k][0] < heap[low][0]) low = k; if (low === i) break; [heap[low], heap[i]] = [heap[i], heap[low]]; i = low; } } return top; };
    for (const [x, y, side, cost] of doors(boxes.get(e.a), twin)) {
      const cell = (y + STEP[side][1]) * W + x + STEP[side][0], key = cell * 4 + side;
      if ((best.get(key) ?? Infinity) > cost) { best.set(key, cost); from.set(key, [x, y]); push(cost, cell, side); }
    }
    let end;
    while (heap.length) {
      const [, cell, dir, cost] = pop(), key = cell * 4 + dir;
      if (cost > best.get(key)) continue;
      const door = goal.get(cell);
      if (door && (door[2] + 2) % 4 === dir) { end = [key, door]; break; }
      const x = cell % W, y = (cell - x) / W;
      for (let turn = 0; turn < 4; turn += 1) {
        if ((turn + 2) % 4 === dir) continue;
        const nx = x + STEP[turn][0], ny = y + STEP[turn][1];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const to = ny * W + nx;
        if (wall[to] === 2) continue;
        const flat = turn % 2 === 0, same = flat ? across : down, other = flat ? down : across;
        const beside = flat ? same[to - W] || same[to + W] : same[to - 1] || same[to + 1];
        const price = cost + 1 + (turn === dir ? 0 : 7) + (same[to] ? 60 : 0) + (beside ? 4 : 0) + (other[to] ? 9 : 0) + (wall[to] ? 1.5 : 0) + (goal.has(to) ? goal.get(to)[3] : 0) + (twin && flat && same[to - 2 * W] | same[to + 2 * W] ? 6 : 0);
        const next = to * 4 + turn;
        if (price < (best.get(next) ?? Infinity)) { best.set(next, price); from.set(next, key); push(price, to, turn); }
      }
    }
    if (!end) continue;
    const [last, door] = end, way = [[door[0], door[1]]];
    let at = last;
    while (typeof at === 'number') { const cell = at >> 2; way.push([cell % W, Math.floor(cell / W)]); (at & 1 ? down : across)[cell] = 1; at = from.get(at); }
    way.push(at); way.reverse();
    used.add(`${way[0]}`); used.add(`${door[0]},${door[1]}`);
    const points = way.filter((p, i) => !i || i === way.length - 1 || (p[0] - way[i - 1][0]) * (way[i + 1][1] - p[1]) !== (p[1] - way[i - 1][1]) * (way[i + 1][0] - p[0])).map(([x, y]) => ({ x: x * CELL, y: y * CELL }));
    edges.push({ id: e.id, points, sections: [{ startPoint: points[0], bendPoints: points.slice(1, -1), endPoint: points[points.length - 1] }] });
  }
  // Words of a line stand beside it, where they cover no box, no other words and no line.
  const strips = edges.flatMap((e) => e.points.slice(1).map((b, i) => { const a = e.points[i]; return { e, t: [Math.min(a.x, b.x) - 5, Math.min(a.y, b.y) - 5, Math.max(a.x, b.x) + 5, Math.max(a.y, b.y) + 5] }; }));
  const overlap = (x, y, w, h, t) => Math.max(0, Math.min(x + w, t[2]) - Math.max(x, t[0])) * Math.max(0, Math.min(y + h, t[3]) - Math.max(y, t[1]));
  for (const one of edges.slice().sort((a, b) => a.points.length - b.points.length)) {
    const line = lines.find((e) => e.id === one.id), text = line.links[0].labels?.[0];
    if (!text) continue;
    const parts = one.points.slice(1).map((b, i) => ({ a: one.points[i], b, long: Math.abs(b.x - one.points[i].x) + Math.abs(b.y - one.points[i].y) })).sort((p, q) => q.long - p.long);
    let choice;
    for (const part of parts) for (const share of [0.5, 0.3, 0.7, 0.15, 0.85]) for (const side of [-1, 1]) {
      const flat = part.a.y === part.b.y, room = flat ? Math.max(104, part.long - 24) : 136;
      const rows = [''];
      for (const word of text.split(' ')) { const tried = `${rows[rows.length - 1]} ${word}`.trim(); if (rows[rows.length - 1] && textW(tried, 16) > room) rows.push(word); else rows[rows.length - 1] = tried; }
      const w = Math.max(...rows.map((row) => textW(row, 16))) + 4, h = rows.length * 19;
      const px = part.a.x + (part.b.x - part.a.x) * share, py = part.a.y + (part.b.y - part.a.y) * share;
      const x = flat ? px - w / 2 : side < 0 ? px - w - 10 : px + 10, y = flat ? (side < 0 ? py - h - 7 : py + 8) : py - h / 2;
      const over = taken.reduce((sum, t) => sum + overlap(x, y, w, h, t), 0) * 10 + strips.reduce((sum, s) => sum + overlap(x, y, w, h, s.t), 0) * 6;
      const score = over + (part === parts[0] ? 0 : 30) + Math.abs(share - 0.5) * 20 + (side > 0 === flat ? 8 : 0) + (flat ? 0 : Math.max(0, h - part.long + 10) * 4) + (x < 4 || y < 4 || x + w > width - 4 ? 400 : 0);
      if (!choice || score < choice.score) choice = { score, x, y, w, h, rows, flat, side, role: roleOf(line) };
    }
    taken.push([choice.x, choice.y, choice.x + choice.w, choice.y + choice.h]);
    labels.push(choice);
  }
  return { edges, labels };
}

/** Motion. The map moves as one finished picture, so nothing is laid out or painted again while it moves. */
const STILL = matchMedia('(prefers-reduced-motion: reduce)');
let moving;
function move(frames, duration, easing, fill = 'none') {
  moving?.cancel();
  if (STILL.matches) return Promise.resolve();
  moving = svg.animate(frames, { duration, easing, fill });
  return moving.finished.catch(() => {});
}
const EASE = 'cubic-bezier(.2, .8, .2, 1)';
/** From one position of the map to another: the new one is drawn at once, and the picture travels there. */
function glide(from, to) {
  const k = from.k / to.k;
  return move([{ transformOrigin: '0 0', transform: `translate(${from.x - to.x * k}px, ${from.y - to.y * k}px) scale(${k})`, opacity: getComputedStyle(svg).opacity }, { transformOrigin: '0 0', transform: 'none', opacity: 1 }], 300, EASE);
}
/** Out of one page: toward the pressed card when going in, away when going back. */
let turn = { point: '50% 50%', way: 0 };
function leave(card, way) {
  const { x, y, k } = state.t;
  turn = { way, point: card ? `${x + (card.x + card.width / 2) * k}px ${y + (card.y + card.height / 2) * k}px` : '50% 50%' };
  const transformOrigin = turn.point;
  return move([{ transformOrigin, opacity: 1, transform: 'none' }, { transformOrigin, opacity: 0, transform: `scale(${1 + way * .1})` }], 110, 'ease-in', 'forwards');
}
/** Into the next page, which settles at its size. */
function arrive() {
  const transformOrigin = turn.point;
  return move([{ transformOrigin, opacity: 0, transform: `scale(${1 - turn.way * .05})` }, { transformOrigin, opacity: 1, transform: 'none' }], 200, EASE);
}
/** The first pages are drawn in memory while nobody presses anything, so the first press is as quick as the others. */
const idle = window.requestIdleCallback || ((run) => setTimeout(run, 200));
async function rehearse(items) {
  if (!items.length) return;
  await layout(buildView(items[0])).catch(() => {});
  idle(() => rehearse(items.slice(1)));
}
setTimeout(() => idle(() => rehearse(visibleKids('root').filter(drillable).slice(0, 6))), 900);
