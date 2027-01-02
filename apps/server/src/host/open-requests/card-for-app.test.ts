import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as requestModel from "../../memory/needs-owner/owner-request-model";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { APP_ACTS, cardForApp } from "./card-for-app";

const ROOT = join(import.meta.dir, "../../../../..");
const UPDATE =
  "[Update Life](life://open?screen=settings/computer/updates)\n\nWhy.";
const phone = { isHisPhone: true };
const mac = { isMacApp: true };
const card = (option: object, asker = "life") => ({
  asker,
  context: "Why.",
  options: [
    { id: "go", ...option },
    { id: "decline", label: "Not now" },
  ],
  recommended: "id" in option ? String(option.id) : "go",
});
const encrypt = card({ id: "open_encryption" });
const idsOf = (c: { options: { id: string }[] }) => c.options.map((o) => o.id);

test("an app that names nothing gets every act but the newer one, and the way to update", () => {
  const shaped = cardForApp(phone)(encrypt);
  expect(idsOf(shaped)).toEqual(["decline"]);
  expect(shaped.recommended).toBeNull();
  expect(shaped.context).toBe(`Update Life on this phone first.\n\n${UPDATE}`);
  expect(cardForApp(mac)(encrypt).context).toBe(
    `Update Life on this Mac first.\n\n${UPDATE}`
  );
  for (const act of APP_ACTS.slice(1)) {
    const old = card({ [act]: true });
    expect(cardForApp(phone)(old)).toBe(old);
  }
});

test("an app gets what it names, and never what it doesn't", () => {
  for (const act of APP_ACTS) {
    const c = act === "open_encryption" ? encrypt : card({ [act]: true });
    expect(cardForApp({ ...phone, carriesOut: APP_ACTS })(c)).toBe(c);
    expect(
      idsOf(
        cardForApp({
          ...phone,
          carriesOut: APP_ACTS.filter((a) => a !== act),
        })(c)
      )
    ).toEqual(["decline"]);
  }
});

test("the Mac app never gets what only the phone may do", () => {
  const call = { ...mac, carriesOut: APP_ACTS };
  for (const act of ["runsAdmin", "showsComputer", "unlocksHost"]) {
    const shaped = cardForApp(call)(card({ [act]: true }));
    expect(idsOf(shaped)).toEqual(["decline"]);
    expect(shaped.context).toBe("Do this from Life on your phone.\n\nWhy.");
  }
  const check = card({ verifiesOwner: true });
  expect(cardForApp(call)(check)).toBe(check);
  expect(cardForApp(call)(encrypt)).toBe(encrypt);
});

test("agents, other apps and ordinary cards are left alone", () => {
  expect(cardForApp({ carriesOut: [] })(encrypt)).toBe(encrypt);
  const agents = card({ id: "open_encryption" }, "worker");
  expect(cardForApp(phone)(agents)).toBe(agents);
});

test("an updated app gets the whole card, never 'unchanged', and junk reads as nothing named", async () => {
  using _ = spyOn(requestModel, "ownerRequestsAndKeyNow").mockResolvedValue({
    key: "one",
    requestsForOwner: [
      {
        ...encrypt,
        cardVersion: "stored",
        deadline: null,
        group: "agent question",
        kind: "agent question",
        likelyPeople: [],
        ref: "dec_1",
      },
    ],
  } as never);
  const read = async (carriesOut: unknown, ifNot?: string) => {
    const { json } = await rpc(
      await token({ agent: undefined, client_id: "phone", phone: true }),
      "tools/call",
      {
        _meta: { "life/carriesOut": carriesOut },
        arguments: { ifNot },
        name: "read_pending_owner_requests",
      }
    );
    return JSON.parse(json.result.content[0].text);
  };
  const old = await read(undefined);
  expect(idsOf(old.requestsForOwner[0])).toEqual(["decline"]);
  expect(old.requestsForOwner[0].cardVersion).toBe("stored");
  expect((await read("open_encryption")).version).toBe(old.version);
  expect((await read(undefined, old.version)).unchanged).toBe(true);
  const updated = await read(APP_ACTS, old.version);
  expect(idsOf(updated.requestsForOwner[0])).toEqual([
    "open_encryption",
    "decline",
  ]);
});

test("both apps name every act the computer knows", () => {
  const namedIn = (path: string, list: RegExp) =>
    [
      ...(
        list.exec(readFileSync(join(ROOT, path), "utf8"))?.[1] ?? ""
      ).matchAll(/"(\w+)"/gu),
    ].map((m) => m[1]);
  expect(
    namedIn(
      "apps/ios/Kit/Sources/LifeTransport/MCPClient.swift",
      /static let carriesOut = \[([^\]]*)\]/u
    )
  ).toEqual([...APP_ACTS]);
  expect(
    namedIn(
      "apps/android/app/src/main/kotlin/com/ericedouard/life/connector/MCPClient.kt",
      /val CARRIES_OUT = listOf\(([^)]*)\)/u
    )
  ).toEqual([...APP_ACTS]);
});
