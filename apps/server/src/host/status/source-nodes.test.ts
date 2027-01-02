import { expect, test } from "bun:test";

import { SOURCES } from "../../memory/units/sources";
import {
  VOICE_SERVER_NOT_READY,
  VOICE_SERVER_SECRETS_UNREADABLE,
} from "../../voice-server/voice-server-call";
import { OverviewNode } from "../../wire/overview";
import {
  archiveWhyOf,
  PHONE_SILENT_WHY,
} from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import { hostPlatformFor } from "../platform/host-platform";
import { SPEECH_NEEDS_SETUP_WHY } from "../processes/voice";
import { nodeOnThisComputer } from "./overview-words";
import type { SourcesRead } from "./source-nodes";
import { MAP_SOURCES, sourceNodesOf } from "./source-nodes";

// Every row of the plan's state table (plan/2026-12-22-computer-overview.md, "What each state becomes"), from made-up reads.

const NOW = new Date("2026-12-22T12:30:00.000Z");
const MESSAGING = new Set([
  "imessage",
  "instagram",
  "line",
  "linkedin",
  "messenger",
  "telegram",
  "whatsapp",
]);

const integration = (
  source: string,
  state: Integration["state"],
  own: Partial<Integration> = {}
): Integration => ({
  group: MESSAGING.has(source) ? "messaging" : "sources",
  // This computer can link each network, unless a case says otherwise.
  ...(MESSAGING.has(source) ? { bridgeLinked: false } : {}),
  icon: source,
  id: `source:${source}`,
  name: source,
  privacy: "",
  requirements: [],
  source,
  state,
  value: { answer: "", ask: "" },
  ...own,
});
const REQUIREMENTS = {
  key: { done: false, kind: "key", name: "API id", opens: "" },
  permission: { check: "full_disk_access", done: false, kind: "permission" },
  sign_in: { done: false, kind: "sign_in", with: "network" },
} as const;
const missing = (kind: keyof typeof REQUIREMENTS) => ({
  requirements: [REQUIREMENTS[kind]],
});
const held = (...sources: string[]) =>
  new Map(
    sources.map((s) => [
      s,
      {
        count: 1200,
        earliest: "2019-03-04T00:00:00.000Z",
        noun: "messages" as const,
      },
    ])
  );
const NOT_COUNTED: Partial<SourcesRead> = {};
const read = (own: Partial<SourcesRead> = {}): SourcesRead => ({
  bridges: { checking: [], down: [] },
  engine: { id: "claude", label: "Claude" },
  google: { accounts: [], short: [] },
  hidden: [],
  holdings: held(),
  integrations: [],
  host: hostPlatformFor(false),
  now: NOW,
  today: { bySource: new Map(), unreadable: [] },
  transcriber: "local",
  ...own,
});
const withoutHoldings = ({ holdings: _, ...rest }: SourcesRead) => rest;
const withoutIntegrations = ({ integrations: _, ...rest }: SourcesRead) => rest;
const nodeFor = (i: Integration, own: Partial<SourcesRead> = {}) => {
  const [node] = sourceNodesOf(
    own === NOT_COUNTED
      ? withoutHoldings(read({ integrations: [i] }))
      : read({ integrations: [i], ...own }),
    new Set([i.source ?? ""])
  );
  return OverviewNode.parse(node);
};
const looks = (n: OverviewNode) => [
  n.health,
  n.line,
  n.action?.does.kind ?? null,
];

test("the map's sources each have one place of their own in their group", () => {
  const places = SOURCES.flatMap((s) =>
    s.onMap === false ? [] : [`${s.onMap.group}.${s.onMap.order}`]
  );
  expect(new Set(places).size).toBe(places.length);
  expect(new Set(MAP_SOURCES.map((s) => s.id)).size).toBe(MAP_SOURCES.length);
});

