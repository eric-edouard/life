import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ShownKindState, ShownKinds } from "../apps/design/src/catalog";
import shownKinds from "../docs/design/shown-kinds.json";
import { SHOWN_KINDS, shownKindOf } from "./shown-kinds";

// docs/design/shown-kinds.json holds one entry per shown kind, and maps each design state of app v4 to the side panel's
// button of its scene (`panelOf`), so every button must be a state's scene or left out with why.
const PROTO = readFileSync(
  join(
    import.meta.dir,
    "../docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html"
  ),
  "utf8"
);
const side = PROTO.slice(
  PROTO.indexOf('<aside class="side">'),
  PROTO.indexOf("</aside>")
);
const BUTTON = /<button\b([^>]*)>/g;
const ID = /\bid="([^"]+)"/;
const DATA = /\b(data-[\w-]+)="([^"]*)"/;
/** As `panelOf` names a button: its id, else its first data- attribute (`panelOf` runs inside the page, so it can share no code). */
const selectorOf = (attrs: string) => {
  const id = ID.exec(attrs)?.[1];
  if (id) {
    return `#${id}`;
  }
  const data = DATA.exec(attrs);
  return data ? `[${data[1]}="${data[2]}"]` : "";
};
const panel = [...side.matchAll(BUTTON)]
  .map(([, attrs = ""]) => selectorOf(attrs))
  .filter(Boolean);
const shown = shownKinds as ShownKinds;
/** What a state waits on, when it is not yet in the app. */
const PLANNED = /^(next|waiting on \w+)$/;
const states: ShownKindState[] = [
  ...Object.values(shown.entries).flatMap((e) => e.states ?? []),
  ...shown.scenes,
];
test("every shown kind has an entry, and every entry is a shown kind", () => {
  const kinds = Object.entries(SHOWN_KINDS).flatMap(([list, ks]) =>
    ks.map((k) => shownKindOf(list, k))
  );
  const entries = Object.keys(shown.entries);
  expect({
    missing: kinds.filter((k) => !entries.includes(k)),
    stale: entries.filter((k) => !kinds.includes(k)),
  }).toEqual({ missing: [], stale: [] });
});

test("every side-panel scene is a state's or left out with why", () => {
  const used = new Set([
    ...states.flatMap((s) => s.scene ?? []),
    ...Object.keys(shown.leftOut),
  ]);
  expect(panel.filter((s) => !used.has(s))).toEqual([]);
});

test("each scene is the prototype's, and what a state waits on is planned, never In the app", () => {
  for (const s of states) {
    for (const click of s.scene?.slice(0, 1) ?? []) {
      expect(panel).toContain(click);
    }
    expect(s.planned ?? "next").toMatch(PLANNED);
  }
});

test("each page a state draws is a file of docs/design", () => {
  for (const s of states) {
    const path = s.page?.split("#")[0];
    if (path) {
      expect([
        s.name,
        existsSync(join(import.meta.dir, "../docs/design", path)),
      ]).toEqual([s.name, true]);
    }
  }
});
