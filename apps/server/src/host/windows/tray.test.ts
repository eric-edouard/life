import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { computerHandoffShownLine } from "../../memory/asks/computer-handoff";
import type { OverviewAction } from "../../wire/overview";
import type { IntegrationState } from "../integrations/integration-health";
import {
  archiveWhyOf,
  PHONE_SILENT_WHY,
} from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import { WINDOWS_HOST } from "../platform/host-platform-windows";
import { SPEECH_NEEDS_SETUP_WHY } from "../processes/voice";
import { aiNodeOf } from "../status/life-nodes";
import { overviewActions } from "../status/overview/overview-actions";
import type { SourcesRead } from "../status/source-nodes";
import { sourceNodesOf } from "../status/source-nodes";
import { diagnosticsRecordOf } from "./diagnostics";
import {
  dispatchTrayLine,
  handleWindowsHandoffClick,
  trayStepOf,
} from "./supervise";
import type { TrayUpdateAction } from "./tray";
import {
  clickOf,
  embedderTrayRowOf,
  failureClickOf,
  handoffAckOf,
  handoffClickOf,
  handoffDismissOf,
  recordingsPickOf,
  trayMenuOf,
  trayMessageOf,
  trayRowsOf,
  updateActionOf,
  withFailures,
} from "./tray";

const NO_DIAGNOSTICS = diagnosticsRecordOf().summary({
  phonePaired: false,
  started: false,
});

/** An integration as the tray sees it, with the parts a test changes. */
const integration = (o: {
  backfill?: string;
  name: string;
  state: IntegrationState;
  why?: string;
}): Integration => ({
  ...(o.backfill !== undefined && o.backfill !== ""
    ? { backfill: o.backfill }
    : {}),
  group: "sources",
  icon: "google",
  id: `source:${o.name.toLowerCase()}`,
  name: o.name,
  privacy: "read on this computer",
  requirements: [],
  state: o.state,
  value: { answer: "made up", ask: "made up" },
  ...(o.why !== undefined && o.why !== "" ? { why: o.why } : {}),
});

test("one row per integration that is on, what needs him first, then the list's own order", () => {
  const rows = trayRowsOf([
    integration({ name: "Google", state: "working" }),
    integration({ name: "Messages", state: "off" }),
    integration({ name: "Voice", state: "broken", why: "Not answering" }),
    integration({ name: "Claude", state: "waiting_on_user", why: "Sign in" }),
    integration({
      backfill: "reading 2019",
      name: "Mail",
      state: "connecting",
    }),
  ]);
  expect(rows.map((r) => r.text)).toEqual([
    "Voice",
    "Claude",
    "Google",
    "Mail",
  ]);
  // The dots: broken and waiting on him are the flag's, connecting the AI's, the rest quiet.
  expect(rows.map((r) => r.dot)).toEqual([
    "broken",
    "broken",
    "ok",
    "connecting",
  ]);
  // Under the name: what keeps it from working, else what it is reading; nothing while it simply works.
  expect(rows.map((r) => r.line)).toEqual([
    "Not answering",
    "Sign in",
    undefined,
    "reading 2019",
  ]);
});

/** A made-up integration as Life lists it, in the state a row needs him in. */
const needing = (
  id: string,
  state: IntegrationState,
  over: Partial<Integration> = {}
): Integration => ({
  ...integration({ name: id, state }),
  id,
  ...over,
});
const gmail = (state: IntegrationState) =>
  needing("source:gmail", state, { source: "gmail" });
const pendant = (state: IntegrationState) =>
  needing("pendant", state, { group: "voice", source: "voice" });
const whatsapp = (state: IntegrationState, over: Partial<Integration> = {}) =>
  needing("network:whatsapp", state, {
    bridgeLinked: true,
    group: "messaging",
    source: "whatsapp",
    ...over,
  });

/** The button Life's window shows on Windows for the part a row names, from the same integrations. */
const fixInWindow = (
  node: string,
  integrations: Integration[],
  own: Partial<SourcesRead> = {}
) => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const engine = { id: "claude", label: "Claude", privacy: "" } as const;
  const ai = integrations.find((i) => i.id === "ai");
  const nodes = [
    ...sourceNodesOf(
      {
        bridges: { checking: [], down: [] },
        engine,
        google: {
          accounts: [{ address: "me@example.com", valid: true }],
          short: [],
        },
        hidden: [],
        holdings: new Map(
          ["gmail", "whatsapp"].map((source) => [
            source,
            {
              count: 3,
              earliest: "2026-01-01T00:00:00.000Z",
              noun: "messages" as const,
            },
          ])
        ),
        host: WINDOWS_HOST,
        integrations,
        now,
        transcriber: "local",
        ...own,
      },
      new Set()
    ),
    aiNodeOf({
      engine,
      ...(ai && {
        integration: {
          isOffline: ai.state === "broken",
          isWaiting: ai.state === "waiting_on_user",
        },
      }),
      isNew: false,
      now,
      zone: "UTC",
    }),
  ];
  return nodes.find((n) => n.id === node)?.action?.does;
};

