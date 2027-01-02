import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isObject } from "@life/server/src/core/settings";
import { z } from "zod";

import {
  ASK_KINDS,
  drawnAs,
  foldedInto,
  readAppViews,
  shownKindOf,
} from "../gen/shown-kinds";

// Every kind of ask and answer the server can send the phone (`ASK_KINDS`, scripts/gen/shown-kinds.ts) has a fixture the server
// wrote, a Kit decode and a view that draws it: or a line in "fixtures/ask-coverage.json" saying why not
// yet and where it is tracked. A kind drawn and decoded leaves the manifest (a stale line fails); a new kind fails
// until it is in one place or the other (`docs/research/2026-11-26-ask-coverage.md`).
const dir = (p: string) =>
  readdirSync(p, { encoding: "utf8", recursive: true });
const text = (root: string, ext: string) =>
  dir(root)
    .filter((f) => f.endsWith(ext))
    .map((f) => readFileSync(join(root, f), "utf8"))
    .join("\n");
const WIRE = "fixtures/wire/life";
// The connector's fixtures only: `life_*` are Life.app's helper answers (`LifeAppWire`), never an ask, and
// `server_enums` lists enum values, never an answer that carries one.
const fixtures = dir(WIRE)
  .filter(
    (f) =>
      f.endsWith(".json") && !f.startsWith("life_") && f !== "server_enums.json"
  )
  .map((f) => readFileSync(join(WIRE, f), "utf8"))
  .join("\n");
const kit = ["Kit", "LifeWire"]
  .map((folder) => text(`apps/ios/${folder}/Sources`, ".swift"))
  .join("\n");
// A draft field counts only on a card's draft (a `draft` with a `to`) and in Kit's `RequestForOwner.Draft`: a chat page's
// draft and a chat's takes share key names (`onMessage`, `mentions`) without being a card's draft.
const cardDraftKeys = new Set<string>();
const walk = (v: unknown): void => {
  if (Array.isArray(v)) {
    for (const item of v) {
      walk(item);
    }
  } else if (isObject(v)) {
    const { draft } = v;
    if (draft !== null && typeof draft === "object" && "to" in draft) {
      for (const key of Object.keys(draft)) {
        cardDraftKeys.add(key);
      }
    }
    for (const item of Object.values(v)) {
      walk(item);
    }
  }
};
for (const file of dir(WIRE)) {
  if (file.endsWith(".json")) {
    walk(JSON.parse(readFileSync(join(WIRE, file), "utf8")));
  }
}
const kitCardDraft =
  /public struct Draft: [^\n]*\n([\s\S]*?)\n {4}\}\n/.exec(
    readFileSync(
      "apps/ios/LifeWire/Sources/LifeWire/Models/RequestForOwner.swift",
      "utf8"
    )
  )?.[1] ?? "";
// A kind is drawn only when a view of the app references it.
const views = readAppViews();
const camel = (k: string) =>
  k.replaceAll(/[ :_-]+(.)/g, (_, c: string) => c.toUpperCase());
const word = (k: string) => new RegExp(`\\b${camel(k)}\\b`, "i");
const isDraftField = (list: string) => list === "draft field";
const lacks = (list: string, kind: string): string[] => {
  // A kind folded into a card's field is on the wire, and decoded, as that field.
  const k = foldedInto[shownKindOf(list, kind)] ?? kind;
  return [
    (
      isDraftField(list)
        ? cardDraftKeys.has(k)
        : fixtures.includes(`"${k}"`) || fixtures.includes(`"${k}":`)
    )
      ? ""
      : "fixture",
    (
      isDraftField(list)
        ? word(k).test(kitCardDraft)
        : word(k).test(kit) || kit.includes(`"${k}"`)
    )
      ? ""
      : "decode",
    drawnAs[shownKindOf(list, kind)]?.test(views) === true ? "" : "view",
  ].filter(Boolean);
};

interface Entry {
  issue: number;
  kind: string;
  lacks: string[];
  reason: string;
}
const EntrySchema = z.object({
  issue: z.number(),
  kind: z.string(),
  lacks: z.array(z.string()),
  reason: z.string(),
});
const manifest: Entry[] = z
  .object({ notYetDrawn: z.array(EntrySchema) })
  .parse(
    JSON.parse(readFileSync("fixtures/ask-coverage.json", "utf8"))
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
        missing.push(`${shownKindOf(list, k)} lacks ${now.join(",")}`);
      }
      if (entry && entry.lacks.join(",") !== now.join(",")) {
        stale.push(
          `${shownKindOf(list, k)}: manifest says ${entry.lacks.join(",")}, now ${now.join(",")}`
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
