import { expect, test } from "bun:test";

import { computerHandoffShownLine } from "../../memory/asks/computer-handoff";
import type { IntegrationState } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import { dispatchTrayLine, handleWindowsHandoffClick } from "./supervise";
import {
  clickOf,
  handoffAckOf,
  handoffClickOf,
  handoffDismissOf,
  trayMenuOf,
  trayMessageOf,
  trayRowsOf,
} from "./tray";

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
      { dot: "broken", line: "Not answering", text: "Voice" },
      { dot: "ok", text: "Google" },
    ],
  });
  // A waiting row needs him but breaks nothing: the Mac's icon counts a broken one alone.
  expect(
    trayMenuOf([integration({ name: "Claude", state: "waiting_on_user" })])
      .broken
  ).toBe(false);
});

test("the menu the tray reads is one JSON line, and its clicks are the four it knows", () => {
  const menu = trayMenuOf([integration({ name: "Google", state: "working" })]);
  expect(trayMessageOf(menu)).toBe(
    '{"broken":false,"rows":[{"dot":"ok","text":"Google"}]}'
  );
  expect(clickOf('{"click":"pair-an-app"}')).toBe("pair-an-app");
  expect(clickOf('{"click":"set-up-life"}')).toBe("set-up-life");
  expect(clickOf('{"click":"quit"}')).toBe("quit");
  expect(clickOf('{"click":"agent-accounts"}')).toBe("agent-accounts");
  // A step `tray.ps1` never writes is not one of its clicks.
  expect(clickOf('{"click":"setup"}')).toBeUndefined();
  // A child's own output is never a click.
  expect(clickOf("Compiling…")).toBeUndefined();
  expect(clickOf('{"click":"rm -rf"}')).toBeUndefined();
});

test("S6 Windows tray: handed-off steps sit first with flag dot and broken badge, and ack/click lines parse cleanly", () => {
  const handoff = {
    acknowledgedAt: null,
    action: { kind: "setup-page" as const, page: "messaging" as const },
    detail: "Sign in to Messenger from Life's tray",
    id: "fix:signed-out/messenger",
    requestedAt: "2026-12-18T14:00:00.000Z",
    title: "Sign Messenger back in",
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
        handoffId: "fix:signed-out/messenger",
        line: "Sign in to Messenger from Life's tray",
        text: "Sign Messenger back in",
      },
      { dot: "ok", text: "Google" },
    ],
  });
  expect(handoffAckOf('{"ack":["fix:signed-out/messenger"]}')).toEqual([
    "fix:signed-out/messenger",
  ]);
  expect(handoffAckOf('{"ack":[]}')).toBeUndefined();
  expect(handoffClickOf('{"click":"handoff:fix:signed-out/messenger"}')).toBe(
    "fix:signed-out/messenger"
  );
  expect(handoffClickOf('{"click":"quit"}')).toBeUndefined();
  expect(
    handoffDismissOf('{"click":"handoff-dismiss:fix:signed-out/messenger"}')
  ).toBe("fix:signed-out/messenger");
  expect(handoffDismissOf('{"click":"handoff-dismiss:"}')).toBeUndefined();
  expect(handoffDismissOf('{"click":"quit"}')).toBeUndefined();
});

test("S6 Windows supervisor wiring: tray lines dispatch clicks, acks, and dismiss; network-sign-in opens messaging setup; Windows copy never says menu bar", () => {
  const clicks: string[] = [];
  const acks: string[][] = [];
  const handoffClicks: string[] = [];
  const handoffDismisses: string[] = [];
  const handlers = {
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
  };

  dispatchTrayLine('{"click":"pair-an-app"}', handlers);
  dispatchTrayLine('{"ack":["fix:signed-out/messenger"]}', handlers);
  dispatchTrayLine('{"click":"handoff:fix:signed-out/messenger"}', handlers);
  dispatchTrayLine(
    '{"click":"handoff-dismiss:fix:signed-out/messenger"}',
    handlers
  );

  expect(clicks).toEqual(["pair-an-app"]);
  expect(acks).toEqual([["fix:signed-out/messenger"]]);
  expect(handoffClicks).toEqual(["fix:signed-out/messenger"]);
  expect(handoffDismisses).toEqual(["fix:signed-out/messenger"]);

  const pagesOpened: (string | undefined)[] = [];
  const actionsOpened: string[] = [];
  handleWindowsHandoffClick("fix:signed-out/messenger", {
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
        kind: "network-sign-in",
        label: "Messenger",
        network: "messenger",
      },
      id: "fix:signed-out/messenger",
      requestedAt: "2026-12-18T14:00:00.000Z",
      title: "Sign Messenger back in",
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
  expect(pagesOpened).toEqual(["messaging", "ai"]);
  expect(actionsOpened).toEqual([]);

  expect(computerHandoffShownLine(true)).toBe("Shown on your computer");
  expect(computerHandoffShownLine(true)).not.toContain("menu bar");
  expect(computerHandoffShownLine(false)).toBe(
    "Shown in Life's menu bar on your computer"
  );
});
