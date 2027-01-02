import { describe, expect, spyOn, test } from "bun:test";

import { READS_THREAD_PREFIXES } from "../../../agent-service-reads/t3-thread-class";
import * as reporting from "../../../core/developer-reporting";
import { T3CallFailed } from "./t3-client";
import { ProviderActUnsure, runAccountAct } from "./t3-provider-account-acts";
import { runProviderSetup } from "./t3-provider-setup";
import type { ProviderSetupClient } from "./t3-provider-setup-view";
import {
  ProviderSetupAsk,
  providerRowsOf,
  signInStepOf,
} from "./t3-provider-setup-view";

// Made-up instances in T3's `server.getConfig` shape: no driver is special to Life.
const provider = (over: Record<string, unknown>) => ({
  auth: { status: "unauthenticated" },
  driver: "alpha",
  enabled: true,
  instanceId: "alpha",
  models: [],
  setup: { canAuthenticate: true, canInstall: false },
  status: "ready",
  ...over,
});

const config = {
  providers: [
    provider({ installed: true }),
    provider({
      auth: {
        canLogout: true,
        email: "someone@example.test",
        status: "authenticated",
      },
      displayName: "Beta work",
      driver: "beta",
      instanceId: "beta_2",
      setup: { canAddAccount: true, canAuthenticate: true, canInstall: false },
      versionAdvisory: {
        canUpdate: true,
        latestVersion: "2.0.0",
        status: "behind_latest",
      },
    }),
    provider({
      driver: "gamma",
      enabled: false,
      instanceId: "gamma",
      message: "Provider instance is disabled.",
      status: "disabled",
    }),
  ],
  settings: {
    providerInstances: {
      beta_2: { displayName: "Beta work", driver: "beta", enabled: true },
    },
  },
};

/** A T3 that answers from `answers` by RPC tag (a stream's states in turn) and records every call. */
function fakeT3(
  answers: Record<string, unknown>,
  streams: Record<string, unknown[]> = {}
) {
  const calls: { payload: unknown; tag: string }[] = [];
  const client: ProviderSetupClient = {
    firstOf: (tag, payload) => {
      calls.push({ payload, tag });
      const states = streams[tag] ?? [];
      return Promise.resolve(states.length > 1 ? states.shift() : states[0]);
    },
    rpc: (tag, payload) => {
      calls.push({ payload, tag });
      return Promise.resolve(tag in answers ? answers[tag] : {});
    },
  };
  return { calls, client };
}

