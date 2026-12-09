import { expect, test } from "bun:test";
import type { Tool } from "@modelcontextprotocol/server";
import { setSettings, settings } from "../../core/settings";
import { askPageOf } from "../../memory/decisions/decision-request";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { buildServer } from "./mcp";
import { toolPageOf } from "./mcp-tool";
import { peopleAndOrganizationsPage } from "./tools/memory-read-tools";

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

test("each tool's description stays within 600 characters, all within 15,200, and `fetch` opens a tool's page exactly when its description names it", async () => {
  const bearer = await token();
  const { json } = await rpc(bearer, "tools/list");
  const tools: Tool[] = json.result.tools;
  const said = tools.map((t) => t.description ?? "");
  expect(Math.max(...said.map((d) => d.length))).toBeLessThanOrEqual(600);
  // 15,200 since Settings' three writes (`open_mac_step`, `revoke_paired_app`, `change_design`, 9 Dec 2026), each one line.
  expect(said.join("").length).toBeLessThanOrEqual(15_200);
  for (const id of new Set(said.join(" ").match(/ask\/(card|options)/g))) {
    expect(askPageOf(id), id).toBeTruthy();
  }
  const opened = await Promise.all(
    tools.map(async (t) => {
      const { json: r } = await rpc(bearer, "tools/call", {
        arguments: { id: `ask/${t.name}` },
        name: "fetch",
      });
      return !r.result.content[0].text.includes("no page ask/");
    })
  );
  const named = tools.map(
    (t, i) => said[i]?.includes(`ask/${t.name}`) ?? false
  );
  expect(opened).toEqual(named);
  expect(named.filter(Boolean).length).toBeGreaterThan(15);
  // A reads-only server holds only its reads' pages.
  const reads = buildServer("reads");
  expect(toolPageOf(reads, "ask/read_inbox")).toBeTruthy();
  expect(toolPageOf(reads, "ask/correct_memory")).toBeUndefined();
});
