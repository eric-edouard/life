// The one price table, for Life and Voice alike: nothing else in either app holds a price. A row holds from its day
// (`from`, a UTC day) until a later row of its item; `priceOn` takes the latest on or before a spend's day. Each row
// cites its page and the day it was read: `from` is the first day it is evidenced, and a day before every row of an
// item has no price (not reported). A price only ever prices what was used: a billed call that came without its cost is
// not reported, never guessed from here. ponytail: equivalents use the standard short-context rates (no cache-write or
// long-prompt rates: the usage kept can't tell them apart); a comparison, never a bill.

/** Dollars per million tokens: a subscription model's list price (`<runtime>:<model>`), for its `estimatedListPriceCost` only. */
interface TokenPrice {
  cached: number;
  input: number;
  output: number;
}
/** Dollars per hour of audio: transcription at the rate when it ran. */
interface HourPrice {
  usdPerHour: number;
}
type Row<P> = P & { from: string; item: string; read: string; source: string };

const CLAUDE = "https://platform.claude.com/docs/en/about-claude/pricing";
// Claude's from the model table of 3 Nov 2026; GPT-6.1 Sol's from its launch, 30 Sep 2026.
const OPENAI = "https://openai.com/api/pricing";
// GPT-6.3 Astra's API list price (standard, short context) is on the API docs' table; its launch post gives no date, so
// its row starts on the day it was read. Its long-context rate (over 272K input tokens: $16 in, $0.80 cached, $60 out)
// is left out like every long-prompt rate (see the ponytail above): a turn's usage kept is its total, not its prompts.
const OPENAI_API = "https://developers.openai.com/api/docs/pricing";
const SCRIBE = "https://elevenlabs.io/pricing/api";
const SONNET = { cached: 0.1, input: 2, output: 10 };
const OPUS = { cached: 0.2, input: 4, output: 20 };
const SOL = { cached: 0.1, input: 2, output: 10 };

/**
 * The OpenRouter model's row (the DeepSeek route of `models/providers/api-engines.ts`), what the backfill's estimate is priced at
 * (`host/night/backfill.ts`): it is billed, so this is its list price, not an equivalent.
 */
export const OPENROUTER_DEEPSEEK =
  "openrouter:deepseek/deepseek-v4.1-flash-1214";

/**
 * List prices of the models his subscriptions run (Life's calls, his agents), by `<runtime>:<model>`; `default` is the
 * runtime's own; the OpenRouter row prices what his credits buy.
 */