/** What Windows did with a press of that button: the setup page it opens, or what it started. */
const pressOnWindows = async (does: OverviewAction) => {
  const started: string[] = [];
  const pressed = await overviewActions({
    onMutate: undefined,
    // The supervisor starts only a part it runs.
    retry: (part) => {
      started.push(part);
      return Promise.resolve(SUPERVISED.has(part));
    },
    run: (args) => {
      started.push(args.join(" "));
      return Promise.resolve({ code: 0 });
    },
  })(does, new AbortController().signal);
  return { pressed, started };
};
const SUPERVISED = new Set(
  WINDOWS_HOST.supervised({
    agentService: true,
    canRunVoiceServer: true,
    hasHomeserver: true,
  }).map((args) => args.join(" "))
);

test.each<
  [string, string, Integration[], Partial<SourcesRead>, OverviewAction]
>([
  [
    "a voice server that runs but doesn't answer",
    "voice",
    [needing("voice", "broken", { group: "voice" }), pendant("working")],
    {},
    { kind: "retry", part: "voice run server" },
  ],
  [
    "speech to text never set up",
    "voice",
    [
      needing("voice", "broken", {
        group: "voice",
        why: SPEECH_NEEDS_SETUP_WHY.cloudChosen,
      }),
      pendant("working"),
    ],
    {},
    { kind: "page", page: "langs" },
  ],
  [
    "an unreadable archive he hid from memory",
    "gmail",
    [gmail("broken")],
    { hidden: ["gmail"] },
    { kind: "retry", part: "archive" },
  ],
  [
    "an unreadable Gmail archive, a row setup hides",
    "gmail",
    [{ ...gmail("broken"), isHiddenInSetup: true }],
    {},
    { kind: "retry", part: "archive" },
  ],
  [
    "an unreadable WhatsApp archive",
    "whatsapp",
    [whatsapp("broken", { why: archiveWhyOf("network:whatsapp") })],
    { bridges: { checking: [], down: ["whatsapp"] } },
    { kind: "retry", part: "archive" },
  ],
  [
    "WhatsApp's bridge down",
    "whatsapp",
    [whatsapp("broken")],
    {
      bridges: { checking: [], down: ["whatsapp"] },
    },
    { kind: "retry", part: "chat-sync" },
  ],
  [
    "WhatsApp signed out",
    "whatsapp",
    [
      whatsapp("waiting_on_user", {
        requirements: [{ done: false, kind: "sign_in", with: "network" }],
      }),
    ],
    {},
    { account: null, kind: "sign_in", with: "whatsapp" },
  ],
  [
    "Google signed out",
    "gmail",
    [needing("google", "waiting_on_user"), gmail("working")],
    {
      google: {
        accounts: [{ address: "me@example.com", valid: false }],
        short: [],
      },
    },
    { account: "me@example.com", kind: "sign_in", with: "google" },
  ],
  [
    "the AI's missing key",
    "ai",
    [
      needing("ai", "waiting_on_user", {
        group: "ai",
        requirements: [
          { done: false, kind: "key", name: "API key", opens: "" },
        ],
      }),
    ],
    {},
    { kind: "page", page: "ai" },
  ],
  [
    "the AI signed out",
    "ai",
    [
      needing("ai", "waiting_on_user", {
        group: "ai",
        requirements: [{ done: false, kind: "sign_in", with: "claude" }],
      }),
    ],
    {},
    { kind: "page", page: "ai" },
  ],
])(
  "%s: its row opens Life's window, which fixes it",
  async (_, node, list, own, fix) => {
    expect(trayRowsOf(list)[0]?.opensLife).toBe(true);
    expect(fixInWindow(node, list, own)).toEqual(fix);
    const { pressed, started } = await pressOnWindows(fix);
    expect(pressed.why).toBeUndefined();
    expect(pressed.page !== undefined || started.length > 0).toBe(true);
  }
);

