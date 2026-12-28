import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type { AgentPower } from "../../core/agent-role";
import { sha256Hex } from "../../core/hash";
import { ARTIFACTS_DIR } from "../../core/paths";
import * as platform from "../../core/platform";
import { artifactRoutes } from "../../host/http/artifact-routes";
import { admittedPort } from "../../host/http/auth";
import type { Verify } from "../../host/http/auth";
import { publicPortRoutes } from "../../host/http/server";
import { pairedAccessTokenOf } from "../../test-data/connector/paired-token";
import { parseArtifactRef } from "../../wire/artifact-wire";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import { issueTurnCredential } from "../runtimes/session-tool-credentials";
import {
  agentToolRpcOf,
  callAgentToolOf,
  fetchAtReadsOf,
  listAgentTools,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { agentToolRequestHandler } from "./agent-tool-server";

beforeEach(() => {
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
});

afterEach(() => {
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
});

const McpSseResult = z.object({
  error: z.object({ message: z.string() }).optional(),
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});

/** Extracts the parsed MCP result payload from an SSE `tools/call` response. */
function toolAnswerOf(sse: string) {
  const line = sse.split("\n").find((l) => l.startsWith("data:"));
  const raw: unknown = JSON.parse(line !== undefined ? line.slice(5) : sse);
  const parsed = McpSseResult.parse(raw);
  const text = parsed.error?.message ?? parsed.result?.content?.[0]?.text ?? "";
  return {
    isError: parsed.error !== undefined || parsed.result?.isError === true,
    text,
  };
}

/** Extracts the text payload from an SSE MCP `tools/call` response returned by `callAgentToolOf`. */
function toolTextOf(sse: string): string {
  return toolAnswerOf(sse).text;
}

/** Extracts and parses the JSON object inside a tool response, stripping any `<life_data ...>` wrapper. */
function toolJsonOf<T>(sse: string, schema: z.ZodType<T>): T {
  const text = toolTextOf(sse).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const raw: unknown = JSON.parse(text.slice(start, end + 1));
  return schema.parse(raw);
}

/** Opens one main-session turn with explicit words and flags for synthetic end-to-end tests. */
function openMainTurn(
  t: ReturnType<typeof setup>,
  mainId: string,
  text: string,
  options: {
    cause?: string;
    isStopped?: boolean;
    isTap?: boolean;
    power?: AgentPower;
  } = {}
) {
  const assignment = on(t.agentService, mainId);
  seeding(t.agentService.db).run(
    "update turn set ended_at = ? where agent_id = ? and ended_at is null",
    [new Date().toISOString(), mainId]
  );
  const turnId = Number(
    seeding(t.agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, ?, ?)",
      [
        mainId,
        assignment.id,
        options.cause ?? "main_ask",
        new Date().toISOString(),
      ]
    ).lastInsertRowid
  );
  turnsIn(t.agentService.db).set(turnId, {
    acts: [],
    entry: turnId,
    followUps: new Map(),
    isStopped: options.isStopped ?? false,
    isTap: options.isTap ?? false,
    say: () => undefined,
    words: [{ ask: `test-${turnId}`, isSpoken: false, screen: "null", text }],
  });
  const grant = issueTurnCredential(t.agentService.db, {
    agentId: mainId,
    assignmentId: assignment.id,
    power: options.power ?? "full",
    subjectId: assignment.matter_id ?? null,
    turnId,
  });
  return { assignment, key: grant.key, turnId };
}

