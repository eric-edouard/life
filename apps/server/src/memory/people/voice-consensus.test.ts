import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NamingQueueItem } from "../../sources/voice-server/voice-server-speakers";
import { unnamedTurnKey } from "../units/voice-units";
import { READS } from "./read-replies";
import { storeReply } from "./store-reply";
import {
  readVoiceGuessesOfMonths,
  withGuessesShown,
  withVoiceGuesses,
} from "./voice-guesses";

const PEOPLE = {
  nameOf: (r: string) => (r === "person:dana" ? "Dana" : r),
  names: new Map([["person:dana", "Dana"]]),
  refOf: (r: string) => r,
};

test("readVoiceGuessesOfMonths retains media/stranger, scopes by month, and withGuessesShown never displays (probably media/stranger)", () => {
  const folder = mkdtempSync(join(tmpdir(), "voice-guesses-months-"));
  try {
    const octRef = "j-oct:0@2026-10-15T10:00:00.000Z";
    const novRef = "j-nov:0@2026-11-15T10:00:00.000Z";
    const novStrRef = "j-nov:1@2026-11-15T10:01:00.000Z";
    storeReply(
      {
        at: "2026-10-16T00:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "m",
          prompt: READS.voice_naming.prompt,
          run: "r1",
        },
        messages: [unnamedTurnKey(octRef, "speaker_1")],
        promptDigest: "0123456789abcdef",
        read: "voice_naming",
        reply: {
          voices: [
            {
              confidence: "sure",
              lines: [0],
              person: "person:dana",
              voice: "V1",
            },
          ],
        },
        schemaVersion: 1,
        starts: [0],
      },
      "2026-10-15T10:00:00.000Z",
      folder
    );
    storeReply(
      {
        at: "2026-11-16T00:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "m",
          prompt: READS.voice_naming.prompt,
          run: "r2",
        },
        messages: [
          unnamedTurnKey(novRef, "speaker_1"),
          unnamedTurnKey(novStrRef, "speaker_2"),
        ],
        promptDigest: "0123456789abcdef",
        read: "voice_naming",
        reply: {
          voices: [
            { confidence: "sure", lines: [0], person: "media", voice: "V1" },
            { confidence: "sure", lines: [1], person: "stranger", voice: "V2" },
          ],
        },
        schemaVersion: 1,
        starts: [0],
      },
      "2026-11-15T10:00:00.000Z",
      folder
    );
    const novOnly = readVoiceGuessesOfMonths(["2026-11"], PEOPLE, folder);
    expect(novOnly.get(unnamedTurnKey(novRef, "speaker_1"))?.person).toBe(
      "media"
    );
    expect(novOnly.get(unnamedTurnKey(novStrRef, "speaker_2"))?.person).toBe(
      "stranger"
    );
    expect(novOnly.has(unnamedTurnKey(octRef, "speaker_1"))).toBe(false);

    // withGuessesShown never displays "(probably media)" or "(probably stranger)".
    const shown = withGuessesShown(
      [
        { ref: novRef, speaker: "unknown:speaker_1", voice: "speaker_1" },
        { ref: novStrRef, speaker: "unknown:speaker_2", voice: "speaker_2" },
      ],
      PEOPLE,
      folder
    );
    expect(shown.map((l) => l.speaker)).toEqual([
      "unknown:speaker_1",
      "unknown:speaker_2",
    ]);
    // Empty lines short-circuit without scanning history.
    expect(withGuessesShown([], PEOPLE, folder)).toEqual([]);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});

test("withVoiceGuesses with people drops retired refs and canonicalizes folded refs before consensus", async () => {
  const folder = mkdtempSync(join(tmpdir(), "voice-guesses-folded-"));
  try {
    const k1 = unnamedTurnKey("j1:0@2026-11-10T10:00:00.000Z", "speaker_1");
    const k2 = unnamedTurnKey("j2:0@2026-11-11T10:00:00.000Z", "speaker_1");
    const k3 = unnamedTurnKey("j3:0@2026-11-12T10:00:00.000Z", "speaker_1");
    storeReply(
      {
        at: "2026-11-10T12:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "m",
          prompt: READS.voice_naming.prompt,
          run: "r1",
        },
        messages: [k1],
        promptDigest: "0123456789abcdef",
        read: "voice_naming",
        reply: {
          voices: [
            {
              confidence: "likely",
              lines: [0],
              person: "person:dana_old",
              voice: "V1",
            },
          ],
        },
        schemaVersion: 1,
        starts: [0],
      },
      "2026-11-10T10:00:00.000Z",
      folder
    );
    storeReply(
      {
        at: "2026-11-11T12:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "m",
          prompt: READS.voice_naming.prompt,
          run: "r2",
        },
        messages: [k2],
        promptDigest: "0123456789abcdef",
        read: "voice_naming",
        reply: {
          voices: [
            {
              confidence: "likely",
              lines: [0],
              person: "person:dana",
              voice: "V1",
            },
          ],
        },
        schemaVersion: 1,
        starts: [0],
      },
      "2026-11-11T10:00:00.000Z",
      folder
    );
    storeReply(
      {
        at: "2026-11-12T12:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "m",
          prompt: READS.voice_naming.prompt,
          run: "r3",
        },
        messages: [k3],
        promptDigest: "0123456789abcdef",
        read: "voice_naming",
        reply: {
          voices: [
            {
              confidence: "sure",
              lines: [0],
              person: "person:retired",
              voice: "V1",
            },
          ],
        },
        schemaVersion: 1,
        starts: [0],
      },
      "2026-11-12T10:00:00.000Z",
      folder
    );
    const item: NamingQueueItem = {
      clips: [],
      conversations: 3,
      evidence: [],
      id: "g-fold",
      isLikely: false,
      kind: "new_person",
      likely: [],
      name: null,
      personId: null,
      voices: [
        { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
        { conversationId: "c2", jobId: "j2", speakerLabel: "speaker_1" },
        { conversationId: "c3", jobId: "j3", speakerLabel: "speaker_1" },
      ],
      words: 100,
    };
    const foldedPeople = {
      names: new Map([["person:dana", "Dana"]]),
      refOf: (r: string) => (r === "person:dana_old" ? "person:dana" : r),
    };
    const [res] = await withVoiceGuesses(
      [item],
      folder,
      async () => ["2026-11"],
      async () => ({}),
      foldedPeople
    );
    expect(res?.consensus).toEqual({
      confidence: "sure",
      kind: "person",
      person: "person:dana",
    });
    expect(res?.guessed).toEqual(["person:dana"]);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});
