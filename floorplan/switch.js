// The switch between the maps, and the links from a box or file to the same thing on the other maps.
(() => {
  const map = window.Floorplan;
  const links = window.LIFE_MAP_LINKS;
  if (!map || !links) return;
  const shared = new Set(links.shared);
  const others = links.maps.filter((other) => other.id !== links.here);

  const style = document.createElement("style");
  style.textContent = `
.life-switch { display: inline-flex; flex: none; gap: 2px; padding: 3px; margin-left: 14px; border-radius: 999px; background: rgba(var(--ink), .07); }
.life-switch a, .life-switch b { padding: 6px 13px; border-radius: 999px; font-size: 13px; font-weight: 500; text-decoration: none; color: var(--text-2, inherit); cursor: pointer; white-space: nowrap; }
.life-switch b { background: rgba(var(--ink), .13); color: var(--text); cursor: default; }
.life-switch a:hover { color: var(--text); }
.life-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.life-links a { text-decoration: none; }
.life-code { display: block; padding: 3px 0; font: 12px/1.5 var(--mono); color: var(--text-2); text-decoration: none; overflow-wrap: anywhere; }
.life-code:hover { color: var(--text); text-decoration: underline; }
@media (max-width: 760px) { .life-switch { margin-left: 0; } .life-switch a, .life-switch b { padding: 8px 9px; } }`;
  document.head.append(style);

  // A node opens as the view when it has something inside, else as a selected box in its parent's view.
  const address = (other, id) => `${other}.html#tour=0&v=${encodeURIComponent(`n:${id}`)}`;
  const fileAddress = (other, path) => `${other}.html#tour=0&s=${encodeURIComponent(`f:${path}`)}&reveal=1`;
  const matchOf = (item, other) => {
    for (let id = item; id; id = map.parentOf(id)) {
      if (other !== "how" && id.startsWith("f:") && shared.has(id.slice(2))) return fileAddress(other, id.slice(2));
      if (id.startsWith("n:") && links.to[other][id.slice(2)]) return address(other, links.to[other][id.slice(2)][0].id);
    }
    return `${other}.html#tour=0`;
  };
  const current = () => {
    const { selected, container } = map.state;
    if (typeof selected === "string" && /^[nf]:/u.test(selected)) return selected;
    return typeof container === "string" && container !== "root" ? container : "";
  };

  // Between boxes, only written connections show: file imports join nearly everything to everything.
  // Inside a box that holds files, imports are the connections, so they show. The filter menu can override this.
  let chosen;
  const holdsBoxes = (id) => id === "root" || map.children(id).some((child) => child.startsWith("n:"));
  Object.defineProperty(map.state.kinds, "import", {
    enumerable: true,
    get: () => chosen ?? !holdsBoxes(map.state.container),
    set: (value) => { chosen = value; },
  });

  const bar = document.createElement("nav");
  bar.className = "life-switch";
  bar.setAttribute("aria-label", "Map");
  bar.append(...links.maps.map(({ id, label }) => {
    const tab = document.createElement(id === links.here ? "b" : "a");
    tab.textContent = label;
    if (id === links.here) {
      tab.setAttribute("aria-current", "page");
      return tab;
    }
    tab.href = `${id}.html`;
    tab.title = `Open the same place on the ${label} map`;
    for (const event of ["pointerenter", "focus", "click"]) tab.addEventListener(event, () => { tab.href = matchOf(current(), id); });
    return tab;
  }));
  const header = document.querySelector("#hdr-ext")?.closest("header") ?? document.querySelector("#hdr-ext")?.parentElement;
  const brand = header?.querySelector("#brand, .brand, .logo") ?? header?.firstElementChild;
  if (brand) brand.after(bar); else document.body.prepend(bar);

  map.addPanelSection("item", (item) => {
    const id = typeof item === "string" ? item : item?.id;
    if (typeof id !== "string") return "";
    const section = (title, list) => list.length === 0 ? "" :
      `<div class="sec"><h3>${map.h(title)}</h3><div class="life-links">${list.map(([href, label]) => `<a class="btn soft" href="${map.hk(href)}">${map.h(label)}</a>`).join("")}</div></div>`;
    const box = id.startsWith("n:") ? id.slice(2) : "";
    const file = id.startsWith("f:") && shared.has(id.slice(2)) ? id.slice(2) : "";
    const flow = links.here === "how" && map.graph.flows.some((one) => one.id === box);
    const step = links.steps?.[box];
    const code = step?.code.map(({ path, onMap }) =>
      `<a class="life-code" href="${map.hk(onMap ? fileAddress("technical", path) : links.source + path)}">${map.h(path.split("/").slice(-2).join("/"))}</a>`) ?? [];
    return [
      flow ? `<div class="sec"><div class="life-links"><button class="btn soft" data-flow="${map.hk(box)}">Play an example</button></div></div>` : "",
      step?.see ? section("Explained further in", [[`#tour=0&v=${encodeURIComponent(`n:${step.see.id}`)}`, step.see.label]]) : "",
      code.length ? `<div class="sec"><h3>In the code</h3>${code.join("")}</div>` : "",
      ...others.map((other) => section(
        other.id === "how" ? "How it works" : `On the ${other.label} map`,
        (links.to[other.id][box] ?? []).map((target) => [address(other.id, target.id), target.label])
          .concat(file && other.id !== "how" ? [[fileAddress(other.id, file), "This file"]] : [])
      )),
    ].join("");
  });
  const start = () => {
    const params = new URLSearchParams(location.hash.slice(1));
    const item = params.get("s");
    // The first drawing still had the import lines, so the map is placed again, unless the address points at a box.
    map.render({ keepTransform: Boolean(item) });
    document.title = `Life: ${links.maps.find(({ id }) => id === links.here).label}`;
    map.refreshPanel();
    if (params.get("reveal") && item && map.exists(item)) map.reveal(item);
  };
  // A small map can be drawn before this script listens.
  if (map.state.layout) start(); else map.on("ready", start);
})();
