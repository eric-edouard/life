import { expect, test } from "bun:test";

import { SOURCES } from "../../memory/units/sources";
import { SETTING_DEFINITIONS } from "../../wire/settings/setting-definitions";
import SETTINGS_LINKS from "../../wire/settings/settings-links.json" with { type: "json" };
import { notConnected } from "./not-connected";

test("a new user's agent hears each thing not connected, with a page that exists", () => {
  const missing = notConnected({ sources: [] });
  expect(missing.map((m) => m.what)).toEqual(["messages", "mail", "calendar"]);
  const pages = new Set<string>([
    ...SETTINGS_LINKS.pages,
    ...SETTING_DEFINITIONS.map((d) => d.key),
  ]);
  for (const { connectAt } of missing) {
    expect(pages).toContain(
      connectAt.replace("life://open?screen=settings/", "")
    );
  }
});

test("what is connected is not listed, and a source that can't be read is not connected", () => {
  const linked = SOURCES.filter(
    (s) => s.name === "telegram" || s.name === "gmail"
  );
  expect(
    notConnected({ sources: ["telegram", "gmail"] }, () => linked)
  ).toEqual([
    {
      connectAt: "life://open?screen=settings/appointmentsCalendar",
      what: "calendar",
    },
  ]);
  expect(
    notConnected({ sources: ["imessage", "mail"] }, () => []).map((m) => m.what)
  ).toEqual(["messages", "mail", "calendar"]);
});
