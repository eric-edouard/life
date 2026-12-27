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

test("mid-flight turn deletion, delayed transcript abort, and unavailable final poll all hold invariants", async () => {
  resetVoice();
  let delayTranscript = false;
  let deleteTurnMidFetch = false;
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": async () => {
      if (deleteTurnMidFetch) {
        appendJsonl(CORRECTIONS, Correction, [
          {
            at: "2026-12-24T10:15:02.000Z",
            cuts: [],
            kind: "deleted",
            oldHashes: [],
            refs: ["job-1:0@2026-12-24T10:11:00.000Z"],
            said: "0123456789abcdef",
            schemaVersion: 1,
            shown: [],
            withSources: false,
          },
        ]);
      }
      if (delayTranscript) {
        await Bun.sleep(3000);
      }
      return {
        turns: [
          { speakerId: "s0", text: "Turn zero secret" },
          { speakerId: "s0", text: "Turn one kept" },
        ],
      };
    },
  });
  setSettings({ memory: null, sources: [...prevSettings.sources, "voice"] });
  try {
    // 1. Mid-flight per-turn deletion while transcripts() is awaiting the voice server.
    seedLive("conv-turn-del", "transcribing", [
      { at: "2026-12-24T10:11:00.000Z", index: 0 },
      { at: "2026-12-24T10:12:00.000Z", index: 1 },
    ]);
    deleteTurnMidFetch = true;
    const afterTurnDel = await readFetch("conv-turn-del", 0, 10);
    expect(afterTurnDel).not.toContain("Turn zero secret");
    expect(afterTurnDel).toContain("Turn one kept");
    deleteTurnMidFetch = false;

    // 2. Abort during a delayed in-flight transcript response returns immediately.
    delayTranscript = true;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const t0 = performance.now();
    const aborted = await readFetch("conv-turn-del", 0, 10, undefined, {
      pollMs: 15,
      signal: ac.signal,
      waitSeconds: 10,
    });
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(aborted).toContain("transcript pending");
    delayTranscript = false;

    // 3. Transient catch-up failure on subsequent polls through timeout preserves last valid pending page.
    let preservePollCount = 0;
    const open = () => {
      preservePollCount += 1;
      if (preservePollCount === 1) {
        return openStore();
      }
      throw new Error("transient store unavailable");
    };
    const preserved = await readFetch("conv-turn-del", 0, 10, open, {
      pollMs: 10,
      waitSeconds: 0.25,
    });
    expect(preservePollCount).toBeGreaterThanOrEqual(2);
    expect(preserved).toContain("Turn one kept");
    expect(preserved).toContain("transcript still in progress");

    // 4. Partial cut recorded during wait followed by unavailable polls must not leak the cut turn from preserved text.
    let cutPollCount = 0;
    let cutApplied = false;
    const openAfterCut = () => {
      cutPollCount += 1;
      if (cutPollCount === 1) {
        return openStore();
      }
      if (!cutApplied) {
        cutApplied = true;
        appendJsonl(CORRECTIONS, Correction, [
          {
            at: "2026-12-24T10:15:03.000Z",
            cuts: [
              {
                digest: "0123456789abcdef",
                from: 0,
                ref: "job-1:1@2026-12-24T10:12:00.000Z",
                to: 10,
              },
            ],
            kind: "deleted",
            oldHashes: [],
            refs: [],
            said: "0123456789abcdef",
            schemaVersion: 1,
            shown: [],
            withSources: false,
          },
        ]);
      }
      throw new Error("transient store unavailable");
    };
    const afterCut = await readFetch("conv-turn-del", 0, 10, openAfterCut, {
      pollMs: 10,
      waitSeconds: 0.25,
    });
    expect(cutApplied).toBe(true);
    expect(afterCut).not.toContain("Turn one kept");
  } finally {
    server.close();
  }
});