describe("provider rows", () => {
  test("each instance in T3's words, with what T3 says can be done now", () => {
    expect(providerRowsOf(config)).toEqual([
      {
        canAddAccount: false,
        canInstall: false,
        canRemove: false,
        canSignIn: true,
        canSignOut: false,
        canUpdate: false,
        enabled: true,
        instanceId: "alpha",
        label: "alpha",
        ready: true,
        signedIn: false,
      },
      {
        account: "someone@example.test",
        canAddAccount: true,
        canInstall: false,
        canRemove: true,
        canSignIn: false,
        canSignOut: true,
        canUpdate: true,
        enabled: true,
        instanceId: "beta_2",
        label: "Beta work",
        ready: true,
        signedIn: true,
      },
      {
        canAddAccount: false,
        canInstall: false,
        canRemove: false,
        canSignIn: false,
        canSignOut: false,
        canUpdate: false,
        enabled: false,
        instanceId: "gamma",
        label: "gamma",
        note: "Provider instance is disabled.",
        ready: false,
        signedIn: false,
      },
    ]);
  });

  test("another account is offered where T3 can make one, beside an account in use", () => {
    const setup = {
      canAddAccount: true,
      canAuthenticate: true,
      canInstall: false,
    };
    const rows = providerRowsOf({
      providers: [
        provider({ auth: { status: "authenticated" }, setup }),
        provider({ instanceId: "beta", setup }),
        provider({
          auth: { status: "authenticated" },
          enabled: false,
          instanceId: "gamma",
          setup,
        }),
        provider({ auth: { status: "authenticated" }, instanceId: "delta" }),
      ],
    });
    expect(rows.map((r) => r.canAddAccount)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  test("T3's button rules: install before sign-in; no sign-in T3 can't run", () => {
    const rows = providerRowsOf({
      providers: [
        provider({
          installed: false,
          setup: { canAuthenticate: true, canInstall: true },
        }),
        provider({
          instanceId: "beta",
          setup: { canAuthenticate: false, canInstall: false },
        }),
      ],
    });
    expect(rows.map((r) => [r.canInstall, r.canSignIn])).toEqual([
      [true, false],
      [false, false],
    ]);
  });

  test("sign-in is offered only to an installed, enabled account T3 read as signed out", () => {
    const installed = (over: Record<string, unknown>) =>
      provider({ installed: true, ...over });
    const rows = providerRowsOf({
      providers: [
        installed({ instanceId: "signed-out" }),
        installed({
          auth: { status: "unknown" },
          instanceId: "unread",
          status: "error",
        }),
        installed({
          auth: { status: "authenticated" },
          instanceId: "signed-in",
        }),
        installed({ enabled: false, instanceId: "off" }),
        installed({ installed: false, instanceId: "not-installed" }),
        installed({ installed: undefined, instanceId: "install-unread" }),
        installed({ instanceId: "no-setup", setup: undefined }),
        installed({
          instanceId: "no-sign-in",
          setup: { canAuthenticate: false, canInstall: false },
        }),
      ],
    });
    expect(rows).toHaveLength(8);
    expect(rows.filter((r) => r.canSignIn).map((r) => r.instanceId)).toEqual([
      "signed-out",
    ]);
    // Unread stays unknown: neither signed in nor told to sign in.
    expect(rows.find((r) => r.instanceId === "unread")).toMatchObject({
      canSignIn: false,
      signedIn: false,
    });
  });

  test("an install under way shows T3's line and no second Install", () => {
    const [row] = providerRowsOf(
      {
        providers: [
          provider({
            installed: false,
            setup: { canAuthenticate: true, canInstall: true },
          }),
        ],
      },
      { alpha: { message: "Downloading 40%", phase: "downloading" } }
    );
    expect(row).toMatchObject({ canInstall: false, note: "Downloading 40%" });
  });

  test("account access, update progress and limited compatibility stay distinct", () => {
    const rows = providerRowsOf({
      providers: ["queued", "running", "failed", "succeeded", "idle"].map(
        (status) =>
          provider({
            auth: { status: "authenticated" },
            instanceId: status,
            updateState: {
              status,
              startedAt: "2020-01-01T00:00:00Z",
              message: "private version details",
            },
            message: "model-specific version details",
            ...(status === "idle"
              ? { compatibilityAdvisory: { status: "graceful" } }
              : {}),
          })
      ),
    });
    expect(
      rows.every(
        (r) => r.signedIn && r.note?.includes("version details") !== true
      )
    ).toBe(true);
    expect(rows[0]?.note).toContain("queued");
    expect(rows[1]?.note).toMatch(/Updating the provider software .+ min/);
    expect(rows[2]?.note).toContain("couldn’t confirm");
    expect(rows[3]?.note).toContain("up to date");
    expect(rows[4]?.note).toContain("Some features");
  });

  test("no update to a version T3 marks broken, nor while one runs; T3's line stays beside a signed-in account", () => {
    const behind = {
      auth: { canLogout: true, status: "authenticated" },
      versionAdvisory: {
        canUpdate: true,
        latestVersion: "2.0.0",
        status: "behind_latest",
      },
    };
    const rows = providerRowsOf({
      providers: [
        provider({
          ...behind,
          compatibilityAdvisory: { latestVersionStatus: "broken" },
        }),
        provider({
          ...behind,
          instanceId: "beta",
          updateState: { message: "Updating", status: "running" },
        }),
      ],
    });
    expect(rows.map((r) => r.canUpdate)).toEqual([false, false]);
    expect(rows[1]?.note).toContain("Keep Life open");
    expect(rows[1]?.signedIn).toBe(true);
  });
});

describe("turning an instance on or off", () => {
  test("a default instance T3 stores nothing for is upserted as its driver, on", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await runProviderSetup(t3.client, { instanceId: "gamma", op: "enable" });
    expect(t3.calls.find((c) => c.tag === "server.updateSettings")).toEqual({
      payload: {
        patch: {},
        providerInstanceMutation: {
          instance: { driver: "gamma", enabled: true },
          instanceId: "gamma",
          operation: "upsert",
        },
      },
      tag: "server.updateSettings",
    });
    expect(t3.calls.map((c) => c.tag)).toContain("server.refreshProviders");
  });

  test("a stored instance keeps everything T3 stored but its switch", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await runProviderSetup(t3.client, { instanceId: "beta_2", op: "disable" });
    const update = t3.calls.find((c) => c.tag === "server.updateSettings");
    expect(update?.payload).toMatchObject({
      providerInstanceMutation: {
        instance: { displayName: "Beta work", driver: "beta", enabled: false },
      },
    });
  });

  test("an instance T3 doesn't list is refused before any write", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await expect(
      runProviderSetup(t3.client, { instanceId: "nope", op: "enable" })
    ).rejects.toThrow("T3 lists no provider nope");
    expect(t3.calls.map((c) => c.tag)).toEqual(["server.getConfig"]);
  });
});

