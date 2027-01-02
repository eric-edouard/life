import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { Command } from "commander";
import { z } from "zod";

import { clock, MIN } from "../../../core/clock";
import { rowsOf } from "../../../core/jsonl";
import { SECRETS, writeSecret } from "../../../core/secret";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../../core/settings";
import { readLedger } from "../../../memory/ledger/read-ledger";
import { LEDGER } from "../../../memory/store/memory-paths";
import { OwnerChange } from "../../../records/owner-change";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { isOwnerWriteOf } from "../../cli";
import { runCommander } from "../../commands/cli-output";
import {
  addPairedAppsSubcommands,
  buildAgentsCommand,
} from "../../commands/grants-command";
import { createIssuer, provePairing } from "../../connector/oauth";
import { readOAuthState, readPairedApps } from "../../connector/oauth-store";
import { designBasics } from "../../design/design-basics";
import { OWNER_CHANGES } from "../../health/owner-changes";

// Settings' writes outside the gate through the connector (his token only) and the terminal: a paired app revoked, a
// Mac step opened (refused here for a step off the list: no pane opens in a test), a design basic set. Made-up apps.

const kept = existsSync(SECRETS.oauth)
  ? readFileSync(SECRETS.oauth, "utf8")
  : null;
afterEach(() => {
  if (kept === null) {
    rmSync(SECRETS.oauth, { force: true });
  } else {
    writeSecret("oauth", kept);
  }
});

/** Two made-up apps paired: an old phone and a chat app. */
const pairTwo = () =>
  writeSecret(
    "oauth",
    JSON.stringify({
      clients: {
        "chat-app": {
          name: "Test Chat",
          redirects: ["https://claude.ai/api/mcp/auth_callback"],
        },
        "old-phone": {
          name: "Life for iPhone",
          phoneIds: ["id-1"],
          redirects: ["life://oauth"],
        },
      },
      phoneIds: ["id-1"],
      refresh: {},
    })
  );

const RpcToolReply = z.object({
  error: z.object({ message: z.string().optional() }).optional(),
  result: z
    .object({
      content: z.array(z.object({ text: z.string() })),
      isError: z.boolean(),
    })
    .optional(),
});

const DesignReply = z.object({
  basics: z.record(z.string(), z.unknown()),
});

const his = () => token({ agent: undefined, client_id: "phone", phone: true });
const call = async (bearer: string, name: string, args: object) => {
  const reply = await rpc(bearer, "tools/call", { arguments: args, name });
  const parsed = RpcToolReply.parse(reply.json);
  if (parsed.error !== undefined) {
    return {
      isError: true,
      text: parsed.error.message ?? "",
    };
  }
  const result = parsed.result;
  if (result === undefined) {
    throw new Error(`Expected result for ${name}`);
  }
  return {
    isError: result.isError,
    text: result.content[0]?.text ?? "",
  };
};

test('his tap revokes a paired app only after his "Are you sure?"; an agent\'s token is refused all three writes', async () => {
  pairTwo();
  const unsure = await call(await his(), "revoke_paired_app", {
    client: "old-phone",
  });
  expect(unsure.isError).toBe(true);
  expect(unsure.text).toContain("Are you sure?");
  const agentCalls = [
    ["revoke_paired_app", { client: "old-phone", confirmed: true }],
    ["open_mac_setup_step", { step: "ai" }],
    ["change_design", { change: { kind: "undo" } }],
    ["change_design", { change: { kind: "resetAll" } }],
  ] as const;
  const refused = await Promise.all(
    agentCalls.map(async ([name, args]) => [
      name,
      (await call(await token(), name, args)).isError,
    ])
  );
  expect(refused).toEqual(agentCalls.map(([name]) => [name, true]));
  expect(
    readPairedApps()
      .map((a) => a.client)
      .toSorted()
  ).toEqual(["chat-app", "old-phone"]);
  const revoked = await call(await his(), "revoke_paired_app", {
    client: "old-phone",
    confirmed: true,
  });
  expectWire("revoke_paired_app", JSON.parse(revoked.text));
  expect(JSON.parse(revoked.text)).toEqual({
    client: "old-phone",
    name: "Life for iPhone",
    revoked: true,
  });
  expect(readPairedApps().map((a) => a.client)).toEqual(["chat-app"]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    act: "paired-app",
    from: "tap",
    ref: "old-phone",
  });
});

