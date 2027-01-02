import { describe, expect, test as it } from "bun:test";

import {
  fakeMai,
  providerTranscript,
  testDb,
} from "../../test-support/testing";
import { setSwitches } from "../store/housekeeping/switches";
import { submit, transcribeNow } from "./mai";
import { MAI_MODEL } from "./mai-pricing";
import { parseTranscript, textOf } from "./provider-transcript";

it("transcript parses into timed words and speaker turns", () => {
  const { transcript, transcriptionId } = parseTranscript(providerTranscript);
  expect(transcriptionId).toBe("tr_1");
  expect(transcript.languageCode).toBe("eng");
  expect(transcript.words.map((w) => w.text)).toStrictEqual([
    "Hello",
    "there.",
    "Bonjour!",
  ]);
  expect(transcript.words[0]).toStrictEqual({
    end: 0.4,
    logprob: -0.1,
    spacing: "",
    speakerId: "speaker_0",
    start: 0,
    text: "Hello",
  });
  expect(transcript.turns).toStrictEqual([
    { end: 0.9, speakerId: "speaker_0", start: 0, text: "Hello there." },
    { end: 2, speakerId: "speaker_1", start: 1.5, text: "Bonjour!" },
  ]);
});

it("a pause of more than 2 s starts a new turn for the same speaker", () => {
  const word = (text: string, start: number, end: number) => ({
    end,
    speaker_id: "speaker_0",
    start,
    text,
    type: "word",
  });
  const { transcript } = parseTranscript({
    ...providerTranscript,
    words: [
      word("One", 0, 0.5),
      { text: " ", type: "spacing" },
      word("two", 2.5, 3),
      { text: " ", type: "spacing" },
      word("three", 5.1, 5.5),
    ],
  });
  expect(transcript.turns.map((t) => [t.start, t.end, t.text])).toStrictEqual([
    [0, 3, "One two"],
    [5.1, 5.5, "three"],
  ]);
});

it("Thai keeps the provider's spacing: none between letters, its own between phrases", () => {
  // Stored tokens, one per letter cluster ("four days? oh, hello"), times shifted.
  const tokens = "สี่|วั|น|เ|ล|ย|เ|ห|ร|อ|ค|รั|บ| |อ๋|อ| |ส|วั|ส|ดี|ค|รั|บ"
    .split("|")
    .map((text, i) =>
      text === " "
        ? { text, type: "spacing" }
        : {
            end: i / 10 + 0.1,
            speaker_id: "speaker_1",
            start: i / 10,
            text,
            type: "word",
          }
    );
  const { transcript } = parseTranscript({
    ...providerTranscript,
    words: tokens,
  });
  const said = "สี่วันเลยเหรอครับ อ๋อ สวัสดีครับ";
  expect(transcript.turns.map((t) => t.text)).toStrictEqual([said]);
  // Only the words after a provider space carry one.
  expect(
    transcript.words.filter((w) => w.spacing).map((w) => w.text)
  ).toStrictEqual(["อ๋", "ส"]);
  expect(textOf(transcript.words)).toBe(said);
});

it("a pause inside a Thai word keeps the turn; a pause before a space splits it", () => {
  const letter = (text: string, start: number) => ({
    end: start + 0.1,
    speaker_id: "speaker_0",
    start,
    text,
    type: "word",
  });
  // "ได้เงิน" with a 3 s gap after its first letter (as heard at a café till), then " ครับ" 3 s later.
  const { transcript } = parseTranscript({
    ...providerTranscript,
    words: [
      letter("ไ", 0),
      letter("ด้", 3),
      letter("เ", 3.2),
      letter("งิ", 3.3),
      letter("น", 3.4),
      { text: " ", type: "spacing" },
      letter("ค", 6.6),
      letter("รั", 6.7),
      letter("บ", 6.8),
    ],
  });
  expect(transcript.turns.map((t) => t.text)).toStrictEqual(["ได้เงิน", "ครับ"]);
});

const settings = {
  keyterms: ["a phrase"],
  languageCode: null,
  numSpeakers: null,
};
const audio = new Blob(["synthetic"]);
const result = {
  language: "ja",
  text: "こんにちは。 Hi!",
  usage: { seconds: 3, cost: 0.00008 },
  words: [
    { start: 0, end: 1, word: "こんにちは", speaker: 0 },
    { start: 1, end: 1.2, word: "。", speaker: 0 },
    { start: 2, end: 2.4, word: "Hi!", speaker: 1 },
  ],
};

function endpoint(scope: "mai" | "hybrid") {
  const env = testDb();
  setSwitches(env.db, { transcriber: scope });
  const fake = fakeMai();
  fake.respond = (): Response => Response.json(result);
  const { server, calls } = fake;
  const config = {
    LIFE_CLOUD_SPEECH_SCOPE: scope,
    OPENROUTER_API_KEY: "fake",
    mai: { baseUrl: server.url.origin, slots: 1 },
  };
  return {
    calls,
    config,
    db: env.db,
    fake,
    send: () => submit(config, { settings }, audio),
    [Symbol.dispose]() {
      void server.stop(true);
      env.drop();
    },
  };
}

