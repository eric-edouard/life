import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isObject } from "../../core/settings";
import { archiveDb } from "../../sources/archive/archived";
import { readWhatsapp } from "../../sources/whatsapp/whatsapp";
import { appendLinkedWhatsapp } from "../../sources/whatsapp/whatsapp-linked";
import { linkedWhatsappSource } from "../../sources/whatsapp/whatsapp-source";
import { serveSetup } from "./setup-server";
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
test("linked messages reach the archive reader once per chat and key, without any bridge actions", () => {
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
    expect(
      linkedWhatsappSource.send ??
        linkedWhatsappSource.messaging ??
        linkedWhatsappSource.bridge ??
        linkedWhatsappSource.store?.copy
    ).toBeUndefined();
  } finally {
    rmSync(archive, { recursive: true, force: true });
  }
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
    expect((await post("link")).status).toBe(204);
    expect(mode).toBe("link");
    live.receive({ id, type: "qr", code: "SECRET-CODE" }, child);
    const qr = await fetch(api, { headers });
    expect(qr.headers.get("cache-control")).toBe("no-store");
    const body = await qr.text();
    expect(body).toContain("<svg");
    expect(body).not.toContain("SECRET-CODE");
    const stale = id;
    await post("cancel");
    live.receive({ id: stale, type: "connected" }, child);
    expect(live.status()).toEqual({ state: "idle", qr: "" });
    await post("link");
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
