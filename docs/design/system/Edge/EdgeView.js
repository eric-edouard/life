// EdgeView (Edge/EdgeView.swift): the ring round the screen. At rest two soft lights turn over a faint ring; while he
// speaks they run faster over a pool of light; while Life works the ring swells blue; with no Mac it stands still.
// Props: `state` (`rest`, `speaking`, `working`, `still`), optional saved `aura` (AuraSetting), and `landed` for one answer arriving. Its container is positioned; `--r` is its corner radius.
const CLASS = { rest: "s-rest", speaking: "s-listen", still: "s-rest s-still", working: "s-work" };
const LAYERS = '<i class="base"></i><i class="ai"></i><i class="t1"></i><i class="t2"></i><i class="up"></i><i class="down"></i><i class="arc"></i><i class="pool"></i>';

export const colours = [["Life blue","ai"],["Cream","fg"],["Rose","aura-rose"],["Amber","aura-amber"],["Sand","aura-sand"],["Sage","aura-sage"],["Teal","aura-teal"],["Sky","aura-sky"],["Orchid","aura-orchid"],["Silver","aura-silver"]];

// Only brand tokens and numbers enter CSS. Updating the variables keeps the running layers and their phases.
export function auraStyle(state, aura) {
  const now = aura.states[state];
  const token = colours[aura.colour]?.[1] ?? "ai";
  const ink = (s) => `color-mix(in srgb,var(--fg),var(--${token}) ${Number(s.colour) * 100}%)`;
  const work = state === "working";
  const values = {
    calm: ink(work ? aura.states.rest : now), work: ink(aura.states.working), pool: ink(now),
    blur: `${Number(now.blur)}px`, glow: `${Number(now.glow)}px`, line: `${Number(aura.line.width)}px`,
    "glow-opacity": Number(aura.glowOpacity), "line-opacity": Number(aura.line.opacity),
    "pool-radius": `${Number(aura.poolRadius)}px`, "pool-opacity": Number(now.pool),
    "calm-opacity": work ? 0 : aura.rings.calm * now.brightness,
    "work-opacity": work ? Number(aura.rings.work) : 0,
    "swell-opacity": work ? Number(now.brightness) : 0,
    play: state === "still" || now.speed === 0 ? "paused" : "running",
    swell: `${7.6 / (Number(now.speed) || 1)}s`,
  };
  for (const [i, light] of [...aura.lights, aura.arc].entries()) {
    const arc = i === 2;
    const tint = arc ? values.work : values.calm;
    values[`gradient${i}`] = `conic-gradient(from var(--a${i + 1}),transparent 0deg,color-mix(in srgb,${tint} ${Math.min(1, now.brightness * light.gain) * 100}%,transparent) ${light.peak * 360}deg,transparent ${light.end * 360}deg,transparent 360deg)`;
    values[`opacity${i}`] = arc === work ? light.opacity * (arc ? 1 : now.lights) : 0;
    values[`period${i}`] = `${light.seconds / (Number(now.speed) || 1)}s`;
    values[`direction${i}`] = light.clockwise ? "normal" : "reverse";
  }
  return Object.entries(values).map(([k,v]) => `--halo-${k}:${v}`).join(";");
}

export function render({ state = "rest", aura, landed = false } = {}) {
  const name = Object.hasOwn(CLASS, state) ? state : "rest";
  const style = aura ? ` data-aura style="${auraStyle(name, aura)}"` : "";
  return `<div class="edge ${CLASS[name]}${landed ? " landed" : ""}"${style} aria-hidden="true"><div class="gw">${LAYERS}</div><div class="cr">${LAYERS}</div></div>`;
}
