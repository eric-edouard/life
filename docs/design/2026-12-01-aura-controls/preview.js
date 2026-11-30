// The comparison changes only the draft values. The library owns the layers and their drawing.
import { auraStyle, render as EdgeView } from "../system/Edge/EdgeView.js";

export const edge = mode => EdgeView({state:mode});
export function paint(phone, s) {
  const edge = phone.querySelector(".edge");
  edge.hidden = !s.on;
  edge.toggleAttribute("data-aura", s.on);
  if (s.on) edge.style.cssText = auraStyle(s.mode, s.draft);
}
