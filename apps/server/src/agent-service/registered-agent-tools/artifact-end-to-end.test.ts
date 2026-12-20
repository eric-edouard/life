import { afterEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { sha256Hex } from "../../core/hash";
import { ARTIFACTS_DIR } from "../../core/paths";
import { artifactRoutes } from "../../host/http/artifact-routes";
import { admittedPort, type Verify } from "../../host/http/auth";
import { publicPortRoutes } from "../../host/http/server";
import { pairedAccessTokenOf } from "../../test-data/connector/paired-token";
import { parseArtifactRef } from "../../wire/artifact-wire";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import {
  callAgentToolOf,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";

afterEach(() => {
  rmSync(ARTIFACTS_DIR, { force: true, recursive: true });
});

const McpSseResult = z.object({
  result: z
    .object({
      content: z.array(z.object({ text: z.string().optional() })).optional(),
    })
    .optional(),
});

/** Extracts the text payload from an SSE MCP `tools/call` response returned by `callAgentToolOf`. */
function toolTextOf(sse: string): string {
  const line = sse.split("\n").find((l) => l.startsWith("data:"));
  const raw: unknown = JSON.parse(line !== undefined ? line.slice(5) : sse);
  return McpSseResult.parse(raw).result?.content?.[0]?.text ?? "";
}

/** Extracts and parses the JSON object inside a tool response, stripping any `<life_data ...>` wrapper. */
function toolJsonOf<T>(sse: string, schema: z.ZodType<T>): T {
  const text = toolTextOf(sse).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const raw: unknown = JSON.parse(text.slice(start, end + 1));
  return schema.parse(raw);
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
    const assignment = on(agentService, mainId);
    const turnId = Number(
      seeding(agentService.db).run(
        "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'main_ask', ?)",
        [mainId, assignment.id, new Date().toISOString()]
      ).lastInsertRowid
    );
    const said = "Use 'Made with Life' as my default artifact footer.";
    turnsIn(agentService.db).set(turnId, {
      acts: [],
      entry: 1,
      followUps: new Map(),
      isStopped: false,
      isTap: false,
      say: () => undefined,
      words: [{ ask: "test", isSpoken: false, screen: "null", text: said }],
    });

    // 1. Agent reads context before choosing format.
    const ctx = toolJsonOf(
      await callAgentToolOf(t, mainId, "read_artifact_context", {}),
      z.object({
        capabilities: z.object({
          markdownRenderer: z.string(),
          publicSharingEnabled: z.boolean(),
        }),
        preferences: z.object({ footer: z.string().nullable() }),
      })
    );
    expect(ctx.capabilities.markdownRenderer).toBe("bun-markdown");
    expect(ctx.capabilities.publicSharingEnabled).toBe(false);
    expect(ctx.preferences.footer).toBe("Hosted by me with Life");

    // 2. Main session updates standing footer preference ONLY when quoting owner words.
    const unquoted = toolTextOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        footer: "Forged",
        said: "not in current turn",
      })
    );
    expect(unquoted).toContain("Quote the owner's standing preference change");

    const updated = toolJsonOf(
      await callAgentToolOf(t, mainId, "update_artifact_preferences", {
        footer: "Made with Life",
        said,
      }),
      z.object({ preferences: z.object({ footer: z.string().nullable() }) })
    );
    expect(updated.preferences.footer).toBe("Made with Life");

    // 3. Agent creates a synthetic private Markdown trip guide draft.
    const created = toolJsonOf(
      await callAgentToolOf(t, mainId, "create_artifact_draft", {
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
        status: z.object({
          externallyVerified: z.boolean(),
          local: z.string(),
          published: z.string(),
        }),
        style: z.object({ footer: z.string().nullable() }),
        wrapperDigest: z.string(),
      })
    );
    expect(created.status.local).toBe("draft");
    expect(created.status.published).toBe("off");
    expect(created.status.externallyVerified).toBe(false);
    expect(created.style.footer).toBe("Made with Life");
    expect(created.previewLink).toBe(
      `[Lisbon Weekend](life:${created.previewRef})`
    );
    const parsedRef = parseArtifactRef(created.previewRef);
    expect(parsedRef).toEqual({
      artifactId: created.artifactId,
      revisionId: created.revisionId,
    });

    // 4. Hostile standalone HTML input (including WebRTC script) fails closed at the agent tool boundary.
    const hostileText = toolTextOf(
      await callAgentToolOf(t, mainId, "create_artifact_draft", {
        format: "html",
        source:
          "<script>new RTCPeerConnection({iceServers:[{urls:'stun:evil.example.test'}]});</script>",
        title: "Hostile",
      })
    );
    expect(hostileText).toContain("forbidden_script");

    // 4b. Safe declarative interactive HTML calculator succeeds and escapes brackets in previewLink label.
    const calcCreated = toolJsonOf(
      await callAgentToolOf(t, mainId, "create_artifact_draft", {
        format: "html",
        source:
          '<main><input name="a" type="number" value="10"><output data-calc="a * 2">20</output></main>',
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
        isPairedPhone: (clientId) => clientId === "phone",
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
        status: z.object({ published: z.string() }),
      })
      .parse(await manifestRes.json());
    expect(manifestBody.manifest.digest).toBe(created.digest);
    expect(manifestBody.status.published).toBe("off");

    const previewRes = await at(previewPath, "phone");
    expect(previewRes.status).toBe(200);
    // Life serves no web pages: paired /preview delivers exact verified bytes as a binary attachment.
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
});
