import { expect, test as it, spyOn } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import * as clocks from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import { writeJson } from "../../core/files";
import { PERSON_PICTURES, pictureFileOf } from "../../memory/identity/party";
import type { MatterView } from "../../memory/matters/matters";
import { MATTER_BRIEFINGS_DIR } from "../../memory/pages/matter-briefing-pass";
import {
  PROJECT_SITUATION_PROMPT,
  PROJECT_SITUATIONS,
  projectSituationPath,
  promptNameNow,
} from "../../memory/pages/situation-parts";
import * as identity from "../../memory/people/network-identity";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import * as models from "../../models/llm";
import {
  GRAN_PICTURE,
  kitOnWhatsapp,
  madeUpBase,
  madeUpRequests,
  madeUpPartyOf,
  ROBIN_PICTURE,
} from "../../test-data/connector/mcp-phone-reads-fixture";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { madeBy } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import type { WakeLine } from "../agents/registered-agents";
import { writeMatterBriefingsNow } from "../matters/matter-briefing-inputs";

const mcpToolCall = z.object({
  result: z.object({
    content: z.tuple([z.object({ text: z.string() })]),
    isError: z.boolean().optional(),
  }),
});

const toolWireText = (json: unknown): string => {
  const { result } = mcpToolCall.parse(json);
  expect(result.isError ?? false, JSON.stringify(result)).toBe(false);
  return result.content[0].text;
};

const parseWireText = <S extends z.ZodType>(raw: string, schema: S) =>
  schema.parse(JSON.parse(raw));

const record = z.record(z.string(), z.unknown());

const PendingWire = z.object({
  requestsForOwner: z.array(record),
  version: z.string(),
});

const MatterRow = z
  .object({
    dueOn: z.string().optional(),
    endedAt: z.string().optional(),
    icon: z.unknown().optional(),
    name: z.string(),
    outcome: z.string().optional(),
  })
  .loose();

const MattersWire = z.object({
  matters: z.array(MatterRow).optional(),
  project: z
    .object({
      situation: z.array(
        z.object({
          cites: z.array(z.string()),
          markdown: z.string(),
        })
      ),
    })
    .optional(),
  unchanged: z.boolean().optional(),
  version: z.string().optional(),
});

const AgentsWire = z.object({
  agents: z.array(z.unknown()).optional(),
  next: z.string().optional(),
  unchanged: z.boolean().optional(),
  version: z.string().optional(),
});

const hasDraft = (card: Record<string, unknown>) => {
  const { draft } = card;
  return draft !== undefined && draft !== null && draft !== false;
};

// The phone's reads, as real answers (`wire-fixture.ts`).