describe("signing in", () => {
  const waiting = (interaction: Record<string, unknown>) => ({
    authorizationUrl: null,
    expiresAt: null,
    flowId: "flow-1",
    instanceId: "alpha",
    interaction,
    message: null,
    phase: "waiting",
  });

  const starting = {
    ...waiting({}),
    flowId: null,
    interaction: null,
    phase: "starting",
  };

  test("Sign in starts T3's sign-in once, T3 catching the callback itself; it answers starting", async () => {
    const t3 = fakeT3({ "provider.auth.start": starting });
    expect(
      await runProviderSetup(t3.client, { instanceId: "alpha", op: "sign-in" })
    ).toEqual({ phase: "starting" });
    expect(t3.calls).toEqual([
      {
        payload: { callbackMode: "server", instanceId: "alpha" },
        tag: "provider.auth.start",
      },
    ]);
  });

  test("the pages' poll reads the page from T3's auth stream; his tap is the consent T3 asks before it opens", async () => {
    const t3 = fakeT3(
      { "provider.auth.respond": { ...waiting({}), interaction: null } },
      {
        "provider.auth.subscribe": [
          waiting({
            id: "i-1",
            requiresConsent: true,
            type: "browser",
            url: "https://sign-in.example.test/start",
          }),
        ],
      }
    );
    const step = await runProviderSetup(t3.client, {
      instanceId: "alpha",
      op: "sign-in-state",
    });
    expect(t3.calls.map((c) => c.tag)).toEqual([
      "provider.auth.subscribe",
      "provider.auth.respond",
    ]);
    expect(t3.calls[1]?.payload).toEqual({
      flowId: "flow-1",
      instanceId: "alpha",
      interactionId: "i-1",
      response: { action: "accept", type: "browser" },
    });
    expect(step).toEqual({
      flowId: "flow-1",
      phase: "waiting",
      url: "https://sign-in.example.test/start",
    });
  });

  test("a poll for an earlier flow never accepts the next page's browser consent", async () => {
    const t3 = fakeT3(
      {},
      {
        "provider.auth.subscribe": [
          waiting({
            id: "another-page",
            requiresConsent: true,
            type: "browser",
            url: "https://sign-in.example.test/other",
          }),
        ],
      }
    );
    const step = await runProviderSetup(t3.client, {
      flowId: "earlier",
      instanceId: "alpha",
      op: "sign-in-state",
    });
    expect(t3.calls.map((c) => c.tag)).toEqual(["provider.auth.subscribe"]);
    expect(step).toEqual({ phase: "cancelled" });
  });

  test("a device code, a paste-back and a terminal sign-in in T3's words", () => {
    expect(
      signInStepOf(
        waiting({
          id: "i",
          type: "deviceCode",
          url: "https://device.example.test",
          userCode: "ABCD-1234",
        })
      )
    ).toMatchObject({
      url: "https://device.example.test",
      userCode: "ABCD-1234",
    });
    expect(
      signInStepOf(
        waiting({
          acceptsCallback: true,
          callbackKind: "code",
          id: "i",
          requiresConsent: false,
          type: "browser",
          url: "https://sign-in.example.test",
        })
      )
    ).toMatchObject({ pasteBack: "code" });
    expect(
      signInStepOf(waiting({ id: "i", output: "", type: "terminal" }))
    ).toMatchObject({ terminal: true });
  });

  test("never a page that isn't the web", () => {
    expect(
      signInStepOf(
        waiting({
          id: "i",
          requiresConsent: false,
          type: "browser",
          url: ["java", "script:alert(1)"].join(""),
        })
      ).url
    ).toBeUndefined();
  });

  test("typed values go back as T3's credentials answer; a paste as its callback", async () => {
    const t3 = fakeT3({});
    t3.client.rpc = (tag, payload) => {
      t3.calls.push({ payload, tag });
      return Promise.resolve({
        ...waiting({}),
        interaction: null,
        phase: "succeeded",
      });
    };
    await runProviderSetup(t3.client, {
      flowId: "flow-1",
      instanceId: "alpha",
      interactionId: "i-2",
      op: "finish-sign-in",
      values: { apiKey: "made-up" },
    });
    await runProviderSetup(t3.client, {
      callback: "https://example.test/callback?code=x",
      flowId: "flow-1",
      instanceId: "alpha",
      op: "finish-sign-in",
    });
    expect(t3.calls.map((c) => c.tag)).toEqual([
      "provider.auth.respond",
      "provider.auth.complete",
    ]);
    expect(t3.calls[0]?.payload).toMatchObject({
      response: { type: "credentials", values: { apiKey: "made-up" } },
    });
    await expect(
      runProviderSetup(t3.client, {
        flowId: "flow-1",
        instanceId: "alpha",
        op: "finish-sign-in",
      })
    ).rejects.toThrow();
    await expect(
      runProviderSetup(t3.client, {
        flowId: "flow-1",
        instanceId: "alpha",
        op: "finish-sign-in",
        values: { apiKey: "made-up" },
      })
    ).rejects.toThrow("interactionId");
  });
});

