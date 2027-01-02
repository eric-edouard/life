import { expect, test } from "bun:test";

import { keyRefusal, localAdmission } from "./local-key";

const PORT = 4321;
const KEY = "test-local-key";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const req = (
  method: "GET" | "POST",
  {
    host = HOST,
    key = KEY,
    origin,
  }: { host?: string; key?: string; origin?: string } = {}
) =>
  new Request(`http://${host}/x`, {
    headers: {
      ...(key !== "" ? { authorization: `Bearer ${key}` } : {}),
      host,
      ...(origin !== undefined ? { origin } : {}),
    },
    method,
  });

test("localAdmission origin modes enforce none, own, own-on-mutate, and fail closed without a port", async () => {
  const strict = localAdmission(PORT, keyRefusal(KEY));
  expect(await strict(req("GET"))).toBeNull();
  expect((await strict(req("GET", { origin: ORIGIN })))?.status).toBe(403);

  const own = localAdmission(PORT, keyRefusal(KEY), { origin: "own" });
  expect(await own(req("GET"))).toBeNull();
  expect(await own(req("GET", { origin: ORIGIN }))).toBeNull();
  expect(await own(req("POST"))).toBeNull();
  expect(
    (await own(req("GET", { origin: "https://evil.example" })))?.status
  ).toBe(403);

  const ownOnMutate = localAdmission(() => PORT, keyRefusal(KEY), {
    origin: "own-on-mutate",
  });
  expect(await ownOnMutate(req("GET"))).toBeNull();
  expect(await ownOnMutate(req("GET", { origin: ORIGIN }))).toBeNull();
  expect((await ownOnMutate(req("POST")))?.status).toBe(403);
  expect(await ownOnMutate(req("POST", { origin: ORIGIN }))).toBeNull();
  expect(
    (await ownOnMutate(req("POST", { origin: "https://evil.example" })))?.status
  ).toBe(403);

  // Requesting "own" or "own-on-mutate" without a resolved port always fails closed.
  for (const origin of ["own", "own-on-mutate"] as const) {
    const noPort = localAdmission(undefined, keyRefusal(KEY), { origin });
    expect((await noPort(req("GET")))?.status).toBe(403);
    expect((await noPort(req("POST", { origin: ORIGIN })))?.status).toBe(403);
    const zeroPort = localAdmission(() => 0, keyRefusal(KEY), { origin });
    expect((await zeroPort(req("GET", { host: "127.0.0.1:0" })))?.status).toBe(
      403
    );
  }
});
