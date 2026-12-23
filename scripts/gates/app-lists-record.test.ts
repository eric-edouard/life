import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sendRefusalOf } from "@life/server/src/agent-service/runtimes/send-guard";
import type { Integration } from "@life/server/src/host/integrations/integrations";
import { hostPlatformFor } from "@life/server/src/host/platform/host-platform";
import {
  sourceNameOf,
  sweepWordsOf,
  wordsOfLine,
} from "@life/server/src/host/status/activity-words";
import type { SourcesRead } from "@life/server/src/host/status/source-nodes";
import { sourceNodesOf } from "@life/server/src/host/status/source-nodes";
import {
  envTargetsOf,
  parsePs,
  resourceGroupsOf,
} from "@life/server/src/host/watcher/resource-sample";
import { overviewFileOf } from "@life/server/src/host/windows/overview/overview-page";
import { SETUP_CATALOG } from "@life/server/src/wire/settings/mac-step-catalog";
import { settingDefinitionOf } from "@life/server/src/wire/settings/setting-definitions";

// What every list of apps said before each app got one entry (plan/2026-12-23-one-entry-per-app.md), recorded on main and
// never edited while the lists move: the move changes nothing he sees and nothing an agent is refused. Goes with the plan.

const RECORD = join(import.meta.dir, "app-lists-record.json");
const NETWORKS = [
  "line",
  "instagram",
  "messenger",
  "telegram",
  "linkedin",
  "whatsapp",
];
const MESSAGING = new Set(["imessage", ...NETWORKS]);
const ALL = [
  "voice",
  "line",
  "instagram",
  "messenger",
  "linkedin",
  "telegram",
  "whatsapp",
  "imessage",
  "phone",
  "mail",
  "gmail",
  "github",
  "git",
  "screen",
  "apple-health",
  "photos",
  "notes",
  "claude",
  "chatgpt",
  "told-life",
  "agent",
];
const NOW = new Date("2026-12-22T12:30:00.000Z");
const NEEDS: Record<string, Integration["requirements"]> = {
  key: [{ done: false, kind: "key", name: "API id", opens: "" }],
  none: [],
  permission: [{ check: "full_disk_access", done: false, kind: "permission" }],
  sign_in: [{ done: false, kind: "sign_in", with: "network" }],
};
const STATES = [
  "broken",
  "connecting",
  "off",
  "waiting_on_user",
  "working",
] as const;

const digestOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/** The map's nodes for `sources`, each in the same state. */
function nodesOf(
  sources: readonly string[],
  o: {
    isHeld: boolean;
    isLinked: boolean;
    isToday: boolean;
    isWindows: boolean;
    needs: string;
    state: Integration["state"];
  }
) {
  const read: SourcesRead = {
    bridges: { checking: [], down: [], linked: [] },
    engine: { id: "claude", label: "Claude" },
    google: {
      accounts: [{ address: "owner@example.com", valid: true }],
      short: [],
    },
    hidden: [],
    holdings: new Map(
      o.isHeld
        ? sources.map((s) => [
            s,
            {
              count: 1200,
              earliest: "2019-03-04T00:00:00.000Z",
              noun: "messages" as const,
            },
          ])
        : []
    ),
    host: hostPlatformFor(o.isWindows),
    integrations: sources.map((source) => ({
      group: MESSAGING.has(source) ? "messaging" : "sources",
      ...(MESSAGING.has(source) ? { bridgeLinked: o.isLinked } : {}),
      icon: source,
      id: `source:${source}`,
      name: source,
      privacy: "",
      requirements: NEEDS[o.needs] ?? [],
      source,
      state: o.state,
      value: { answer: "", ask: "" },
    })),
    now: NOW,
    today: {
      bySource: new Map(
        o.isToday
          ? sources.map((s) => [
              s,
              { count: 3, latest: "2026-12-22T11:00:00.000Z" },
            ])
          : []
      ),
      unreadable: [],
    },
    transcriber: "local",
  };
  return sourceNodesOf(read, new Set(sources));
}

