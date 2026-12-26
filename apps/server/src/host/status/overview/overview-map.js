import { h, iconOf, keyed, svg } from "./overview-draw.js";

// The map: what comes in on the left, this PC in the middle, what Life does with it on the right. Every word and state is
// the host's; the lines only say the same thing again (whole, stopped short, dotted), so a screen reader skips them.

/** @typedef {import("../../../wire/overview").Overview} Overview */
/** @typedef {import("../../../wire/overview").OverviewNode} OverviewNode */
/** @typedef {{ node: OverviewNode, isSource: boolean }} Placed */

/** How long one arrival takes, in and on to Memory; how much of that is the way in. */
const ARRIVAL_MS = 2600;
const WAY_IN = 0.55;
/** The share of a line a dot trails. */
const TAIL = 0.16;
const GAP = 10;

const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** @param {string} name @param {string} line */
const spoken = (name, line) => (line === "" ? name : `${name}, ${line}`);

/** Whether `id` opens over what Life does: what comes in, and the computer itself. @param {Overview} overview @param {string | undefined} id */
const isOnTheIn = (overview, id) =>
  id !== undefined &&
  (id === overview.computer.id || overview.sources.some((n) => n.id === id));

/** @param {(id: string) => void} pick */
export function createMap(pick) {
  const lines = svg("svg", { "aria-hidden": "true", class: "lines" });
  const left = h("ul", { "aria-label": "What comes in", class: "side in" });
  const right = h("ul", { "aria-label": "What Life does", class: "side out" });
  const mark = h("div", { class: "mark" }, h("span", { class: "l" }));
  const hubName = h("span", {});
  const hub = h(
    "button",
    { class: "hub", click: () => pick(hub.dataset.node ?? ""), type: "button" },
    mark,
    hubName
  );
  const el = h("div", { class: "map" }, lines, left, hub, right);
  /** @type {Overview | undefined} */
  let shown;
  /** @type {string | undefined} */
  let selected;
  /** @type {string | undefined} */
  let hovered;
  let isOpened = false;

  /** @param {Placed} placed */
  function row({ isSource, node }) {
    const words = h("span", { class: "line" }, node.line);
    const name = h("span", { class: "name" }, node.name);
    const button = h(
      "button",
      {
        "aria-label": `${spoken(node.name, node.line)}. ${node.status}`,
        blur: () => light(undefined),
        class: "node",
        click: () => pick(node.id),
        "data-health": node.health,
        "data-node": node.id,
        focus: () => light(node.id),
        mouseenter: () => light(node.id),
        mouseleave: () => light(undefined),
        type: "button",
      },
      h("span", { class: "icon" }, iconOf(node.icon, 20)),
      ...(isSource
        ? [name, words]
        : [h("span", { class: "two" }, name, words)]),
      h("span", { class: "port" })
    );
    return h("li", {}, button);
  }

  /** @param {string | undefined} id */
  function light(id) {
    hovered = id;
    trace();
  }

  /** @param {string} id @returns {HTMLElement | null} */
  const buttonOf = (id) => el.querySelector(`[data-node="${CSS.escape(id)}"]`);

  /** The line between a node's port and this PC, the way things move. @param {string} id @param {boolean} isSource */
  function pathOf(id, isSource) {
    const port = buttonOf(id)?.querySelector(".port")?.getBoundingClientRect();
    const middle = mark.getBoundingClientRect();
    const from = el.getBoundingClientRect();
    if (!port || port.width === 0 || middle.width === 0) {
      return undefined;
    }
    const y = port.y + port.height / 2 - from.y;
    const at = port.x + port.width / 2 - from.x + (isSource ? GAP : -GAP);
    const edge = (isSource ? middle.left : middle.right) - from.x;
    const hubY = middle.y + middle.height / 2 - from.y;
    const mid = (at + edge) / 2;
    return isSource
      ? `M${at} ${y}C${mid} ${y} ${mid} ${hubY} ${edge} ${hubY}`
      : `M${edge} ${hubY}C${mid} ${hubY} ${mid} ${y} ${at} ${y}`;
  }

  function trace() {
    if (!shown) {
      return;
    }
    const isSourceOpen = isOnTheIn(shown, selected);
    const all = [
      ...shown.sources.map((node) => ({ isSource: true, node })),
      ...shown.life.map((node) => ({ isSource: false, node })),
    ];
    /** @type {Map<string, SVGPathElement>} */
    const existing = new Map();
    for (const old of lines.querySelectorAll(".flow")) {
      const flow = /** @type {SVGPathElement} */ (old);
      if (flow.dataset.flow !== undefined) {
        existing.set(flow.dataset.flow, flow);
      }
    }
    const kept = new Set();
    const added = [];
    for (const [index, { isSource, node }] of all.entries()) {
      const d = pathOf(node.id, isSource);
      const isCovered = selected !== undefined && isSource !== isSourceOpen;
      if (d === undefined || isCovered) {
        continue;
      }
      const isLit = node.id === selected || node.id === hovered;
      const weight = 1.2 + Math.min(1.8, Math.log10(node.arrived + 1) * 0.6);
      const isStopped = node.health === "broken";
      const isOff = node.health === "off";
      let path = existing.get(node.id);
      const isNew = path === undefined;
      if (!path) {
        path = /** @type {SVGPathElement} */ (
          svg("path", { class: "flow", "data-flow": node.id })
        );
        added.push(path);
      }
      kept.add(node.id);
      path.setAttribute("d", d);
      path.dataset.health = node.health;
      path.setAttribute("stroke-width", String(isLit ? weight + 0.6 : weight));
      // A stopped line ends short of this PC.
      if (isStopped) {
        path.setAttribute("pathLength", "1");
        path.setAttribute("stroke-dasharray", "0.34 1");
      } else if (isOff) {
        path.removeAttribute("pathLength");
        path.setAttribute("stroke-dasharray", "1 6");
      } else {
        path.removeAttribute("pathLength");
        path.removeAttribute("stroke-dasharray");
      }
      path.style.opacity = String(
        isStopped || isLit
          ? 0.9
          : selected !== undefined
            ? 0.07
            : isOff
              ? 0.22
              : 0.2
      );
      if (isNew && !isOpened && !isStill()) {
        // Out of this PC, once.
        const length = isStopped ? 1 : path.getTotalLength();
        if (!isOff && !isStopped) {
          path.animate(
            [
              {
                strokeDasharray: `${length} ${length}`,
                strokeDashoffset: isSource ? -length : length,
              },
              { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 },
            ],
            {
              delay: index * 25,
              duration: 900,
              easing: "cubic-bezier(0.3, 0, 0.1, 1)",
              fill: "backwards",
            }
          );
        } else {
          path.animate([{ opacity: 0 }, {}], {
            delay: index * 25,
            duration: 900,
            fill: "backwards",
          });
        }
      }
    }
    for (const [id, old] of existing) {
      if (!kept.has(id)) {
        old.remove();
      }
    }
    if (added.length > 0) {
      lines.prepend(...added);
    }
    isOpened = true;
  }

  /** One dot along `d`, its tail behind it. @param {string} d @param {number} delay @param {number} duration */
  function travel(d, delay, duration) {
    const tail = svg("path", { class: "tail", d });
    const length = /** @type {SVGPathElement} */ (tail).getTotalLength();
    const long = length * TAIL;
    tail.style.strokeDasharray = `${long} ${length * 2}`;
    const head = svg("circle", { class: "head", r: 4 });
    head.style.offsetPath = `path("${d}")`;
    lines.append(tail, head);
    const timing = {
      delay,
      duration,
      easing: "ease-in-out",
      fill: /** @type {const} */ ("both"),
    };
    const faded = [
      { offset: 0, opacity: 0 },
      { offset: 0.1, opacity: 1 },
      { offset: 0.9, opacity: 1 },
      { offset: 1, opacity: 0 },
    ];
    tail.animate(
      [{ strokeDashoffset: long }, { strokeDashoffset: long - length }],
      timing
    );
    head.animate(
      [{ offsetDistance: "0%" }, { offsetDistance: "100%" }],
      timing
    );
    tail.animate(faded, { ...timing, easing: "linear" });
    head.animate(faded, { ...timing, easing: "linear" }).onfinish = () => {
      tail.remove();
      head.remove();
    };
  }

  new ResizeObserver(trace).observe(el);
  // The rows' own width is only right in the page's font.
  void document.fonts.ready.then(trace);

  return {
    /** Something really arrived from `id`: a dot goes in, then on to Memory. @param {string} id */
    arrive(id) {
      const into = pathOf(id, true);
      if (into === undefined || isStill()) {
        return;
      }
      travel(into, 0, ARRIVAL_MS * WAY_IN);
      const memory = shown?.life[0];
      const out =
        memory && selected === undefined ? pathOf(memory.id, false) : undefined;
      if (out !== undefined) {
        travel(out, ARRIVAL_MS * WAY_IN, ARRIVAL_MS * (1 - WAY_IN));
      }
    },
    buttonOf,
    /** @param {Overview} overview @param {string | undefined} open */
    draw(overview, open) {
      shown = overview;
      selected = open;
      const isSourceOpen = isOnTheIn(overview, open);
      const { computer } = overview;
      hubName.textContent = computer.name;
      hub.dataset.node = computer.id;
      hub.setAttribute(
        "aria-label",
        `${spoken(computer.name, computer.line)}. ${computer.status}`
      );
      hub.setAttribute("aria-expanded", String(computer.id === open));
      const isLifeOpen = overview.life.some((n) => n.id === open);
      for (const [side, nodes, isSource, isCovered] of /** @type {const} */ ([
        [left, overview.sources, true, isLifeOpen],
        [right, overview.life, false, isSourceOpen],
      ])) {
        keyed(
          side,
          nodes.map((node) => ({ isSource, node })),
          ({ node }) => node.id,
          row,
          // What a row shows, so nothing else he can't see draws it again.
          ({ node }) => [
            node.name,
            node.line,
            node.status,
            node.health,
            node.icon,
          ]
        );
        // The open panel stands there: nothing under it can be reached.
        side.inert = isCovered;
        for (const [index, node] of nodes.entries()) {
          const item = /** @type {HTMLElement} */ (side.children[index]);
          item.classList.toggle(
            "apart",
            index > 0 && nodes[index - 1]?.group !== node.group
          );
          item.firstElementChild?.setAttribute(
            "aria-expanded",
            String(node.id === open)
          );
        }
      }
      el.classList.toggle("open-in", isSourceOpen);
      el.classList.toggle("open-out", isLifeOpen);
      trace();
    },
    el,
  };
}

export default null;
