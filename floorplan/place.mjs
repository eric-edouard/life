// Places the steps of a "How it works" page on a grid: joined steps side by side, reading from the top left, few crossings.
// A step can fix its own place with "at": [column, row]. The result is the same on every build.
const random = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const cross = (a, b, c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

export const placesOf = (page) => {
  const steps = page.steps, order = new Map(steps.map((step, index) => [step.id, index]));
  const lines = page.lines.map((line) => [order.get(line.from), order.get(line.to)]);
  const walk = page.walk.map(({ step }) => order.get(step));
  const next = new Set(walk.slice(1).map((step, index) => `${walk[index]}>${step}`));
  const columns = steps.length > 8 ? 5 : 4, rows = Math.ceil(steps.length / columns);
  const slots = Array.from({ length: columns * rows }, (_, index) => [index % columns, Math.floor(index / columns)]);
  const costOf = (at) => {
    const taken = new Map(at.map((slot, step) => [slot, step]).filter(([, step]) => step < steps.length));
    const xy = (step) => slots[at[step]];
    let cost = 1.5 * (xy(walk[0])[0] + xy(walk[0])[1] * 3);
    lines.forEach(([from, to], index) => {
      const a = xy(from), b = xy(to), dx = b[0] - a[0], dy = b[1] - a[1];
      let one = dy === 0 && dx === 1 ? 0 : dx === 0 && dy === 1 ? 0.8 : Math.abs(dx) + 1.4 * Math.abs(dy) + (dx < 0 ? 1.2 : 0) + (dy < 0 ? 1.5 : 0) + 0.8;
      if (dy === 0) for (let c = Math.min(a[0], b[0]) + 1; c < Math.max(a[0], b[0]); c += 1) if (taken.has(a[1] * columns + c)) one += 2.5;
      if (dx === 0) for (let r = Math.min(a[1], b[1]) + 1; r < Math.max(a[1], b[1]); r += 1) if (taken.has(r * columns + a[0])) one += 2.5;
      cost += one * (next.has(`${from}>${to}`) ? 1.8 : 1);
      for (let other = index + 1; other < lines.length; other += 1) {
        const [c, d] = lines[other];
        if (c !== from && c !== to && d !== from && d !== to && cross(a, b, xy(c), xy(d))) cost += 3;
      }
    });
    for (let index = 1; index < walk.length; index += 1) if (xy(walk[index])[1] < xy(walk[index - 1])[1]) cost += 3;
    steps.forEach((step, index) => { if (step.at && (xy(index)[0] !== step.at[0] || xy(index)[1] !== step.at[1])) cost += 50; });
    return cost;
  };
  let best, bestCost = Infinity;
  for (let start = 0; start < 6; start += 1) {
    const roll = random(start * 7919 + steps.length);
    const at = slots.map((_, index) => index);
    let cost = costOf(at);
    for (let heat = 4; heat > 0.03; heat *= 0.9992) {
      const i = Math.floor(roll() * steps.length), j = Math.floor(roll() * at.length);
      if (i === j) continue;
      [at[i], at[j]] = [at[j], at[i]];
      const now = costOf(at);
      if (now <= cost || roll() < Math.exp((cost - now) / heat)) cost = now;
      else [at[i], at[j]] = [at[j], at[i]];
      if (cost < bestCost) { bestCost = cost; best = at.slice(); }
    }
  }
  return Object.fromEntries(steps.map((step, index) => [`${page.id}.${step.id}`, slots[best[index]]]));
};