const FDA = missing("permission");
const SIGN_IN = missing("sign_in");
test.each<[string, Integration, Partial<SourcesRead>, (string | null)[]]>([
  [
    "working",
    integration("whatsapp", "working"),
    {},
    ["ok", "Nothing today", "older_chats"],
  ],
  [
    "connecting",
    integration("line", "connecting"),
    {},
    ["connecting", "Connecting", null],
  ],
  [
    "signed out, something saved",
    integration("instagram", "waiting_on_user", SIGN_IN),
    { holdings: held("instagram") },
    ["broken", "Signed out", "sign_in"],
  ],
  [
    "never signed in",
    integration("instagram", "waiting_on_user", SIGN_IN),
    {},
    ["off", "Finish setup", "sign_in"],
  ],
  [
    "no permission, something saved",
    integration("notes", "waiting_on_user", FDA),
    { holdings: held("notes") },
    ["broken", "No access", "permission"],
  ],
  [
    "no permission yet",
    integration("imessage", "waiting_on_user", FDA),
    {},
    ["off", "Finish setup", "permission"],
  ],
  [
    "waiting, saved unknown",
    integration("imessage", "waiting_on_user", FDA),
    NOT_COUNTED,
    ["unknown", "Not checked", null],
  ],
  [
    "keys missing",
    integration("telegram", "waiting_on_user", missing("key")),
    {},
    ["off", "Finish setup", "page"],
  ],
  [
    "stopped",
    integration("notes", "broken"),
    {},
    ["broken", "Stopped", "retry"],
  ],
  [
    "its bridge stopped",
    integration("line", "broken"),
    { bridges: { checking: [], down: ["line"] } },
    ["broken", "Stopped", "retry"],
  ],
  [
    "its bridge not checked yet",
    integration("line", "broken"),
    { bridges: { checking: ["line"], down: [] } },
    ["connecting", "Connecting", null],
  ],
  [
    "off, never had",
    integration("notes", "off"),
    {},
    ["off", "Add", "turn_on"],
  ],
  [
    "off, still held",
    integration("notes", "off"),
    { holdings: held("notes") },
    ["off", "Off", "turn_on"],
  ],
  [
    "network to connect",
    integration("line", "off"),
    {},
    ["off", "Add", "sign_in"],
  ],
  [
    "no library",
    integration("photos", "waiting_on_user", { ...FDA, storeAbsent: true }),
    {},
    ["off", "No library", null],
  ],
  [
    "Health, from the phone alone",
    integration("apple-health", "off"),
    {},
    ["off", "On your phone", null],
  ],
  [
    "Health, on while voice server is not ready",
    integration("apple-health", "broken", {
      brokenRetry: "voice",
      why: VOICE_SERVER_NOT_READY,
    }),
    {},
    ["broken", "Stopped", "retry"],
  ],
  [
    "an export to add",
    integration("chatgpt", "off"),
    {},
    ["off", "Add", "import"],
  ],
  [
    "an export added",
    integration("claude", "working"),
    {},
    ["ok", "From a file", "import"],
  ],
  [
    "a first export being read",
    integration("claude", "off"),
    {
      imports: new Map([
        ["claude", { done: 120, state: "running", total: 212 }],
      ]),
    },
    ["connecting", "120 of 212", null],
  ],
  [
    "a first export stopped partway",
    integration("chatgpt", "off"),
    {
      imports: new Map([
        ["chatgpt", { done: 120, state: "paused", total: 212 }],
      ]),
    },
    ["ok", "Paused", "continue_import"],
  ],
  [
    "a newer export stopped partway, hidden from memory",
    integration("chatgpt", "working"),
    {
      hidden: ["chatgpt"],
      imports: new Map([
        ["chatgpt", { done: 120, state: "paused", total: 212 }],
      ]),
    },
    ["ok", "Paused", "continue_import"],
  ],
  [
    "an export Life can't read yet",
    integration("claude", "working", { backfill: "paused" }),
    {},
    ["ok", "Paused", null],
  ],
  [
    "hidden from memory",
    integration("line", "working"),
    { hidden: ["line"] },
    ["ok", "Hidden", null],
  ],
  [
    "hidden from memory, its archive unreadable",
    integration("line", "broken", { why: archiveWhyOf("line") }),
    { hidden: ["line"] },
    ["broken", "Stopped", "retry"],
  ],
])("%s", (_name, i, own, expected) => {
  expect(looks(nodeFor(i, own))).toEqual(expected);
});

const accounts = (...valid: boolean[]) =>
  valid.map((v, n) => ({ address: `sam${n + 1}@example.com`, valid: v }));
const gmail = (google: SourcesRead["google"], own: Partial<SourcesRead> = {}) =>
  nodeFor(integration("gmail", "working"), { google, ...own });

test("Gmail: one account of several signed out names it and signs in to that one", () => {
  const one = gmail({ accounts: accounts(true, false), short: [] });
  expect([one.health, one.line, one.action?.does]).toEqual([
    "broken",
    "1 of 2 accounts",
    { account: "sam2@example.com", kind: "sign_in", with: "google" },
  ]);
  expect(one.status).toBe(
    "Google signed Life out of sam2@example.com. Your other account still works."
  );
  expect(looks(gmail({ accounts: accounts(false), short: [] }))).toEqual([
    "broken",
    "Signed out",
    "sign_in",
  ]);
});