test("an unavailable step points to computer setup without listing internal IDs; a design basic is set by his tap", async () => {
  const off = await call(await his(), "open_mac_setup_step", {
    step: "password",
  });
  expect(off.isError).toBe(true);
  expect(off.text).toContain(
    "this setup step isn't available on this computer"
  );
  expect(off.text).toContain("Set up Life…");
  expect(off.text).not.toContain("password");
  expect(off.text).not.toContain("permission:");
  const [name, basic] = Object.entries(designBasics)[0] ?? [];
  const set = await call(await his(), "change_design", {
    change: { kind: "set", name, value: basic?.default },
  });
  expect(set.isError).toBe(false);
  expectWire("change_design", JSON.parse(set.text), true);
  expect(DesignReply.parse(JSON.parse(set.text)).basics[name ?? ""]).toBe(
    basic?.default
  );
  // designResetAllIsOneUndo: owner tap resets multiple changed basics in one connector call, undone in one step.
  const firstSet = await call(await his(), "change_design", {
    change: { kind: "set", name: "answer.body.size", value: "23" },
  });
  expect(firstSet.isError).toBe(false);
  const reset = await call(await his(), "change_design", {
    change: { kind: "resetAll" },
  });
  expect(reset.isError).toBe(false);
  expect(
    DesignReply.parse(JSON.parse(reset.text)).basics["answer.body.size"]
  ).toBe(designBasics["answer.body.size"]?.default);
  const undone = await call(await his(), "change_design", {
    change: { kind: "undo" },
  });
  expect(undone.isError).toBe(false);
  expect(
    DesignReply.parse(JSON.parse(undone.text)).basics["answer.body.size"]
  ).toBe("23");
  await call(await his(), "change_design", { change: { kind: "undo" } });
});

test("the terminal revokes only with his words and --yes, and a registered agent never runs it", async () => {
  pairTwo();
  const err = spyOn(console, "error").mockImplementation(() => undefined);
  const out = spyOn(console, "log").mockImplementation(() => undefined);
  const runPair = (args: string[]) =>
    runCommander(
      (slot) => addPairedAppsSubcommands(new Command("pair"), slot),
      args
    );
  try {
    expect(
      await runPair(["revoke", "chat-app", "--said", "revoke the chat app"])
    ).toBe(2);
    expect(
      await runPair([
        "revoke",
        "chat-app",
        "--said",
        "revoke the chat app",
        "--yes",
      ])
    ).toBe(0);
  } finally {
    err.mockRestore();
    out.mockRestore();
  }
  expect(readPairedApps().map((a) => a.client)).toEqual(["old-phone"]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    allowedBy: "revoke the chat app",
    from: "terminal",
  });
  for (const [command, verb] of [
    ["pair", "revoke"],
    ["agents", "change"],
    ["settings", "mac-step"],
  ] as const) {
    expect([command, isOwnerWriteOf(command, verb)]).toEqual([command, true]);
  }
  // All pairing verbs are owner-only; registered agents already have their existing agent tool server.
  expect(isOwnerWriteOf("pair", "list")).toBe(true);
});