test("a row Life's window can't fix opens nothing, nor does one that works", () => {
  const opens = (...list: Integration[]) => trayRowsOf(list)[0]?.opensLife;
  const health = needing("source:apple-health", "broken", {
    isHiddenInSetup: true,
    source: "apple-health",
  });
  const phoneSilent = { ...pendant("broken"), why: PHONE_SILENT_WHY };
  expect(opens(needing("payments", "broken", { isHiddenInSetup: true }))).toBe(
    undefined
  );
  expect(opens(needing("source:git", "broken", { source: "git" }))).toBe(
    undefined
  );
  expect(opens(health)).toBeUndefined();
  expect(opens(phoneSilent)).toBeUndefined();
  expect(fixInWindow("voice", [phoneSilent])).toBeUndefined();
  expect(opens(whatsapp("working"))).toBeUndefined();
  expect(opens(needing("ai", "connecting"))).toBeUndefined();
  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(script).toContain("elseif (Prop $row 'opensLife')");
});

test("Google without Gmail opens setup's sources page, only for a sign-in a check proved missing", () => {
  const rowOf = (
    state: IntegrationState,
    requirement: { done?: boolean; isUnread?: true },
    mail: IntegrationState = "off"
  ) =>
    trayRowsOf([
      needing("google", state, {
        requirements: [
          { done: false, kind: "sign_in", with: "google", ...requirement },
        ],
      }),
      gmail(mail),
    ]).find((r) => r.text === "google");
  // Signed out, then one account of several short of a grant (the sign-in itself is done).
  for (const requirement of [{}, { done: true }]) {
    const row = rowOf("waiting_on_user", requirement);
    expect(row?.connectsGoogle).toBe(true);
    expect(row?.opensLife).toBeUndefined();
  }
  // With Gmail on, Life's window still holds the fix.
  const withMail = rowOf("waiting_on_user", {}, "working");
  expect([withMail?.opensLife, withMail?.connectsGoogle]).toEqual([
    true,
    undefined,
  ]);
  // Not checked, unread, working: nothing to click. Off: no row.
  for (const row of [
    rowOf("connecting", { done: true }),
    rowOf("waiting_on_user", { isUnread: true }),
    rowOf("working", { done: true }),
  ]) {
    expect(row).toBeDefined();
    expect([row?.opensLife, row?.connectsGoogle]).toEqual([
      undefined,
      undefined,
    ]);
  }
  expect(rowOf("off", {})).toBeUndefined();
  expect(clickOf('{"click":"connect-google"}')).toBe("connect-google");
  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(script).toContain("elseif (Prop $row 'connectsGoogle')");
  expect(script).toContain("Click 'connect-google'");
});

test("messaging rows that need sign-in open Messaging sign-in directly, while signed-in ones do not", () => {
  const rows = trayRowsOf([
    whatsapp("waiting_on_user", {
      name: "WhatsApp",
      needsSignIn: true,
      why: "Signed out",
    }),
    needing("network:telegram", "broken", {
      group: "messaging",
      name: "Telegram",
      needsSignIn: true,
      source: "telegram",
      why: "Session expired",
    }),
    needing("network:signal", "working", {
      bridgeLinked: true,
      group: "messaging",
      name: "Signal",
      source: "signal",
    }),
    needing("network:instagram", "broken", {
      group: "messaging",
      name: "Instagram",
      needsSignIn: true,
      source: "instagram",
      storeAbsent: true,
    }),
  ]);

  expect(rows).toEqual([
    {
      dot: "broken",
      line: "Signed out",
      signIn: true,
      text: "WhatsApp",
    },
    {
      dot: "broken",
      line: "Session expired",
      signIn: true,
      text: "Telegram",
    },
    {
      dot: "broken",
      opensLife: true,
      text: "Instagram",
    },
    {
      dot: "ok",
      text: "Signal",
    },
  ]);

  expect(clickOf('{"click":"messaging-sign-in"}')).toBe("messaging-sign-in");
  expect(trayStepOf("messaging-sign-in")).toBe("messaging");

  const clicks: string[] = [];
  dispatchTrayLine('{"click":"messaging-sign-in"}', {
    onClick: (c) => {
      clicks.push(c);
    },
    onFailureClick: () => undefined,
    onHandoffAck: () => undefined,
    onHandoffClick: () => undefined,
    onHandoffDismiss: () => undefined,
    onRecordingsPick: () => undefined,
    onUpdateAction: () => undefined,
  });
  expect(clicks).toEqual(["messaging-sign-in"]);

  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(script).toContain("elseif (Prop $row 'signIn')");
  expect(script).toContain("Click 'messaging-sign-in'");
  expect(script).toContain('ToolStripMenuItem("      Sign back in")');
});