test("Gmail: permissions or accounts that can't be read are unknown, never signed out", () => {
  const unknown = ["unknown", "Not checked", null];
  expect(looks(gmail({ accounts: accounts(true), short: null }))).toEqual(
    unknown
  );
  expect(looks(gmail(undefined))).toEqual(unknown);
  expect(looks(gmail({ accounts: accounts(true), short: [] }))).toEqual([
    "ok",
    "Nothing today",
    null,
  ]);
});

test("Gmail offline: an account that couldn't be tried is unknown; one Google refused still asks for his sign-in", () => {
  const untried = {
    address: "sam3@example.com",
    isUnchecked: true,
    valid: false,
  } as const;
  expect(looks(gmail({ accounts: [untried], short: [] }))).toEqual([
    "unknown",
    "Not checked",
    null,
  ]);
  const mixed = gmail({
    accounts: [...accounts(true, false), untried],
    short: [],
  });
  expect([mixed.health, mixed.line, mixed.action?.does]).toEqual([
    "broken",
    "1 of 3 accounts",
    { account: "sam2@example.com", kind: "sign_in", with: "google" },
  ]);
});

test("today's amount, the hour and what is saved; a count that failed is Unknown, never none", () => {
  const today = {
    bySource: new Map([
      ["line", { count: 12, latest: "2026-12-22T12:10:00.000Z" }],
    ]),
    unreadable: ["notes"],
  };
  const line = nodeFor(integration("line", "working"), {
    holdings: held("line"),
    today,
  });
  expect([line.line, line.arrived, line.facts]).toEqual([
    "12 messages",
    12,
    [
      { label: "Today", value: "12 messages" },
      { label: "Last received", value: "This hour" },
      { label: "Saved", value: "1,200 messages" },
      { label: "History since", value: "Mar 2019" },
    ],
  ]);
  const notes = nodeFor(integration("notes", "working"), { today });
  expect([notes.line, notes.facts]).toEqual([
    "On",
    [{ label: "Today", value: "Unknown" }],
  ]);
});

test("a source whose count failed is unknown when signed out, never one to finish setting up", () => {
  const line = integration("line", "waiting_on_user", SIGN_IN);
  expect(looks(nodeFor(line))[0]).toBe("off");
  expect(looks(nodeFor(line, { uncounted: ["line"] }))).toEqual([
    "unknown",
    "Not checked",
    null,
  ]);
});

test("Screen Time without its permission reads as words", () => {
  expect(
    nodeFor(integration("screen", "waiting_on_user", FDA), {
      holdings: held("screen"),
    }).status
  ).toBe("Life needs Full Disk Access to read your screen time.");
});

test("the pendant: speech by its time, stopped speech to text, no contact, no phone", () => {
  const voice = integration("voice", "working", { id: "pendant" });
  const speech = (state: Integration["state"]) =>
    integration("voice", state, { id: "voice" });
  const pendant = (
    i: Integration,
    s: Integration["state"] = "working",
    isVoiceRead = false
  ) =>
    OverviewNode.parse(
      sourceNodesOf(
        read({
          integrations: [i, speech(s)],
          isVoiceRead,
          speech: { conversations: 3, ms: 8_040_000 },
        }),
        new Set(["voice"])
      )[0]
    );
  expect(looks(pendant(voice))).toEqual([
    "ok",
    "2 h 14 min",
    "import_recordings",
  ]);
  expect(pendant(voice).arrived).toBe(3);
  expect(pendant(voice, "broken").action?.does).toEqual({
    kind: "retry",
    part: "voiceRefresh",
  });
  // One check missed on a busy computer, while Life still reads what it hears: not stopped.
  expect(looks(pendant(voice, "broken", true))).toEqual([
    "unknown",
    "Slow to answer",
    null,
  ]);
  expect(pendant(voice, "broken", true).facts[0]?.value).toBe("2 h 14 min");
  // What Life knows is wrong is said first.
  expect(
    pendant(
      { ...voice, state: "broken", why: PHONE_SILENT_WHY },
      "broken",
      true
    ).line
  ).toBe("No contact");
  // The phone is blamed only when it is the cause.
  expect(
    [PHONE_SILENT_WHY, "Can't read what the pendant heard."].map((why) => {
      const n = pendant({ ...voice, state: "broken", why });
      return [n.health, n.line, n.status.includes("Your phone")];
    })
  ).toEqual([
    ["broken", "No contact", true],
    ["broken", "Can’t read", false],
  ]);
  expect(looks(pendant({ ...voice, state: "off" }))).toEqual([
    "off",
    "Add",
    "page",
  ]);
});

