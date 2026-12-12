import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "../core/paths";

test("q4-import-without-truth / q4-metadata-keeps-owner-slot / q4-owner-name-refreshes-between-calls / q4-missing-owner-refuses-only-render", () => {
  const root = mkdtempSync(join(tmpdir(), "life-prompt-metadata-"));
  mkdirSync(join(root, "owner", "truth"), { recursive: true });
  const code = `
    import assert from "node:assert/strict";
    import {writeFileSync, rmSync} from "node:fs";
    const request = await import("./apps/server/src/memory/owner-requests/owner-request-pages.ts");
    await import("./apps/server/src/memory/owner-requests/owner-request-preview.ts");
    const {REQUEST_DECISION} = await import("./apps/server/src/host/http/tools/owner-request-tools.ts");
    const {needPageOf} = await import("./apps/server/src/memory/asks/needs.ts");
    const metadata = JSON.stringify(REQUEST_DECISION);
    assert(metadata.includes("{{owner}}"));
    assert(request.DECISION_RULES.includes("{{owner}}"));
    assert(request.DECISION_SELF_CHECK.includes("{{owner}}"));
    assert(needPageOf("access").includes("{{owner}}"));
    assert.throws(() => request.readAskPage("ask/decision"), /ENOENT/);
    assert(request.readAskPage("ask/link").includes("https"));
    const file = process.env.LIFE_OWNER_DATA_DIR + "/truth/people.yaml";
    const owner = called => writeFileSync(file, "schemaVersion: 1\\npeople:\\n  - id: me\\n    name: Avery Example\\n    called: " + called + "\\n");
    owner("Avery");
    for(const kind of ["decision", "draft", "access", "account", "apify", "qr"]) {
      const page = request.readAskPage("ask/" + kind);
      assert(page.includes("Avery"));
      assert(!page.includes("{{owner}}"));
    }
    owner("Rowan");
    assert(request.readDecisionRules().includes("Rowan"));
    assert(!request.readDecisionRules().includes("Avery"));
    assert(request.readDecisionSelfCheck().includes("Rowan"));
    assert.equal(JSON.stringify(REQUEST_DECISION), metadata);
    writeFileSync(file, "schemaVersion: 1\\npeople: []\\n");
    assert.throws(() => request.readDecisionRules(), /has no "me"/);
    writeFileSync(file, "broken: [");
    assert.throws(() => request.readDecisionRules());
    rmSync(file);
    assert.throws(() => request.readDecisionSelfCheck(), /ENOENT/);
    assert.equal(JSON.stringify(REQUEST_DECISION), metadata);
    console.log("q4 lazy metadata and rendering pass");
  `;
  try {
    const run = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: LIFE_CODE_DIR,
      env: {
        LIFE_CODE_DIR,
        LIFE_OWNER_DATA_DIR: join(root, "owner"),
        LIFE_STATE_DIR: join(root, "state"),
        NODE_ENV: "production",
        PATH: process.env.PATH,
      },
      timeout: 4000,
    });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toContain(
      "q4 lazy metadata and rendering pass"
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