async function callWithKey(
  t: ReturnType<typeof setup>,
  agentId: string,
  key: string,
  name: string,
  args: object
) {
  const res = await agentToolRequestHandler(t.agentService)(
    new Request(`http://127.0.0.1/mcp/${agentId}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: args, name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  return toolAnswerOf(await res.text());
}

describe("end-to-end private artifact creation and paired phone preview", () => {
  test("agent creates private drafts via narrow tools and paired phone alone fetches verified preview", async () => {
    const t = setup();
    const { agentService } = t;
    const mainId = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });
    const said = "Use 'Made with Life' as my default artifact footer.";
    openMainTurn(t, mainId, said);

    // 1. Agent reads context before choosing format; read stays pure (creates no files on disk).
    const ctx = toolJsonOf(
      await callAgentToolOf(t, mainId, "read_web_pages", {}),
      z.object({
        capabilities: z.object({
          markdownRenderer: z.string(),
        }),
        preferences: z.object({ footer: z.string().nullable() }),
        published: z.array(z.unknown()),
      })
    );
    expect(existsSync(ARTIFACTS_DIR)).toBe(false);
    expect(ctx.capabilities.markdownRenderer).toBe("bun-markdown");
    expect(ctx.published).toEqual([]);
    expect(ctx.preferences.footer).toBe("Hosted by me with Life");

    // 2. Main session updates standing footer preference ONLY when quoting owner words.
    const unquoted = toolTextOf(
      await callAgentToolOf(t, mainId, "update_web_page_preferences", {
        footer: "Forged",
        said: "not in current turn",
      })
    );
    expect(unquoted).toContain("Quote the owner's standing preference change");

    const updated = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_web_page_preferences", {
        footer: "Made with Life",
        said,
      }),
      z.object({ preferences: z.object({ footer: z.string().nullable() }) })
    );
    expect(updated.preferences.footer).toBe("Made with Life");

    // 3. Agent creates a synthetic private Markdown trip guide draft.
    const created = toolJsonOf(
      await callAgentToolOf(t, mainId, "create_web_page_draft", {
        format: "markdown",
        source:
          "# Lisbon Weekend\n\n| Stop | Area |\n|---|---|\n| Tram 28 | Alfama |",
        title: "Lisbon Weekend",
      }),
      z.object({
        artifactId: z.string(),
        digest: z.string(),
        previewLink: z.string(),
        previewRef: z.string(),
        revisionId: z.string(),
        style: z.object({ footer: z.string().nullable() }),
        wrapperDigest: z.string(),
      })
    );
    expect(created.style.footer).toBe("Made with Life");
    expect(created.previewLink).toBe(
      `[Lisbon Weekend](life:${created.previewRef})`
    );
    const parsedRef = parseArtifactRef(created.previewRef);
    expect(parsedRef).toEqual({
      artifactId: created.artifactId,
      revisionId: created.revisionId,
    });

    // 4. A page with its own script is stored, and brackets in its title are escaped in previewLink.
    const calcCreated = toolJsonOf(
      await callAgentToolOf(t, mainId, "create_web_page_draft", {
        format: "html",
        source:
          '<input id="a" value="10"><output id="b"></output><script>b.value = a.value * 2</script>',
        title: "Split [Draft]",
      }),
      z.object({
        artifactId: z.string(),
        previewLink: z.string(),
        previewRef: z.string(),
      })
    );
    expect(calcCreated.previewLink).toBe(
      `[Split \\[Draft\\]](life:${calcCreated.previewRef})`
    );

    // 5. Public port mounts `/artifacts/*` behind admission (unauthenticated -> 401; ordinary app -> 403).
    const publicApp = publicPortRoutes();
    const atPublic = (path: string, init?: RequestInit) =>
      publicApp.request(`https://life.example.test${path}`, init);
    const ordinaryAppToken = await pairedAccessTokenOf(atPublic);

    const manifestPath = `/artifacts/${created.artifactId}/revisions/${created.revisionId}/manifest`;
    const previewPath = `/artifacts/${created.artifactId}/revisions/${created.revisionId}/preview`;

    expect((await atPublic(manifestPath)).status).toBe(401);
    expect((await atPublic(previewPath)).status).toBe(401);
    expect(
      (
        await atPublic(previewPath, {
          headers: { authorization: `Bearer ${ordinaryAppToken}` },
        })
      ).status
    ).toBe(403);

    // 6. Paired phone fetches verified manifest and exact preview HTML; revoked phone, generic app and agent are denied.
    const verify: Verify = (token) =>
      Promise.resolve(
        token
          ? {
              clientId: token,
              extra:
                token === "agent"
                  ? { agent: "worker" }
                  : token === "generic"
                    ? {}
                    : { phone: true },
              scopes: ["life:read"],
            }
          : { refusal: "invalid", why: "no token" }
      );
    const app = admittedPort(
      artifactRoutes({
        baseDir: ARTIFACTS_DIR,
        isPairedOwnersApp: (clientId) => clientId === "phone",
      }),
      verify
    );
    const at = (path: string, token?: string) =>
      app.request(`https://life.example.test${path}`, {
        headers:
          token !== undefined ? { authorization: `Bearer ${token}` } : {},
      });

    expect((await at(previewPath)).status).toBe(401);
    expect((await at(previewPath, "generic")).status).toBe(403);
    expect((await at(previewPath, "agent")).status).toBe(403);
    expect((await at(previewPath, "revoked-phone")).status).toBe(403);

    const manifestRes = await at(manifestPath, "phone");
    expect(manifestRes.status).toBe(200);
    const manifestBody = z
      .object({
        manifest: z.object({ digest: z.string() }),
      })
      .parse(await manifestRes.json());
    expect(manifestBody.manifest.digest).toBe(created.digest);

    const previewRes = await at(previewPath, "phone");
    expect(previewRes.status).toBe(200);
    // Paired /preview delivers exact verified bytes as a binary attachment.
    expect(previewRes.headers.get("content-type")).toBe(
      "application/octet-stream"
    );
    expect(previewRes.headers.get("content-disposition")).toBe(
      'attachment; filename="artifact-preview.bin"'
    );
    expect(previewRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(previewRes.headers.get("cache-control")).toBe("no-store");
    expect(previewRes.headers.get("x-frame-options")).toBe("DENY");
    expect(previewRes.headers.get("x-life-artifact-digest")).toBe(
      created.digest
    );
    const previewBytes = new Uint8Array(await previewRes.arrayBuffer());
    expect(sha256Hex(previewBytes)).toBe(created.wrapperDigest);
    const previewHtml = Buffer.from(previewBytes).toString("utf8");
    expect(previewHtml).toContain("Lisbon Weekend");
    expect(previewHtml).toContain("Made with Life");
    expect(previewHtml).toContain('sandbox=""');

    // Tampered revision on disk returns 409 conflict (fail closed).
    writeFileSync(
      join(
        ARTIFACTS_DIR,
        "drafts",
        created.artifactId,
        "revisions",
        created.revisionId,
        "wrapper.html"
      ),
      "<html>tampered</html>",
      "utf8"
    );
    expect((await at(previewPath, "phone")).status).toBe(409);
  });

  test("the owner's new defaults shape every later draft", async () => {
    const t = setup();
    const mainId = register(t.agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });
    const said = "Neutral styling, no footer and no theme switch on my pages.";
    openMainTurn(t, mainId, said);
    const style = { footer: null, themeSwitch: false, useLifeTheme: false };
    await callAgentToolOf(t, mainId, "update_web_page_preferences", {
      ...style,
      said,
    });
    const draft = toolJsonOf(
      await callAgentToolOf(t, mainId, "create_web_page_draft", {
        format: "markdown",
        source: "# Notes",
        title: "Notes",
      }),
      z.object({ style: z.unknown() })
    );
    expect(draft.style).toEqual(style);
  });

  test("permission negatives and tool help", async () => {
    const t = setup();
    const { agentService } = t;
    const mainId = register(agentService, {
      brief: "Main",
      role: "main",
      runtime: "fake",
    });
    const workerId = register(agentService, {
      brief: "Worker",
      runtime: "fake",
    });

    // 1. Worker (full) cannot call update_web_page_preferences.
    const workerChange = toolAnswerOf(
      await callAgentToolOf(t, workerId, "update_web_page_preferences", {
        footer: "Custom",
        said: "Custom",
      })
    );
    expect(workerChange.isError).toBe(true);

    // 2. Reader (reads-power worker) can call none of the artifact tools.
    for (const toolName of [
      "read_web_pages",
      "create_web_page_draft",
      "publish_web_page",
      "take_down_web_page",
      "update_web_page_preferences",
    ]) {
      const readerRes = toolAnswerOf(
        await agentToolRpcOf(
          agentService,
          "mcp",
          workerId,
          {
            method: "tools/call",
            params: { arguments: {}, name: toolName },
          },
          "reads"
        )
      );
      expect(readerRes.isError).toBe(true);
    }

    const expectDenied = async (key: string, name: string, args: object) => {
      expect((await callWithKey(t, mainId, key, name, args)).isError).toBe(
        true
      );
    };

    /** Neither publishing tool acts on a main turn that is not his live words, even quoted exactly. */
    const expectNoPublishing = async (key: string, said: string) => {
      const args = { artifactId: "art_0000000000000000", said };
      for (const name of ["publish_web_page", "take_down_web_page"]) {
        expect(
          JSON.stringify(await callWithKey(t, mainId, key, name, args))
        ).toContain("Only an active full main turn");
      }
    };

    // 3-6. Reads-power, stopped, tap and off-turn main calls cannot change preferences or drafts.
    const readsMain = openMainTurn(
      t,
      mainId,
      "Use 'Custom' as my default footer.",
      { power: "reads" }
    );
    await expectDenied(readsMain.key, "update_web_page_preferences", {
      footer: "Custom",
      said: "Use 'Custom' as my default footer.",
    });
    await expectDenied(readsMain.key, "create_web_page_draft", {
      format: "markdown",
      source: "# Blocked",
      title: "Blocked",
    });

    const stoppedMain = openMainTurn(
      t,
      mainId,
      "Use 'Stopped' as my default footer.",
      { isStopped: true }
    );
    await expectDenied(stoppedMain.key, "update_web_page_preferences", {
      footer: "Stopped",
      said: "Use 'Stopped' as my default footer.",
    });
    await expectNoPublishing(
      stoppedMain.key,
      "Use 'Stopped' as my default footer."
    );

    const tapMain = openMainTurn(t, mainId, "Tap label", { isTap: true });
    await expectDenied(tapMain.key, "update_web_page_preferences", {
      footer: "Tap",
      said: "Tap label",
    });
    await expectNoPublishing(tapMain.key, "Tap label");

    const offTurn = openMainTurn(t, mainId, "Off turn", {
      cause: "first turn",
    });
    await expectDenied(offTurn.key, "update_web_page_preferences", {
      footer: "Off",
      said: "Off turn",
    });

    // 7. A full main turn still needs his exact words and a change.
    const fullMain = openMainTurn(t, mainId, "Make a note about lunch.");
    for (const badPatch of [
      { footer: "No quote" },
      { footer: null, said: "no" },
      { said: "Make a note about lunch." },
    ]) {
      await expectDenied(fullMain.key, "update_web_page_preferences", badPatch);
    }
    expect(existsSync(ARTIFACTS_DIR)).toBe(false);

    // 8. Tool help: a skill or any other standing wish is a standing instruction, never a setting of its own.
    const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      const mainTools = await listAgentTools(agentService, mainId, "full");
      const byName = new Map(
        mainTools.map((tool) => [tool.name, tool.description])
      );
      expect(byName.get("read_web_pages")).toContain("recentDrafts");
      expect(byName.get("read_web_pages")).toContain("transport.webAddress");
      expect(byName.get("create_web_page_draft")).toContain("publish_web_page");
      expect(byName.get("update_web_page_preferences")).toContain("said");

      const prefPage = await fetchAtReadsOf(
        agentService,
        mainId,
        "ask/update_web_page_preferences",
        "full"
      );
      expect(prefPage).toContain("apply_owner_instruction");
    } finally {
      own.mockRestore();
    }
  });
});
