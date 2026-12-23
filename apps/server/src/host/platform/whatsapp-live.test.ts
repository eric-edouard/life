import { Database } from "bun:sqlite";
import { expect, jest, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { isObject } from "../../core/settings";
import { archiveDb } from "../../sources/archive/archived";
import { portalOf } from "../../sources/bridges/bridged";
import { readWhatsapp } from "../../sources/whatsapp/whatsapp";
import {
  readWhatsappLidPhones,
  readWhatsappPortals,
} from "../../sources/whatsapp/whatsapp-lids";
import { appendLinkedWhatsapp } from "../../sources/whatsapp/whatsapp-linked";
import { whatsappBridgeFixture } from "../../test-data/whatsapp-bridge-fixture";
import { serveSetup } from "../windows/setup-server";
import { publishLinkFailure, readLinkFailure } from "./whatsapp-link-health";
import { whatsappLive, whatsappReader } from "./whatsapp-live";

const fixture = {
  type: "message",
  id: "TEXT123",
  chat: "1234@s.whatsapp.net",
  sender: "1234@s.whatsapp.net",
  senderName: "Friend",
  at: "2026-03-05T12:23:45Z",
  text: "Coffee?",
  fromMe: false,
};
test("linked messages reach the archive reader once per chat and key", () => {
  const archive = mkdtempSync(join(tmpdir(), "linked-wa-"));
  try {
    expect(appendLinkedWhatsapp(fixture, archive)).toBe(true);
    // A second connection can only take an exclusive lock if the writer actually closed.
    // A leaked prepared statement held the database open on Windows (EBUSY).
    {
      using check = new Database(archiveDb("whatsapp", archive));
      expect(check.query("pragma locking_mode=exclusive").get()).toEqual({
        locking_mode: "exclusive",
      });
      check.run("begin exclusive");
      check.run("rollback");
    }
    expect(appendLinkedWhatsapp(fixture, archive)).toBe(false);
    expect(appendLinkedWhatsapp({ ...fixture, text: "changed" }, archive)).toBe(
      false
    );
    expect(
      appendLinkedWhatsapp(
        { ...fixture, chat: "123-456@g.us", fromMe: true, text: "Tea" },
        archive
      )
    ).toBe(true);
    for (const invalid of [
      { fromMe: 1 },
      { text: 42 },
      { sender: "99@lid" },
      { chat: "status@broadcast" },
      { at: "?" },
      { id: "export:bad" },
    ]) {
      expect(appendLinkedWhatsapp({ ...fixture, ...invalid }, archive)).toBe(
        false
      );
    }
    const rows = readWhatsapp(new Date(0), undefined, {
      archive,
      whatsapp: join(archive, "missing"),
      bridges: join(archive, "absent"),
    });
    expect(
      rows
        .map((m) => [m.text, m.fromMe] as const)
        .sort((a, b) => a[0].localeCompare(b[0]))
    ).toEqual([
      ["Coffee?", false],
      ["Tea", true],
    ]);
  } finally {
    rmSync(archive, { recursive: true, force: true });
  }
});

// On Windows, a reader that kept the bridge's database open would block the network's removal (EBUSY).
test("WhatsApp's folder can be deleted after its names and chats were read", () => {
  const { archive, db, hs, root } = whatsappBridgeFixture();
  for (const made of [archive, db, hs]) {
    made.close(true);
  }
  expect(readWhatsappLidPhones(root).get("22@lid")).toBe("+2");
  // The fixture's portals have no picture column: the read opens the file, then refuses its shape.
  expect(() => readWhatsappPortals(root)).toThrow();
  // A failed portal read keeps nothing open either.
  expect(portalOf("whatsapp", "!dm", root)).toBeUndefined();
  rmSync(join(root, "whatsapp"), { recursive: true });
  expect(existsSync(join(root, "whatsapp"))).toBe(false);
  rmSync(join(root, ".."), { force: true, recursive: true });
});

test("setup keeps QR codes private, ignores stale events and reconnects only a linked active device", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-setup-"));
  const file = join(dir, "live.json");
  let enabled = false;
  const live = whatsappLive(
    (): Promise<void> => {
      enabled = true;
      return Promise.resolve();
    },
    file,
    () => enabled
  );
  let id = 0;
  let mode = "";
  const child = {
    send: (msg: { mode: string; id: number }) => {
      id = msg.id;
      mode = msg.mode;
    },
  };
  const page = serveSetup(undefined, undefined, undefined, live);
  const url = new URL(page.url);
  const headers = {
    authorization: `Bearer ${url.hash.slice(1)}`,
    origin: url.origin,
  };
  const api = `${url.origin}/whatsapp`;
  const post = (action: string) =>
    fetch(`${api}/${action}`, { headers, method: "POST" });
  try {
    live.receive({ type: "ready" }, child);
    expect(mode).toBe("pause");
    expect((await fetch(api)).status).toBe(401);
    for (const action of ["import", "link", "unlink", "sync", "cancel"]) {
      expect(
        (
          await fetch(`${api}/${action}`, {
            headers: { ...headers, origin: "https://other.invalid" },
            method: "POST",
          })
        ).status
      ).toBe(403);
      expect((await fetch(`${api}/${action}`, { method: "POST" })).status).toBe(
        401
      );
    }
    expect((await post("import")).status).toBe(400);
    expect((await post("send")).status).toBe(409);
    expect(enabled).toBe(false);
    // Messaging links the bridge: no page makes an old link anew.
    expect((await post("link")).status).toBe(409);
    expect(mode).toBe("pause");
    await live.command("link");
    expect(mode).toBe("link");
    live.receive({ id, type: "qr", code: "SECRET-CODE" }, child);
    const qr = await fetch(api, { headers });
    expect(qr.headers.get("cache-control")).toBe("no-store");
    expect(await qr.text()).not.toContain("SECRET-CODE");
    const stale = id;
    await post("cancel");
    live.receive({ id: stale, type: "connected" }, child);
    expect(live.status()).toEqual({ state: "idle", qr: "" });
    await live.command("link");
    live.receive({ id, type: "connected" }, child);
    expect(live.status().state).toBe("connected");
    expect(readFileSync(file, "utf-8").trim()).toBe('"sync"');
    live.detached(child);
    expect(live.status().state).toBe("retrying");
    const again = whatsappLive(
      () => Promise.resolve(),
      file,
      () => true
    );
    again.receive({ type: "ready" }, child);
    expect(mode).toBe("sync");
    await again.command("pause");
    expect(mode).toBe("pause");
    const paused = whatsappLive(
      () => Promise.resolve(),
      file,
      () => true
    );
    paused.receive({ type: "ready" }, child);
    expect(paused.status().state).toBe("paused");
    await paused.command("unlink");
    expect(mode).toBe("unlink");
    paused.receive({ id, type: "unlinked" }, child);
    expect(paused.status().state).toBe("idle");
  } finally {
    page.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the archive serializes device access, filters stale data and never forwards text or errors to setup", async () => {
  const replies: object[] = [];
  let enabled = true;
  let arrivals = 0;
  let stopCount = 0;
  const ready = Promise.withResolvers<void>();
  let unlinkStopCount: number | undefined;
  const agent = whatsappReader(
    (msg) => {
      replies.push(msg);
    },
    () => {
      arrivals++;
    },
    async (mode, signal, emit) => {
      if (mode === "unlink") {
        unlinkStopCount = stopCount;
        void emit({ type: "unlinked" });
        return;
      }
      void emit({ type: "connected" });
      void emit(fixture);
      enabled = false;
      void emit(fixture);
      ready.resolve();
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      stopCount++;
      void emit(fixture);
    },
    () => enabled,
    () => true
  );
  agent.request({ mode: "sync", id: 2 });
  await ready.promise;
  agent.request({ mode: "unlink", id: 3 });
  await Bun.sleep(5);
  await agent.close();
  expect(unlinkStopCount).toBe(1);
  expect(arrivals).toBe(1);
  expect(replies).toEqual([
    { type: "connected", id: 2 },
    { type: "unlinked", id: 3 },
  ]);
});

test("the archive's IPC channel carries link status after a fresh process starts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-ipc-"));
  const live = whatsappLive(
    () => Promise.resolve(),
    join(dir, "live.json"),
    () => true
  );
  await live.command("link");
  const script = `process.on("message", request => {
    if(request.mode !== "link") process.exit(1);
    process.send({id:request.id,type:"connected"},()=>process.exit(0));
    setTimeout(()=>process.exit(0),100);
  });
  process.send({type:"ready"});`;
  const child = Bun.spawn([process.execPath, "-e", script], {
    ipc: live.receive,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    timeout: 4000,
  });
  try {
    expect(await child.exited).toBe(0);
    expect(live.status().state).toBe("connected");
    live.detached(child);
    expect(live.status().state).toBe("retrying");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("drain after stop, retry a busy archive, and confirm only durable text", async () => {
  const archive = mkdtempSync(join(tmpdir(), "wa-drain-"));
  const ready = Promise.withResolvers<void>();
  const receipts: unknown[] = [];
  let written = 0;
  let busy = true;
  const reader = whatsappReader(
    () => {},
    () => {
      written++;
    },
    async (_mode, signal, emit) => {
      ready.resolve();
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      for (const id of ["A", "B", "C", "C"]) {
        receipts.push(await emit({ ...fixture, id, text: id }));
      }
    },
    () => true,
    (record) => {
      if (isObject(record) && record.id === "B") {
        throw new Error("storage unavailable");
      }
      if (busy) {
        busy = false;
        throw new Error("busy");
      }
      return appendLinkedWhatsapp(record, archive);
    }
  );
  try {
    reader.request({ id: 1, mode: "sync" });
    await ready.promise;
    await reader.close();
    expect(receipts).toEqual([true, false, true, true]);
    expect(written).toBe(2);
    const rows = readWhatsapp(new Date(0), undefined, {
      archive,
      whatsapp: join(archive, "absent"),
      bridges: join(archive, "other"),
    });
    expect(rows.map((m) => m.text).sort()).toEqual(["A", "C"]);
  } finally {
    rmSync(archive, { recursive: true, force: true });
  }
});

function makePeer() {
  const sent: { id: number; mode: string }[] = [];
  return {
    sent,
    last: () => sent.at(-1),
    lastId: () => {
      const msg = sent.at(-1);
      if (!msg) {
        throw new Error("no message sent");
      }
      return msg.id;
    },
    peer: {
      send(msg: { id: number; mode: string }) {
        sent.push(msg);
      },
    },
  };
}

test("unexpected lost sync link persists signed_out across restart and clears on intentional off or disable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-lost-restart-"));
  const file = join(dir, "live.json");
  let enabled = true;
  const open = () =>
    whatsappLive(
      () => Promise.resolve(),
      file,
      () => enabled
    );
  try {
    const first = open();
    const p1 = makePeer();
    first.receive({ type: "ready" }, p1.peer);
    await first.command("link");
    first.receive({ id: p1.lastId(), type: "connected" }, p1.peer);
    expect(readFileSync(file, "utf8").trim()).toBe('"sync"');
    first.receive({ id: p1.lastId(), type: "unlinked" }, p1.peer);
    expect(readFileSync(file, "utf8").trim()).toBe('"lost"');
    expect(first.status().state).toBe("failed");
    expect(first.failure()).toBe("signed_out");

    // Restart while enabled keeps signed_out before and after archive readiness.
    const restarted = open();
    expect(restarted.status().state).toBe("failed");
    expect(restarted.failure()).toBe("signed_out");
    const p2 = makePeer();
    restarted.receive({ type: "ready" }, p2.peer);
    expect(p2.last()?.mode).toBe("pause");
    expect(restarted.failure()).toBe("signed_out");

    // Deliberate pause clears signed_out now and after restart.
    await restarted.command("pause");
    expect(readFileSync(file, "utf8").trim()).toBe('"paused"');
    expect(restarted.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    // Resume, lose link again, then clear via live disable: re-enabling and restarting stay quiet.
    await restarted.command("sync");
    restarted.receive({ id: p2.lastId(), type: "connected" }, p2.peer);
    restarted.receive({ id: p2.lastId(), type: "unlinked" }, p2.peer);
    expect(restarted.failure()).toBe("signed_out");
    enabled = false;
    expect(restarted.failure()).toBeUndefined();
    expect(readFileSync(file, "utf8").trim()).toBe('"off"');
    enabled = true;
    expect(restarted.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    // Lose link again, then restart while disabled: clears persisted lost choice so re-enabling stays quiet.
    const third = open();
    const p3 = makePeer();
    third.receive({ type: "ready" }, p3.peer);
    await third.command("link");
    third.receive({ id: p3.lastId(), type: "connected" }, p3.peer);
    third.receive({ id: p3.lastId(), type: "unlinked" }, p3.peer);
    expect(readFileSync(file, "utf8").trim()).toBe('"lost"');
    enabled = false;
    const disabledRestart = open();
    expect(disabledRestart.failure()).toBeUndefined();
    expect(readFileSync(file, "utf8").trim()).toBe('"off"');
    enabled = true;
    expect(open().failure()).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failed initial link, import-only, pause, unlink, cancel and disable stay quiet including on restart", async () => {
  jest.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "wa-quiet-"));
  const file = join(dir, "live.json");
  let enabled = true;
  const open = () =>
    whatsappLive(
      () => Promise.resolve(),
      file,
      () => enabled
    );
  try {
    // Import-only / never linked stays quiet even when source is enabled.
    const importOnly = open();
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    // Failed initial link via error, unlinked, and 3-minute timeout all stay quiet including on restart.
    const p = makePeer();
    importOnly.receive({ type: "ready" }, p.peer);
    await importOnly.command("link");
    importOnly.receive({ id: p.lastId(), type: "error" }, p.peer);
    expect(importOnly.status().state).toBe("failed");
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    await importOnly.command("link");
    importOnly.receive({ id: p.lastId(), type: "unlinked" }, p.peer);
    expect(readFileSync(file, "utf8").trim()).toBe('"off"');
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    await importOnly.command("link");
    jest.advanceTimersByTime(3 * MIN);
    expect(importOnly.status().state).toBe("failed");
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    // Cancel during link writes off and stays quiet on restart.
    await importOnly.command("link");
    await importOnly.command("cancel");
    expect(readFileSync(file, "utf8").trim()).toBe('"off"');
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    // Deliberate unlink (both timeout and completion) stays quiet including on restart.
    await importOnly.command("link");
    importOnly.receive({ id: p.lastId(), type: "connected" }, p.peer);
    await importOnly.command("unlink");
    jest.advanceTimersByTime(MIN);
    expect(importOnly.status().state).toBe("unlink-failed");
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    await importOnly.command("unlink");
    importOnly.receive({ id: p.lastId(), type: "unlinked" }, p.peer);
    expect(readFileSync(file, "utf8").trim()).toBe('"off"');
    expect(importOnly.status().state).toBe("idle");
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();

    // Disabling during retrying sync pauses cleanly and stays quiet on re-enable and restart.
    await importOnly.command("link");
    importOnly.receive({ id: p.lastId(), type: "connected" }, p.peer);
    importOnly.receive({ id: p.lastId(), type: "error" }, p.peer);
    expect(importOnly.failure()).toBe("down");
    enabled = false;
    expect(importOnly.failure()).toBeUndefined();
    expect(importOnly.status().state).toBe("paused");
    expect(readFileSync(file, "utf8").trim()).toBe('"paused"');
    enabled = true;
    expect(importOnly.failure()).toBeUndefined();
    expect(open().failure()).toBeUndefined();
  } finally {
    jest.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive failure before readiness, sync timeouts, helper retries and stale peers report accurate health", async () => {
  jest.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "wa-sync-health-"));
  const file = join(dir, "live.json");
  const health = join(dir, "health.json");
  const at = 1_800_000_000_000;
  const open = (on = () => true) =>
    whatsappLive(() => Promise.resolve(), file, on);
  try {
    // Establish a confirmed sync link first.
    const initial = open();
    const p0 = makePeer();
    initial.receive({ type: "ready" }, p0.peer);
    await initial.command("link");
    initial.receive({ id: p0.lastId(), type: "connected" }, p0.peer);
    expect(readFileSync(file, "utf8").trim()).toBe('"sync"');

    // 1. Archive process fails before readiness on restart: down (retrying), never signed_out, clears on reconnect.
    const crashBeforeReady = open();
    expect(crashBeforeReady.status().state).toBe("starting");
    expect(crashBeforeReady.failure()).toBeUndefined();
    const deadChild = makePeer();
    crashBeforeReady.detached(deadChild.peer);
    expect(crashBeforeReady.status().state).toBe("retrying");
    expect(crashBeforeReady.failure()).toBe("down");
    publishLinkFailure(crashBeforeReady.failure(), health, at);
    expect(readLinkFailure(health)).toEqual({
      at,
      state: "down",
      recovery: "Life retries automatically",
    });
    // Helper retries stay alive when error arrives and are not stopped by the 1-minute startup timer.
    const recoveredChild = makePeer();
    crashBeforeReady.receive({ type: "ready" }, recoveredChild.peer);
    expect(recoveredChild.last()?.mode).toBe("sync");
    crashBeforeReady.receive(
      { id: recoveredChild.lastId(), type: "error" },
      recoveredChild.peer
    );
    jest.advanceTimersByTime(5 * MIN);
    expect(crashBeforeReady.status().state).toBe("retrying");
    expect(crashBeforeReady.failure()).toBe("down");
    expect(recoveredChild.sent.some((m) => m.mode === "pause")).toBe(false);
    // Stale peer messages or detach never disturb the active peer.
    crashBeforeReady.receive(
      { id: recoveredChild.lastId(), type: "connected" },
      recoveredChild.peer
    );
    expect(crashBeforeReady.failure()).toBeUndefined();
    crashBeforeReady.receive(
      { id: recoveredChild.lastId(), type: "unlinked" },
      deadChild.peer
    );
    crashBeforeReady.detached(deadChild.peer);
    expect(crashBeforeReady.status().state).toBe("connected");
    expect(crashBeforeReady.failure()).toBeUndefined();
    expect(readFileSync(file, "utf8").trim()).toBe('"sync"');

    // Superseded peer detaching even when peer is later undefined stays ignored.
    const newerChild = makePeer();
    crashBeforeReady.receive({ type: "ready" }, newerChild.peer);
    crashBeforeReady.detached(newerChild.peer);
    await crashBeforeReady.command("pause");
    await crashBeforeReady.command("sync");
    expect(crashBeforeReady.status().state).toBe("starting");
    crashBeforeReady.detached(recoveredChild.peer);
    expect(crashBeforeReady.status().state).toBe("starting");
    expect(crashBeforeReady.failure()).toBeUndefined();
    await crashBeforeReady.command("pause");

    // The previous archive can legitimately hold its lock longer than one minute.
    const freshSync = open();
    const p1 = makePeer();
    freshSync.receive({ type: "ready" }, p1.peer);
    await freshSync.command("sync");
    freshSync.receive({ id: p1.lastId(), type: "connected" }, p1.peer);
    const readyTimeout = open();
    jest.advanceTimersByTime(2 * MIN);
    expect(readyTimeout.status().state).toBe("starting");
    expect(readyTimeout.failure()).toBeUndefined();
    expect(readFileSync(file, "utf8").trim()).toBe('"sync"');

    // Only the sync command sent to a ready archive can time out.
    const hungPeer = makePeer();
    readyTimeout.receive({ type: "ready" }, hungPeer.peer);
    expect(hungPeer.last()?.mode).toBe("sync");
    jest.advanceTimersByTime(MIN);
    expect(hungPeer.last()?.mode).toBe("pause");
    expect(readyTimeout.status().state).toBe("failed");
    expect(readyTimeout.failure()).toBe("down_stopped");
    publishLinkFailure(readyTimeout.failure(), health, at);
    expect(readLinkFailure(health)).toEqual({
      at,
      state: "down",
      recovery:
        "Windows tray > Set up Life > Review setup (if shown) > WhatsApp",
    });
    await readyTimeout.command("sync");
    expect(readyTimeout.failure()).toBeUndefined();
    readyTimeout.receive(
      { id: hungPeer.lastId(), type: "connected" },
      hungPeer.peer
    );
    expect(readyTimeout.status().state).toBe("connected");
    expect(readyTimeout.failure()).toBeUndefined();

    // 4. Archive failure before readiness during initial link stays quiet.
    const linkDir = mkdtempSync(join(tmpdir(), "wa-link-before-ready-"));
    try {
      const linking = whatsappLive(
        () => Promise.resolve(),
        join(linkDir, "live.json"),
        () => true
      );
      await linking.command("link");
      linking.detached(makePeer().peer);
      expect(linking.status().state).toBe("starting");
      expect(linking.failure()).toBeUndefined();
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
    }
  } finally {
    jest.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