it("the phone's reads: read_pending_owner_requests, read_matters, read_matter, read_registered_agents and read_people_and_organization_pictures answer what Kit's models decode", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const who = await import("../../memory/people/read-people");
  const book = await import("../../memory/matters/matters");
  const icons = await import("../../memory/ledger/icon-picks");
  const items = await import("../../memory/lookups/read-open-items");
  const msgById = await import("../../memory/units/message-by-id");
  const agents = await import("../agents/registered-agents");
  const { registerPaymentsBackend, unregisterPaymentsBackend } =
    await import("../../payments/backend");
  // On: the transfer's look is a payment's (`doneSeenByOf`).
  unregisterPaymentsBackend("demo-bank");
  registerPaymentsBackend(
    "demo-bank",
    {
      between: () => Promise.resolve([]),
      integration: {
        privacy: "Local.",
        requirements: [],
        value: { answer: "b", ask: "a" },
      },
      readSync: () => Promise.resolve({ error: null, okAt: null }),
    },
    "Demo Bank"
  );

  const agent = {
    amber: [],
    branch: "fix-the-gate",
    doing: null,
    eta: null,
    health: { verdict: "fine" as const, why: [] as string[] },
    id: "agt_000000000001",
    lastTurn: {
      cause: "start",
      endedAt: null,
      outcome: null,
      startedAt: "2026-10-13T09:00:00.000Z",
    },
    link: "https://agents.example.test/s/1",
    model: "model-one",
    notes: "Gran's watch: the shop quotes by Friday.",
    notStarted: null,
    options: [{ id: "effort", value: "medium" }],
    outcome: null,
    role: null,
    runtime: "claude",
    status: "running" as const,
    statusSince: "2026-10-13T09:00:00.000Z",
    title: "Get Gran's watch mended",
    wait: null,
    wakesOn: [],
  };
  // Waiting: one line of each kind (`wakesOnOf`).
  const waiting = {
    ...agent,
    branch: null,
    health: {
      verdict: "attention" as const,
      why: ["Its last turn failed."],
    },
    id: "agt_000000000002",
    link: null,
    model: null,
    role: null,
    status: "waiting" as const,
    statusSince: "2026-10-14T09:00:00.000Z",
    wait: {
      isDefault: false,
      reason: "his answer",
      until: "2026-10-16T09:00:00.000Z",
    },
    wakesOn: [
      {
        calls: true,
        kind: "message",
        party: madeUpPartyOf("person:gran"),
        personAsWritten: "Gran",
      },
      {
        apps: ["whatsapp"],
        calls: true,
        chat: { app: "whatsapp", group: true, name: "Shop fit-out" },
        kind: "message",
      },
      {
        broken: "unknown_person",
        calls: true,
        kind: "message",
        personAsWritten: "Kit",
      },
      { calls: false, fromHim: true, kind: "message", words: "quote" },
      { above: 100, kind: "payments", quantity: "eur_out", words: "shop" },
      {
        kind: "places",
        near: { latitude: 10.5, longitude: 20.5, radius_m: 100 },
      },
      {
        deadline: "2026-10-15T09:00:00.000Z",
        kind: "answer",
        question: "Book the shop?",
        requestForOwner: "dec_000000000001",
      },
      { kind: "wide_net" },
    ] as WakeLine[],
  };
  const step = (
    kind: "episode" | "promise" | "to_do",
    text: string,
    day: string,
    ref: string
  ) => ({
    at: `${day}T10:00:00.000Z`,
    day,
    kind,
    quote: `"${text}" said Gran`,
    ref,
    text,
  });
  const steps = [
    step("episode", "Gran's watch", "2026-10-02", "ep_000000000001"),
    {
      ...step("promise", "Call the shop", "2026-10-12", "obs_000000000005"),
      ending: { at: "2026-10-14T10:00:00.000Z", by: "todo_item" as const },
      with: "person:partner",
    },
  ];
  const quiet = {
    ...step("to_do", "Paint the fence", "2026-08-01", "obs_000000000013"),
    when: "2026-09-01",
  };
  // Kit's guess, as its newest WhatsApp chat shows it (`networkIdentityOf` over a made-up chat-day).
  const kits = {
    nameOf: () => "Dana",
    partyOf: madeUpPartyOf,
    holdersOf: () => [],
    isGuess: () => false,
    resolve: madeUpBase.people.resolve,
  };
  const view = (
    over: Partial<MatterView> & Pick<MatterView, "id" | "name" | "status">
  ): MatterView => ({
    areas: [],
    hasOwnOpenStep: false,
    important: false,
    lifecycle: "open",
    openSteps: [],
    owedTo: [],
    projects: [],
    steps: [],
    waitingOn: [],
    with: [],
    ...over,
  });
  const realPeople = await who.readPeople();
  const leaseIconInputs = icons.iconInputsOf(
    icons.matterItemOf({ name: "Renew the lease" })
  );
  const watchNextStep = {
    at: "2026-10-13T09:00:00.000Z",
    by: "life" as const,
    // His word's context: on read_matter only, never in read_matters' list.
    context: "The shop said Friday ([the call](life:obs_000000000005)).",
    kind: "wait_event" as const,
    text: "The shop's quote",
    waitsOn: "the shop",
  };
  // Wire fixture read_matters.json pins the historical "owner" value for `nextStep.by`.
  Reflect.set(watchNextStep, "by", "owner");
  const spies = [
    // Quotes in fixtures/wire/life/read_pending_owner_requests.json omit 2026 (`plain` in doubts.ts).
    spyOn(clocks, "clock").mockReturnValue(
      new Date("2026-12-20T12:00:00.000Z")
    ),
    spyOn(msgById, "readMessageById").mockImplementation((ref) =>
      ref.source === "whatsapp" &&
      ref.message === "whatsapp:155@s.whatsapp.net/M7"
        ? {
            event: {
              at: "2026-10-14T08:00:00.000Z",
              chat: "155@s.whatsapp.net",
              files: [],
              fromMe: false,
              id: ref.message,
              sender: "155@s.whatsapp.net",
              source: "whatsapp",
              text: "Blue Reef Test Co. account 012-3-45678-9",
            },
            found: true,
            kind: "message",
          }
        : { found: false, why: "no message" }
    ),
    // Every kind of check, as Life's own builders make them over made-up records (`requestsForOwnerOf`), never by hand.
    spyOn(requestsForOwner, "ownerRequestsAndKeyNow").mockImplementation(
      (_held, _budget, o) =>
        Promise.resolve({
          generation: 0,
          // As the open requests show them (`openRequestsForOwnerOf`: push ids, urgency), under a made-up key.
          requestsForOwner: requestsForOwner.openRequestsForOwnerOf(
            // The matter view reads no network identities, as the real one.
            requestsForOwner
              .requestsForOwnerOf(madeUpRequests)
              .map((c) =>
                o?.forMatters === true
                  ? c
                  : identity.withNetworkIdentity(c, kitOnWhatsapp, kits)
              ),
            "0".repeat(64)
          ),
          // The key moves with the project situations, as the real one does (`CHECKS_READ`).
          key: `the phone's reads ${readChangeStamp([PROJECT_SITUATIONS])}`,
        })
    ),
    spyOn(identity, "withNetworkIdentities").mockImplementation((cards) =>
      Promise.resolve(
        cards.map((c) => identity.withNetworkIdentity(c, kitOnWhatsapp, kits))
      )
    ),
    spyOn(who, "readPeople").mockResolvedValue({
      ...realPeople,
      isGuess: () => false,
      isKnownToHim: () => true,
      nameOf: (r: string) => r.replace("person:", ""),
      partyOf: madeUpPartyOf,
      truth: {
        ...realPeople.truth,
        areas: [{ id: "home", name: "Home" }],
        chats: [{ id: "shop-group", name: "Shop group", whatsapp: "1@g.us" }],
        me: {
          ...realPeople.truth.me,
          goals: "1. The shop opens in spring (`shop-fit-out`).",
        },
        organizations: [],
        people: [
          {
            aliases: [],
            handles: { email: [], phone: [], whatsapp: [] },
            id: "partner",
            name: "Partner",
            projects: [],
          },
        ],
        projects: [
          {
            area: "home",
            chats: ["shop-group"],
            deadlines: [],
            id: "shop-fit-out",
            name: "Shop fit-out",
            notes: "",
            people: ["partner"],
            repos: ["shop-site", "owner/shop-notes"],
            schemaVersion: 1,
            status: "active",
          },
          // A done project: never lost, its chip after the parked ones.
          {
            area: "home",
            chats: [],
            deadlines: [],
            id: "old-shop",
            name: "Old shop",
            notes: "",
            people: [],
            repos: [],
            schemaVersion: 1,
            status: "done",
          },
        ],
      },
    }),
    spyOn(items, "rankContextOf").mockReturnValue({
      goals: [],
      levels: new Map(),
    }),
    // One matter's book holds it alone.
    spyOn(book, "readThreadBook").mockImplementation(
      async (id, people, today) => ({
        book: (await book.readMatterBook(people, today)).filter(
          (m) => m.id === id
        ),
        records: {
          episodeOf: new Map(),
          episodes: [],
          isMailer: () => false,
          ledger: [],
          observations: [],
          refOf: (ref: string) => ref,
          retired: new Map(),
          todoItems: [],
        },
      })
    ),
    spyOn(book, "readMatterBook").mockResolvedValue([
      view({
        goal: {
          at: "2026-10-13T02:00:00.000Z",
          by: "life",
          text: "Gran has her watch back",
        },
        id: "matter_aaaaaaaaaaaa",
        important: true,
        name: "Mend Gran's watch",
        newestOpenStep: steps[1],
        nextStep: watchNextStep,
        owedTo: ["person:gran"],
        projects: ["shop-fit-out"],
        status: "moving",
        steps,
        with: ["person:partner"],
      }),
      view({
        id: "matter_cccccccccccc",
        name: "Frame Gran's photo",
        status: "moving",
        steps: [],
      }),
      view({
        id: "matter_bbbbbbbbbbbb",
        name: "Renew the lease",
        status: "waiting_on_someone",
        steps: [],
      }),
      // Quiet: only in the open read, last, with the date its open step is due.
      view({
        id: "matter_ffffffffffff",
        name: "Paint the fence",
        openSteps: [quiet],
        status: "dormant",
        steps: [quiet],
      }),
      // Closed: his Drop ended it; and one a link ended, probably done until his word.
      view({
        id: "matter_dddddddddddd",
        lifecycle: "closed",
        name: "Return the old drill",
        projects: ["old-shop"],
        status: "done",
        steps: [
          {
            ...step(
              "to_do",
              "Return the drill",
              "2026-10-01",
              "obs_000000000011"
            ),
            ending: {
              at: "2026-10-03T10:00:00.000Z",
              by: "record",
              dropped: true,
              why: "Drop",
            },
          },
        ],
      }),
      view({
        id: "matter_eeeeeeeeeeee",
        lifecycle: "closing",
        name: "Fix the gate",
        status: "closing",
        steps: [
          {
            ...step(
              "promise",
              "Fix the gate",
              "2026-10-05",
              "obs_000000000012"
            ),
            ending: {
              at: "2026-10-06T10:00:00.000Z",
              by: "link",
              quote: "The gate's fixed",
            },
          },
        ],
      }),
    ]),
    // Life's pick for the lease; none for the photo (the phone shows its area's icon).
    spyOn(icons, "readIconPicks").mockReturnValue(
      new Map([
        [
          leaseIconInputs,
          {
            at: "2026-10-14T00:00:00.000Z",
            icon: "key",
            inputs: leaseIconInputs,
            madeBy,
            schemaVersion: 1,
          },
        ],
      ])
    ),
    spyOn(agents, "readRegisteredAgents").mockResolvedValue({
      agents: [
        {
          ...agent,
          matter: {
            id: "matter_aaaaaaaaaaaa",
            name: "Mend Gran's watch",
            status: "moving",
          },
        },
        { ...waiting, matter: null },
      ],
      agentService: "ok",
      choices: [
        {
          instanceId: "studio",
          label: "Studio",
          models: [
            {
              id: "model-one",
              name: "Model one",
              options: [
                {
                  id: "effort",
                  label: "Effort",
                  role: "reasoning",
                  type: "select",
                  values: [
                    { id: "low", label: "Low" },
                    { id: "medium", isDefault: true, label: "Medium" },
                  ],
                },
              ],
            },
          ],
        },
      ],
      health: {
        verdict: "broken",
        why: ["No main session: Ask Life can't answer."],
      },
      helper: "running",
    }),
    spyOn(agents, "readActiveAgentOf").mockReturnValue(
      Object.assign(
        (matter: string) =>
          matter === "matter_aaaaaaaaaaaa" ? "agt_000000000001" : undefined,
        { stamp: "made-up" }
      )
    ),
    spyOn(agents, "readAgentsOnMatter").mockReturnValue([agent, waiting]),
  ];
  try {
    const read = async (name: string, args: object = {}) => {
      // As the phone calls: the 2026-07-28 headers and the per-request envelope (`LifeConnector`'s `MCPClient`).
      const call = await rpc(
        await token({ agent: undefined, client_id: "phone" }),
        "tools/call",
        {
          _meta: {
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": {
              name: "Life for iPhone",
              version: "1",
            },
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          },
          arguments: args,
          name,
        },
        {
          "mcp-method": "tools/call",
          "mcp-name": name,
          "mcp-protocol-version": "2026-07-28",
        }
      );
      return toolWireText(call.json);
    };
    const pending = await read("read_pending_owner_requests");
    expectWire("read_pending_owner_requests", pending);
    const pendingWire = parseWireText(pending, PendingWire);
    const zone = spyOn(
      await import("../../memory/time/zone-store"),
      "readEventZone"
    ).mockReturnValue("Asia/Bangkok");
    try {
      const refreshed = parseWireText(
        await read("read_pending_owner_requests", {
          ifNot: pendingWire.version,
        }),
        PendingWire
      );
      expect(refreshed.version).not.toBe(pendingWire.version);
      const voiceCard = refreshed.requestsForOwner.find(
        (c) => c.group === "voice"
      );
      const clips = z
        .array(z.object({ timeZone: z.string() }))
        .parse(voiceCard?.clips);
      expect(clips[0]?.timeZone).toBe("Asia/Bangkok");
    } finally {
      zone.mockRestore();
    }
    const shown = pendingWire.requestsForOwner;
    expect(
      shown.find((c) => c.group === "contacts card")?.contactsCard
    ).toEqual({ handles: ["+33600000009"], name: "Lou" });
    expect(
      shown.find((c) => c.kind === "agent question" && hasDraft(c))
        ?.networkIdentity
    ).toMatchObject({ network: "WhatsApp", newest: null, shownName: "Kit" });
    expect(
      shown.find((c) => c.kind === "agent question" && hasDraft(c))?.head
    ).toEqual({
      name: "Kit",
      network: "WhatsApp",
    });
    // bubbles-card-shown-whole: every bubble, never a joined `text`.
    const bubbled = shown.find((c) => c.ref === "dec_000000000004")?.draft;
    expect(bubbled).toMatchObject({
      bubbles: ["Bien reçu", "Je signe ce soir"],
      translations: ["Got it", "I'll sign tonight"],
    });
    expect(bubbled).not.toHaveProperty("text");
    const matters = await read("read_matters");
    expectWire("read_matters", matters);
    const rows = parseWireText(matters, MattersWire).matters ?? [];
    expect(Object.fromEntries(rows.map((m) => [m.name, m.icon]))).toEqual({
      "Frame Gran's photo": undefined,
      "Mend Gran's watch": undefined,
      "Renew the lease": { by: "life", key: "key" },
    });
    // The open read adds the quiet ones, last; the closed read lists the ended ones, newest ended first, paged back.
    const open =
      parseWireText(await read("read_matters", { state: "open" }), MattersWire)
        .matters ?? [];
    expect(open.map((m) => m.name)).toEqual([
      ...rows.map((m) => m.name),
      "Paint the fence",
    ]);
    expect(open.at(-1)?.dueOn).toBe("2026-09-01");
    const closed = await read("read_matters", { state: "closed" });
    expectWire("read_matters_closed", closed);
    expect(
      (parseWireText(closed, MattersWire).matters ?? []).map((m) => [
        m.name,
        m.outcome,
        m.endedAt,
      ])
    ).toEqual([
      ["Fix the gate", "closing", "2026-10-06T10:00:00.000Z"],
      ["Return the old drill", "dropped", "2026-10-03T10:00:00.000Z"],
    ]);
    expect(
      (
        parseWireText(
          await read("read_matters", {
            before: "2026-10-05T00:00:00.000Z",
            state: "closed",
          }),
          MattersWire
        ).matters ?? []
      ).map((m) => m.name)
    ).toEqual(["Return the old drill"]);
    const matterVersion = parseWireText(matters, MattersWire).version;
    expect(
      parseWireText(
        await read("read_matters", { ifNot: matterVersion }),
        MattersWire
      )
    ).toEqual({ unchanged: true, version: matterVersion });
    expect(
      parseWireText(await read("read_matters", { ifNot: "older" }), MattersWire)
        .matters
    ).toEqual(rows);
    // The project head with a made-up situation: shown while a matter of the project holds the step it cites.
    const emptyVersion = parseWireText(
      await read("read_matters", { project: "shop-fit-out" }),
      MattersWire
    ).version;
    writeJson(projectSituationPath("shop-fit-out"), {
      built: "2026-10-14T00:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: promptNameNow(PROJECT_SITUATION_PROMPT),
        run: "r",
      },
      parts: [
        {
          cites: ["obs_000000000005"],
          markdown: "The shop is quoting the watch repair; you made the call.",
        },
        { cites: ["obs_gonegonegone"], markdown: "A step no matter holds." },
      ],
      schemaVersion: 2,
      shown: [],
      subject: "shop-fit-out",
    });
    const withSituation = await read("read_matters", {
      project: "shop-fit-out",
    });
    expect(
      parseWireText(withSituation, MattersWire).project?.situation
    ).toEqual([
      {
        cites: ["obs_000000000005"],
        markdown: "The shop is quoting the watch repair; you made the call.",
      },
    ]);
    expectWire("read_matters_project", withSituation);
    // A phone that held the empty head hears the new situation.
    expect(
      parseWireText(
        await read("read_matters", {
          ifNot: emptyVersion,
          project: "shop-fit-out",
        }),
        MattersWire
      ).unchanged
    ).toBeUndefined();
    rmSync(projectSituationPath("shop-fit-out"), { force: true });
    // Stored with its working Markdown body, so its read carries the v2 fields and live situation (#2443).
    seedMatterEvents([
      {
        at: "2026-10-12T10:00:00.000Z",
        body: "Getting the watch repaired at the shop.\n\n- 12 Oct: you called the shop\n- 13 Oct: they sent a quote",
        goal: "Gran has her watch back",
        id: "matter_aaaaaaaaaaaa",
        matterKey: "matter_aaaaaaaaaaaa",
        nextLook: "2026-10-17T09:00:00.000Z",
        primary: { at: "2026-10-02T10:00:00.000Z", ref: "msg:whatsapp|g1" },
        title: "Mend Gran's watch",
        watch: {
          ends: false,
          expects: "The shop's quote",
          since: "2026-10-12T10:00:00.000Z",
          triggers: [{ from_me: false, person: "person:test-shop" }],
          until: "2026-10-17T09:00:00.000Z",
        },
      },
    ]);
    // What its page opens with, as both phones decode it.
    const ask = spyOn(models, "askOnce").mockResolvedValue({
      headline: "The shop's quote is all that's missing.",
      parts: [
        {
          date: "2026-10-16",
          text: "The shop said it would call.",
          title: "The quote",
        },
        { date: null, text: "", title: "A new strap" },
      ],
      visual: null,
    });
    await writeMatterBriefingsNow({ mayAsk: () => Promise.resolve(true) });
    ask.mockRestore();
    expectWire(
      "read_matter",
      await read("read_matter", { id: "matter_aaaaaaaaaaaa" })
    );
    rmSync(MATTER_BRIEFINGS_DIR, { force: true, recursive: true });
    rmSync(MATTER_LOG, { force: true });
    expectWire(
      "read_matter_found",
      await read("read_matter", { id: "matter_cccccccccccc" })
    );
    // MCPLifeAPI.readRegisteredAgents always sends a page size, even before the first agent exists.
    const roster = await read("read_registered_agents", { limit: 100 });
    expectWire("read_registered_agents", roster);
    const rosterWire = parseWireText(roster, AgentsWire);
    expect(
      parseWireText(
        await read("read_registered_agents", {
          ifNot: rosterWire.version,
          limit: 100,
        }),
        AgentsWire
      ).unchanged
    ).toBe(true);
    const first = parseWireText(
      await read("read_registered_agents", { limit: 1 }),
      AgentsWire
    );
    expect(first.agents).toEqual((rosterWire.agents ?? []).slice(0, 1));
    expect(first.next).toBeDefined();
    const rest = parseWireText(
      await read("read_registered_agents", {
        cursor: first.next,
        limit: 100,
      }),
      AgentsWire
    );
    expect([...(first.agents ?? []), ...(rest.agents ?? [])]).toEqual(
      rosterWire.agents ?? []
    );
    mkdirSync(PERSON_PICTURES, { recursive: true });
    writeFileSync(
      join(PERSON_PICTURES, pictureFileOf(GRAN_PICTURE)),
      new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    );
    expectWire(
      "read_people_and_organization_pictures",
      await read("read_people_and_organization_pictures", {
        ids: [GRAN_PICTURE, ROBIN_PICTURE],
      })
    );
  } finally {
    rmSync(MATTER_LOG, { force: true });

    unregisterPaymentsBackend("demo-bank");
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});