export const TOKEN_PRICES: Row<TokenPrice>[] = [
  // Claude Code's aliases on 21 Nov 2026: opus is Opus 5.5, sonnet Sonnet 5.5, haiku Haiku 5.5 (its cache read at a tenth).
  {
    from: "2026-11-03",
    item: "claude:opus",
    read: "2026-11-21",
    source: CLAUDE,
    ...OPUS,
  },
  {
    from: "2026-11-03",
    item: "claude:default",
    read: "2026-11-21",
    source: CLAUDE,
    ...OPUS,
  },
  {
    from: "2026-11-03",
    item: "claude:sonnet",
    read: "2026-11-21",
    source: CLAUDE,
    ...SONNET,
  },
  // Voice's model on the Mac, and an agent on the embedded T3 that names its model whole (T3's Claude catalog slugs).
  {
    from: "2026-11-03",
    item: "claude:claude-sonnet-5-5",
    read: "2026-11-21",
    source: CLAUDE,
    ...SONNET,
  },
  {
    from: "2026-11-03",
    item: "claude:claude-opus-5-5",
    read: "2026-11-21",
    source: CLAUDE,
    ...OPUS,
  },
  {
    from: "2026-12-23",
    item: "claude:claude-sonnet-5-6",
    read: "2026-12-23",
    source: CLAUDE,
    ...SONNET,
  },
  {
    from: "2026-12-23",
    item: "claude:claude-opus-5-6",
    read: "2026-12-23",
    source: CLAUDE,
    ...OPUS,
  },
  {
    cached: 0.01,
    from: "2026-11-03",
    input: 0.1,
    item: "claude:claude-haiku-5-5",
    output: 0.5,
    read: "2026-11-21",
    source: CLAUDE,
  },
  {
    cached: 0.01,
    from: "2026-11-03",
    input: 0.1,
    item: "claude:haiku",
    output: 0.5,
    read: "2026-11-21",
    source: CLAUDE,
  },
  // OpenRouter's own list price of the 1017 model (historical).
  {
    cached: 0.003,
    from: "2026-11-08",
    input: 0.15,
    item: "openrouter:deepseek/deepseek-v4.1-flash-1017",
    output: 0.6,
    read: "2026-11-28",
    source: "https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017",
  },
  // DeepInfra fp8 rate on OpenRouter (Life's primary ZDR host for 1214).
  {
    cached: 0.00294,
    from: "2026-12-15",
    input: 0.098,
    item: OPENROUTER_DEEPSEEK,
    output: 0.294,
    read: "2026-12-15",
    source: "https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214",
  },
  {
    from: "2026-09-30",
    item: "codex:gpt-6.1-sol",
    read: "2026-11-21",
    source: OPENAI,
    ...SOL,
  },
  // Ask Life's model on the embedded T3 (the T3 cutover, 18 Dec 2026).
  {
    cached: 0.4,
    from: "2026-12-18",
    input: 8,
    item: "codex:gpt-6.3-astra",
    output: 40,
    read: "2026-12-18",
    source: OPENAI_API,
  },
  {
    from: "2026-09-30",
    item: "codex:default",
    read: "2026-11-21",
    source: OPENAI,
    ...SOL,
  },
];

/** Voice transcription. Keep the original rates for historical rows. */
export const HOUR_PRICES: Row<HourPrice>[] = [
  {
    from: "2026-12-14",
    item: "mai",
    read: "2026-12-14",
    source: "https://openrouter.ai/microsoft/mai-transcribe-2.5",
    usdPerHour: 0.1,
  },
  // Scribe v2 at $0.22 read on 7 Oct 2026; v3 (and v2) at $0.20 on 11 Nov 2026.
  {
    from: "2026-10-07",
    item: "scribe",
    read: "2026-10-07",
    source: SCRIBE,
    usdPerHour: 0.22,
  },
  {
    from: "2026-11-11",
    item: "scribe",
    read: "2026-11-11",
    source: SCRIBE,
    usdPerHour: 0.2,
  },
  {
    from: "2026-10-07",
    item: "scribe-keyterms",
    read: "2026-11-11",
    source: SCRIBE,
    usdPerHour: 0.05,
  },
];
/** Dollars per million tokens of a live voice, by what they carry. Its transcriber is billed apart. */
interface LiveVoicePrice {
  audioIn: number;
  audioOut: number;
  cachedAudioIn: number;
  cachedTextIn: number;
  textIn: number;
  textOut: number;
}
/** The live voices he talks with on his own keys (`host/http/live-voice/`). */
export const LIVE_VOICE_PRICES: Row<LiveVoicePrice>[] = [
  {
    audioIn: 32,
    audioOut: 64,
    cachedAudioIn: 0.4,
    cachedTextIn: 0.4,
    from: "2026-12-31",
    item: "openai:gpt-realtime-2.1",
    read: "2026-12-31",
    source: OPENAI_API,
    textIn: 4,
    textOut: 24,
  },
  // No cached rate is listed: none is counted.
  {
    audioIn: 3,
    audioOut: 0,
    cachedAudioIn: 3,
    cachedTextIn: 1.25,
    from: "2026-12-31",
    item: "openai:gpt-4o-mini-transcribe",
    read: "2026-12-31",
    source: OPENAI_API,
    textIn: 1.25,
    textOut: 5,
  },
  {
    audioIn: 3,
    audioOut: 12,
    cachedAudioIn: 0.15,
    cachedTextIn: 0.0375,
    from: "2026-12-31",
    item: "gemini:gemini-live-1",
    read: "2026-12-31",
    source: "https://aistudio.google.com/docs/pricing",
    textIn: 0.75,
    textOut: 4.5,
  },
];
/** `item`'s row in force on `day` (YYYY-MM-DD): the latest whose `from` is on or before it; none before every row. */
export const priceOn = <P>(rows: Row<P>[], item: string, day: string) =>
  rows
    .filter((r) => r.item === item && r.from <= day)
    .toSorted((a, b) => b.from.localeCompare(a.from))[0];

