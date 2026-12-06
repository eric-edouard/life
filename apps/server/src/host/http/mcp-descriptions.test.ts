import { expect, test } from "bun:test";
import type { Tool } from "@modelcontextprotocol/server";
import { setSettings, settings } from "../../core/settings";
import { askPageOf } from "../../memory/card-request";
import { peopleAndOrganizationsPage } from "./mcp";
import { rpc, token } from "./mcp-test-harness";
import { toolPageOf } from "./mcp-tool";

test("read_people_and_organizations' page tells only of the parts whose add-on is on", () => {
  const was = settings().personal ?? null;
  try {
    setSettings({ personal: null });
    const off = peopleAndOrganizationsPage();
    expect(off).toContain("communicationStyle");
    for (const word of ["persona", "story", "get along", "together or not"]) {
      expect(off).not.toContain(word);
    }
    setSettings({
      personal: {
        histories: { from: "2026-01" },
        personas: {},
        relationships: {},
      },
    });
    const on = peopleAndOrganizationsPage();
    for (const word of ["`persona`", "`story`", "get along"]) {
      expect(on).toContain(word);
    }
  } finally {
    setSettings({ personal: was });
  }
});

test("each tool's description stays within 600 characters, all within 15,000, and every page they name opens", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const said: string[] = json.result.tools.map((t: Tool) => t.description);
  expect(Math.max(...said.map((d) => d.length))).toBeLessThanOrEqual(600);
  expect(said.join("").length).toBeLessThanOrEqual(15_000);
  const pages = new Set(said.join(" ").match(/ask\/[a-z_]+/g));
  expect(pages.size).toBeGreaterThan(15);
  for (const id of pages) {
    expect(toolPageOf(id) ?? askPageOf(id), id).toBeTruthy();
  }
});