test("the icon carries the flag's dot while anything is broken, even one that is off", () => {
  const working = [integration({ name: "Google", state: "working" })];
  expect(trayMenuOf(working).broken).toBe(false);
  expect(trayMenuOf([]).rows).toEqual([]);
  const broken = [
    ...working,
    integration({ name: "Voice", state: "broken", why: "Not answering" }),
  ];
  expect(trayMenuOf(broken)).toEqual({
    broken: true,
    rows: [
      { dot: "broken", line: "Not answering", opensLife: true, text: "Voice" },
      { dot: "ok", text: "Google" },
    ],
    showExportRecordings: false,
    showTeachVoice: false,
  });
  // A waiting row needs him but breaks nothing: the Mac's icon counts a broken one alone.
  expect(
    trayMenuOf([integration({ name: "Claude", state: "waiting_on_user" })])
      .broken
  ).toBe(false);
});

test("the menu the tray reads is one JSON line, and its clicks are the ones it knows", () => {
  const menu = trayMenuOf([integration({ name: "Google", state: "working" })]);
  const message = trayMessageOf(menu, NO_DIAGNOSTICS);
  expect(message).not.toContain("\n");
  expect(JSON.parse(message)).toEqual({ ...menu, diagnostics: NO_DIAGNOSTICS });
  expect(clickOf('{"click":"pair-an-app"}')).toBe("pair-an-app");
  expect(clickOf('{"click":"set-up-life"}')).toBe("set-up-life");
  expect(clickOf('{"click":"open-life"}')).toBe("open-life");
  expect(clickOf('{"click":"quit"}')).toBe("quit");
  expect(clickOf('{"click":"agent-accounts"}')).toBe("agent-accounts");
  expect(clickOf('{"click":"teach-your-voice"}')).toBe("teach-your-voice");
  // A step `tray.ps1` never writes is not one of its clicks.
  expect(clickOf('{"click":"setup"}')).toBeUndefined();
  expect(clickOf('{"click":"step:langs"}')).toBeUndefined();
  // A child's own output is never a click.
  expect(clickOf("Compiling…")).toBeUndefined();
  expect(clickOf('{"click":"rm -rf"}')).toBeUndefined();
});

test("Life's own failures sit after the handed-off steps, in the Mac's order, and flag the icon", () => {
  const menu = trayMenuOf(
    [integration({ name: "Google", state: "working" })],
    [
      {
        acknowledgedAt: null,
        action: { kind: "none" as const },
        id: "fix:sample",
        requestedAt: "2026-12-18T14:00:00.000Z",
        title: "Sample step",
      },
    ]
  );
  expect(withFailures(menu, [])).toBe(menu);
  const failing = withFailures({ ...menu, broken: false }, [
    { canRetry: true, id: "nightly", reason: "Night" },
    { canDismiss: true, id: "voiceExport", reason: "Export" },
    { canRetry: true, id: "gateway", reason: "Gateway" },
    { canRetry: true, id: "integrations", reason: "Connections" },
    { canRetry: true, id: "app", reason: "App" },
  ]);
  expect(failing.broken).toBe(true);
  expect(failing.rows.map((row) => row.text)).toEqual([
    "Sample step",
    "App",
    "Connections",
    "Gateway",
    "Export",
    "Night",
    "Google",
  ]);
  expect(failing.rows[4]).toEqual({
    dot: "broken",
    failure: { canDismiss: true, id: "voiceExport" },
    text: "Export",
  });
});

test("Try again and Dismiss name one failure, and nothing else is a failure's click", () => {
  expect(failureClickOf('{"click":"failure-retry:voice run server"}')).toEqual({
    action: "retry",
    id: "voice run server",
  });
  expect(failureClickOf('{"click":"failure-dismiss:voiceImport"}')).toEqual({
    action: "dismiss",
    id: "voiceImport",
  });
  expect(failureClickOf('{"click":"failure-retry:"}')).toBeUndefined();
  expect(failureClickOf('{"click":"failure-stop:gateway"}')).toBeUndefined();
  expect(failureClickOf('{"click":"quit"}')).toBeUndefined();
});

test("a recordings folder is a full Windows path with one of two actions, its letters kept", () => {
  const line = (recordings: unknown) => JSON.stringify({ recordings });
  expect(
    recordingsPickOf(
      String.raw`{"recordings":{"action":"import","path":"D:\\Caf\u00e9 copies"}}`
    )
  ).toEqual({ action: "import", path: String.raw`D:\Café copies` });
  expect(
    recordingsPickOf(line({ action: "export", path: "--help" }))
  ).toBeUndefined();
  expect(
    recordingsPickOf(line({ action: "delete", path: String.raw`D:\Copies` }))
  ).toBeUndefined();
  expect(recordingsPickOf("not json")).toBeUndefined();
});

