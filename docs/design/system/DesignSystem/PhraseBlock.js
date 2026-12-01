// PhraseBlock (DesignSystem/PhraseBlock.swift): words for someone in front of him, large in their language, his own under
// them, to say aloud or show full screen. Props: the `phrase` block (`text`, `lang`, `mine`, `to`).
import { uiCopy } from "../ui-copy.js";
import { esc, MARK } from "../parts.js";

export function render({ lang, mine, text }) {
  return `<div class="xsay"><div class="xsay-t" lang="${esc(lang)}">${esc(text)}</div><div class="xsay-m">${esc(mine)}</div><div class="xsay-k"><button type="button" class="xib" aria-label="${uiCopy.say}">${MARK.speak}</button><button type="button" class="xib" aria-label="${uiCopy.show}">${MARK.full}</button></div></div>`;
}
