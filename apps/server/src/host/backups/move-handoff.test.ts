import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { MacRequest, RelayAnswer } from "@life/web-relay/wire";

import { sha256Hasher } from "../../core/hash";
import type { exec } from "../../core/proc";
import { writePrivate } from "../../core/secret";
import { signWithMacLinkKey } from "../connector/mac-link";
import { createIssuer, createIssuerState, pair } from "../connector/oauth";
import {
  exportMoveOAuthHandoff,
  MAX_PENDING_CLIENTS,
  mergeMoveOAuthHandoff,
  PENDING_CLIENT_TTL_MS,
  readPendingOAuthClients,
  savePendingOAuthClient,
} from "../connector/oauth-handoff";
import { Stored } from "../connector/oauth-store";
import { WebAddressState } from "../connector/web-address-state";
import { saveManualOpenRouterKey } from "../setup/provider-sign-in";
import {
  applyMoveHandoff,
  cancelRelayTransferBestEffort,
  collectMoveHandoff,
  readHeldAddress,
  readMoveUsed,
  readPairedAppIds,
  snapshotMoveHandoff,
  unpackMoveHandoffFromRepo,
} from "./move-handoff";

const temps: string[] = [];
const makeTemp = (prefix = "life-handoff-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("encrypted move-only handoff (relay transfer + OAuth + OpenRouter key)", () => {
  test("collects, snapshots via restic, unpacks, and applies relay transfer voucher, non-phone OAuth, and OpenRouter key", async () => {
    const srcState = makeTemp("life-src-state-");
    const dstState = makeTemp("life-dst-state-");
    const repoStore = makeTemp("life-fake-restic-");
    const now = Date.now();

    // Seed outgoing host with mac-link.key, web-address/state.json, OAuth (phone + probe + ordinary), and OpenRouter key.
    const oldSeedHex = randomBytes(32).toString("hex");
    writePrivate(join(srcState, "mac-link.key"), oldSeedHex);
    writePrivate(
      join(srcState, "web-address", "state.json"),
      JSON.stringify({
        address: "garden.hostedbyme.app",
        domain: "life.example",
        domainSince: "2026-12-01T00:00:00.000Z",
        isRandomPick: false,
        originalAddress: "abcdef2345.hostedbyme.app",
        pick: "garden",
        transferEpoch: 2,
      })
    );
    writePrivate(
      join(srcState, "oauth", "state.json"),
      JSON.stringify({
        clients: {
          "claude-mcp": {
            name: "Claude Desktop",
            redirects: ["https://claude.ai/api/mcp/auth_callback"],
          },
          "iphone-app": {
            name: "Life iPhone",
            phone: true,
            phoneIds: ["p".repeat(64)],
            redirects: ["http://127.0.0.1/cb"],
          },
          "probe-health": {
            name: "life-probe",
            redirects: ["http://127.0.0.1/probe"],
          },
        },
        key: { alg: "EdDSA", d: "old-host-private-key", kid: "old-kid" },
        phoneIds: ["p".repeat(64)],
        refresh: {
          "hash-claude": {
            client: "claude-mcp",
            expires: now + 60_000,
          },
          "hash-expired": {
            client: "claude-mcp",
            expires: now - 1000,
          },
          "hash-phone": {
            client: "iphone-app",
            expires: now + 60_000,
          },
          "hash-probe": {
            client: "probe-health",
            expires: now + 60_000,
          },
        },
      })
    );
    const fakeOpenRouterKey = ["sk", "or", "v1", "test-handoff-key-12345"].join(
      "-"
    );
    writePrivate(
      join(srcState, "sign-in-keys.json"),
      JSON.stringify({ OPENROUTER_API_KEY: fakeOpenRouterKey })
    );
    writePrivate(
      join(srcState, "live-voice-keys.json"),
      JSON.stringify({ openai: "made-up-openai" })
    );

    const payload = collectMoveHandoff({ now, stateDir: srcState });
    expect(payload.openRouterKey).toBe(fakeOpenRouterKey);
    expect(payload.liveVoiceKeys).toEqual({ openai: "made-up-openai" });
    expect(payload.relayTransfer?.name).toBe("garden");
    expect(payload.relayTransfer?.epoch).toBe(2);
    expect(payload.relayTransfer?.domain).toBe("life.example");
    expect(payload.oauth?.clients).toEqual({
      "claude-mcp": {
        name: "Claude Desktop",
        redirects: ["https://claude.ai/api/mcp/auth_callback"],
      },
    });
    expect(Object.keys(payload.oauth?.refresh ?? {})).toEqual(["hash-claude"]);

    // Fake restic round-trip for snapshotMoveHandoff -> unpackMoveHandoffFromRepo.
    const machineDir = makeTemp("life-handoff-machine-");
    const unpackedIn: string[] = [];
    const fakeExec: typeof exec = (cmd) => {
      const op = cmd[1];
      if (op === "backup") {
        const stagingDir = cmd.at(-1) ?? "";
        unpackedIn.push(stagingDir);
        cpSync(stagingDir, join(repoStore, "snap-handoff-1"), {
          recursive: true,
        });
        return Promise.resolve({
          code: 0,
          killed: null,
          stderr: "",
          stdout: `${JSON.stringify({ message_type: "summary", snapshot_id: "raw-handoff-1" })}\n`,
          timedOut: false,
        });
      }
      if (op === "tag") {
        return Promise.resolve({
          code: 0,
          killed: null,
          stderr: "",
          stdout: `${JSON.stringify({ new_snapshot_id: "snap-handoff-1" })}\n`,
          timedOut: false,
        });
      }
      if (op === "snapshots") {
        return Promise.resolve({
          code: 0,
          killed: null,
          stderr: "",
          stdout: JSON.stringify([
            { id: "snap-handoff-1", time: "2026-12-26T12:00:00Z" },
          ]),
          timedOut: false,
        });
      }
      if (op === "restore") {
        const target = cmd[cmd.indexOf("--target") + 1] ?? "";
        unpackedIn.push(target);
        cpSync(
          join(repoStore, "snap-handoff-1"),
          join(target, "tmp", "handoff"),
          { recursive: true }
        );
        return Promise.resolve({
          code: 0,
          killed: null,
          stderr: "",
          stdout: "",
          timedOut: false,
        });
      }
      return Promise.resolve({
        code: 1,
        killed: null,
        stderr: "unexpected",
        stdout: "",
        timedOut: false,
      });
    };

    const snapId = await snapshotMoveHandoff({
      env: { RESTIC_PASSWORD: "k", RESTIC_REPOSITORY: repoStore },
      machineDir,
      payload,
      resticBin: "restic",
      runExec: fakeExec,
    });
    expect(snapId).toBe("snap-handoff-1");

    const unpacked = await unpackMoveHandoffFromRepo({
      env: { RESTIC_PASSWORD: "k", RESTIC_REPOSITORY: repoStore },
      machineDir,
      resticBin: "restic",
      runExec: fakeExec,
    });
    if (unpacked.state !== "read") {
      throw new Error("expected unpacked handoff payload");
    }
    expect(unpacked.payload).toEqual(payload);
    // Sign-ins: in Life's own folder, never the system's temporary one, where a crash would leave them readable.
    expect(unpackedIn.map((dir) => dirname(dir))).toEqual([
      join(machineDir, "move-staging"),
      join(machineDir, "move-staging"),
    ]);

    // Destination host already has its own signing key and paired phone.
    writePrivate(
      join(dstState, "oauth", "state.json"),
      JSON.stringify({
        clients: {
          "dst-phone": {
            name: "New Phone",
            phone: true,
            phoneIds: ["d".repeat(64)],
            redirects: ["http://127.0.0.1/cb"],
          },
        },
        key: { alg: "EdDSA", d: "dst-private-key", kid: "dst-kid" },
        phoneIds: ["d".repeat(64)],
        refresh: {},
      })
    );

    writePrivate(
      join(dstState, "live-voice-keys.json"),
      JSON.stringify({ gemini: "made-up-gemini", openai: "older" })
    );

    const applied = applyMoveHandoff(unpacked.payload, {
      now,
      stateDir: dstState,
      syncPi: false,
    });
    expect(applied).toEqual({
      failed: [],
      oauthClientsMerged: 1,
      oauthRefreshMerged: 1,
      openRouterKeyRestored: true,
      relayTransferStaged: true,
    });

    // Destination OAuth preserves its own signing key and phone trust while merging non-phone grants.
    const dstOAuth = Stored.parse(
      JSON.parse(readFileSync(join(dstState, "oauth", "state.json"), "utf8"))
    );
    expect(dstOAuth.key).toEqual({
      alg: "EdDSA",
      d: "dst-private-key",
      kid: "dst-kid",
    });
    expect(dstOAuth.phoneIds).toEqual(["d".repeat(64)]);
    expect(dstOAuth.clients["claude-mcp"]).toEqual({
      name: "Claude Desktop",
      redirects: ["https://claude.ai/api/mcp/auth_callback"],
    });
    expect(dstOAuth.clients["iphone-app"]).toBeUndefined();
    expect(dstOAuth.clients["probe-health"]).toBeUndefined();
    expect(Object.keys(dstOAuth.refresh)).toEqual(["hash-claude"]);

    // The carried live voice key joins the one already there.
    expect(
      JSON.parse(readFileSync(join(dstState, "live-voice-keys.json"), "utf8"))
    ).toEqual({ gemini: "made-up-gemini", openai: "made-up-openai" });

    // Destination OpenRouter key restored with private 0600 permissions.
    const keysFile = join(dstState, "sign-in-keys.json");
    expect(JSON.parse(readFileSync(keysFile, "utf8"))).toEqual({
      OPENROUTER_API_KEY: fakeOpenRouterKey,
    });
    const modeOctal =
      process.platform === "win32"
        ? "600"
        : statSync(keysFile).mode.toString(8).slice(-3);
    expect(modeOctal).toBe("600");

    // Destination web-address/state.json carries pendingTransfer for post-restore claim.
    const dstWeb = WebAddressState.parse(
      JSON.parse(
        readFileSync(join(dstState, "web-address", "state.json"), "utf8")
      )
    );
    expect(dstWeb.pendingTransfer?.name).toBe("garden");
    expect(dstWeb.pendingTransfer?.fromMacId).toBe(
      signWithMacLinkKey("check", join(srcState, "mac-link.key"))?.macId
    );
  });

  test("a part that can't be applied is named and never keeps the others back", () => {
    const dir = mkdtempSync(join(tmpdir(), "life-handoff-part-"));
    try {
      // A folder where the paired apps' file goes: that part alone can't be written.
      mkdirSync(join(dir, "oauth", "state.json"), { recursive: true });
      const applied = applyMoveHandoff(
        {
          oauth: {
            clients: {
              app: { name: "App", redirects: ["https://example.com/cb"] },
            },
            refresh: {},
          },
          openRouterKey: "sk-or-made-up",
          version: 1,
        },
        { stateDir: dir, syncPi: false }
      );
      expect(applied.failed).toEqual(["apps"]);
      expect(applied.openRouterKeyRestored).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  test("live voice keys that can't be read are never written over, and never stop a move", () => {
    const dir = makeTemp("life-handoff-voice-");
    const path = join(dir, "live-voice-keys.json");
    writePrivate(path, "{ cut");
    expect(
      applyMoveHandoff(
        { liveVoiceKeys: { openai: "made-up" }, version: 1 },
        { stateDir: dir, syncPi: false }
      ).failed
    ).toEqual(["liveVoice"]);
    expect(readFileSync(path, "utf8")).toBe("{ cut");
    expect(collectMoveHandoff({ stateDir: dir }).liveVoiceKeys).toBeUndefined();
  });

  test("an emptied or broken sign-in counts as none", () => {
    const dir = makeTemp("life-used-");
    writePrivate(
      join(dir, "1password.json"),
      JSON.stringify({ token: "made-up", vaultId: "v" })
    );
    writePrivate(join(dir, "plugin-secrets", "empty.json"), "{}");
    writePrivate(join(dir, "plugin-secrets", "broken.json"), "not json");
    writePrivate(
      join(dir, "plugin-secrets", "wrong.json"),
      JSON.stringify({ TOKEN: " ", "not a key": "made-up" })
    );
    expect(readMoveUsed(dir)).toMatchObject({
      onePassword: false,
      plugins: [],
    });
    writePrivate(
      join(dir, "1password.json"),
      JSON.stringify({ token: "made-up", vaultId: "v", vaultName: "Agents" })
    );
    writePrivate(
      join(dir, "plugin-secrets", "github.json"),
      JSON.stringify({ TOKEN: "made-up" })
    );
    expect(readMoveUsed(dir)).toMatchObject({
      onePassword: true,
      plugins: ["github/TOKEN"],
    });
  });

  test("the same app paired again is a new pairing", () => {
    const dir = makeTemp("life-paired-");
    const app = "https://example.com/app.json";
    const pair = (pairingId: string, agentPairing?: string) =>
      writePrivate(
        join(dir, "oauth", "state.json"),
        JSON.stringify({
          clients: {},
          refresh: {
            [pairingId]: {
              client: app,
              expires: Date.now() + 60_000,
              pairingId,
            },
            ...(agentPairing !== undefined && {
              [agentPairing]: {
                agent: "helper",
                client: app,
                expires: Date.now() + 60_000,
                pairingId: agentPairing,
              },
            }),
          },
        })
      );
    pair("first");
    expect(readPairedAppIds(dir)).toEqual(["first"]);
    // An agent paired under the same client brings no app back.
    pair("first", "agent");
    expect(readPairedAppIds(dir)).toEqual(["first"]);
    pair("second");
    expect(readPairedAppIds(dir)).toEqual(["second"]);
  });

  test("a handoff that was never made and one that can't be read are told apart", async () => {
    const readAs = async (code: number, stdout: string) => {
      const read = await unpackMoveHandoffFromRepo({
        env: {},
        resticBin: "restic",
        runExec: () =>
          Promise.resolve({
            code,
            killed: null,
            stderr: "",
            stdout,
            timedOut: false,
          }),
      });
      return read.state;
    };
    expect(await readAs(0, "[]")).toBe("none");
    expect(await readAs(1, "")).toBe("unreadable");
    expect(await readAs(0, "not json")).toBe("unreadable");
  });

  test("applyMoveHandoff stages pendingTransfer on move-back even when destination already has an address", () => {
    const srcState = makeTemp("life-moveback-src-");
    const dstState = makeTemp("life-moveback-dst-");
    writePrivate(
      join(srcState, "mac-link.key"),
      randomBytes(32).toString("hex")
    );
    writePrivate(
      join(dstState, "mac-link.key"),
      randomBytes(32).toString("hex")
    );
    writePrivate(
      join(srcState, "web-address", "state.json"),
      JSON.stringify({ address: "garden.hostedbyme.app", transferEpoch: 1 })
    );
    writePrivate(
      join(dstState, "web-address", "state.json"),
      JSON.stringify({ address: "garden.hostedbyme.app", transferEpoch: 0 })
    );
    const payload = collectMoveHandoff({ stateDir: srcState });
    expect(payload.relayTransfer).toBeDefined();
    const applied = applyMoveHandoff(payload, {
      stateDir: dstState,
      syncPi: false,
    });
    expect(applied.relayTransferStaged).toBe(true);
    const dstWeb = WebAddressState.parse(
      JSON.parse(
        readFileSync(join(dstState, "web-address", "state.json"), "utf8")
      )
    );
    expect(dstWeb.pendingTransfer?.epoch).toBe(1);
    expect(dstWeb.address).toBe("garden.hostedbyme.app");
  });

  test("cancelRelayTransferBestEffort increments and persists transferEpoch for subsequent prepareMove vouchers", async () => {
    const stateDir = makeTemp("life-cancel-");
    writePrivate(
      join(stateDir, "mac-link.key"),
      randomBytes(32).toString("hex")
    );
    writePrivate(
      join(stateDir, "web-address", "state.json"),
      JSON.stringify({ address: "garden.hostedbyme.app" })
    );
    const seen: MacRequest[] = [];
    const epoch = await cancelRelayTransferBestEffort({
      askRelay: (req): Promise<RelayAnswer> => {
        seen.push(req);
        return Promise.resolve({ epoch: 3 });
      },
      stateDir,
    });
    expect(epoch).toBe(3);
    expect(seen).toEqual([{ op: "transfer-cancel" }]);
    const next = collectMoveHandoff({ stateDir });
    expect(next.relayTransfer?.epoch).toBe(3);
  });

  test("corrupt web-address/state.json fails safe in readHeldAddress, collectMoveHandoff, and cancelRelayTransferBestEffort", async () => {
    const stateDir = makeTemp("life-corrupt-web-");
    writePrivate(join(stateDir, "web-address", "state.json"), "{ broken");
    expect(readHeldAddress(stateDir)).toEqual({
      address: undefined,
      isWaiting: false,
    });
    expect(collectMoveHandoff({ stateDir }).relayTransfer).toBeUndefined();
    expect(
      await cancelRelayTransferBestEffort({
        askRelay: () => Promise.resolve({ epoch: 1 }),
        stateDir,
      })
    ).toBeUndefined();
  });
});

describe("OAuth move merge & DoS-safe pending /oauth2/register persistence", () => {
  test("pending /oauth2/register survives gateway restart within cap and TTL without touching oauth.lock", async () => {
    const dir = makeTemp("life-pending-");
    const pendingPath = join(dir, "oauth-pending.json");
    const now = Date.now();

    // Fill past MAX_PENDING_CLIENTS (20) -> oldest evicted, cap strictly enforced.
    for (let i = 0; i < MAX_PENDING_CLIENTS + 5; i += 1) {
      savePendingOAuthClient(
        `client-${i}`,
        { name: `App ${i}`, redirects: ["http://127.0.0.1/cb"] },
        now + i,
        pendingPath
      );
    }
    const kept = readPendingOAuthClients(now + 100, pendingPath);
    expect(Object.keys(kept)).toHaveLength(MAX_PENDING_CLIENTS);
    expect(kept["client-0"]).toBeUndefined();
    expect(kept[`client-${MAX_PENDING_CLIENTS + 4}`]).toBeDefined();

    // Expired entries are pruned on read.
    expect(
      Object.keys(
        readPendingOAuthClients(
          now + PENDING_CLIENT_TTL_MS + 10_000,
          pendingPath
        )
      )
    ).toHaveLength(0);

    // Full restart test: register on issuer1, restart into fresh issuer2 with empty in-memory state, authorize succeeds.
    const issuer1 = createIssuer(
      "https://life.example",
      "https://life.example/mcp",
      {
        now: () => now,
        pendingPath,
        state: createIssuerState(),
      }
    );
    const reg = await issuer1.app.request(
      "https://life.example/auth/oauth2/register",
      {
        body: JSON.stringify({
          client_name: "Restart Test Client",
          redirect_uris: ["http://127.0.0.1/callback"],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    );
    expect(reg.status).toBe(201);
    const regBody: unknown = await reg.json();
    const clientId =
      typeof regBody === "object" &&
      regBody !== null &&
      "client_id" in regBody &&
      typeof regBody.client_id === "string"
        ? regBody.client_id
        : "";
    expect(clientId.length).toBeGreaterThan(0);
    // Separate lock file used; oauth.lock untouched.
    expect(existsSync(pendingPath)).toBe(true);

    // New issuer instance (simulating gateway restart with empty memory state).
    const issuer2 = createIssuer(
      "https://life.example",
      "https://life.example/mcp",
      {
        now: () => now + 5000,
        pendingPath,
        state: createIssuerState(),
      }
    );
    const code = pair(undefined, now + 5000);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = sha256Hasher().update(verifier).digest("base64url");
    const form = new URLSearchParams({
      client_id: clientId,
      code_challenge: challenge,
      code_challenge_method: "S256",
      pairing: code,
      redirect_uri: "http://127.0.0.1/callback",
      resource: "https://life.example/mcp",
      response_type: "code",
    });
    const auth = await issuer2.app.request(
      "https://life.example/auth/oauth2/authorize",
      {
        body: form,
        method: "POST",
      }
    );
    expect(auth.status).toBe(302);
    // Removed from pending file once paired.
    expect(
      readPendingOAuthClients(now + 5000, pendingPath)[clientId]
    ).toBeUndefined();
  });

  test("exportMoveOAuthHandoff and mergeMoveOAuthHandoff exclude phone and probe clients", () => {
    const dir = makeTemp("life-oauth-merge-");
    const srcOAuth = join(dir, "src.json");
    const dstOAuth = join(dir, "dst.json");
    const now = Date.now();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      srcOAuth,
      JSON.stringify({
        clients: {
          "good-app": { name: "Good App", redirects: ["http://127.0.0.1/ok"] },
          "phone-1": {
            name: "My Phone",
            phoneIds: ["a".repeat(64)],
            redirects: ["http://127.0.0.1/p"],
          },
          "probe-1": { name: "probe", redirects: ["http://127.0.0.1/pr"] },
        },
        key: { d: "src-secret" },
        phoneIds: ["a".repeat(64)],
        refresh: {
          r1: { client: "good-app", expires: now + 10_000 },
          r2: { client: "phone-1", expires: now + 10_000 },
          r3: { client: "probe-1", expires: now + 10_000 },
        },
      })
    );
    writeFileSync(
      dstOAuth,
      JSON.stringify({
        clients: {},
        key: { d: "dst-secret" },
        refresh: {},
      })
    );
    const exported = exportMoveOAuthHandoff(now, srcOAuth);
    expect(Object.keys(exported.clients)).toEqual(["good-app"]);
    expect(Object.keys(exported.refresh)).toEqual(["r1"]);
    const merged = mergeMoveOAuthHandoff(exported, now, dstOAuth);
    expect(merged).toEqual({ clientsMerged: 1, refreshMerged: 1 });
    const dst = Stored.parse(JSON.parse(readFileSync(dstOAuth, "utf8")));
    expect(dst.key).toEqual({ d: "dst-secret" });
    expect(dst.clients["good-app"]).toBeDefined();
    expect(dst.clients["phone-1"]).toBeUndefined();
  });
});

describe("saveManualOpenRouterKey", () => {
  test("rejects malformed keys before writing", () => {
    expect(saveManualOpenRouterKey("")).toEqual({
      error: "Enter a valid OpenRouter API key starting with sk-or-.",
      ok: false,
    });
    expect(saveManualOpenRouterKey("not-a-key")).toEqual({
      error: "Enter a valid OpenRouter API key starting with sk-or-.",
      ok: false,
    });
    expect(saveManualOpenRouterKey("sk-or-has space")).toEqual({
      error: "Enter a valid OpenRouter API key starting with sk-or-.",
      ok: false,
    });
  });
});