test("Imports and Voice sit before AI accounts, the words both menus share in the Mac's own, off while recordings run", () => {
  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  const mac = readFileSync(
    join(import.meta.dir, "../../../../mac/Sources/LifeApp/MenuBar.swift"),
    "utf-8"
  );
  // The Mac imports from Life's window. Windows keeps its menu: a web page can't give Life a folder.
  expect(script).toContain('ToolStripMenuItem("Imports")');
  expect(script).toContain('ToolStripMenuItem("Voice recordings"');
  for (const label of ["Voice", "Export recordings", "Try again", "Dismiss"]) {
    expect(script).toContain(`"${label}"`);
    expect(mac).toMatch(new RegExp(`"${label}…?"`, "u"));
  }
  expect(script.indexOf('("Open Life")')).toBeLessThan(
    script.indexOf("  AddRecordings (")
  );
  expect(script.indexOf("  AddRecordings (")).toBeLessThan(
    script.indexOf('("AI accounts"')
  );
  expect(script.match(/\.Enabled = -not \$running/gu)).toHaveLength(2);
  // Embedder download progress is rendered via standard connecting rows from `tray.ts`, never hardcoded in `tray.ps1`.
  expect(script).not.toContain("semantic search");
});

test("Windows tray shows semantic search download progress only while downloading, without marking the icon broken", () => {
  const totalBytes = 333_590_944;
  expect(
    embedderTrayRowOf({ downloadedBytes: 0, state: "pending", totalBytes })
  ).toBeUndefined();
  expect(
    embedderTrayRowOf({ downloadedBytes: 0, state: "disabled", totalBytes })
  ).toBeUndefined();
  expect(
    embedderTrayRowOf({
      downloadedBytes: totalBytes,
      state: "ready",
      totalBytes,
    })
  ).toBeUndefined();

  const downloading = {
    downloadedBytes: 140_509_184,
    state: "downloading" as const,
    totalBytes,
  };
  expect(embedderTrayRowOf(downloading)).toEqual({
    dot: "connecting",
    line: "134 of 318 MB · keyword search works now",
    text: "Downloading semantic search (42%)",
  });
  expect(
    embedderTrayRowOf({
      downloadedBytes: totalBytes + 5_000_000,
      state: "downloading",
      totalBytes,
    })
  ).toEqual({
    dot: "connecting",
    line: "318 of 318 MB · keyword search works now",
    text: "Downloading semantic search (100%)",
  });

  const menu = trayMenuOf(
    [integration({ name: "Google", state: "working" })],
    [],
    undefined,
    downloading
  );
  expect(menu.broken).toBe(false);
  expect(menu.rows).toEqual([
    { dot: "ok", text: "Google" },
    {
      dot: "connecting",
      line: "134 of 318 MB · keyword search works now",
      text: "Downloading semantic search (42%)",
    },
  ]);
});

test("S6 Windows tray: handed-off steps sit first with flag dot and broken badge, and ack/click lines parse cleanly", () => {
  const handoff = {
    acknowledgedAt: null,
    action: { kind: "setup-page" as const, page: "backup" as const },
    detail: "Choose a backup location",
    id: "setup:backup",
    requestedAt: "2026-12-18T14:00:00.000Z",
    title: "Set up backup",
  };
  const menu = trayMenuOf(
    [integration({ name: "Google", state: "working" })],
    [handoff]
  );
  expect(menu).toEqual({
    broken: true,
    rows: [
      {
        dot: "broken",
        handoffId: "setup:backup",
        line: "Choose a backup location",
        text: "Set up backup",
      },
      { dot: "ok", text: "Google" },
    ],
    showExportRecordings: false,
    showTeachVoice: false,
  });
  expect(handoffAckOf('{"ack":["setup:backup"]}')).toEqual(["setup:backup"]);
  expect(handoffAckOf('{"ack":[]}')).toBeUndefined();
  expect(handoffClickOf('{"click":"handoff:setup:backup"}')).toBe(
    "setup:backup"
  );
  expect(handoffClickOf('{"click":"quit"}')).toBeUndefined();
  expect(handoffDismissOf('{"click":"handoff-dismiss:setup:backup"}')).toBe(
    "setup:backup"
  );
  expect(handoffDismissOf('{"click":"handoff-dismiss:"}')).toBeUndefined();
  expect(handoffDismissOf('{"click":"quit"}')).toBeUndefined();
});