test("speech to text that was never set up opens setup's languages, not a Try again that can't work", () => {
  for (const why of Object.values(SPEECH_NEEDS_SETUP_WHY)) {
    const [node] = sourceNodesOf(
      read({
        integrations: [
          integration("voice", "working", { id: "pendant" }),
          integration("voice", "broken", { id: "voice", why }),
        ],
      }),
      new Set(["voice"])
    );
    expect([node?.health, node?.line, node?.status, node?.action]).toEqual([
      "broken",
      "Finish setup",
      why,
      { does: { kind: "page", page: "langs" }, words: "Finish setup" },
    ]);
  }
});

test("integrations that can't be read leave every source of this computer unchecked, and none it can't have", () => {
  const nodes = sourceNodesOf(
    withoutIntegrations(read()),
    new Set(["line", "notes"])
  );
  expect(nodes.map((n) => [n.id, n.health])).toEqual([
    ["line", "unknown"],
    ["notes", "unknown"],
  ]);
});

test("on Windows: a PC, and no button it can't do", () => {
  const own = { host: hostPlatformFor(true) };
  const nodes = [
    nodeFor(integration("notes", "waiting_on_user", FDA), {
      ...own,
      holdings: held("notes"),
    }),
    nodeFor(
      integration("photos", "waiting_on_user", { storeAbsent: true }),
      own
    ),
  ].map((n) => nodeOnThisComputer(n, "PC"));
  expect(nodes.map((n) => n.action)).toEqual([null, null]);
  expect(JSON.stringify(nodes)).not.toMatch(/\bMac\b/);
});

test("overview map shows Pendant when paired and no node when unpaired", () => {
  const voiceInt = integration("voice", "working", { id: "pendant" });
  const speechInt = integration("voice", "working", { id: "voice" });
  const listed = new Set(["voice"]);

  const [paired] = sourceNodesOf(
    read({
      integrations: [voiceInt, speechInt],
      isPendantPaired: true,
    }),
    listed
  );
  expect([paired?.name, paired?.about]).toEqual([
    "Pendant",
    "What your pendant records, turned into text.",
  ]);

  const none = sourceNodesOf(
    read({
      integrations: [voiceInt, speechInt],
      isPendantPaired: false,
    }),
    listed
  );
  expect(none).toEqual([]);
});

test("Mail store absent with FDA granted surfaces Open Mail once and never opens System Settings", () => {
  const mailNode = nodeFor(
    integration("mail", "waiting_on_user", {
      requirements: [
        { check: "full_disk_access", done: true, kind: "permission" },
      ],
      storeAbsent: true,
      why: "Open Mail once",
    })
  );
  expect(looks(mailNode)).toEqual(["off", "Open Mail once", null]);
  expect(mailNode.status).toBe("Open Mail once so Life can read it.");
  expect(mailNode.action).toBeNull();
});

test("Screen Time has its own distinct source node status separate from Remember the screen", () => {
  const screenNode = nodeFor(integration("screen", "working"), {
    screen: { devices: 2, ms: 90 * 60_000 },
  });
  expect(screenNode.id).toBe("screen");
  expect(screenNode.name).toBe("Screen Time");
  expect(screenNode.health).toBe("ok");
  expect(screenNode.line).toBe("1 h 30 min");
});

test("bridged and WhatsApp archive copy failures stay broken behind a linked or checking bridge", () => {
  const igLinked = nodeFor(
    integration("instagram", "broken", {
      bridgeLinked: true,
      name: "Instagram",
      why: archiveWhyOf("Instagram"),
    })
  );
  expect(looks(igLinked)).toEqual(["broken", "Stopped", "retry"]);
  expect(igLinked.action?.does).toEqual({ kind: "retry", part: "archive" });

  const igChecking = nodeFor(
    integration("instagram", "broken", {
      bridgeLinked: true,
      name: "Instagram",
      why: archiveWhyOf("Instagram"),
    }),
    { bridges: { checking: ["instagram"], down: [] } }
  );
  expect(looks(igChecking)).toEqual(["broken", "Stopped", "retry"]);
  expect(igChecking.action?.does).toEqual({ kind: "retry", part: "archive" });

  const waChecking = nodeFor(
    integration("whatsapp", "broken", {
      bridgeLinked: true,
      name: "WhatsApp",
      why: archiveWhyOf("WhatsApp"),
    }),
    { bridges: { checking: ["whatsapp"], down: [] } }
  );
  expect(looks(waChecking)).toEqual(["broken", "Stopped", "retry"]);
  expect(waChecking.action?.does).toEqual({ kind: "retry", part: "archive" });

  // Warming-up WhatsApp bridge (checking, not in bridges.down) must stay "Connecting", not flash archive Stopped.
  const waWarming = nodeFor(
    integration("whatsapp", "broken", {
      bridgeLinked: true,
      name: "WhatsApp",
      why: "whatsapp bridge not answering: connect ECONNREFUSED",
    }),
    { bridges: { checking: ["whatsapp"], down: [] } }
  );
  expect(looks(waWarming)).toEqual(["connecting", "Connecting", null]);
});