test("agents-cli-terminal-via: bun life agents change records session/terminal as its ledger source instead of connector/chat", async () => {
  const beforeSettings = readSettings();
  const hadLedger = existsSync(LEDGER) ? readFileSync(LEDGER, "utf8") : null;
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const out = spyOn(console, "log").mockImplementation(() => undefined);
  const err = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const code = await runCommander(buildAgentsCommand, [
      "change",
      JSON.stringify({ action: "hand_over", agent: "agt_1", runtime: "pi" }),
      "--said",
      "move that agent to pi",
    ]);
    expect(code).toBe(0);
    const entry = readLedger().at(-1);
    expect(entry).toMatchObject({
      kind: "ask",
      via: "session",
      why: "asked in the terminal",
    });
    expect(entry?.instruction?.ref).toStartWith("session:");
    expect(entry?.instruction?.quote).toBe("move that agent to pi");
  } finally {
    out.mockRestore();
    err.mockRestore();
    writeSettings(SETTINGS, beforeSettings);

    if (hadLedger === null) {
      rmSync(LEDGER, { force: true });
    } else {
      writeFileSync(LEDGER, hadLedger);
    }
  }
});

const externalToken = (clientId: string): Promise<string> =>
  token({ agent: undefined, ...Object.fromEntries([["client_id", clientId]]) });

test("settings-non-phone-cannot-confirm: external owner tokens cannot spoof revocation, design or Mac-step taps", async () => {
  pairTwo();
  const external = await externalToken("phone");
  for (const [name, args] of [
    ["revoke_paired_app", { client: "old-phone", confirmed: true }],
    [
      "revoke_paired_app",
      { client: "old-phone", confirmed: true, said: "revoke it" },
    ],
    ["revoke_paired_app", { client: "old-phone", said: "revoke it" }],
    ["change_design", { change: { kind: "undo" } }],
    ["open_mac_setup_step", { step: "pair" }],
  ] as const) {
    expect((await call(external, name, args)).isError).toBe(true);
  }
  expect(readPairedApps().some((app) => app.client === "old-phone")).toBe(true);
});

const PAIRING_CODE = /^[A-HJ-NP-Z2-9]{6}$/u;
const PAIRING_MINUTES = 5;
const PAIRING_TTL_MS: number = PAIRING_MINUTES * MIN;
const PKCE_LEN = 43;
const REDIRECT_STATUS = 302;
const RETRY_STATUS = 200;
const MintedCode: z.ZodObject<{ code: z.ZodString; expiresAt: z.ZodString }> =
  z.object({ code: z.string(), expiresAt: z.string() });
const OAUTH_ORIGIN = "https://life.example.test";
const OAUTH_RESOURCE = `${OAUTH_ORIGIN}/mcp`;
const ASSISTANT_REDIRECT = "https://claude.ai/api/mcp/auth_callback";

const registerAssistant = async (
  issuer: ReturnType<typeof createIssuer>
): Promise<string> => {
  const entries: [string, unknown][] = [
    ["client_name", "Test Assistant"],
    ["redirect_uris", [ASSISTANT_REDIRECT]],
  ];
  const body = Object.fromEntries(entries);
  const res = await issuer.app.request(
    new Request(`${OAUTH_ORIGIN}/auth/oauth2/register`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
  );
  return z.string().parse(Reflect.get(await res.json(), "client_id"));
};

const approveWithCode = (
  issuer: ReturnType<typeof createIssuer>,
  clientId: string,
  code: string
): Promise<Response> => {
  const challenge = createHash("sha256")
    .update("v".repeat(PKCE_LEN))
    .digest("base64url");
  const form = new FormData();
  form.set("client_id", clientId);
  form.set("code_challenge", challenge);
  form.set("code_challenge_method", "S256");
  form.set("pairing", code);
  form.set("redirect_uri", ASSISTANT_REDIRECT);
  form.set("resource", OAUTH_RESOURCE);
  form.set("response_type", "code");
  return Promise.resolve(
    issuer.app.request(
      new Request(`${OAUTH_ORIGIN}/auth/oauth2/authorize`, {
        body: form,
        method: "POST",
      })
    )
  );
};

describe("mint_pairing_code authorization", () => {
  test("mint-pairing-code-phone-only: only the owner's phone token mints a code and never grants phone authority", async (): Promise<void> => {
    pairTwo();
    const deniedTokens = [
      await token(),
      await externalToken("chat-app"),
      await externalToken("phone"),
    ];
    const refused = await Promise.all(
      deniedTokens.map((denied) => call(denied, "mint_pairing_code", {}))
    );
    expect(refused.map((r): boolean => r.isError)).toStrictEqual([
      true,
      true,
      true,
    ]);
    expect(readOAuthState().pairing).toBeUndefined();

    const before = clock().getTime();
    const minted = await call(await his(), "mint_pairing_code", {});
    const after = clock().getTime();
    expect(minted.isError).toBe(false);
    const body = MintedCode.parse(JSON.parse(minted.text));
    expect(body.code).toMatch(PAIRING_CODE);
    const expiresMs = Date.parse(body.expiresAt);
    expect(expiresMs).toBeGreaterThanOrEqual(before + PAIRING_TTL_MS);
    expect(expiresMs).toBeLessThanOrEqual(after + PAIRING_TTL_MS);
    expectWire("mint_pairing_code", { ...body, code: "ABC234" }, true);
    expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
      act: "paired-app",
      allowedBy: "his tap in his app",
      from: "tap",
      ref: "pairing-code",
      what: "minted a pairing code",
    });
    expect(
      provePairing(
        body.code,
        ["endpoint-1"],
        () => before,
        "A".repeat(PKCE_LEN)
      )
    ).toBe(false);
    expect(readOAuthState().pairing?.phoneProofHash).toBeUndefined();
  });
});