describe("saved resets and usage access", () => {
  const usageLimits = {
    checkedAt: "2026-12-22T08:00:00.000Z",
    credentialFingerprint: "fingerprint-one",
    windows: [],
  };
  const withUsage = (over: Record<string, unknown>) => ({
    ...config,
    providers: config.providers.map((p) =>
      p.instanceId === "beta_2"
        ? { ...p, usageLimits: { ...usageLimits, ...over } }
        : p
    ),
  });
  const saved = withUsage({
    resetCredits: { availableCount: 2, nextCreditId: "credit_1" },
  });
  const USE = {
    confirmed: true,
    instanceId: "beta_2",
    op: "use-saved-reset",
    savedCount: 2,
  } as const;
  const spend = (answers: Record<string, unknown>, creditId?: string) => {
    const { calls, client } = fakeT3(answers);
    const done = runAccountAct(client, {
      ...USE,
      ...(creditId === undefined ? {} : { creditId }),
    });
    return {
      done,
      spent: () => calls.filter((c) => c.tag === "provider.consumeResetCredit"),
    };
  };

  test("both need his confirmation", () => {
    for (const op of ["use-saved-reset", "allow-usage-access"]) {
      expect(
        ProviderSetupAsk.safeParse({ instanceId: "beta_2", op }).success
      ).toBe(false);
      expect(
        ProviderSetupAsk.safeParse({
          confirmed: true,
          instanceId: "beta_2",
          op,
          ...(op === "use-saved-reset" ? { savedCount: 2 } : {}),
        }).success
      ).toBe(true);
    }
  });

  test("one saved reset is spent once, the one he saw, on that account", async () => {
    const { done, spent } = spend(
      {
        "provider.consumeResetCredit": { outcome: "reset" },
        "server.getConfig": saved,
      },
      "credit_1"
    );
    // Its usage from named parts alone: no email, no fingerprint.
    expect(await done).toEqual({
      usage: {
        checkedAt: usageLimits.checkedAt,
        driver: "beta",
        instanceId: "beta_2",
        label: "Beta work",
        savedResets: { count: 2, nextCreditId: "credit_1" },
        windows: [],
      },
    });
    expect(spent().map((c) => c.payload)).toEqual([
      { creditId: "credit_1", instanceId: "beta_2" },
    ]);
  });

  test("none saved, a reset that is gone, or an account T3 reads no usage of spends nothing", async () => {
    const ok = { "provider.consumeResetCredit": { outcome: "reset" } };
    for (const [current, creditId, why] of [
      [withUsage({}), undefined, "no saved reset left"],
      [saved, "credit_0", "saved resets changed"],
      [config, undefined, "can't read this account's usage"],
    ] as const) {
      const { done, spent } = spend(
        { ...ok, "server.getConfig": current },
        creditId
      );
      await expect(done).rejects.toThrow(why);
      expect(spent()).toEqual([]);
    }
  });

  test("several kinds of reset and none named is asked again, never picked for him", async () => {
    const option = (creditId: string) => ({
      availableCount: 1,
      creditId,
      description: "Refills it",
      label: creditId,
    });
    const { done, spent } = spend({
      "server.getConfig": withUsage({
        resetCredits: {
          availableCount: 2,
          options: [option("week"), option("model")],
        },
      }),
    });
    await expect(done).rejects.toThrow("choose one");
    expect(spent()).toEqual([]);
  });

  test("each of T3's outcomes that reset nothing says so, asked once", async () => {
    for (const [outcome, why] of [
      ["nothingToReset", "nothing to reset yet"],
      ["noCredit", "no saved reset left"],
      ["alreadyRedeemed", "already used"],
      ["something-new", "may have been used"],
    ] as const) {
      const { done, spent } = spend({
        "provider.consumeResetCredit": { outcome },
        "server.getConfig": saved,
      });
      await expect(done).rejects.toThrow(why);
      expect(spent()).toHaveLength(1);
    }
  });

  /** `beta_2` with `count` resets saved, read at `checkedAt`. */
  const holding = (count: number, checkedAt = usageLimits.checkedAt) =>
    withUsage({ checkedAt, resetCredits: { availableCount: count } });
  /** A T3 whose config is what `now` holds and whose reset is `consume`; how often it was asked. */
  const live = (
    now: { config: unknown },
    consume: () => Promise<unknown>,
    refresh: () => void = () => undefined
  ) => {
    let asked = 0;
    const client: ProviderSetupClient = {
      firstOf: () => Promise.resolve({}),
      rpc: (tag) => {
        if (tag === "provider.consumeResetCredit") {
          asked += 1;
          return consume();
        }
        if (tag === "server.refreshProviders") refresh();
        return Promise.resolve(tag === "server.getConfig" ? now.config : {});
      },
    };
    return { asked: () => asked, client };
  };

  test("once asked, a lost answer and T3's own refusal are both unsure, never failed, never asked again", async () => {
    for (const [error, why] of [
      [new T3CallFailed("gave no answer in 60 s", "lost"), "trying again."],
      // T3 gives its own time limit as a refusal: the reset may have gone through.
      [
        new T3CallFailed('{"detail":"Could not redeem."}', "refused"),
        "trying again.",
      ],
      [
        new T3CallFailed('{"detail":"someone@example.test"}', "refused"),
        "trying again.",
      ],
    ] as const) {
      const t3 = live({ config: holding(2) }, () => Promise.reject(error));
      const failed = await runAccountAct(t3.client, USE).catch(
        (e: unknown) => e
      );
      expect(failed).toBeInstanceOf(ProviderActUnsure);
      expect(String(failed)).toContain("may have been used");
      expect(String(failed)).toEndWith(why);
      expect(t3.asked()).toBe(1);
    }
  });

  test("a refusal that surely spent nothing says so, and the next tap may try again", async () => {
    for (const [detail, why] of [
      ["Sign in to Claude again to redeem resets.", "signed out"],
      ["Claude resets are cooling down. Try again later.", "cooling down"],
    ] as const) {
      const t3 = live({ config: holding(2) }, () =>
        Promise.reject(new T3CallFailed(JSON.stringify({ detail }), "refused"))
      );
      for (const asked of [1, 2]) {
        const failed = await runAccountAct(t3.client, USE).catch(
          (e: unknown) => e
        );
        expect(failed).not.toBeInstanceOf(ProviderActUnsure);
        expect(String(failed)).toContain(why);
        expect(String(failed)).toContain("was not used");
        expect(t3.asked()).toBe(asked);
      }
    }
  });

  test("a double tap spends one: refused while the first runs, and after it by the count he saw", async () => {
    const now = { config: holding(2) };
    const answer = Promise.withResolvers<unknown>();
    const t3 = live(now, () => answer.promise);
    const first = runAccountAct(t3.client, USE);
    await expect(runAccountAct(t3.client, USE)).rejects.toThrow(
      "already being used"
    );
    now.config = holding(1);
    answer.resolve({ outcome: "reset" });
    expect((await first).usage?.savedResets?.count).toBe(1);
    await expect(runAccountAct(t3.client, USE)).rejects.toThrow(
      "saved resets changed"
    );
    expect(t3.asked()).toBe(1);
    // A new look and a new tap may use the other one.
    await runAccountAct(t3.client, { ...USE, savedCount: 1 });
    expect(t3.asked()).toBe(2);
  });

  test("after an unsure one, nothing is spent until the usage is read again", async () => {
    const now = { config: holding(2) };
    let answers = false;
    let reads = false;
    const t3 = live(
      now,
      () =>
        answers
          ? Promise.resolve({ outcome: "reset" })
          : Promise.reject(new T3CallFailed("lost")),
      () => {
        if (reads) now.config = holding(2, "2099-01-01T00:00:00.000Z");
      }
    );
    await expect(runAccountAct(t3.client, USE)).rejects.toThrow("may have");
    answers = true;
    await expect(runAccountAct(t3.client, USE)).rejects.toThrow(
      "can't tell yet"
    );
    expect(t3.asked()).toBe(1);
    reads = true;
    await runAccountAct(t3.client, USE);
    expect(t3.asked()).toBe(2);
  });

  test("a done act whose usage can't be read after is still done", async () => {
    const now: { config: unknown } = { config: holding(2) };
    const t3 = live(now, () => {
      now.config = {};
      return Promise.resolve({ outcome: "reset" });
    });
    expect(await runAccountAct(t3.client, USE)).toEqual({});
  });

  test("usage access keeps the stored account and is written only where T3 asks for it", async () => {
    const asked = fakeT3({
      "server.getConfig": withUsage({ needsUsageAccess: true }),
    });
    const ask = {
      confirmed: true,
      instanceId: "beta_2",
      op: "allow-usage-access",
    } as const;
    await runAccountAct(asked.client, ask);
    expect(
      asked.calls.filter((c) => c.tag === "server.updateSettings")
    ).toEqual([
      {
        payload: {
          patch: {},
          providerInstanceMutation: {
            instance: {
              displayName: "Beta work",
              driver: "beta",
              enabled: true,
              usageAccess: "allowed",
            },
            instanceId: "beta_2",
            operation: "upsert",
          },
        },
        tag: "server.updateSettings",
      },
    ]);
    const unasked = fakeT3({ "server.getConfig": withUsage({}) });
    await expect(runAccountAct(unasked.client, ask)).rejects.toThrow(
      "doesn't need usage access"
    );
    expect(
      unasked.calls.filter((c) => c.tag === "server.updateSettings")
    ).toEqual([]);
  });
});