test("brokenRetry targets voice on Mac and Windows, omits Try again when retry cannot fix it, and preserves archive retries", () => {
  const healthToken = integration("apple-health", "broken", {
    brokenRetry: "voice",
    why: VOICE_SERVER_NOT_READY,
  });
  const macHealth = nodeFor(healthToken, { host: hostPlatformFor(false) });
  expect(macHealth.status).toBe(VOICE_SERVER_NOT_READY);
  expect(macHealth.action?.does).toEqual({
    kind: "retry",
    part: "voiceRefresh",
  });

  const winHealth = nodeFor(healthToken, { host: hostPlatformFor(true) });
  expect(winHealth.status).toBe(VOICE_SERVER_NOT_READY);
  expect(winHealth.action?.does).toEqual({
    kind: "retry",
    part: "voice run server",
  });

  const unreadable = integration("apple-health", "broken", {
    brokenRetry: "none",
    why: VOICE_SERVER_SECRETS_UNREADABLE,
  });
  for (const windows of [false, true]) {
    const node = nodeFor(unreadable, { host: hostPlatformFor(windows) });
    expect([node.health, node.line, node.status, node.action]).toEqual([
      "broken",
      "Stopped",
      VOICE_SERVER_SECRETS_UNREADABLE,
      null,
    ]);
  }

  // Classification follows structured brokenRetry, never source name or wording.
  const otherVoice = nodeFor(
    integration("notes", "broken", {
      brokenRetry: "voice",
      why: "Custom voice reason.",
    })
  );
  expect(otherVoice.status).toBe("Custom voice reason.");
  expect(otherVoice.action?.does).toEqual({
    kind: "retry",
    part: "voiceRefresh",
  });

  const trueArchive = nodeFor(integration("notes", "broken"));
  expect(trueArchive.action?.does).toEqual({
    kind: "retry",
    part: "archive",
  });
});

test("before he picks a memory AI, source privacy still explains cloud transcription", () => {
  const sources = [
    integration("gmail", "working"),
    integration("photos", "working"),
    integration("voice", "working", { id: "pendant" }),
    integration("voice", "working", { id: "voice" }),
  ];
  for (const computer of ["Mac", "PC"] as const) {
    const privacy = (
      engine: SourcesRead["engine"],
      transcriber: SourcesRead["transcriber"]
    ) => {
      const nodes = sourceNodesOf(
        read({
          engine,
          host: hostPlatformFor(computer === "PC"),
          integrations: sources,
          isPendantPaired: true,
          transcriber,
        }),
        new Set(["gmail", "photos", "voice"])
      );
      return new Map(
        nodes.map((node) => [
          node.id,
          nodeOnThisComputer(node, computer).privacy,
        ])
      );
    };
    const deferred = privacy(null, "local");
    expect(deferred.get("gmail")).toBe(
      `It stays on this ${computer}. Life doesn’t send what it reads to a memory AI until you choose one.`
    );
    expect(deferred.get("photos")).toBe(
      `Your photos never leave this ${computer}. No written description is sent to a memory AI until you choose one.`
    );
    expect(deferred.get("voice")).toBe(
      `Turned into text on this ${computer}, unless you turn on cloud transcription. The text isn’t sent to a memory AI until you choose one.`
    );
    for (const mode of ["hybrid", "mai"] as const) {
      const voice = privacy(null, mode).get("voice");
      expect(voice).toContain("Microsoft Azure, through OpenRouter");
      expect(voice).toContain("Audio isn’t normally stored after processing.");
      expect(voice).toContain(
        "The text isn’t sent to a memory AI until you choose one."
      );
    }
    const subscription = privacy({ id: "claude", label: "Claude" }, "local");
    expect(subscription.get("gmail")).toContain("to your AI, Claude.");
    expect(subscription.get("photos")).toContain(
      "Only a written description goes to your AI, Claude."
    );
    const paid = privacy({ id: "openrouter", label: "OpenRouter" }, "local");
    expect(paid.get("voice")).toContain("(OpenRouter).");
  }
});
