/**
 * What a drawn card shows wrong, read from the laid-out page: words cut by a box, words over other words, content wider
 * than the card, a script that failed. Runs inside the page (`visual-command.ts` sends its source), so it uses nothing
 * from this file's scope. Only what can be seen counts: words behind an opaque panel, in a closed one or cut with an
 * ellipsis are the drawing's own choice.
 */
export function findingsIn(doc: Document): string[] {
  const found: string[] = [];
  const root = doc.querySelector<HTMLElement>("#life-visual-root");
  if (!root) {
    return ["its script removed the whole card"];
  }
  const quote = (s: string) =>
    `"${s.trim().split(/\s+/).slice(0, 8).join(" ")}"`;
  const parentsOf = (e: Element) => {
    const all: Element[] = [];
    for (let p: Element | null = e; p && p !== root; p = p.parentElement) {
      all.push(p);
    }
    return all;
  };
  const isPainted = (e: Element) =>
    parentsOf(e).every((p) => {
      const s = getComputedStyle(p);
      return s.visibility !== "hidden" && Number(s.opacity) > 0.05;
    });
  const isOpaque = (e: Element) => {
    const color = getComputedStyle(e).backgroundColor;
    const alpha = /(?:,|\/)\s*([\d.]+)\)$/.exec(
      color.startsWith("rgb(") ? "" : color
    );
    return color !== "transparent" && (!alpha || Number(alpha[1]) > 0.9);
  };

  const card = root.getBoundingClientRect();
  if (root.scrollWidth > root.clientWidth + 1) {
    const widest = [...root.querySelectorAll("*")]
      .filter((e) => isPainted(e))
      .sort(
        (a, b) =>
          b.getBoundingClientRect().right - a.getBoundingClientRect().right
      )[0];
    found.push(
      `scrolls sideways: content is ${root.scrollWidth} wide in a ${root.clientWidth} card${widest ? `, widest is <${widest.localName}> ${quote(widest.textContent)}` : ""}`
    );
  }

  const lines: { box: DOMRect; element: Element; text: string }[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const element = node.parentElement;
    const text = node.textContent ?? "";
    if (
      !element ||
      !text.trim() ||
      element.closest("script,style,title,desc") ||
      !isPainted(element)
    ) {
      continue;
    }
    const range = doc.createRange();
    range.selectNodeContents(node);
    let isCut = false;
    for (const box of range.getClientRects()) {
      if (box.width < 1 || box.height < 1) {
        continue;
      }
      let isSeen = box.right > card.left && box.left < card.right;
      for (const p of parentsOf(element)) {
        const s = getComputedStyle(p);
        if (s.overflowX === "visible" && s.overflowY === "visible") {
          continue;
        }
        const clip = p.getBoundingClientRect();
        const cutX = Math.max(clip.left - box.left, box.right - clip.right);
        const cutY = Math.max(clip.top - box.top, box.bottom - clip.bottom);
        if (cutX >= box.width - 1 || cutY >= box.height - 1) {
          isSeen = false;
          break;
        }
        const hides = (o: string) => o === "hidden" || o === "clip";
        isCut ||=
          (hides(s.overflowX) && s.textOverflow !== "ellipsis" && cutX > 2) ||
          (hides(s.overflowY) && cutY > box.height * 0.3);
      }
      if (isSeen) {
        lines.push({ box, element, text });
      }
    }
    if (isCut) {
      found.push(`words cut off: ${quote(text)}`);
    }
  }

  const collided = new Set<string>();
  for (const [i, a] of lines.entries()) {
    for (const b of lines.slice(i + 1)) {
      if (a.element === b.element) {
        continue;
      }
      const w =
        Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const h =
        Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      // Line boxes touch in tight type; half a line over another is words on words.
      if (w < 4 || h < Math.min(a.box.height, b.box.height) * 0.5) {
        continue;
      }
      // Front to back where they meet: an opaque panel between the two hides the one behind.
      const stack = doc.elementsFromPoint(
        Math.max(a.box.left, b.box.left) + w / 2,
        Math.max(a.box.top, b.box.top) + h / 2
      );
      const isHidden = (e: Element) =>
        stack
          .slice(0, Math.max(0, stack.indexOf(e)))
          .some((x) => !x.contains(e) && isOpaque(x));
      if (isHidden(a.element) || isHidden(b.element)) {
        continue;
      }
      collided.add(`words over words: ${quote(a.text)} and ${quote(b.text)}`);
    }
  }
  found.push(...collided);

  const errors = doc.documentElement.dataset.lifeErrors;
  if (errors !== undefined) {
    found.push(`its script failed: ${errors}`);
  }
  return found;
}
