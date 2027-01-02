import { describe, expect, it } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import {
  fakeMai,
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenWord,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { setSwitches } from "../store/index";
import { heldRecordings } from "../transcribe/index";

const Said = z.object({ held: z.number().optional() });
const Heard = z.object({ fields: z.string() });
const Timings = z.object({ bodyMs: z.number(), bytes: z.number() });
const OK = 200;
const SEND_WHOLE = 409;
const [EARLY, LATER, WHOLE] = [pendantOgg(30), pendantOgg(60), pendantOgg(90)];

// What the phone leaves out: the bytes this recording shares with the last ones the computer said it holds.
const shared = (held: Uint8Array, ogg: Uint8Array): number => {
  const differs = ogg.findIndex((byte, i) => byte !== held[i]);
  return differs === -1 ? ogg.length : differs;
};

const phone = (app: ReturnType<typeof createApp>, id = "one") => {
  let confirmed: Uint8Array = new Uint8Array();
  return async (
    ogg: Uint8Array,
    { isPreview = true, kept = shared(confirmed, ogg) } = {}
  ) => {
    const res = await app.request("/dictation/composer", {
      body: new Blob([ogg.slice(kept)]),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "audio/ogg",
        "X-Kept": String(kept),
        "X-Recording": id,
        "X-Sha256": sha256Hex(ogg),
        ...(isPreview ? { "X-Preview": "1" } : {}),
      },
      method: "POST",
    });
    const said = Said.parse(await res.json());
    if (said.held === ogg.length) {
      confirmed = ogg;
    }
    return { held: said.held, status: res.status, sent: ogg.length - kept };
  };
};

const withComputer = async (
  run: (
    computer: () => ReturnType<typeof createApp>,
    speech: ReturnType<typeof fakeSpeechService>,
    env: ReturnType<typeof testDb>
  ) => Promise<void>
): Promise<void> => {
  const env = testDb();
  const mai = fakeMai();
  const speech = fakeSpeechService();
  setSwitches(env.db, { transcriber: "local" });
  speech.heard = {
    durationSeconds: 90,
    models: {},
    turns: [],
    words: [spokenWord(0, "Words.")],
  };
  try {
    await run(
      () => createApp(speechServices(mai, speech, env.db)),
      speech,
      env
    );
  } finally {
    await mai.server.stop(true);
    await speech.server.stop(true);
  }
};

describe("a composer recording sent in parts", (): void => {
  it("is heard byte for byte as a whole send, each request carrying what is new", async (): Promise<void> => {
    await withComputer(async (computer, speech, env): Promise<void> => {
      const send = phone(computer());
      await send(EARLY);
      const late = await send(LATER);
      const final = await send(WHOLE, { isPreview: false });
      expect(speech.audio).toStrictEqual([EARLY, LATER, WHOLE]);
      // A page holds a second of audio, so little over the 30 new seconds goes.
      for (const { sent } of [late, final]) {
        expect(sent).toBeLessThan(LATER.length - EARLY.length + 1000);
      }
      const heard = env.db.$client
        .query(
          "select fields from events where name = 'dictation.heard' order by rowid desc"
        )
        .get();
      const last = Timings.parse(JSON.parse(Heard.parse(heard).fields));
      expect(last.bytes).toBe(final.sent);
      expect(last.bodyMs).toBeGreaterThanOrEqual(0);
    });
  });

  it("asks for all of it when the earlier part is not here: a lost request, or a restart", async (): Promise<void> => {
    await withComputer(async (computer, speech): Promise<void> => {
      const send = phone(computer());
      await send(EARLY);
      const lost = await send(WHOLE, { kept: LATER.length - 100 });
      expect(lost.status).toBe(SEND_WHOLE);
      const restarted = await phone(computer())(WHOLE, { kept: 500 });
      expect(restarted.status).toBe(SEND_WHOLE);
      expect((await send(WHOLE, { kept: 1.5 })).status).toBe(SEND_WHOLE);
      expect(speech.dictates).toBe(1);
      expect((await send(WHOLE, { kept: 0 })).status).toBe(OK);
      expect(speech.audio.at(-1)).toStrictEqual(WHOLE);
    });
  });

  it("keeps nothing once the final came, not even for a preview that arrives after it", async (): Promise<void> => {
    await withComputer(async (computer): Promise<void> => {
      const send = phone(computer());
      await send(EARLY);
      await send(WHOLE, { isPreview: false });
      await send(LATER, { kept: 0 });
      expect((await send(LATER, { kept: 500 })).status).toBe(SEND_WHOLE);
    });
  });

  it("hears a final sent whole at once after its first try didn't match", async (): Promise<void> => {
    await withComputer(async (computer, speech): Promise<void> => {
      const send = phone(computer());
      await send(EARLY);
      const refused = { isPreview: false, kept: LATER.length - 100 };
      expect((await send(WHOLE, refused)).status).toBe(SEND_WHOLE);
      const whole = await send(WHOLE, { isPreview: false, kept: 0 });
      expect(whole.status).toBe(OK);
      expect(speech.audio).toStrictEqual([EARLY, WHOLE]);
    });
  });

  it("is not cut back by a shorter preview that arrives late", async (): Promise<void> => {
    await withComputer(async (computer): Promise<void> => {
      const send = phone(computer());
      await send(LATER);
      await send(EARLY, { kept: 0 });
      const next = await send(WHOLE, { kept: shared(LATER, WHOLE) });
      expect(next.status).toBe(OK);
    });
  });

  it("keeps two recordings close together apart", async (): Promise<void> => {
    await withComputer(async (computer, speech): Promise<void> => {
      const app = computer();
      const [first, second] = [phone(app, "first"), phone(app, "second")];
      await first(LATER);
      await second(EARLY);
      await first(WHOLE, { isPreview: false });
      await second(LATER, { isPreview: false });
      expect(speech.audio.slice(2)).toStrictEqual([WHOLE, LATER]);
    });
  });

  it("is dropped after silence", async (): Promise<void> => {
    const held = heldRecordings(5);
    held.whole("one", 0, sha256Hex(EARLY), EARLY);
    await Bun.sleep(20);
    const rest = LATER.slice(500);
    expect(held.whole("one", 500, sha256Hex(LATER), rest)).toBeNull();
  });
});
