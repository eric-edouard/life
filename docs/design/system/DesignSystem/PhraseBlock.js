// PhraseBlock (DesignSystem/PhraseBlock.swift): words for someone in front of him, large in their language, his own under
// them, to say aloud or show full screen. Props: the `phrase` block (`text`, `lang`, `mine`, `to`).
// Inputs: lang, mine, text, to
import { esc, MARK } from "../parts.js";

export function render({ lang, mine, text }) {
  return `<div class="xsay"><div class="xsay-t" lang="${esc(lang)}">${esc(text)}</div><div class="xsay-m">${esc(mine)}</div><div class="xsay-k"><button type="button" class="xib" aria-label="Say it">${MARK.speak}</button><button type="button" class="xib" aria-label="Show it">${MARK.full}</button></div></div>`;
}
