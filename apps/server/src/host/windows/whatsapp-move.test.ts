import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { registeredSourcesOf } from "../../memory/units/source-registry";
import { bridgeChecksNow } from "../bridges/bridge-check";
import { whatsappLive, whatsappReader } from "../platform/whatsapp-live";
import { answerWhatsappAccount, readWhatsappSetup } from "./whatsapp-move";

/** An old link as a past run left it, in a folder of its own, and the archive process that holds its device. */
function oldLink(choice: string) {
  const dir = join(mkdtempSync(join(tmpdir(), "wa-move-")), "whatsapp-link");
  const file = join(dir, "live.json");
  const session = join(dir, "session.sqlite");
  const sent: { id: number; mode: string }[] = [];
  const peer = {
    send: (msg: { id: number; mode: string }) => {
      sent.push(msg);
    },
  };
  const bridge = { isWriting: false };
  mkdirSync(dir);
  writeFileSync(file, JSON.stringify(choice));
  writeFileSync(session, "device");
  const start = () =>
    whatsappLive(
      () => Promise.resolve(),
      file,
      () => true,
      () => bridge.isWriting
    );
  return { bridge, dir, peer, sent, session, start };
}

test("the replaced link is logged out, tried again after a failure, and its session deleted", async () => {
  const f = oldLink("sync");
  const live = f.start();
  live.receive({ type: "ready" }, f.peer);
  live.retire(MIN);
  expect(f.sent.map((m) => m.mode)).toEqual(["sync"]);
  f.bridge.isWriting = true;
  live.retire(MIN);
  live.retire(MIN);
  expect(f.sent.map((m) => m.mode)).toEqual(["sync", "unlink"]);
  live.receive(
    { id: f.sent.at(-1)?.id, reason: "logout", type: "error" },
    f.peer
  );
  expect(live.status().state).toBe("unlink-failed");
  expect(live.failure()).toBeUndefined();
  expect(await live.command("sync")).toBe(false);
  live.retire(2 * MIN);
  expect(f.sent.at(-1)?.mode).toBe("pause");
  live.retire(7 * MIN);
  expect(f.sent.at(-1)?.mode).toBe("unlink");
  expect(existsSync(f.session)).toBe(true);
  live.receive({ id: f.sent.at(-1)?.id, type: "unlinked" }, f.peer);
  live.retire(7 * MIN);
  expect(existsSync(f.dir)).toBe(false);
  expect(live.status().state).toBe("idle");
  const asked = f.sent.length;
  live.retire(60 * MIN);
  expect(f.sent).toHaveLength(asked);
});

test("a stop between the checkpoint and the logout is finished at the next start, whatever the link was doing", () => {
  for (const choice of ["sync", "paused", "lost", "off"]) {
    const f = oldLink(choice);
    f.bridge.isWriting = true;
    const live = f.start();
    // The archive is not up yet: nothing to ask, nothing deleted.
    live.retire(MIN);
    expect(existsSync(f.session)).toBe(true);
    live.receive({ type: "ready" }, f.peer);
    live.retire(MIN);
    expect([choice, f.sent.at(-1)?.mode]).toEqual([choice, "unlink"]);
    live.receive({ id: f.sent.at(-1)?.id, type: "unlinked" }, f.peer);
    live.retire(MIN);
    expect([choice, existsSync(f.dir)]).toEqual([choice, false]);
    // And there is nothing left to do at the one after.
    const again = f.start();
    again.receive({ type: "ready" }, f.peer);
    again.retire(MIN);
    expect([f.sent.at(-1)?.mode, again.status().state]).toEqual([
      "pause",
      "idle",
    ]);
  }
});

test("WhatsApp ending the replaced link itself is its logout, never a fault", () => {
  const f = oldLink("sync");
  const live = f.start();
  live.receive({ type: "ready" }, f.peer);
  f.bridge.isWriting = true;
  live.receive({ id: f.sent.at(-1)?.id, type: "unlinked" }, f.peer);
  expect(live.failure()).toBeUndefined();
  live.retire(MIN);
  expect(existsSync(f.dir)).toBe(false);
});

