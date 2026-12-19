import { expect, test } from "bun:test";

import type { Tool } from "@modelcontextprotocol/server";

import { setSettings, settings } from "../../core/settings";
import { readAskPage } from "../../memory/owner-requests/owner-request-pages";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { buildServer, CONNECTOR_TOOLS } from "./mcp";
import { saysOf } from "./mcp-tool";
import { peopleAndOrganizationsPage } from "./tools/memory-read-tools";

test("read_people_and_organizations' page tells only of the parts whose add-on is on", () => {
  const was = settings().personal ?? null;
  try {
    setSettings({ personal: null });
    const off = peopleAndOrganizationsPage();
    expect(off).toContain("communicationStyle");
    for (const word of ["persona", "`story`", "get along", "together or not"]) {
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

test("each tool's description stays within 600 characters, all within 16,000, and `fetch` opens the tool page of each tool that has one", async () => {
  const bearer = await token();
  const { json } = await rpc(bearer, "tools/list");
  const tools: Tool[] = json.result.tools;
  const said = tools.map((t) => t.description ?? "");
  expect(Math.max(...said.map((d) => d.length))).toBeLessThanOrEqual(600);
  // 16,000 since the tool clarity pass (19 Dec 2026): each line says when to use it over its neighbor and what it
  // changes; the detail moved to tool pages, and the workers' and readers' listings fell by 7,000 characters.
  expect(said.join("").length).toBeLessThanOrEqual(16_000);
  for (const id of new Set(said.join(" ").match(/ask\/(card|options)/g))) {
    expect(readAskPage(id), id).toBeTruthy();
  }
  const paged = CONNECTOR_TOOLS.filter((t) => saysOf(t.says)[1]);
  expect(paged.length).toBeGreaterThan(15);
  const missed = await Promise.all(
    paged.map(async (t) => {
      const { json: r } = await rpc(bearer, "tools/call", {
        arguments: { id: `ask/${t.name}` },
        name: "fetch",
      });
      return r.result.content[0].text.includes("no page ask/") ? [t.name] : [];
    })
  );
  expect(missed.flat()).toEqual([]);
  // A reads-only server holds only its reads' pages.
  const reads = buildServer("reads");
  expect(reads.pages.get("read_pending_owner_requests")).toBeTruthy();
  expect(reads.pages.get("correct_memory")).toBeUndefined();
});

test("a tool's short line names no field its tool page leaves out: a field renamed in one fails here", () => {
  const drift = CONNECTOR_TOOLS.flatMap((t) => {
    const [line, page] = saysOf(t.says);
    const fields = Object.keys(t.input.shape);
    return page
      ? [...line.matchAll(/`(\w+)`/g)]
          .map((m) => m[1] ?? "")
          .filter((w) => fields.includes(w) && !page.includes(w))
          .map((w) => `${t.name}: ${w}`)
      : [];
  });
  expect(drift).toEqual([]);
});
