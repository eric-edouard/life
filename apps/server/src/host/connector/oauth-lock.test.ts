import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../core/paths";

const PHONE_PROOF = "p".repeat(43);

test("cross-process oauth.json updates serialize under the lock without losing phoneIds or pairing codes", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-oauth-lock-"));
  const stateDir = join(root, "state");
  const dataDir = join(root, "data");
  const env = {
    ...process.env,
    LIFE_CODE_DIR,
    LIFE_OWNER_DATA_DIR: dataDir,
    LIFE_STATE_DIR: stateDir,
    NODE_ENV: "production",
  };
  const oauthMod = join(
    LIFE_CODE_DIR,
    "apps/server/src/host/connector/oauth.ts"
  );
  const lockMod = join(LIFE_CODE_DIR, "apps/server/src/core/lock.ts");
  const secretMod = join(LIFE_CODE_DIR, "apps/server/src/core/secret.ts");
  const phoneA = "a".repeat(64);
  const phoneB = "b".repeat(64);
  const runChild = (script: string) =>
    Bun.spawn([process.execPath, "-e", script], {
      env,
      stderr: "pipe",
      stdout: "pipe",
    });

  try {
    // Seed a pairing and prove phoneA while holding the lock across an intentional delay, while a second process
    // concurrently runs `pair()`: without locking, child B would overwrite phoneA's binding.
    const holder = runChild(`
      import { mkdirSync } from "node:fs";
      import { dirname } from "node:path";
      import { pair, provePairing } from ${JSON.stringify(oauthMod)};
      import { releasePath, takeOwned } from ${JSON.stringify(lockMod)};
      import { SECRETS, writeSecret } from ${JSON.stringify(secretMod)};
      const proof = ${JSON.stringify(PHONE_PROOF)};
      const code = pair(undefined, undefined, proof);
      if (!provePairing(code, [${JSON.stringify(phoneA)}], undefined, proof)) throw new Error("proveA failed");
      mkdirSync(dirname(SECRETS.oauth), { mode: 0o700, recursive: true });
      const owner = takeOwned(SECRETS.oauth + ".lock");
      if (!owner) throw new Error("could not acquire lock");
      console.log("LOCKED");
      await Bun.sleep(80);
      const cur = JSON.parse(await Bun.file(SECRETS.oauth).text());
      cur.phoneIds = [...cur.pairing.phoneIds, ${JSON.stringify(phoneB)}];
      writeSecret("oauth", JSON.stringify(cur, null, 2) + "\\n");
      releasePath(SECRETS.oauth + ".lock", owner);
    `);
    const reader = holder.stdout.getReader();
    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toContain("LOCKED");
    reader.releaseLock();

    // Child B calls `pair()` while holder keeps the lock: it must wait and preserve BOTH phoneA and phoneB.
    const contender = runChild(`
      import { pair } from ${JSON.stringify(oauthMod)};
      const code = pair("agent-b");
      console.log(code);
    `);

    const [codeA, codeB] = await Promise.all([holder.exited, contender.exited]);
    expect([codeA, codeB]).toEqual([0, 0]);
    const finalState = z
      .object({
        pairing: z.object({ agent: z.string().optional() }).optional(),
        phoneIds: z.array(z.string()).optional(),
      })
      .parse(
        JSON.parse(readFileSync(join(stateDir, "oauth", "state.json"), "utf8"))
      );
    expect(finalState.phoneIds).toEqual([phoneA, phoneB]);
    expect(finalState.pairing?.agent).toBe("agent-b");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
