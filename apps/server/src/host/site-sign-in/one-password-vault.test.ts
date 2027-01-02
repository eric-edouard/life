import { expect, test } from "bun:test";

import type { OpExecResult, OpRunner } from "./one-password-op";
import {
  checkOnePasswordSignIn,
  connectOnePassword,
  disconnectOnePassword,
  readOnePasswordConnection,
} from "./one-password-vault";

const CONNECTION = {
  token: "ops_made_up",
  vaultId: "vault123abc",
  vaultName: "Life",
};
const answering = (answer: Partial<OpExecResult>): OpRunner => ({
  exec: () =>
    Promise.resolve({
      code: 0,
      stderr: "",
      stdout: "",
      timedOut: false,
      ...answer,
    }),
  findBinary: () => "/usr/bin/op",
});
const vaults = (...ids: string[]) =>
  answering({
    stdout: JSON.stringify(ids.map((id) => ({ id, name: "Life" }))),
  });

test("a saved 1Password sign-in works only while 1Password opens its vault", async () => {
  const check = (runner: OpRunner) =>
    checkOnePasswordSignIn(runner, CONNECTION);
  expect(await check(vaults("vault123abc"))).toBe("works");
  expect(await check(vaults("another456"))).toBe("refused");
  expect(
    await check(answering({ code: 1, stderr: "401: service account revoked" }))
  ).toBe("refused");
  // Couldn't be asked: nothing is said of his sign-in.
  expect(
    await check(answering({ code: 1, stderr: "dial tcp: no such host" }))
  ).toBe("unknown");
  expect(await check(answering({ code: 1, timedOut: true }))).toBe("unknown");
  expect(await check(answering({ stdout: "not json" }))).toBe("unknown");
});

test("a delayed Connect never reinstalls credentials after Disconnect or a newer Connect", async () => {
  const runner: OpRunner = {
    ...answering({}),
    exec: (args) =>
      answering({
        stdout: args.includes("--version")
          ? "2.30.0"
          : JSON.stringify([{ id: "vault123abc", name: "Test" }]),
      }).exec(args, { env: {}, timeoutMs: 1000 }),
  };
  try {
    for (const reconnect of [false, true]) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const old = connectOnePassword("ops_older", {
        runner: {
          ...runner,
          exec: async (args, options) => {
            started.resolve();
            await release.promise;
            return runner.exec(args, options);
          },
        },
      });
      await started.promise;
      if (reconnect) await connectOnePassword("ops_newer", { runner });
      else await disconnectOnePassword({ runner });
      release.resolve();
      await expect(old).rejects.toThrow("newer 1Password change");
      expect(readOnePasswordConnection()?.token).toBe(
        reconnect ? "ops_newer" : undefined
      );
    }
  } finally {
    await disconnectOnePassword({ runner });
  }
});
