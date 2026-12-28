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
    const {SUBMIT_REQUEST_FOR_OWNER} = await import("./apps/server/src/host/http/tools/owner-request-tools.ts");
    const {namingOwner} = await import("./apps/server/src/host/http/mcp-tool.ts");
    const {needPageOf} = await import("./apps/server/src/memory/asks/needs.ts");
    const metadata = JSON.stringify(SUBMIT_REQUEST_FOR_OWNER);
    assert.equal(typeof SUBMIT_REQUEST_FOR_OWNER.says[1], "function");
    assert(!metadata.includes("Avery") && !metadata.includes("Rowan"));
    assert.throws(() => SUBMIT_REQUEST_FOR_OWNER.says[1](), /ENOENT/);
    assert(request.OWNER_REQUEST_RULES.includes("{{owner}}"));
    assert(request.OWNER_REQUEST_SELF_CHECK.includes("{{owner}}"));
    assert(needPageOf("access").includes("{{owner}}"));
    assert.throws(() => request.readAskPage("ask/owner_request"), /ENOENT/);
    assert(request.readAskPage("ask/link").includes("https"));
    const file = process.env.LIFE_OWNER_DATA_DIR + "/truth/people.yaml";
    const owner = called => writeFileSync(file, "schemaVersion: 1\\npeople:\\n  - id: me\\n    name: Avery Example\\n    called: " + called + "\\n");
    owner("Avery");
    for(const kind of ["owner_request", "draft", "access", "account", "qr"]) {
      const page = request.readAskPage("ask/" + kind);
      assert(page.includes("Avery"));
      assert(!page.includes("{{owner}}"));
    }
    const averyToolPage = namingOwner(SUBMIT_REQUEST_FOR_OWNER.says[1]());
    assert(averyToolPage.includes("Avery"));
    assert(!averyToolPage.includes("{{owner}}"));
    owner("Rowan");
    assert(request.readRequestRules().includes("Rowan"));
    assert(!request.readRequestRules().includes("Avery"));
    const rowanToolPage = SUBMIT_REQUEST_FOR_OWNER.says[1]();
    assert(rowanToolPage.includes("Rowan"));
    assert(!rowanToolPage.includes("Avery"));
    owner("'A$&B'");
    assert(request.readAskPage("ask/draft").includes("A$&B last wrote to"));
    assert.equal(JSON.stringify(SUBMIT_REQUEST_FOR_OWNER), metadata);
    writeFileSync(file, "schemaVersion: 1\\npeople: []\\n");
    assert.throws(() => request.readRequestRules(), /has no "me"/);
    assert.throws(() => SUBMIT_REQUEST_FOR_OWNER.says[1](), /has no "me"/);
    writeFileSync(file, "broken: [");
    assert.throws(() => request.readRequestRules());
    assert.throws(() => SUBMIT_REQUEST_FOR_OWNER.says[1]());
    rmSync(file);
    assert.throws(() => request.readRequestRules(), /ENOENT/);
    assert.throws(() => SUBMIT_REQUEST_FOR_OWNER.says[1](), /ENOENT/);
    assert.equal(JSON.stringify(SUBMIT_REQUEST_FOR_OWNER), metadata);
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
