// EdgeView (Edge/EdgeView.swift): the ring round the screen. At rest two soft lights turn over a faint ring; while he
// speaks they run faster over a pool of light; while Life works the ring swells blue; with no Mac it stands still.
// Props: `state` (`rest`, `speaking`, `working`, `still`). Its container is positioned; `--r` is its corner radius.
// Inputs: state
// States: state.rest, state.speaking, state.working, state.still
const CLASS = { rest: "s-rest", speaking: "s-listen", still: "s-rest s-still", working: "s-work" };
const LAYERS = '<i class="base"></i><i class="ai"></i><i class="t1"></i><i class="t2"></i><i class="up"></i><i class="down"></i><i class="arc"></i><i class="pool"></i>';

export function render({ state = "rest" } = {}) {
  return `<div class="edge ${CLASS[state] ?? CLASS.rest}" aria-hidden="true"><div class="gw">${LAYERS}</div><div class="cr">${LAYERS}</div></div>`;
}
