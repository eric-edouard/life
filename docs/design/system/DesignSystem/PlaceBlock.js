// PlaceBlock (DesignSystem/PlaceBlock.swift): somewhere to go, a tile whose tap opens Maps. Props: the `place` block.
// Inputs: address, name
import { esc } from "../parts.js";

export function render({ address, name }) {
  return `<a class="a-place" href="https://maps.apple.com/?q=${encodeURIComponent(`${name}, ${address}`)}" target="_blank" rel="noopener"><b>${esc(name)}</b><small>${esc(address)}</small><em>Maps</em></a>`;
}