describe("mint_pairing_code lifetime", () => {
  test("mint-pairing-code-one-use-and-expiry: minted code approves an ordinary app once and expires after 5 minutes", async (): Promise<void> => {
    pairTwo();
    const before = clock().getTime();
    const firstMinted = MintedCode.parse(
      JSON.parse((await call(await his(), "mint_pairing_code", {})).text)
    );
    let clockMs = before;
    const issuer = createIssuer(OAUTH_ORIGIN, OAUTH_RESOURCE, {
      now: (): number => clockMs,
    });
    const clientId = await registerAssistant(issuer);

    const first = await approveWithCode(issuer, clientId, firstMinted.code);
    expect(first.status).toBe(REDIRECT_STATUS);
    expect(readOAuthState().clients[clientId]?.phone).toBeUndefined();

    const reuse = await approveWithCode(issuer, clientId, firstMinted.code);
    expect(reuse.status).toBe(RETRY_STATUS);
    expect(await reuse.text()).toContain("did not match, or it expired");

    const secondMinted = MintedCode.parse(
      JSON.parse((await call(await his(), "mint_pairing_code", {})).text)
    );
    clockMs = Date.parse(secondMinted.expiresAt) + 1;
    const late = await approveWithCode(issuer, clientId, secondMinted.code);
    expect(late.status).toBe(RETRY_STATUS);
    expect(await late.text()).toContain("did not match, or it expired");
  });
});

test("revoking a phone clears its Live Activity tokens (clearAsks true only when last phone); revoking a non-phone app does not", async () => {
  const pushMod = await import("../../../phone-push/voice-server-push");
  const cleared: [string | undefined, { clearAsks?: boolean } | undefined][] =
    [];
  const spy = spyOn(pushMod, "clearVoiceLiveActivityTokens").mockImplementation(
    (clientId, opts) => {
      cleared.push([clientId, opts]);
      return Promise.resolve(true);
    }
  );
  try {
    pairTwo();
    // Revoking non-phone app does not call clearVoiceLiveActivityTokens.
    const nonPhone = await call(await his(), "revoke_paired_app", {
      client: "chat-app",
      confirmed: true,
    });
    expect(nonPhone.isError).toBe(false);
    expect(cleared).toEqual([]);

    // Revoking the last paired phone calls clearVoiceLiveActivityTokens with clearAsks: true.
    const phone = await call(await his(), "revoke_paired_app", {
      client: "old-phone",
      confirmed: true,
    });
    expect(phone.isError).toBe(false);
    expect(cleared).toEqual([["old-phone", { clearAsks: true }]]);
  } finally {
    spy.mockRestore();
  }
});