test("S6 Windows supervisor wiring: tray lines dispatch clicks, acks, and dismiss; setup pages open directly; Windows copy never says menu bar", () => {
  const clicks: string[] = [];
  const acks: string[][] = [];
  const handoffClicks: string[] = [];
  const handoffDismisses: string[] = [];
  const updateActions: TrayUpdateAction[] = [];
  const others: unknown[] = [];
  const handlers = {
    onFailureClick: (click: unknown) => {
      others.push(click);
    },
    onRecordingsPick: (pick: unknown) => {
      others.push(pick);
    },
    onClick: (c: string) => {
      clicks.push(c);
    },
    onHandoffAck: (ids: string[]) => {
      acks.push(ids);
    },
    onHandoffClick: (id: string) => {
      handoffClicks.push(id);
    },
    onHandoffDismiss: (id: string) => {
      handoffDismisses.push(id);
    },
    onUpdateAction: (action: TrayUpdateAction) => {
      updateActions.push(action);
    },
  };

  dispatchTrayLine('{"click":"pair-an-app"}', handlers);
  dispatchTrayLine('{"click":"failure-retry:nightly"}', handlers);
  dispatchTrayLine(
    '{"recordings":{"action":"export","path":"D:\\\\Copies"}}',
    handlers
  );
  dispatchTrayLine('{"ack":["setup:backup"]}', handlers);
  dispatchTrayLine('{"click":"handoff:setup:backup"}', handlers);
  dispatchTrayLine('{"click":"handoff-dismiss:setup:backup"}', handlers);
  dispatchTrayLine(
    '{"update":{"prompt":1,"deferred":false,"action":"later","version":"0.2.0"}}',
    handlers
  );
  dispatchTrayLine(
    '{"update":{"prompt":1,"deferred":false,"version":"0.2.0","action":"accept"}}',
    handlers
  );

  expect(clicks).toEqual(["pair-an-app"]);
  expect(others).toEqual([
    { action: "retry", id: "nightly" },
    { action: "export", path: "D:\\Copies" },
  ]);
  expect(acks).toEqual([["setup:backup"]]);
  expect(handoffClicks).toEqual(["setup:backup"]);
  expect(handoffDismisses).toEqual(["setup:backup"]);
  expect(updateActions).toEqual([
    { prompt: 1, deferred: false, action: "later", version: "0.2.0" },
    { prompt: 1, deferred: false, action: "accept", version: "0.2.0" },
  ]);

  const pagesOpened: (string | undefined)[] = [];
  const actionsOpened: string[] = [];
  handleWindowsHandoffClick("setup:backup", {
    openAction: (id) => {
      actionsOpened.push(id);
      return Promise.resolve();
    },
    openPage: (step) => {
      pagesOpened.push(step);
    },
    readHandoff: () => ({
      acknowledgedAt: "2026-12-18T14:00:01.000Z",
      action: {
        kind: "setup-page",
        page: "backup",
      },
      id: "setup:backup",
      requestedAt: "2026-12-18T14:00:00.000Z",
      title: "Set up backup",
    }),
  });
  handleWindowsHandoffClick("setup:ai", {
    openAction: (id) => {
      actionsOpened.push(id);
      return Promise.resolve();
    },
    openPage: (step) => {
      pagesOpened.push(step);
    },
    readHandoff: () => ({
      acknowledgedAt: null,
      action: { kind: "setup-page", page: "ai" },
      id: "setup:ai",
      requestedAt: "2026-12-18T14:00:00.000Z",
      title: "Set up AI",
    }),
  });
  expect(pagesOpened).toEqual(["backup", "ai"]);
  expect(actionsOpened).toEqual([]);

  expect(computerHandoffShownLine(true)).toBe("Shown on your computer");
  expect(computerHandoffShownLine(true)).not.toContain("menu bar");
  expect(computerHandoffShownLine(false)).toBe(
    "Shown in Life's menu bar on your computer"
  );
});

