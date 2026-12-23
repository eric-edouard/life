// The Product / Technical switch, and the link from a box or file to the same thing on the other map.
(() => {
  const map = window.Floorplan;
  const links = window.LIFE_MAP_LINKS;
  if (!map || !links) return;
  const shared = new Set(links.shared);
  const page = `${links.other}.html`;

  const style = document.createElement("style");
  style.textContent = `
.life-switch { display: inline-flex; gap: 2px; padding: 3px; margin-left: 14px; border-radius: 999px; background: rgba(var(--ink), .07); }
.life-switch a, .life-switch b { padding: 6px 13px; border-radius: 999px; font-size: 13px; font-weight: 500; text-decoration: none; color: var(--text-2, inherit); cursor: pointer; }
.life-switch b { background: rgba(var(--ink), .13); color: var(--text); cursor: default; }
.life-switch a:hover { color: var(--text); }
.life-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.life-links a { text-decoration: none; }`;
  document.head.append(style);

  // A node opens as the view when it has something inside, else as a selected box in its parent's view.
  const address = (id) => `${page}#tour=0&v=${encodeURIComponent(`n:${id}`)}`;
  const fileAddress = (path) => `${page}#tour=0&s=${encodeURIComponent(`f:${path}`)}&reveal=1`;
  const matchOf = (item) => {
    for (let id = item; id; id = map.parentOf(id)) {
      if (id.startsWith("f:") && shared.has(id.slice(2))) return fileAddress(id.slice(2));
      if (id.startsWith("n:") && links.to[id.slice(2)]) return address(links.to[id.slice(2)][0].id);
    }
    return `${page}#tour=0`;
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
  const go = document.createElement("a");
  go.textContent = links.otherLabel;
  go.href = page;
  go.title = `Open the same place on the ${links.otherLabel} map`;
  const aim = () => { go.href = matchOf(current()); };
  for (const event of ["pointerenter", "focus", "click"]) go.addEventListener(event, aim);
  const active = document.createElement("b");
  active.textContent = links.label;
  active.setAttribute("aria-current", "page");
  bar.append(...(links.here === "product" ? [active, go] : [go, active]));
  const header = document.querySelector("#hdr-ext")?.closest("header") ?? document.querySelector("#hdr-ext")?.parentElement;
  const brand = header?.querySelector("#brand, .brand, .logo") ?? header?.firstElementChild;
  if (brand) brand.after(bar); else document.body.prepend(bar);

  map.addPanelSection("item", (item) => {
    const id = typeof item === "string" ? item : item?.id;
    if (typeof id !== "string") return "";
    const targets = id.startsWith("n:") ? links.to[id.slice(2)] : undefined;
    const list = targets
      ? targets.map((t) => [address(t.id), t.label])
      : id.startsWith("f:") && shared.has(id.slice(2)) ? [[fileAddress(id.slice(2)), "This file"]] : [];
    if (list.length === 0) return "";
    return `<div class="sec"><h3>On the ${map.h(links.otherLabel)} map</h3><div class="life-links">${list.map(([href, label]) => `<a class="btn soft" href="${map.hk(href)}">${map.h(label)}</a>`).join("")}</div></div>`;
  });
  map.on("ready", () => {
    map.render();
    document.title = `Life: ${links.label} map`;
    map.refreshPanel();
    const params = new URLSearchParams(location.hash.slice(1));
    const item = params.get("s");
    if (params.get("reveal") && item && map.exists(item)) map.reveal(item);
  });
})();
