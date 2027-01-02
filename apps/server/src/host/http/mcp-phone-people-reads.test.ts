import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { writeJson } from "../../core/files";
import { readSettings, setSettings } from "../../core/settings";
import * as party from "../../memory/identity/party";
import * as requestsForOwner from "../../memory/needs-owner/owner-request-model";
import { PERSON_NOW_DIR } from "../../memory/pages/person-now-pass";
import { PERSON_PORTRAIT_DIR } from "../../memory/pages/person-portrait-pass";
import { promptNameNow } from "../../memory/pages/situation-parts";
import * as details from "../../memory/people/details";
import { readPeople } from "../../memory/people/read-people";
import { reindex } from "../../memory/search/index-writer";
import {
  EXCHANGE_COUNTS,
  INDEX,
  situationPath,
  UNITS,
} from "../../memory/store/memory-paths";
import * as sources from "../../memory/units/sources";
import * as models from "../../models/llm";
import { HISTORIES } from "../../personal/histories";
import { madeUpRequests } from "../../test-data/connector/mcp-phone-reads-fixture";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { madeBy, unit } from "../../test-data/record-fixtures";
import { writePersonNowPages } from "../matters/person-now-inputs";
import { writePersonPortraits } from "../matters/person-portrait-inputs";

// The phone's people reads, as real answers (`wire-fixture.ts`), over test-data's Test Ana and Test Bakery.

const ANA = "person:test-ana";
const CHAT = "33600000004@s.whatsapp.net";
const HOME = "12 rue Neuve, 44000 Nantes, France (Home)";
const SECOND_HOME = "7 rue Basse, France";