describe("updating", () => {
  test("names the instance's driver as T3 lists it", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await runProviderSetup(t3.client, { instanceId: "beta_2", op: "update" });
    expect(t3.calls.find((c) => c.tag === "server.updateProvider")).toEqual({
      payload: { instanceId: "beta_2", provider: "beta" },
      tag: "server.updateProvider",
    });
  });

  test("an install stream T3 refuses leaves that row without its state, never the list", async () => {
    const t3 = fakeT3({
      "server.getConfig": {
        providers: [
          provider({
            installed: false,
            setup: { canAuthenticate: true, canInstall: true },
          }),
        ],
      },
    });
    t3.client.firstOf = () =>
      Promise.reject(
        new Error("The provider instance configuration is invalid.")
      );
    expect(await runProviderSetup(t3.client, { op: "list" })).toMatchObject([
      { canInstall: true, instanceId: "alpha" },
    ]);
  });

  test("another account is T3's own: asked of the instance to copy, then the rows again", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await runProviderSetup(t3.client, {
      instanceId: "beta_2",
      op: "add-account",
    });
    expect(t3.calls.map((c) => c.tag)).toEqual([
      "server.getConfig",
      "provider.addAccount",
      "server.getConfig",
      "server.resolveModelSelection",
    ]);
    expect(t3.calls[1]?.payload).toEqual({ instanceId: "beta_2" });
  });

  test("never asked beside an account T3 offers none for", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await expect(
      runProviderSetup(t3.client, { instanceId: "alpha", op: "add-account" })
    ).rejects.toThrow("T3 offers no other account beside alpha");
    expect(t3.calls.map((c) => c.tag)).toEqual(["server.getConfig"]);
  });

  test("an added account is removed by T3's own remove; a provider's own instance never", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await runProviderSetup(t3.client, {
      instanceId: "beta_2",
      op: "remove-account",
    });
    expect(t3.calls.map((c) => c.tag)).toEqual([
      "server.getConfig",
      "server.updateSettings",
      "server.getConfig",
      "server.resolveModelSelection",
    ]);
    expect(t3.calls[1]?.payload).toEqual({
      patch: {},
      providerInstanceMutation: { instanceId: "beta_2", operation: "remove" },
    });
    const refused = fakeT3({ "server.getConfig": config });
    await expect(
      runProviderSetup(refused.client, {
        instanceId: "alpha",
        op: "remove-account",
      })
    ).rejects.toThrow("alpha is no added account");
    expect(refused.calls.map((c) => c.tag)).toEqual(["server.getConfig"]);
  });

  test("an install is T3's own", async () => {
    const t3 = fakeT3({ "server.getConfig": config });
    await runProviderSetup(t3.client, { instanceId: "alpha", op: "install" });
    expect(t3.calls[0]).toEqual({
      payload: { instanceId: "alpha" },
      tag: "provider.install.start",
    });
  });
});

