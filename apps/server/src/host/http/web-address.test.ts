import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import type { Verify } from "./auth";
import {
  answerSetupAsk,
  certificateStateOf,
  originToWriteOf,
  publicKeyShaOf,
  randomNameOf,
  strangersOf,
  webAddressRoutes,
} from "./web-address";

const DAY = 86_400_000;

test("the web address becomes the origin only when none is set: never over his own, a tunnel's, or a connector turned off", () => {
  const web = "https://k7p2m9x4qa.hostedbyme.app";
  expect(originToWriteOf(undefined, web)).toBe(web);
  expect(
    originToWriteOf({ origin: "https://life.example.com" }, web)
  ).toBeNull();
  expect(originToWriteOf(false, web)).toBeNull();
});

test("a certificate is due at two thirds of its life, and a warning within 10 days of its end", () => {
  const notBefore = new Date("2026-12-01T00:00:00Z");
  const notAfter = new Date(notBefore.getTime() + 90 * DAY);
  const at = (days: number) => new Date(notBefore.getTime() + days * DAY);
  expect(certificateStateOf({ notAfter, notBefore }, at(59))).toEqual({
    isDue: false,
    isEnding: false,
  });
  expect(certificateStateOf({ notAfter, notBefore }, at(60)).isDue).toBe(true);
  expect(certificateStateOf({ notAfter, notBefore }, at(81)).isEnding).toBe(
    true
  );
});

test("the transparency watch names only the certificates whose key isn't this Mac's", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ours = publicKeyShaOf(
    privateKey.export({ format: "pem", type: "pkcs8" }).toString()
  );
  expect(ours).toHaveLength(64);
  expect(
    strangersOf(
      [
        { id: "1", not_before: "2026-12-02T00:00:00Z", pubkey_sha256: ours },
        {
          id: "2",
          not_before: "2026-12-02T00:00:00Z",
          pubkey_sha256: "0".repeat(64),
        },
        // His own domain's older certificate, from before he added it: not a stranger.
        {
          id: "3",
          not_before: "2026-01-01T00:00:00Z",
          pubkey_sha256: "0".repeat(64),
        },
      ],
      ours,
      Date.parse("2026-12-01T00:00:00Z")
    )
  ).toEqual(["2"]);
});

test("the phone's proof route takes his app's token only, never an agent's or none", async () => {
  const verify = ((token: string) =>
    Promise.resolve(
      token === "agent"
        ? { extra: { agent: "agent_1" } }
        : { refusal: "unauthorized" }
    )) as unknown as Verify;
  const app = webAddressRoutes(verify);
  const ask = (authorization?: string) =>
    app.request("/web-address/proof", {
      headers: authorization ? { authorization } : {},
      method: "POST",
    });
  expect((await ask()).status).toBe(401);
  expect((await ask("Bearer agent")).status).toBe(403);
});

test("setup's asks are read strictly: an unknown op is refused before the relay is asked", async () => {
  await expect(answerSetupAsk({ op: "release" })).rejects.toThrow();
  await expect(
    answerSetupAsk({ name: "x".repeat(65), op: "check" })
  ).rejects.toThrow();
});

test("a random name has the relay's shape: 10 of a-z and 2-7", () => {
  expect(randomNameOf(Buffer.from([0, 25, 26, 31, 32, 255, 7, 8, 9, 10]))).toBe(
    "az27a7hijk"
  );
  expect(randomNameOf()).toHaveLength(10);
});
