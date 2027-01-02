import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

import {
  about,
  inputs,
  line,
  nameRow,
} from "../../test-data/owner-requests-test-inputs";
import { readPeople } from "../people/read-people";
import * as files from "../units/read-units";
import * as words from "../units/unit-lines";
import type { RequestInputs } from "./owner-request-context";
import { requestsForOwnerOf } from "./owner-request-model";
import { readSentences } from "./owner-request-sentences";

// A guess's quote in its context (`withQuoteOf`): literal, and linked only to a unit read. Made-up people.

const ID = "inf_kit";
const REF = `person:${ID}`;

// Quotes omit the current year (`plain` in doubts.ts); pin the fixture year to 2026.
beforeEach(() => setSystemTime(new Date("2026-12-20T12:00:00.000Z")));
afterEach(() => setSystemTime());

test("a guess has no context, its message whole in `said`; a quote links only the unit read", () => {
  const recorded =
    "see [the shop](https://shop.example) or [this](life:obs_000000000009) at https://x.example";
  const base = inputs([about(REF)], { inferred: [ID] });
  const people = {
    ...base.people,
    inferred: base.people.inferred.map((p) => ({
      ...p,
      evidence: [{ quote: recorded, unit: "unit_000000000001" }],
      name: "[Kit](https://kit.example)",
    })),
  };
  const where = new Map([
    [
      "unit_000000000001",
      { at: "2026-10-02", channel: "WhatsApp", isHeard: false },
    ],
  ]);
  const [guess] = requestsForOwnerOf({ ...base, people, where });
  // The card's message is its `said`, never `evidence` on the wire nor a quote in its context.
  expect(guess).not.toHaveProperty("evidence");
  expect(guess?.said).toEqual({
    at: "2026-10-02",
    by: null,
    channel: "WhatsApp",
    text: recorded,
    to: null,
  });
  expect(guess?.context).toBeNull();
  expect(guess?.lifeLinks).toEqual([]);
  const held = line({ quote: recorded, unit: "unit_000000000001" });
  const linksOf = (w: RequestInputs["where"]) => {
    const [name] = requestsForOwnerOf({
      ...inputs([held], { unresolved: [nameRow("Dre", held.id)] }),
      where: w,
    });
    return {
      hrefs: [
        ...Bun.markdown
          .html(name?.context ?? "", { autolinks: true })
          .matchAll(/href="([^"]*)"/g),
      ].map((m) => m[1]),
      lifeLinks: name?.lifeLinks,
    };
  };
  expect(linksOf(where)).toEqual({
    hrefs: ["life:unit_000000000001"],
    lifeLinks: [{ kind: "unit", ref: "unit_000000000001" }],
  });
  expect(linksOf(new Map())).toEqual({ hrefs: [], lifeLinks: [] });
});

test("a name's unit is read once, with the cards' sentences, and its quote names its speaker and links it", async () => {
  const held = line({ quote: "Dre fixed it", unit: "unit_00000000000d" });
  const heldUnit = {
    date: "2026-10-01",
    end: "2026-10-01T10:00:00.000Z",
    hash: "hd",
    id: "unit_00000000000d",
    key: "chat-d",
    people: [],
    refs: [],
    schemaVersion: 1 as const,
    source: "whatsapp" as const,
    start: "2026-10-01T09:00:00.000Z",
    stats: { chars: 0, fromMe: 0, items: 0 },
    title: "chat-d",
  };
  const units = spyOn(files, "readUnitsFor").mockReturnValue([heldUnit]);
  const read = spyOn(words, "unitLines").mockReturnValue({
    built: { messages: [], text: "", unit: heldUnit },
    lines: [],
  });
  const basePeople = await readPeople();
  try {
    const { where } = await readSentences({
      lines: [],
      names: [
        {
          key: "dre",
          last: held,
          lines: [],
          names: ["Dre"],
        },
      ],
      people: { ...basePeople, inferred: [] },
      steps: new Set(),
    });
    expect(units.mock.calls).toEqual([[["unit_00000000000d"]]]);
    const [name] = requestsForOwnerOf({
      ...inputs([held], { unresolved: [nameRow("Dre", held.id)] }),
      where,
    });
    expect(name?.context).toBe(
      "> Dre fixed it\n\n*[Camille, WhatsApp, 1 Oct](life:unit_00000000000d)*"
    );
    expect(name?.lifeLinks).toEqual([
      { kind: "unit", ref: "unit_00000000000d" },
    ]);
  } finally {
    units.mockRestore();
    read.mockRestore();
  }
});

test("a quote keeps its lines, each literal: a hard break between them, no recorded link or table", () => {
  const held = line({
    quote: "Here it is:\n[the form](https://form.example) | a | b |",
    unit: "unit_000000000001",
  });
  const [check] = requestsForOwnerOf({
    ...inputs([held], { unresolved: [nameRow("Dre", held.id)] }),
    where: new Map([
      [
        "unit_000000000001",
        { at: "2026-10-02", channel: "WhatsApp", isHeard: false },
      ],
    ]),
  });
  const html = Bun.markdown.html(check?.context ?? "", { autolinks: true });
  expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([
    "life:unit_000000000001",
  ]);
  expect(html).toContain(
    "<blockquote>\n<p>Here it is:<br />\n[the form](https://form.example) | a | b |</p>\n</blockquote>"
  );
});
