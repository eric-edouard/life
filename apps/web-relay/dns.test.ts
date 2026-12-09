import { afterEach, expect, test } from "bun:test";
import { CAA_NONE, porkbunDns } from "./dns";

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

/** Porkbun as a list of the calls made, answering each path with `answers[path prefix]`. */
function fakePorkbun(answers: Record<string, object>) {
  const calls: string[] = [];
  globalThis.fetch = ((url: string) => {
    const path = url.split("/dns/")[1] ?? "";
    calls.push(path);
    const answer = Object.entries(answers).find(([p]) =>
      path.startsWith(p)
    )?.[1];
    return Promise.resolve(Response.json(answer ?? { status: "ERROR" }));
  }) as typeof fetch;
  return calls;
}

test("a name's new CAA record is written before its old one goes, so it never has none", async () => {
  const calls = fakePorkbun({
    create: { id: 9, status: "SUCCESS" },
    delete: { status: "SUCCESS" },
    retrieveByNameType: {
      records: [{ content: "old", id: 3 }],
      status: "SUCCESS",
    },
  });
  await porkbunDns("k", "s").setCaa("sam", CAA_NONE);
  expect(calls).toEqual([
    "retrieveByNameType/hostedbyme.app/CAA/sam",
    "create/hostedbyme.app",
    "delete/hostedbyme.app/3",
  ]);
});

test("a retry finds its record already written: no second create, only the old one goes", async () => {
  const calls = fakePorkbun({
    delete: { status: "SUCCESS" },
    retrieveByNameType: {
      records: [
        { content: "old", id: 3 },
        { content: CAA_NONE, id: "9" },
      ],
      status: "SUCCESS",
    },
  });
  await porkbunDns("k", "s").setCaa("sam", CAA_NONE);
  expect(calls).toEqual([
    "retrieveByNameType/hostedbyme.app/CAA/sam",
    "delete/hostedbyme.app/3",
  ]);
});

test("a failed create touches nothing else", async () => {
  const calls = fakePorkbun({
    create: { status: "ERROR" },
    retrieveByNameType: {
      records: [{ content: "old", id: 3 }],
      status: "SUCCESS",
    },
  });
  await expect(porkbunDns("k", "s").setCaa("sam", CAA_NONE)).rejects.toThrow(
    "Porkbun create"
  );
  expect(calls).toEqual([
    "retrieveByNameType/hostedbyme.app/CAA/sam",
    "create/hostedbyme.app",
  ]);
});