describe("usage limits and confirmed backup controls", () => {
  const readyConfig = (extraSettings: Record<string, unknown> = {}) => ({
    providers: [
      provider({
        auth: {
          canLogout: true,
          email: "primary@example.test",
          status: "authenticated",
        },
        displayName: "Alpha",
        driver: "alpha",
        hostHooks: {
          hostInstructions: true,
          personalConfigOff: true,
          toolHooks: true,
        },
        instanceId: "alpha",
        models: [
          { isDefault: true, name: "Alpha Pro", slug: "alpha-pro" },
          { name: "Alpha Fast", slug: "alpha-fast" },
        ],
      }),
      provider({
        auth: {
          canLogout: true,
          email: "backup@example.test",
          status: "authenticated",
        },
        displayName: "Beta work",
        driver: "beta",
        hostHooks: {
          hostInstructions: true,
          personalConfigOff: true,
          toolHooks: true,
        },
        instanceId: "beta_2",
        models: [
          { isDefault: true, name: "Beta Opus", slug: "beta-opus" },
          { name: "Beta Sonnet", slug: "beta-sonnet" },
        ],
      }),
      provider({
        auth: { status: "unauthenticated" },
        displayName: "Gamma",
        driver: "gamma",
        hostHooks: {
          hostInstructions: true,
          personalConfigOff: true,
          toolHooks: true,
        },
        installed: true,
        instanceId: "gamma",
        models: [{ isDefault: true, name: "Gamma One", slug: "gamma-one" }],
      }),
    ],
    settings: {
      hostedWebSearchOffThreads: [...READS_THREAD_PREFIXES],
      personalConfig: false,
      toolHooks: [{ command: ["guard"] }],
      ...extraSettings,
    },
  });

  test("setup shows list prices for priced subscription models without changing the catalog or picks", async () => {
    const config = readyConfig();
    const provider = config.providers[0];
    if (!provider) throw new Error("expected provider");
    Object.assign(provider, {
      driver: "claudeAgent",
      models: [
        { isDefault: true, name: "Small", slug: "claude-haiku-5-5" },
        { name: "New release", slug: "unknown-model" },
      ],
    });
    const t3 = fakeT3({ "server.getConfig": config });
    const rows = await runProviderSetup(t3.client, { op: "list" });
    if (!Array.isArray(rows)) throw new Error("expected account rows");
    expect(rows[0]?.backupModels).toEqual([
      {
        id: "claude-haiku-5-5",
        isDefault: true,
        name: "Small · Low list price",
      },
      { id: "unknown-model", name: "New release" },
    ]);
  });

  test("annotates rows with verified limits, current backup, and exact available catalog models while keeping signed-in state separate", async () => {
    const t3 = fakeT3({
      "server.getConfig": readyConfig(),
      "server.resolveModelSelection": {
        accounts: [
          {
            instanceId: "alpha",
            limit: {
              kind: "session",
              resetsAt: "2026-12-22T01:30:00Z",
              windowDurationMins: 300,
            },
          },
          { instanceId: "beta_2" },
        ],
        backup: { instanceId: "beta_2", model: "beta-sonnet" },
        selection: { instanceId: "beta_2", model: "beta-sonnet" },
      },
    });
    const rows = await runProviderSetup(t3.client, { op: "list" });
    expect(rows).toMatchObject([
      {
        account: "primary@example.test",
        backupModels: [
          { id: "alpha-pro", isDefault: true, name: "Alpha Pro" },
          { id: "alpha-fast", name: "Alpha Fast" },
        ],
        instanceId: "alpha",
        limit: {
          kind: "session",
          resetsAt: "2026-12-22T01:30:00Z",
          windowDurationMins: 300,
        },
        signedIn: true,
      },
      {
        account: "backup@example.test",
        backupModel: "beta-sonnet",
        backupModels: [
          { id: "beta-opus", isDefault: true, name: "Beta Opus" },
          { id: "beta-sonnet", name: "Beta Sonnet" },
        ],
        instanceId: "beta_2",
        signedIn: true,
      },
      {
        instanceId: "gamma",
        signedIn: false,
      },
    ]);
    if (!Array.isArray(rows)) throw new Error("expected account rows");
    expect(rows[0]?.backupModel).toBeUndefined();
    expect(rows[1]?.limit).toBeUndefined();
    expect(rows[2]?.backupModels).toBeUndefined();
  });

  test("missing or failing usage read never blocks basic setup and preserves backup from server.getConfig", async () => {
    const t3 = fakeT3({
      "server.getConfig": readyConfig({
        fallbackModelSelection: { instanceId: "beta_2", model: "beta-opus" },
      }),
    });
    t3.client.rpc = (tag, payload) => {
      t3.calls.push({ payload, tag });
      if (tag === "server.resolveModelSelection") {
        return Promise.reject(new Error("method not found"));
      }
      return Promise.resolve(
        tag === "server.getConfig"
          ? readyConfig({
              fallbackModelSelection: {
                instanceId: "beta_2",
                model: "beta-opus",
              },
            })
          : {}
      );
    };
    const rows = await runProviderSetup(t3.client, { op: "list" });
    expect(Array.isArray(rows)).toBe(true);
    if (!Array.isArray(rows)) throw new Error("expected account rows");
    expect(rows[0]?.limit).toBeUndefined();
    expect(rows[1]?.backupModel).toBe("beta-opus");
    expect(rows[1]?.backupModels).toEqual([
      { id: "beta-opus", isDefault: true, name: "Beta Opus" },
      { id: "beta-sonnet", name: "Beta Sonnet" },
    ]);
  });

  test("set-backup requires explicit confirmation, checks T3 catalog via requireT3Selection, and writes fallbackModelSelection only", async () => {
    expect(
      ProviderSetupAsk.safeParse({
        instanceId: "beta_2",
        model: "beta-sonnet",
        op: "set-backup",
      }).success
    ).toBe(false);
    expect(
      ProviderSetupAsk.safeParse({
        confirmed: false,
        instanceId: "beta_2",
        model: "beta-sonnet",
        op: "set-backup",
      }).success
    ).toBe(false);

    const t3 = fakeT3({ "server.getConfig": readyConfig() });
    await runProviderSetup(t3.client, {
      confirmed: true,
      instanceId: "beta_2",
      model: "beta-sonnet",
      op: "set-backup",
    });
    expect(t3.calls.find((c) => c.tag === "server.updateSettings")).toEqual({
      payload: {
        patch: {
          fallbackModelSelection: {
            instanceId: "beta_2",
            model: "beta-sonnet",
          },
        },
      },
      tag: "server.updateSettings",
    });
  });

  test("set-backup refuses an unavailable model or signed-out account before any T3 write", async () => {
    const badModel = fakeT3({ "server.getConfig": readyConfig() });
    await expect(
      runProviderSetup(badModel.client, {
        confirmed: true,
        instanceId: "beta_2",
        model: "made-up-model",
        op: "set-backup",
      })
    ).rejects.toThrow("no longer offers made-up-model");
    expect(badModel.calls.map((c) => c.tag)).toEqual(["server.getConfig"]);

    const signedOut = fakeT3({ "server.getConfig": readyConfig() });
    await expect(
      runProviderSetup(signedOut.client, {
        confirmed: true,
        instanceId: "gamma",
        model: "gamma-one",
        op: "set-backup",
      })
    ).rejects.toThrow("Sign in to Gamma");
    expect(signedOut.calls.map((c) => c.tag)).toEqual(["server.getConfig"]);
  });

  test("clear-backup writes fallbackModelSelection: null only, and remove-account clears backup if removing the backup account", async () => {
    const clear = fakeT3({ "server.getConfig": readyConfig() });
    await runProviderSetup(clear.client, { op: "clear-backup" });
    expect(clear.calls.find((c) => c.tag === "server.updateSettings")).toEqual({
      payload: { patch: { fallbackModelSelection: null } },
      tag: "server.updateSettings",
    });

    const removeBackup = fakeT3({
      "server.getConfig": readyConfig({
        fallbackModelSelection: { instanceId: "beta_2", model: "beta-opus" },
      }),
    });
    await runProviderSetup(removeBackup.client, {
      instanceId: "beta_2",
      op: "remove-account",
    });
    expect(
      removeBackup.calls.find((c) => c.tag === "server.updateSettings")
    ).toEqual({
      payload: {
        patch: { fallbackModelSelection: null },
        providerInstanceMutation: { instanceId: "beta_2", operation: "remove" },
      },
      tag: "server.updateSettings",
    });
  });
});