const BOTH = [true, false];
/** One source's node in every state it can be in. */
const everyStateOf = (source: string) =>
  STATES.flatMap((state) =>
    Object.keys(NEEDS).flatMap((needs) =>
      BOTH.flatMap((isHeld) =>
        BOTH.flatMap((isToday) =>
          BOTH.flatMap((isLinked) =>
            BOTH.map((isWindows) =>
              nodesOf([source], {
                isHeld,
                isLinked,
                isToday,
                isWindows,
                needs,
                state,
              })
            )
          )
        )
      )
    )
  );

const NAMES = {
  cards: new Map(),
  computer: "Mac" as const,
  hidden: [],
  titles: new Map(),
};
const savedLine = (source: string, units: string[]) =>
  wordsOfLine(
    { at: NOW.toISOString(), kind: "memory.units", source, units },
    NAMES,
    true
  );

const SITES = [
  "web.whatsapp.com",
  "wa.me/123",
  "messenger.com/t/1",
  "instagram.com/direct/inbox",
  "instagram.com/someone",
  "mail.google.com",
  "linkedin.com/messaging/",
  "linkedin.com/in/someone",
  "web.telegram.org",
  "t.me/someone",
  "line.me",
  "chat.line.biz",
  "example.com",
  "WEB.WHATSAPP.COM",
];
const APPS = [
  "Messages",
  "WhatsApp",
  "Mail",
  "Telegram",
  "LINE",
  "line",
  "Beeper",
  "Signal",
  "Messenger",
  "Instagram",
  "LinkedIn",
  "Notes",
  "OnLINE",
  "whatsapp",
];
const isRefused = (tool_name: string, tool_input: unknown) =>
  sendRefusalOf({ tool_input, tool_name }, { ownAddresses: [] }) ?? null;

const choicesOf = (key: string) => settingDefinitionOf(key)?.choices ?? null;

const recorded = async () => {
  const names = [...NETWORKS, "pigeon"];
  const procs = parsePs(
    names
      .map((_, i) => `${i + 10} 1 1.0 1024 ./bridge -c config.yaml`)
      .join("\n")
  );
  const envs = new Map(
    names.map((n, i) => [i + 10, `./bridge -c config.yaml LIFE_BRIDGE=${n} `])
  );
  return {
    activity: Object.fromEntries(
      [
        ...ALL,
        "contacts",
        "google accounts",
        "google contacts",
        "openrouter credits",
        "newer",
      ].map((s) => [
        s,
        [sourceNameOf(s), savedLine(s, ["u1"]), savedLine(s, ["u1", "u2"])],
      ])
    ),
    guardedApps: APPS.map((a) => [
      a,
      isRefused("Bash", { command: `agent-desktop open ${a}` }),
      isRefused("mcp__computer-use__type", { app: a }),
    ]),
    guardedSites: SITES.map((s) => [
      s,
      isRefused("web_fetch", { url: `https://${s}` }),
    ]),
    map: nodesOf(ALL, {
      isHeld: true,
      isLinked: true,
      isToday: true,
      isWindows: false,
      needs: "none",
      state: "working",
    }),
    mapInEveryState: Object.fromEntries(
      ALL.map((s) => [s, digestOf(everyStateOf(s))])
    ),
    marks: await Promise.all(
      [
        ...NETWORKS.map((n) => `${n}.png`),
        "github.svg",
        "gmail.svg",
        "imessage.svg",
        "pigeon.png",
      ].map(async (name) => {
        const file = overviewFileOf(`/marks/networks/${name}`);
        return file
          ? [
              name,
              file.headers.get("content-type"),
              digestOf([...new Uint8Array(await file.arrayBuffer())]),
            ]
          : [name, null];
      })
    ),
    processes: [
      procs.length,
      envTargetsOf(procs).length,
      resourceGroupsOf(procs, envs),
    ],
    settings: {
      hidden: choicesOf("memory.hiddenSources"),
      sources: choicesOf("sources"),
    },
    setup: SETUP_CATALOG.messaging,
    sweep: sweepWordsOf(["gmail", "line"].map(sourceNameOf)),
  };
};

test("app-lists-record: every list of apps says what it said before each app had one entry", async () => {
  expect(JSON.parse(JSON.stringify(await recorded()))).toEqual(
    JSON.parse(readFileSync(RECORD, "utf8"))
  );
});