it("one Azure-only ZDR request preserves text, speakers, keyterms and metered seconds", async () => {
  using api = endpoint("hybrid");
  const answer = await transcribeNow(api.config, audio, settings.keyterms, {
    required: "hybrid",
  });
  const [request] = api.calls;
  if (!request || answer.kind !== "done") {
    throw new Error("Missing MAI answer");
  }
  expect([request.path, request.headers.get("authorization")]).toStrictEqual([
    "/audio/transcriptions",
    "Bearer fake",
  ]);
  expect(request.body).toStrictEqual({
    diarize: true,
    input_audio: { data: btoa("synthetic"), format: "ogg" },
    keyterms: settings.keyterms,
    model: MAI_MODEL,
    provider: { only: ["azure"], zdr: true, data_collection: "deny" },
    response_format: "verbose_json",
    timestamp_granularities: ["word", "segment"],
  });
  expect(answer.billableSeconds).toBe(3);
  expect(textOf(answer.transcript.words)).toBe(result.text);
  expect(answer.transcript.turns.map((t) => t.speakerId)).toStrictEqual([
    "speaker_0",
    "speaker_1",
  ]);
});

const silent = {
  duration: 2.9,
  text: "",
  segments: [{ id: 0, start: 0, end: 2.9, text: "" }],
  usage: result.usage,
} as const;

describe("timed MAI response variants", () => {
  it("keeps a mask shared by segments and timed words when full text is unmasked", async () => {
    using api = endpoint("hybrid");
    const masked = {
      ...result,
      text: "Hello.\nTest!",
      segments: [{ text: "Hello." }, { text: "****!" }],
      words: [
        { ...result.words[0], word: "Hello" },
        { ...result.words[1], word: "." },
        { ...result.words[2], word: "****!" },
      ],
    };
    api.fake.respond = (): Response => Response.json(masked);
    const answer = await transcribeNow(api.config, audio, [], {
      required: "hybrid",
    });
    if (answer.kind !== "done") {
      throw new Error("Missing masked words");
    }
    expect(textOf(answer.transcript.words)).toBe("Hello.\n****!");
    expect(answer.transcript.words.at(-1)).toMatchObject({
      start: 2,
      end: 2.4,
      speakerId: "speaker_1",
    });
    expect(answer.billableSeconds).toBe(result.usage.seconds);
    expect(api.calls).toHaveLength(1);
  });

  it("recognizes metered silence only with an empty segment covering the recording", async () => {
    using api = endpoint("mai");
    api.fake.respond = (): Response => Response.json(silent);
    const answer = await api.send();
    if (answer.kind !== "completed") {
      throw new Error("Missing metered silence");
    }
    expect(answer.billableSeconds).toBe(silent.usage.seconds);
    expect(parseTranscript(answer.raw).transcript).toMatchObject({
      languageCode: "und",
      words: [],
      turns: [],
    });
  });
});

it("missing credentials and oversized keyterm lists never leave", async () => {
  using api = endpoint("mai");
  const keyterms = Array.from({ length: 1001 }, () => "x");
  expect(
    (await submit({ mai: api.config.mai }, { settings }, audio)).kind
  ).toBe("later");
  expect(
    (await submit(api.config, { settings: { ...settings, keyterms } }, audio))
      .kind
  ).toBe("refused");
  expect(api.calls).toHaveLength(0);
});

it("revocation during blob preparation and a stale whole recording grant prevent the POST", async () => {
  using api = endpoint("mai");
  const pending = api.send();
  setSwitches(api.db, { transcriber: "local" });
  expect((await pending).kind).toBe("later");
  setSwitches(api.db, { transcriber: "hybrid" });
  expect((await api.send()).kind).toBe("later");
  expect(api.calls).toHaveLength(0);
});

it.each([
  [400, "refused"],
  [402, "later"],
  [429, "later"],
  [408, "unknown"],
  [502, "unknown"],
] as const)(
  "HTTP %i is %s without disclosing response content",
  async (status, kind) => {
    using api = endpoint("mai");
    api.fake.respond = (): Response =>
      new Response("sensitive content", { status });
    const answer = await api.send();
    expect(answer.kind).toBe(kind);
    expect(JSON.stringify(answer)).not.toContain("sensitive content");
    expect(api.calls).toHaveLength(1);
  }
);

it("redirects and malformed answers are uncertain and never retried", async () => {
  using api = endpoint("mai");
  api.fake.respond = (): Response =>
    Response.redirect(api.config.mai.baseUrl, 307);
  expect((await api.send()).kind).toBe("unknown");
  for (const body of [
    { ...result, text: "こんにちは。 Bye", segments: [{ text: result.text }] },
    {
      ...result,
      text: `${result.text} lost`,
      segments: [{ text: result.text }],
    },
    {
      ...result,
      text: "こんにちは。 Hi!",
      words: [
        ...result.words.slice(0, 2),
        { start: 2, end: 3, speaker: 1, word: "**!" },
      ],
    },
    { ...silent, segments: [] },
    { ...silent, duration: 3.2 },
    { ...silent, text: "missing" },
    { ...silent, words: result.words },
    { ...silent, segments: [{ start: 0, end: 2.9, text: "missing" }] },
    { ...silent, usage: undefined },
    { ...result, words: [] },
    { ...result, usage: null },
    { ...result, text: "mismatch" },
    { ...result, words: [{ ...result.words[0], speaker: null }] },
  ]) {
    api.fake.respond = (): Response => Response.json(body);
    expect((await api.send()).kind).toBe("unknown");
  }
  expect(api.calls).toHaveLength(14);
});

it("a revoked wake grant stops the clip before dispatch even when full recordings use MAI", async () => {
  using api = endpoint("mai");
  setSwitches(api.db, { heyLife: true, heyLifeTranscriber: "mai" });
  const config = { ...api.config, wakeClipGranted: true };
  const pending = transcribeNow(config, audio, settings.keyterms, {
    required: "wake",
  });
  config.wakeClipGranted = false;
  expect(await pending).toMatchObject({
    kind: "failed",
    maybeBilled: false,
    later: true,
  });
  expect(api.calls).toHaveLength(0);
});