/** The runtime whose `default` a T3 instance runs (its own default, priced as that runtime's). */
const DEFAULT_OF: Record<string, string> = { claudeAgent: "claude" };

/** Model `model`'s row in force on `day` under any prefix (an agent's T3 instance names no provider of Life's). */
const anyPrefixRowOn = (model: string, day: string) =>
  TOKEN_PRICES.filter((r) => r.item.endsWith(`:${model}`))
    .map((r) => priceOn(TOKEN_PRICES, r.item, day))
    .find((r) => r !== undefined);

/**
 * `item`'s token row (`<instance>:<model>`) in force on `day`: its own; else a Pi model's, which T3's Pi catalog names
 * `<provider>/<id>`, at its provider (`pi:openrouter/deepseek/x` reads `openrouter:deepseek/x`'s), else its id's under
 * any prefix (`pi:anthropic/claude-opus-5-5` reads `claude:claude-opus-5-5`'s); else its model's under any prefix
 * (`claudeAgent:claude-opus-5-5` reads `claude:claude-opus-5-5`'s). `default` names each runtime's own default: an
 * instance's reads its runtime's (`DEFAULT_OF`), never another's.
 */
const tokenRowOn = (item: string, day: string) => {
  const colon = item.indexOf(":");
  const model = item.slice(colon + 1);
  const slash = model.indexOf("/");
  const id = model.slice(slash + 1);
  const own = DEFAULT_OF[item.slice(0, colon)];
  return (
    priceOn(TOKEN_PRICES, item, day) ??
    (slash > 0
      ? (priceOn(TOKEN_PRICES, `${model.slice(0, slash)}:${id}`, day) ??
        anyPrefixRowOn(id, day))
      : undefined) ??
    (model === "default"
      ? own === undefined
        ? undefined
        : priceOn(TOKEN_PRICES, `${own}:default`, day)
      : anyPrefixRowOn(model, day))
  );
};

/** Whether `item` (`<runtime>:<model>`) has a row in force on `day` (`tokenRowOn`); one without is priced at the dearest (`listUsdOf`). */
export const isPricedOn = (item: string, day: string) =>
  tokenRowOn(item, day) !== undefined;

/**
 * What an unpriced model costs on `day`, never nothing: the dearest row in force of `item`'s prefix (`<runtime>:`), else,
 * for a prefix with none (a T3 instance id like `claudeAgent:`), the dearest row in force of all.
 */
const dearestOn = (item: string, day: string) => {
  const prefix = item.slice(0, item.indexOf(":") + 1);
  const dearest = (rows: typeof TOKEN_PRICES) =>
    rows
      .map((r) => priceOn(TOKEN_PRICES, r.item, day))
      .filter((r) => r !== undefined)
      .toSorted((a, b) => b.input + b.output - (a.input + a.output))[0];
  return (
    dearest(
      TOKEN_PRICES.filter((r) => prefix !== "" && r.item.startsWith(prefix))
    ) ?? dearest(TOKEN_PRICES)
  );
};

/**
 * What `tokens` cost at `item`'s list price on `day`; a model with no row of its own at its prefix's dearest, else the
 * dearest of all (`dearestOn`: an unpriced model is never free); undefined before every row. Input counts its cached part.
 */
export function listUsdOf(
  item: string,
  day: string,
  t: { cached: number; input: number; output: number }
) {
  const p = tokenRowOn(item, day) ?? dearestOn(item, day);
  return (
    p &&
    ((t.input - t.cached) * p.input +
      t.cached * p.cached +
      t.output * p.output) /
      1e6
  );
}