test("the page is asked about the account shown alone; Yes goes to the archive, No signs it out", async () => {
  const adopted: string[] = [];
  let signOuts = 0;
  const live = {
    adopt: (login: string) => {
      adopted.push(login);
      return true;
    },
  };
  const asked = () => "33600000001";
  const answer = (value: unknown) =>
    answerWhatsappAccount(value, live, asked, () => {
      signOuts += 1;
      return Promise.resolve();
    });
  const number = "+33600000001";
  for (const bad of [undefined, {}, { number, same: "yes" }, { same: true }]) {
    expect(await answer(bad)).toBe(400);
  }
  expect(await answer({ number: "+33600000002", same: true })).toBe(409);
  expect(await answer({ number: "+33600000002", same: false })).toBe(409);
  expect(
    await answerWhatsappAccount({ number, same: true }, live, () => undefined)
  ).toBe(409);
  expect([adopted.length, signOuts]).toEqual([0, 0]);
  expect(await answer({ number, same: true })).toBe(204);
  expect([adopted, signOuts]).toEqual([["33600000001"], 0]);
  expect(await answer({ number, same: false })).toBe(204);
  expect([adopted.length, signOuts]).toEqual([1, 1]);
  expect(
    await answerWhatsappAccount({ number, same: false }, live, asked, () =>
      Promise.reject(new Error("500"))
    )
  ).toBe(502);
  // The archive isn't there to take it.
  expect(
    await answerWhatsappAccount(
      { number, same: true },
      { adopt: () => false },
      asked
    )
  ).toBe(409);
});

test("what setup reads: the old link can move until the bridge is signed in, then only the question is left", () => {
  const at = (state: "connected" | "idle") => ({
    status: () => ({ qr: "", state }),
  });
  const none = () => undefined;
  expect(readWhatsappSetup(at("idle"), none, () => false)).toEqual({
    state: "idle",
  });
  expect(readWhatsappSetup(at("connected"), none, () => false)).toEqual({
    canMove: true,
    state: "connected",
  });
  expect(
    readWhatsappSetup(at("connected"), none, () => {
      throw new Error("no such table: user_login");
    })
  ).toEqual({ canMove: true, state: "connected" });
  expect(
    readWhatsappSetup(
      at("connected"),
      () => "33600000001",
      () => true
    )
  ).toEqual({ account: { number: "+33600000001" }, state: "connected" });
});

test("his Yes reaches the archive process alone, and a write that fails there stops nothing", () => {
  const adopted: string[] = [];
  const f = oldLink("sync");
  const live = f.start();
  expect(live.adopt("33600000001")).toBe(false);
  live.receive({ type: "ready" }, f.peer);
  expect(live.adopt("33600000001")).toBe(true);
  const reader = (adopt: (login: string) => boolean) =>
    whatsappReader(
      () => undefined,
      () => undefined,
      () => Promise.resolve(),
      () => true,
      () => false,
      adopt
    );
  reader((login) => {
    adopted.push(login);
    return true;
  }).request(f.sent.at(-1));
  expect(adopted).toEqual(["33600000001"]);
  reader(() => {
    throw new Error("disk full");
  }).request(f.sent.at(-1));
});

test("while the old link reads, its check stands for WhatsApp; an import alone has none", async () => {
  const enabled = registeredSourcesOf(true).filter(
    (s) => s.name === "whatsapp"
  );
  const checkOf = async (
    link: "down" | "linked" | "signed_out" | undefined,
    isAdded: boolean
  ) => {
    const checks = await bridgeChecksNow({
      enabled,
      isAdded: (n) => isAdded && n === "whatsapp",
      isLinked: () => false,
      readLink: () => link,
    });
    return checks.get("whatsapp");
  };
  expect(await checkOf(undefined, false)).toBeUndefined();
  expect(await checkOf("linked", false)).toMatchObject({
    ok: true,
    signedIn: true,
  });
  expect(await checkOf("linked", true)).toMatchObject({ ok: true });
  expect(await checkOf("signed_out", false)).toMatchObject({
    needsSignIn: true,
    signedIn: false,
  });
  // Its bridge was added: the bridge says what to sign in.
  expect((await checkOf("signed_out", true))?.text).not.toContain("ended");
});

test("a bridge whose logins can't be read fails its own check alone, and with no old link it is never asked", async () => {
  const sources = registeredSourcesOf(true).filter((s) =>
    ["line", "whatsapp"].includes(s.name)
  );
  const asked: string[] = [];
  const read = (link: "linked" | undefined) =>
    bridgeChecksNow({
      enabled: sources,
      isAdded: (n) => n === "whatsapp",
      isLinked: (n) => {
        asked.push(n);
        throw new Error("no such table: user_login");
      },
      readLink: () => link,
    });
  const checks = await read("linked");
  expect(checks.get("whatsapp")).toEqual({
    ok: false,
    text: "no such table: user_login",
  });
  expect(checks.has("line")).toBe(true);
  expect(asked).toEqual(["whatsapp"]);
  expect((await read(undefined)).has("line")).toBe(true);
  expect(asked).toEqual(["whatsapp"]);
});
