import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ShownKindState, ShownKinds } from "../apps/design/src/catalog";
import shownKinds from "../docs/design/shown-kinds.json";
import { notBuiltIdOf, ROWS } from "./parity";
import { SHOWN_KINDS, shownKindOf } from "./shown-kinds";

// docs/design/shown-kinds.json holds one entry per shown kind, and maps each design state of app v4 to the parity board
// row of its scene: the board's rows are the side panel's buttons (`panelOf`), so every button must be a state's scene
// or left out with why.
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
const rowOf = (scene: string[]) =>
  ROWS.find((r) => r.proto.join() === scene.join())?.id ??
  (scene.length === 1 ? notBuiltIdOf(scene[0] as string) : undefined);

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
  const rows = new Set(states.map((s) => s.parityRow));
  const used = new Set([
    ...states.flatMap((s) => s.scene ?? []),
    ...Object.keys(shown.leftOut),
    // A state drawn elsewhere (the Glow page's edge) names its scene's row alone.
    ...panel.filter((s) => rows.has(notBuiltIdOf(s))),
  ]);
  expect(panel.filter((s) => !used.has(s))).toEqual([]);
});

test("each state's parity row is its scene's", () => {
  const boardRows = new Set(panel.map(notBuiltIdOf));
  for (const s of states) {
    if (s.scene) {
      expect([s.name, s.parityRow]).toEqual([s.name, rowOf(s.scene) ?? null]);
    } else if (s.parityRow) {
      expect(boardRows).toContain(s.parityRow);
    }
  }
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
