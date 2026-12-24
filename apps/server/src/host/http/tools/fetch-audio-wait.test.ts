import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../../core/jsonl";
import { setSettings, settings } from "../../../core/settings";
import { readFetch } from "../../../memory/lookups/words";
import { CORRECTIONS } from "../../../memory/store/memory-paths";
import { Correction } from "../../../records/correction";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../../test-data/store-fixtures";
import { voiceDbOf } from "../../../test-data/voice-store-test-db";
import { apply } from "../../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../../voice-server/voice-store";
import { MEMORY_READ_TOOLS } from "./memory-read-tools";

const prevSettings = settings();

const resetVoice = () => {
  const { cursor, file } = storeFiles();
  for (const f of [file, `${file}-wal`, `${file}-shm`, cursor]) {
    rmSync(f, { force: true });
  }
};

afterEach(() => {
  setSettings({
    memory: prevSettings.memory ?? null,
    sources: prevSettings.sources,
  });
  resetVoice();
});

const seedLive = (
  id: string,
  state: "transcribing" | "uploaded" | "ready",
  turns: { index: number; at: string }[]
) => {
  const store = openStore();
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  apply(
    store,
    pageFixture({
      conversations: [
        conversation(id, {
          endAt: "2026-12-24T10:15:00.000Z",
          startAt: "2026-12-24T10:10:00.000Z",
          state,
        }),
      ],
      turns: turns.map((t) => turnFixture(t.index, t.at, null, "Ana", id)),
    })
  );
  store.close();
};

test("live recording with existing turns still reports transcript in progress and waits across batches and multi-page fromTurn", async () => {
  resetVoice();
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: "s0", text: "First line of call." },
        { speakerId: "s0", text: "Second line of call." },
        { speakerId: "s0", text: "Appointment is Wednesday at 14:30." },
        { speakerId: "s0", text: "See you then." },
      ],
    }),
  });
  setSettings({ memory: null, sources: [...prevSettings.sources, "voice"] });
  const timers: ReturnType<typeof setTimeout>[] = [];
  try {
    seedLive("conv-live", "transcribing", [
      { at: "2026-12-24T10:11:00.000Z", index: 0 },
      { at: "2026-12-24T10:12:00.000Z", index: 1 },
    ]);
    // Page 1 (limit 2) already has 2 turns, yet state is still transcribing: must report in progress.
    const initial = await readFetch("conv-live", 0, 2);
    expect(initial).toContain("First line of call.");
    expect(initial).toContain("transcript still in progress");
    expect(initial).toContain("waitSeconds");

    // Batch 2 arrives mid-wait at fromTurn=2 while still transcribing: returns batch 2 and keeps pending note.
    timers.push(
      setTimeout(() => {
        seedLive("conv-live", "transcribing", [
          { at: "2026-12-24T10:11:00.000Z", index: 0 },
          { at: "2026-12-24T10:12:00.000Z", index: 1 },
          { at: "2026-12-24T10:14:00.000Z", index: 2 },
        ]);
      }, 30)
    );
    const batch2 = await readFetch("conv-live", 2, 2, undefined, {
      pollMs: 15,
      waitSeconds: 5,
    });
    expect(batch2).toContain("Appointment is Wednesday at 14:30.");
    expect(batch2).toContain("transcript still in progress");

    // Batch 3 arrives and finishes transcription: pending note clears.
    timers.push(
      setTimeout(() => {
        seedLive("conv-live", "ready", [
          { at: "2026-12-24T10:11:00.000Z", index: 0 },
          { at: "2026-12-24T10:12:00.000Z", index: 1 },
          { at: "2026-12-24T10:14:00.000Z", index: 2 },
          { at: "2026-12-24T10:15:00.000Z", index: 3 },
        ]);
      }, 30)
    );
    const batch3 = await readFetch("conv-live", 3, 2, undefined, {
      pollMs: 15,
      waitSeconds: 5,
    });
    expect(batch3).toContain("See you then.");
    expect(batch3).not.toContain("transcript still in progress");
  } finally {
    for (const t of timers) {
      clearTimeout(t);
    }
    server.close();
  }
});

test("mid-wait revocation (hiding voice or deleting recording) stops returning words", async () => {
  resetVoice();
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: "s0", text: "Private word that must not return" }],
    }),
  });
  setSettings({ memory: null, sources: [...prevSettings.sources, "voice"] });
  const timers: ReturnType<typeof setTimeout>[] = [];
  try {
    seedLive("conv-hide", "transcribing", []);
    timers.push(
      setTimeout(() => {
        seedLive("conv-hide", "ready", [
          { at: "2026-12-24T10:14:00.000Z", index: 0 },
        ]);
        setSettings({ memory: { hiddenSources: ["voice"] } });
      }, 25)
    );
    const hiddenOut = await readFetch("conv-hide", 0, 20, undefined, {
      pollMs: 15,
      waitSeconds: 5,
    });
    expect(hiddenOut).not.toContain("Private word that must not return");

    setSettings({ memory: null, sources: [...prevSettings.sources, "voice"] });
    seedLive("conv-del", "transcribing", []);
    timers.push(
      setTimeout(() => {
        seedLive("conv-del", "ready", [
          { at: "2026-12-24T10:14:00.000Z", index: 0 },
        ]);
        appendJsonl(CORRECTIONS, Correction, [
          {
            at: "2026-12-24T10:15:01.000Z",
            cuts: [],
            kind: "deleted",
            oldHashes: [],
            refs: ["conv-del"],
            said: "0123456789abcdef",
            schemaVersion: 1,
            shown: [],
            withSources: false,
          },
        ]);
      }, 25)
    );
    const deletedOut = await readFetch("conv-del", 0, 20, undefined, {
      pollMs: 15,
      waitSeconds: 5,
    });
    expect(deletedOut).not.toContain("Private word that must not return");
  } finally {
    for (const t of timers) {
      clearTimeout(t);
    }
    server.close();
  }
});

test("fetch waitSeconds cancels immediately through MCP caller.left AbortSignal", async () => {
  resetVoice();
  const server = voiceServer({});
  setSettings({ memory: null, sources: [...prevSettings.sources, "voice"] });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30);
  try {
    seedLive("conv-abort", "transcribing", []);
    const fetchTool = MEMORY_READ_TOOLS.find((t) => t.name === "fetch");
    if (!fetchTool) {
      throw new Error("no fetch tool");
    }
    const started = performance.now();
    const out: unknown = await Reflect.apply(fetchTool.run, undefined, [
      { id: "conv-abort", waitSeconds: 60 },
      {
        can: { isHisRead: true },
        isHisPhone: false,
        left: ac.signal,
        server: { isMainSession: true, pages: new Map() },
      },
    ]);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(1500);
    expect(String(out)).toContain("transcript pending");
  } finally {
    clearTimeout(timer);
    server.close();
  }
});
