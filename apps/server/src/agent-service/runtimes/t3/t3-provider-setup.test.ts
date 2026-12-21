import { describe, expect, test } from "bun:test";

import type { ProviderSetupClient } from "./t3-provider-setup";
import {
  providerRowsOf,
  runProviderSetup,
  signInStepOf,
  t3RefusalDetailOf,
} from "./t3-provider-setup";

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
    provider({}),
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
    expect(rows[1]).toMatchObject({ note: "Updating", signedIn: true });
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

describe("T3's refusals", () => {
  test("say T3's own detail, not its wire", () => {
    expect(
      t3RefusalDetailOf(
        '[{"_tag":"Fail","error":{"_tag":"ProviderSetupError","detail":"Provider setup is already in progress."}}]'
      )
    ).toBe("Provider setup is already in progress.");
    expect(t3RefusalDetailOf("gave no answer in 60 s")).toBe(
      "gave no answer in 60 s"
    );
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