test("Windows tray update offer serializes cleanly and updateActionOf validates strict accept/later lines", () => {
  const menu = trayMenuOf(
    [integration({ name: "Google", state: "working" })],
    [],
    {
      notes: "Faster startup\nSafer prompts",
      prompt: 1,
      state: "available",
      version: "0.2.0",
    }
  );
  expect(menu.broken).toBe(false);
  expect(JSON.parse(trayMessageOf(menu, NO_DIAGNOSTICS))).toEqual({
    broken: false,
    diagnostics: NO_DIAGNOSTICS,
    rows: [{ dot: "ok", text: "Google" }],
    showExportRecordings: false,
    showTeachVoice: false,
    update: {
      notes: "Faster startup\nSafer prompts",
      prompt: 1,
      state: "available",
      version: "0.2.0",
    },
  });

  // Pendant row only shows when paired; Voice service row only shows when broken as "Voice service stopped".
  const voiceWorking: Integration = {
    ...integration({ name: "Voice", state: "working" }),
    group: "voice",
    id: "voice",
  };
  const voiceBroken: Integration = {
    ...voiceWorking,
    state: "broken",
    why: "Not answering",
  };
  const pendantUnpaired: Integration = {
    ...integration({ name: "Recordings", state: "connecting" }),
    group: "voice",
    id: "pendant",
    requirements: [{ done: false, kind: "device", what: "pendant" }],
  };
  const pendantPaired: Integration = {
    ...pendantUnpaired,
    requirements: [{ done: true, kind: "device", what: "pendant" }],
    state: "working",
  };
  expect(trayMenuOf([voiceWorking, pendantUnpaired])).toEqual({
    broken: false,
    rows: [],
    showExportRecordings: false,
    showTeachVoice: false,
  });
  expect(
    trayMenuOf([voiceBroken, pendantUnpaired], [], undefined, undefined, {
      showExportRecordings: true,
    })
  ).toEqual({
    broken: true,
    rows: [
      {
        dot: "broken",
        line: "Not answering",
        opensLife: true,
        text: "Voice service stopped",
      },
    ],
    showExportRecordings: true,
    showTeachVoice: false,
  });
  expect(trayMenuOf([voiceWorking, pendantPaired])).toEqual({
    broken: false,
    rows: [{ dot: "ok", text: "Recordings" }],
    showExportRecordings: false,
    showTeachVoice: true,
  });

  expect(
    updateActionOf(
      '{"update":{"prompt":1,"deferred":false,"action":"accept","version":"0.2.0"}}'
    )
  ).toEqual({ prompt: 1, deferred: false, action: "accept", version: "0.2.0" });
  expect(
    updateActionOf(
      '{"update":{"prompt":1,"deferred":false,"version":"0.2.0.1","action":"later"}}'
    )
  ).toEqual({
    prompt: 1,
    deferred: false,
    action: "later",
    version: "0.2.0.1",
  });
  expect(
    updateActionOf(
      '{"update":{"prompt":1,"deferred":false,"action":"install","version":"0.2.0"}}'
    )
  ).toBeUndefined();
  expect(
    updateActionOf(
      '{"update":{"prompt":1,"deferred":false,"action":"accept","version":"0.2.0; calc"}}'
    )
  ).toBeUndefined();
  expect(
    updateActionOf(
      '{"update":{"prompt":1,"deferred":false,"action":"accept","version":"0.2.0","x":1}}'
    )
  ).toBeUndefined();
  expect(updateActionOf('{"click":"quit"}')).toBeUndefined();
  expect(updateActionOf("not json")).toBeUndefined();
});