test("setup reports only a new failed flow or terminal update once, never a repeated page read", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    const state = {
      authorizationUrl: null,
      flowId: "private-flow",
      message: "private",
      phase: "starting",
    };
    const failed = { ...state, phase: "failed" };
    const current = {
      providers: [
        provider({
          driver: "claudeAgent",
          instanceId: "second",
          updateState: {
            startedAt: "2099-01-01T10:00:00Z",
            status: "failed",
            message: "private",
          },
        }),
      ],
    };
    const { client } = fakeT3(
      {
        "provider.auth.start": state,
        "server.getConfig": current,
        "server.updateProvider": current,
      },
      {
        "provider.auth.subscribe": [
          failed,
          { ...failed, flowId: "expired" },
          failed,
          failed,
        ],
      }
    );
    const check = () =>
      runProviderSetup(client, { op: "sign-in-state", instanceId: "codex" });
    await runProviderSetup(client, { op: "list" });
    await check();
    await runProviderSetup(client, { op: "sign-in", instanceId: "codex" });
    await check();
    expect(reports).not.toHaveBeenCalled();
    await check();
    await check();
    await runProviderSetup(client, { op: "update", instanceId: "second" });
    await runProviderSetup(client, { op: "list" });
    await expect(
      runProviderSetup(client, {
        op: "set-backup",
        instanceId: "second",
        model: "unavailable",
        confirmed: true,
      })
    ).rejects.toThrow();
    expect(reports.mock.calls.map(([, event]) => event)).toEqual([
      "provider_codex_sign_in_failed",
      "provider_claude_update_failed",
      "provider_claude_backup_failed",
    ]);
  } finally {
    reports.mockRestore();
  }
});

test("a cancelled sign-in or a success followed by a stale failure sends nothing", async () => {
  const reports = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    for (const phase of ["succeeded", "cancelled"]) {
      const state = {
        authorizationUrl: null,
        flowId: "private-flow",
        message: null,
        phase: "starting",
      };
      const { client } = fakeT3(
        {
          "provider.auth.start": state,
          "provider.auth.cancel": { ...state, phase },
        },
        {
          "provider.auth.subscribe": [
            ...(phase === "succeeded" ? [{ ...state, phase }] : []),
            { ...state, phase: "failed" },
          ],
        }
      );
      const instanceId = "codex";
      await runProviderSetup(client, { op: "sign-in", instanceId });
      await runProviderSetup(
        client,
        phase === "cancelled"
          ? { op: "cancel-sign-in", instanceId, flowId: state.flowId }
          : { op: "sign-in-state", instanceId }
      );
      await runProviderSetup(client, { op: "sign-in-state", instanceId });
    }
    expect(reports).not.toHaveBeenCalled();
  } finally {
    reports.mockRestore();
  }
});