afterEach(() => {
  setSystemTime();
});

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
  rmSync(INDEX, { force: true });
  await reindex();
  writeJson(situationPath(ANA), {
    built: "2026-11-15T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { ...madeBy, prompt: promptNameNow("memory-situation.v6") },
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
  // Two days counted as last night counted them, and the top of her page as the pass wrote it (a stubbed model's).
  const counted = (day: string) => ({
    days: [day],
    got: 1,
    gotDeleted: 0,
    heOpened: false,
    hisWaits: [],
    sent: 1,
    sentDeleted: 0,
    start: `${day}T09:14:00.000Z`,
    theirWaits: [],
  });
  writeJson(EXCHANGE_COUNTS, {
    built: "2026-11-17T03:00:00.000Z",
    people: { [ANA]: [counted("2019-04-02"), counted("2026-11-17")] },
    sources: ["whatsapp"],
  });
  const top = {
    headline: "Her stall opens in spring",
    lately: [
      {
        date: "2026-11-16",
        isPrivate: true,
        text: "She showed you the plan.",
        title: "The plan",
      },
    ],
    rows: [
      {
        date: "2099-03-02",
        kind: "coming",
        text: "",
        title: "The stall opens",
      },
      {
        date: null,
        kind: "todo",
        text: "She asked twice.",
        title: "Send the photos",
      },
    ],
    text: "You wrote yesterday.",
  };
  const written = spyOn(models, "askOnce").mockResolvedValue(top);
  await writePersonNowPages({ mayAsk: () => Promise.resolve(true), only: ANA });
  // Her portrait, drawn from one month told of her, at an instant of its own: the kept read says since when it shows.
  const before = readSettings();
  setSettings({
    engine: "claude",
    personal: { histories: { from: "2019-01" } },
    portraitEngine: null,
  });
  writeJson(join(HISTORIES, "test-ana.json"), {
    months: [
      {
        built: "2026-11-01T03:00:00.000Z",
        inputs: "0123456789abcdef",
        madeBy,
        month: "2026-10",
        parts: [
          {
            quotes: [
              {
                at: "2026-10-14T10:00:00.000Z",
                text: "the ribbon stays up until it rots",
                writer: "them",
              },
            ],
            summary: "Your jam won the ribbon at the fair.",
          },
        ],
      },
    ],
    schemaVersion: 1,
    story: null,
  });
  const drawn = {
    about: {
      lines: [{ text: "Hers is above the oven.", title: "Hangs every ribbon" }],
      quote: { text: "The ribbon stays up until it rots" },
      title: "Keeps what you win",
    },
    picture: {
      caption: "Hung above the oven",
      html: "<svg><text>Jam</text></svg>",
      title: "Your ribbon",
    },
    years: [{ from: 2026, text: "The fair, and the ribbon.", to: 2026 }],
  };
  written.mockResolvedValue(drawn);
  setSystemTime(new Date("2026-11-17T04:00:00.000Z"));
  await writePersonPortraits({
    mayAsk: () => Promise.resolve(true),
    only: ANA,
  });
  setSystemTime();
  written.mockRestore();
  const said = (minute: number, fromMe: boolean, text: string) => ({
    at: `2026-11-17T09:1${minute}:00.000Z`,
    chat: CHAT,
    chatName: "Ana B",
    files: [],
    fromMe,
    id: `whatsapp:${CHAT}/${minute}`,
    sender: fromMe ? "me" : "Test Ana",
    source: "whatsapp" as const,
    text,
  });
  // An open ask about her on no matter, made by Life's own builder (`requestsForOwnerOf`) over a made-up kept line.
  const directory = await readPeople();
  const atBakery = {
    ...madeUpRequests,
    atOrganizations: [
      {
        evidence: "Her Contacts card says “Manager, Test Bakery”.",
        organization: "person:test-bakery",
        person: ANA,
        role: "Manager",
      },
    ],
    kept: new Set(["obs_000000000009"]),
    lines: madeUpRequests.lines.slice(0, 1).map((l) => ({
      ...l,
      id: "obs_000000000009",
      subjects: [ANA],
      text: "Ana runs the bakery now",
    })),
    // Named as test-data's directory names them.
    people: {
      ...madeUpRequests.people,
      nameOf: directory.nameOf,
      partyOf: directory.partyOf,
    },
  };
  const real = sources.sourceOf;
  const spies = [
    spyOn(sources, "sourceOf").mockImplementation((name) => ({
      ...real(name),
      read: () => [
        said(4, false, "Bread for Sunday?"),
        said(5, true, "Two loaves, thanks"),
      ],
    })),
    // Her Contacts card: a home whose city he filled in, and one without.
    spyOn(details, "readCards").mockReturnValue((ref) =>
      ref === ANA
        ? [
            {
              addresses: [HOME, SECOND_HOME],
              birthday: null,
              cities: { [HOME]: "Nantes" },
              company: null,
              handles: [],
              id: "card-ana",
              labels: {},
              name: "Test Ana",
              profiles: [],
              related: [],
              work: null,
            },
          ]
        : []
    ),
    spyOn(party, "readPictureIndex").mockReturnValue({
      [ANA]: [
        { id: "00000000000000000000000000000a01", source: "contacts" },
        { id: "00000000000000000000000000000a02", source: "whatsapp" },
      ],
    }),
    spyOn(requestsForOwner, "ownerRequestsAndKeyNow").mockImplementation(() =>
      Promise.resolve({
        generation: 0,
        requestsForOwner: requestsForOwner.openRequestsForOwnerOf(
          requestsForOwner
            .requestsForOwnerOf(atBakery)
            .filter((c) => c.ref.startsWith("at:")),
          "0".repeat(64)
        ),
        key: "the phone's people reads",
      })
    ),
  ];
  const ToolReply = z.object({
    result: z.object({
      content: z.array(z.object({ text: z.string() })).min(1),
      isError: z.boolean(),
    }),
  });
  try {
    const read = async (
      name: string,
      args: object = {},
      claims: object = { phone: true }
    ) => {
      const response = await rpc(
        await token({ agent: undefined, client_id: "phone", ...claims }),
        "tools/call",
        { arguments: args, name }
      );
      const raw: unknown = response.json;
      expect(response.res.status).toBe(200);
      const { result } = ToolReply.parse(raw);
      expect(result.isError, JSON.stringify(result)).toBe(false);
      return result.content[0]?.text ?? "";
    };
    expectWire(
      "read_people_and_organizations",
      await read("read_people_and_organizations")
    );
    expectWire(
      "read_people_and_organizations_now",
      await read("fetch", { id: `${ANA}/now` })
    );
    // His phone's app alone gets the top of the page, the portrait, the counts and a home's city; everyone else the same
    // read without them.
    const nowOf = async (id: string, claims?: object) =>
      z.looseObject({}).parse(JSON.parse(await read("fetch", { id }, claims)));
    const { exchangeCounts, personNow, portrait, ...phone } = await nowOf(
      `life:${ANA}/now`
    );
    const homes = [HOME, SECOND_HOME].map((line) => ({
      from: "contacts",
      kind: "home",
      text: line,
    }));
    expect(phone.details).toEqual([{ ...homes[0], city: "Nantes" }, homes[1]]);
    const text = { ...phone, details: homes };
    expect(personNow).toEqual(top);
    expect(portrait).toEqual({
      ...drawn,
      about: {
        ...drawn.about,
        quote: {
          at: "2026-10-14",
          by: "Test Ana",
          text: "the ribbon stays up until it rots",
        },
      },
      shownSince: "2026-11-17T04:00:00.000Z",
    });
    expect(exchangeCounts).toEqual({
      daysByYear: [
        { days: 1, year: 2019 },
        { days: 1, year: 2026 },
      ],
      firstAt: "2019-04-02T09:14:00.000Z",
    });
    expect(await nowOf(`${ANA}/now`, {})).toEqual(text);
    const conflict = await rpc(
      await token({ agent: "coder", client_id: "phone", phone: true }),
      "tools/call",
      { arguments: { id: `${ANA}/now` }, name: "fetch" }
    );
    expect(conflict.res.status).toBe(403);
    const agents = await nowOf(`${ANA}/now`, { agent: "coder" });
    expect(agents).not.toHaveProperty("personNow");
    expect(agents).not.toHaveProperty("portrait");
    expect(agents).not.toHaveProperty("exchangeCounts");
    expect(agents.situation).toEqual(phone.situation);
    expect(agents.details).toEqual(homes);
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
    rmSync(EXCHANGE_COUNTS, { force: true });
    rmSync(PERSON_NOW_DIR, { force: true, recursive: true });
    rmSync(PERSON_PORTRAIT_DIR, { force: true, recursive: true });
    rmSync(HISTORIES, { force: true, recursive: true });
    setSettings({
      engine: before.engine ?? null,
      personal: before.personal ?? null,
      portraitEngine: before.portraitEngine ?? null,
    });
    rmSync(situationPath(ANA), { force: true });
  }
});
