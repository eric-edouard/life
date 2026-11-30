import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ASK_KINDS, drawnAs, shownKindOf } from "./shown-kinds";

// Every kind of ask and answer the server can send the phone (`ASK_KINDS`, scripts/shown-kinds.ts) has a fixture the server
// wrote, a Kit decode and a view that draws it: or a line in `apps/lifelog/fixtures/ask-coverage.json` saying why not
// yet and where it is tracked. A kind drawn and decoded leaves the manifest (a stale line fails); a new kind fails
// until it is in one place or the other (`docs/research/2026-11-26-ask-coverage.md`).
const LIFELOG = "apps/lifelog";
const dir = (p: string) => readdirSync(p, { recursive: true }) as string[];
const text = (root: string, ext: string) =>
  dir(root)
    .filter((f) => f.endsWith(ext))
    .map((f) => readFileSync(join(root, f), "utf8"))
    .join("\n");
const fixtures = text(`${LIFELOG}/fixtures/wire/life`, ".json");
const kit = text(`${LIFELOG}/apps/ios/Kit/Sources`, ".swift");
// A kind is drawn only when a view of the app references it: the Debug catalog's labels never count.
const views = dir(`${LIFELOG}/apps/ios/Lifelog`)
  .filter((f) => f.endsWith(".swift") && !f.endsWith("Catalog.swift"))
  .map((f) => readFileSync(join(`${LIFELOG}/apps/ios/Lifelog`, f), "utf8"))
  .join("\n");
const camel = (k: string) =>
  k.replace(/[ :_-]+(.)/g, (_, c: string) => c.toUpperCase());
const word = (k: string) => new RegExp(`\\b${camel(k)}\\b`, "i");
const lacks = (list: string, k: string): string[] =>
  [
    fixtures.includes(`"${k}"`) || fixtures.includes(`"${k}":`)
      ? ""
      : "fixture",
    word(k).test(kit) || kit.includes(`"${k}"`) ? "" : "decode",
    drawnAs[shownKindOf(list, k)]?.test(views) ? "" : "view",
  ].filter(Boolean);

interface Entry {
  issue: number;
  kind: string;
  lacks: string[];
  reason: string;
}
const manifest: Entry[] = JSON.parse(
  readFileSync(`${LIFELOG}/fixtures/ask-coverage.json`, "utf8")
).notYetDrawn;

test("every ask kind is covered or listed in the manifest with its reason", () => {
  const missing: string[] = [];
  const stale: string[] = [];
  const listed = new Map(manifest.map((e) => [e.kind, e]));
  const seen = new Set<string>();
  for (const [list, kinds] of Object.entries(ASK_KINDS)) {
    for (const k of kinds) {
      seen.add(shownKindOf(list, k));
      const now = lacks(list, k);
      const entry = listed.get(shownKindOf(list, k));
      if (now.length && !entry) {
        missing.push(`${shownKindOf(list, k)} lacks ${now}`);
      }
      if (entry && entry.lacks.join() !== now.join()) {
        stale.push(
          `${shownKindOf(list, k)}: manifest says ${entry.lacks}, now ${now}`
        );
      }
    }
  }
  const gone = manifest.filter((e) => !seen.has(e.kind)).map((e) => e.kind);
  expect({ gone, missing, stale }).toEqual({
    gone: [],
    missing: [],
    stale: [],
  });
  for (const e of manifest) {
    expect(e.reason.length).toBeGreaterThan(0);
    expect(e.issue).toBeGreaterThan(0);
  }
});
