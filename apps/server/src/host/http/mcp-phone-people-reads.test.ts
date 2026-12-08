import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeJson } from "../../core/files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as checks from "../../memory/decisions/decisions";
import { buildIndex, reindexUnits } from "../../memory/index-writer";
import { INDEX, situationPath, UNITS } from "../../memory/memory-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as party from "../../memory/party";
import { promptNameNow } from "../../memory/situation-parts";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as sources from "../../memory/sources";
import { readPeople } from "../../memory/who";
import { madeUpInbox } from "../../test-data/connector/mcp-phone-reads-fixture";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { madeBy, unit } from "../../test-data/record-fixtures";

// The phone's people reads, as real answers (`wire-fixture.ts`), over test-data's Test Ana and Test Bakery.

const ANA = "person:test-ana";
const CHAT = "33600000004@s.whatsapp.net";

test("the phone's people reads: the list, a person's now and latest, an organization's now answer what Kit's models decode", async () => {
  // One WhatsApp exchange with her, indexed as the watcher indexes it.
  const exchange = unit({
    date: "2026-11-17",
    end: "2026-11-17T09:20:00.000Z",
    key: CHAT,
    people: [ANA, "person:me"],
    source: "whatsapp",
    start: "2026-11-17T09:14:00.000Z",
    title: "Ana B",
  });
  mkdirSync(dirname(INDEX), { recursive: true });
  mkdirSync(UNITS, { recursive: true });
  writeFileSync(
    join(UNITS, "2026-11-17.jsonl"),
    `${JSON.stringify(exchange)}\n`
  );
  buildIndex([], INDEX, {
    corrections: [],
    live: new Set(),
    retired: new Map(),
    standing: new Map(),
  });
  await reindexUnits([exchange]);
  writeJson(situationPath(ANA), {
    built: "2026-11-15T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { ...madeBy, prompt: promptNameNow("memory-situation.v5") },
    parts: [
      {
        cites: [ANA],
        markdown:
          "Ana bakes for Test Bakery; you have known her since 2019, when she made the bread for your first market stall.",
      },
    ],
    schemaVersion: 2,
    shown: [],
    subject: ANA,
  });
  const said = (minute: number, fromMe: boolean, text: string) => ({
    at: `2026-11-17T09:1${minute}:00.000Z`,
    chat: CHAT,
    chatName: "Ana B",
    fromMe,
    id: `whatsapp:${CHAT}/${minute}`,
    sender: fromMe ? "me" : "Test Ana",
    source: "whatsapp",
    text,
  });
  // An open ask about her on no matter, made by Life's own builder (`decisionsOf`) over a made-up kept line.
  const directory = await readPeople();
  const atBakery = {
    ...madeUpInbox,
    atOrganizations: [
      {
        evidence: "Her Contacts card says “Manager, Test Bakery”.",
        organization: "person:test-bakery",
        person: ANA,
        role: "Manager",
      },
    ],
    kept: new Set(["obs_000000000009"]),
    lines: madeUpInbox.lines.slice(0, 1).map((l) => ({
      ...l,
      id: "obs_000000000009",
      subjects: [ANA],
      text: "Ana runs the bakery now",
    })),
    // Named as test-data's directory names them.
    people: {
      ...madeUpInbox.people,
      nameOf: directory.nameOf,
      partyOf: directory.partyOf,
    },
  };
  const real = sources.sourceOf;
  const spies = [
    spyOn(sources, "sourceOf").mockImplementation(
      (name) =>
        ({
          ...real(name),
          read: () => [
            said(4, false, "Bread for Sunday?"),
            said(5, true, "Two loaves, thanks"),
          ],
        }) as never
    ),
    spyOn(party, "readPictureIndex").mockReturnValue({
      [ANA]: [
        { id: "00000000000000000000000000000a01", source: "contacts" },
        { id: "00000000000000000000000000000a02", source: "whatsapp" },
      ],
    }),
    spyOn(checks, "decisionsAndKeyNow").mockImplementation(async () => ({
      checks: checks.inboxDecisionsOf(
        checks.decisionsOf(atBakery).filter((c) => c.ref.startsWith("at:")),
        "0".repeat(64)
      ),
      key: "the phone's people reads",
    })),
  ];
  try {
    const read = async (name: string, args: object = {}) => {
      const { json } = await rpc(
        await token({ agent: undefined, client_id: "phone" }),
        "tools/call",
        { arguments: args, name }
      );
      expect(json.result.isError, JSON.stringify(json.result)).toBe(false);
      return json.result.content[0].text as string;
    };
    expectWire(
      "read_people_and_organizations",
      await read("read_people_and_organizations")
    );
    expectWire(
      "read_people_and_organizations_now",
      await read("fetch", { id: `${ANA}/now` })
    );
    expectWire(
      "read_people_and_organizations_organization",
      await read("fetch", { id: "person:test-bakery/now" })
    );
    expectWire(
      "read_people_and_organizations_latest",
      await read("fetch", { id: `${ANA}/latest` })
    );
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
    rmSync(INDEX, { force: true });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(situationPath(ANA), { force: true });
  }
});
