import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { computerHandoffShownLine } from "../../memory/asks/computer-handoff";
import type { IntegrationState } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import { diagnosticsRecordOf } from "./diagnostics";
import {
  dispatchTrayLine,
  handleWindowsHandoffClick,
  trayStepOf,
} from "./supervise";
import type { TrayUpdateAction } from "./tray";
import {
  clickOf,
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
  ...(o.backfill ? { backfill: o.backfill } : {}),
  group: "sources",
  icon: "google",
  id: `source:${o.name.toLowerCase()}`,
  name: o.name,
  privacy: "read on this computer",
  requirements: [],
  state: o.state,
  value: { answer: "made up", ask: "made up" },
  ...(o.why ? { why: o.why } : {}),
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

test("a row that needs him opens the page that mends it; one that works opens nothing", () => {
  const stepOf = (over: Partial<Integration>) =>
    trayRowsOf([
      { ...integration({ name: "Sample", state: "broken" }), ...over },
    ])[0]?.step;
  expect(stepOf({ group: "ai" })).toBe("ai");
  expect(stepOf({ group: "voice", state: "waiting_on_user" })).toBe("langs");
  expect(stepOf({ group: "messaging" })).toBe("sources");
  expect(stepOf({ group: "voice", state: "working" })).toBeUndefined();
  expect(stepOf({ group: "ai", state: "connecting" })).toBeUndefined();
  // The pendant waits on his phone: no page here mends it.
  expect(stepOf({ group: "voice", id: "pendant" })).toBeUndefined();
  expect(trayStepOf("step:langs")).toBe("langs");
  const script = readFileSync(join(import.meta.dir, "tray.ps1"), "utf-8");
  expect(script).toContain('Click ("step:" + $sender.Tag)');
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
      { dot: "broken", line: "Not answering", step: "sources", text: "Voice" },
      { dot: "ok", text: "Google" },
    ],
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
  expect(clickOf('{"click":"step:langs"}')).toBe("step:langs");
  expect(clickOf('{"click":"step:anything"}')).toBeUndefined();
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
  // Windows never downloads the search model, so its tray shows no download of it.
  expect(script).not.toContain("semantic search");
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
    update: {
      notes: "Faster startup\nSafer prompts",
      prompt: 1,
      state: "available",
      version: "0.2.0",
    },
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