test("tray.ps1 stays ASCII-safe, nonblocking, guards hidden-launch ShowWindow visibility, and exposes the native update prompt UIA contract", () => {
  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(Array.from(script).every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
  // The one modal window, the folder's, runs on a thread of its own: never on the menu's.
  const folder = script.slice(
    script.indexOf("public static class LifeFolder"),
    script.indexOf("public static class LifeStdin")
  );
  expect(folder).toContain("ApartmentState.STA");
  expect(folder).toContain("t.IsBackground = true");
  expect(script.replace(folder, "")).not.toContain("ShowDialog(");
  expect(script).not.toContain("MessageBox");
  for (const token of [
    '"LifeUpdatePrompt"',
    '"UpdateHeading"',
    '"UpdateNotes"',
    '"UpdateStatus"',
    '"UpdateLaterButton"',
    '"UpdateNowButton"',
    '"Update Life to "',
    'UpdateAction "accept"',
    'UpdateAction "later"',
    "public static class LifeWin",
    "EnsureVisible",
    "IsWindowVisible",
    "ShowWindow",
    "SetForegroundWindow",
    "$menu.add_Opened(",
    '"update-prompt-hidden"',
    "$notify.add_BalloonTipClicked(",
    "$notify.add_BalloonTipClosed(",
    "function ShowHandoffBalloon(",
    "function FlushNextHandoffBalloon",
    "$notify.ShowBalloonTip(",
    "$script:notifiedHandoffs",
    "$script:pendingHandoffBalloons",
    "$script:activeBalloonHandoffId",
    '"handoff-notified "',
    '"handoff-balloon-clicked "',
    'Click ("handoff:" + $hid)',
  ]) {
    expect(script).toContain(token);
  }
  // Handoff balloon notifications live strictly inside tray.ps1; core/platform.ts must never be widened for report notifications.
  const platform = readFileSync(
    join(import.meta.dir, "../../core/platform.ts"),
    "utf-8"
  );
  expect(platform).not.toContain("ShowBalloonTip");
  expect(platform).not.toContain("handoff");
});

test("Save diagnostics saves the supervisor's last fixed summary itself, never a log, and says when it couldn't", () => {
  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  const copy = script.slice(
    script.indexOf("function CopyDiagnostics"),
    script.indexOf("function AddDiagnostics")
  );
  expect(copy).toContain("'setup-summary.json'");
  expect(copy).toContain("'setup-events.json'");
  expect(copy).toContain("supervisorFrozen");
  expect(copy).toContain('"t save diagnostics."');
  expect(copy).toContain("ShowBalloonTip(");
  expect(copy).not.toContain("$Logs");
  expect(copy).not.toContain("Get-ChildItem");
  expect(script).not.toContain("CheckLog");
});

test("the diagnostics summary holds fixed words alone: no name, address, reason or error text", () => {
  const record = diagnosticsRecordOf();
  record.stage("started", "ok");
  record.stage("minute", "failed");
  record.integrations([
    {
      ...integration({
        name: "Avery’s notes",
        state: "broken",
        why: "C:\\Users\\Avery is unreadable",
      }),
      id: "source:notes",
    },
    {
      ...integration({ name: "Google", state: "working" }),
      id: "google:avery@example.com",
    },
  ]);
  const saved = record.summary({ phonePaired: false, started: true });
  expect(saved.summary).toMatchObject({
    activeFailureIds: ["minute"],
    integrations: [
      {
        group: "sources",
        id: "source:notes",
        needsSignIn: false,
        state: "broken",
      },
    ],
    phonePaired: false,
    platform: "windows",
    schemaVersion: 1,
    started: true,
  });
  expect(saved.events.map((e) => [e.operation, e.outcome])).toEqual([
    ["started", "ok"],
    ["minute", "failed"],
  ]);
  expect(JSON.stringify(saved)).not.toMatch(/avery|users|unreadable/iu);
  // The next minute tries again: what failed before it is an event, no longer a failure now.
  record.minute();
  for (let i = 0; i < 150; i += 1) {
    record.stage("menu_told", "ok");
  }
  const later = record.summary({ phonePaired: true, started: true });
  expect(later.summary.activeFailureIds).toEqual([]);
  expect(later.events).toHaveLength(100);
});

test("check-windows-update.ps1 preserves full real-UI consent proof and captures tray window and log diagnostics on failure", () => {
  const script = readFileSync(
    join(
      import.meta.dir,
      "../../../../../scripts/packaging/check-windows-update.ps1"
    ),
    "utf-8"
  );
  // Embedded PS 5.1 helper is written with -Encoding Ascii, so the script stays ASCII-safe.
  expect(Buffer.from(script, "utf8").every((byte) => byte < 128)).toBe(true);
  for (const token of [
    "read-prompt",
    "the populated Update Life prompt",
    "EnumChildWindows",
    "SendMessageTimeout",
    "IsWindowEnabled",
    "VisibleChildren",
    "$caption -eq 'Later'",
    "$caption -eq 'Update'",
    "$caption -like 'Life * is available'",
    "$state.heading -ne $wantHeading",
    "UpdateLaterButton",
    "open-tray-item",
    "UpdateNowButton",
    "wait-status",
    "AllWindowsOf",
    "DiagnoseTray",
    "Logs/tray.log",
    "Logs/life-supervisor.log",
  ]) {
    expect(script).toContain(token);
  }
  const waitUpdaterExit = script.indexOf(
    "Update.exe to exit and flush its log"
  );
  const checkNewApply = script.indexOf(
    "Update.exe exited without recording a new Command: Apply in velopack_LifeApp.log"
  );
  const splitApply = script.indexOf("-split 'Command: Apply'");
  expect(waitUpdaterExit).toBeGreaterThan(-1);
  expect(checkNewApply).toBeGreaterThan(waitUpdaterExit);
  expect(splitApply).toBeGreaterThan(checkNewApply);
});

test("windows-tray-move-life: move-life click maps to move step and tray.ps1 mirrors Mac Move Life menu labels", () => {
  expect(clickOf('{"click":"move-life"}')).toBe("move-life");
  expect(trayStepOf("move-life")).toBe("move");
  const ps1 = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(ps1).toContain("Move to another computer");
  expect(ps1).toContain("Life is ready to move");
  expect(ps1).toContain('Click "move-life"');
});

test("tray.ps1 writes tray.log with ReadWrite sharing and retries wrapped IOException, and logs started after arming the pump", () => {
  const ps1 = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(ps1).toContain("[System.IO.File]::Open(");
  expect(ps1).toContain("[System.IO.FileShare]::ReadWrite");
  // PowerShell 5.1 wraps .NET File.Open exceptions in MethodInvocationException, so Note must unwrap InnerException.
  expect(ps1).not.toContain("catch [System.IO.IOException]");
  expect(ps1).toContain("$ex.InnerException");
  expect(ps1).toContain("[System.IO.IOException]");
  expect(ps1.indexOf('Note "started"')).toBeGreaterThan(
    ps1.indexOf("$pump.Start()")
  );
});
