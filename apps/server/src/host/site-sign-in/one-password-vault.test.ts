import { expect, test } from "bun:test";

import type { OpExecResult, OpRunner } from "./one-password-op";
import { checkOnePasswordSignIn } from "./one-password-vault";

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
