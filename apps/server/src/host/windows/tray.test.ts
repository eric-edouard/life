import { expect, test } from "bun:test";
import type { IntegrationState } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import { clickOf, trayMenuOf, trayMessageOf, trayRowsOf } from "./tray";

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

test("the menu the tray reads is one JSON line, and its clicks are the three it knows", () => {
  const menu = trayMenuOf([integration({ name: "Google", state: "working" })]);
  expect(trayMessageOf(menu)).toBe(
    '{"broken":false,"rows":[{"dot":"ok","text":"Google"}]}'
  );
  expect(clickOf('{"click":"pair-an-app"}')).toBe("pair-an-app");
  expect(clickOf('{"click":"set-up-life"}')).toBe("set-up-life");
  expect(clickOf('{"click":"quit"}')).toBe("quit");
  // A step `tray.ps1` never writes is not one of its clicks.
  expect(clickOf('{"click":"setup"}')).toBeUndefined();
  // A child's own output is never a click.
  expect(clickOf("Compiling…")).toBeUndefined();
  expect(clickOf('{"click":"rm -rf"}')).toBeUndefined();
});
