import { expect, test } from "bun:test";

import type { Tool } from "@modelcontextprotocol/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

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

test("an outside client is told where the owner's current situation is", async () => {
  const { tools } = ToolsListReply.parse(
    (await rpc(await token(), "tools/list", {})).json
  ).result;
  const says = tools.find(
    (t) => t.name === "read_people_and_organizations"
  )?.description;
  expect(says).toContain('`name: "me"`');
  expect(says).toContain("current `situation`");
});

const ToolsListReply = z.object({
  result: z.object({
    tools: z.array(
      z.object({ description: z.string().optional(), name: z.string() })
    ),
  }),
});

const FetchReply = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })),
  }),
});

const InitReply = z.object({
  result: z.object({
    instructions: z.string().optional(),
  }),
});

test("each tool's description stays within 600 characters, all within 16,000, no {{owner}} leaks, and `fetch` opens the tool page of each tool that has one", async () => {
  const bearer = await token();
  const phoneBearer = await token({
    agent: undefined,
    client_id: "phone",
    phone: true,
  });
  const listRes = await rpc(bearer, "tools/list");
  const phoneListRes = await rpc(phoneBearer, "tools/list");
  const tools: Pick<Tool, "description" | "name">[] = ToolsListReply.parse(
    listRes.json
  ).result.tools;
  const phoneTools: Pick<Tool, "description" | "name">[] = ToolsListReply.parse(
    phoneListRes.json
  ).result.tools;
  expect(phoneTools.length).toBeGreaterThan(tools.length);
  for (const list of [tools, phoneTools]) {
    const said = list.map((t) => t.description ?? "");
    expect(Math.max(...said.map((d) => d.length))).toBeLessThanOrEqual(600);
    expect(said.join("")).not.toContain("{{owner}}");
  }
  const said = tools.map((t) => t.description ?? "");
  // 16,000 since the tool clarity pass (19 Dec 2026): each line says when to use it over its neighbor and what it
  // changes; the detail moved to tool pages, and phone-only RPCs stay off non-phone listings.
  expect(said.join("").length).toBeLessThanOrEqual(16_000);
  for (const id of new Set(said.join(" ").match(/ask\/(card|options)/g))) {
    expect(readAskPage(id), id).toBeTruthy();
  }
  const paged = CONNECTOR_TOOLS.filter((t) => saysOf(t.says)[1] !== undefined);
  expect(paged.length).toBeGreaterThan(15);
  const missed = await Promise.all(
    paged.map(async (t) => {
      const fetchRes = await rpc(phoneBearer, "tools/call", {
        arguments: { id: `ask/${t.name}` },
        name: "fetch",
      });
      const text =
        FetchReply.parse(fetchRes.json).result.content[0]?.text ?? "";
      if (text.includes("no page ask/")) {
        return [`missing:${t.name}`];
      }
      if (text.includes("{{owner}}")) {
        return [`template-leak:${t.name}`];
      }
      return [];
    })
  );
  expect(missed.flat()).toEqual([]);
  // A reads-only server holds only its reads' pages and omits connector write instructions.
  const reads = buildServer("reads");
  expect(reads.pages.get("read_pending_owner_requests")).toBeTruthy();
  expect(reads.pages.get("correct_memory")).toBeUndefined();
  const readsInit = await createMcpHandler(
    () => buildServer("reads").mcp
  ).fetch(
    new Request("http://127.0.0.1/reads", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
          protocolVersion: "2025-03-26",
        },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const readsBody = await readsInit.text();
  const readsLine = readsBody.split("\n").find((l) => l.startsWith("data:"));
  const readsJson = InitReply.parse(
    JSON.parse(readsLine !== undefined ? readsLine.slice(5) : readsBody)
  );
  expect(readsJson.result.instructions).toBeUndefined();
});

test("a tool's short line names no field its tool page leaves out: a field renamed in one fails here", () => {
  const drift = CONNECTOR_TOOLS.flatMap((t) => {
    const [line, page] = saysOf(t.says);
    const fields = Object.keys(t.input.shape);
    return page !== undefined
      ? [...line.matchAll(/`(\w+)`/g)]
          .map((m) => m[1] ?? "")
          .filter((w) => fields.includes(w) && !page.includes(w))
          .map((w) => `${t.name}: ${w}`)
      : [];
  });
  expect(drift).toEqual([]);
});
