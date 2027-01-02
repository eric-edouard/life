// `bun scripts/evals/ask-life-context-measure.ts < messages.jsonl`
// Offline aggregate measurement of recorded main-thread user message text (JSONL on stdin, one `{text}` per line).
// Counts Unicode code points per known `<life-data>` source (unknowns grouped as `other`), residual framing,
// total length, distributions, whole vs delta `owner_situation`, and sum reconciliation.
// Aggregate-only: never emits raw message strings, paths, or ids, including on errors.

import { parseScriptArgs } from "../shared/script-cli";

export const KNOWN_SOURCES = [
  "answered_question",
  "attached_file",
  "carried_exchanges",
  "computer_now",
  "host_update_facts",
  "host_update_release_notes",
  "interrupted_asks",
  "latest_calls",
  "latest_messages",
  "learned_skills",
  "life_health",
  "missed_exchanges",
  "not_connected",
  "on_screen",
  "open_chat",
  "open_questions",
  "open_turn_entries",
  "owner_situation",
  "reminders",
  "running_matters",
  "since_last_ask",
  "still_open",
] as const;

export type KnownSource = (typeof KNOWN_SOURCES)[number];
export type SourceBucket = KnownSource | "other";
export type SituationKind = "delta" | "unknown" | "whole";

const KNOWN_SOURCE_MAP: ReadonlyMap<string, KnownSource> = new Map(
  KNOWN_SOURCES.map((source) => [source, source])
);
const ALL_BUCKETS: readonly SourceBucket[] = [...KNOWN_SOURCES, "other"];
const TAG_RE = /<life-data(?:\s+([^>]*))?>|<\/life-data>/gu;
const FROM_ATTR_RE = /\bfrom=(?:"([^"]*)"|'([^']*)')/u;
const WHOLE_SITUATION_MARKER = "This replaces the entire previous situation.";
const DELTA_SITUATION_MARKER = "Bare ids retain their earlier text.";
const FRAMING_LOOKBACK_CHARS = 400;

export interface Distribution {
  count: number;
  max: number;
  mean: number;
  min: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  sum: number;
}

export interface SourceAggregate {
  blocks: number;
  chars: number;
  messages: number;
  perPresentMessage: Distribution;
  shareOfTotal: number;
}

export interface ContextMeasureReport {
  excludes: readonly ["standing_instructions", "tool_output", "provider_usage"];
  malformed: {
    lines: number;
    strayClosingTags: number;
    unclosedTags: number;
  };
  messages: {
    untagged: number;
    valid: number;
    withMalformedTags: number;
    withRepeatedTags: number;
    withTags: number;
  };
  reconciliation: {
    diff: number;
    ok: boolean;
    residualFramingChars: number;
    sourcesChars: number;
    totalChars: number;
  };
  residualFraming: Distribution;
  scope: "main_thread_user_messages";
  situation: Record<SituationKind, Distribution>;
  sources: Record<SourceBucket, SourceAggregate>;
  total: Distribution;
}

export const unicodeCharsOf = (text: string): number => {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
};

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const percentileOf = (sorted: readonly number[], p: number): number => {
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx] ?? 0;
};

export const distributionOf = (values: readonly number[]): Distribution => {
  if (values.length === 0) {
    return {
      count: 0,
      max: 0,
      mean: 0,
      min: 0,
      p50: 0,
      p90: 0,
      p95: 0,
      p99: 0,
      sum: 0,
    };
  }
  const sorted = [...values].toSorted((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) {
    sum += v;
  }
  return {
    count: sorted.length,
    max: sorted.at(-1) ?? 0,
    mean: roundTo(sum / sorted.length, 2),
    min: sorted[0] ?? 0,
    // Match the audit median. Higher percentiles use nearest rank.
    p50:
      (percentileOf(sorted, 50) +
        (sorted[Math.floor(sorted.length / 2)] ?? 0)) /
      2,
    p90: percentileOf(sorted, 90),
    p95: percentileOf(sorted, 95),
    p99: percentileOf(sorted, 99),
    sum,
  };
};

const bucketOf = (attrs: string | undefined): SourceBucket => {
  if (attrs === undefined || attrs === "") {
    return "other";
  }
  const match = FROM_ATTR_RE.exec(attrs);
  const raw = match?.[1] ?? match?.[2];
  return raw === undefined ? "other" : (KNOWN_SOURCE_MAP.get(raw) ?? "other");
};

const classifySituationBlock = (
  precedingText: string,
  innerText: string
): SituationKind => {
  const lookback = precedingText.slice(-FRAMING_LOOKBACK_CHARS);
  if (lookback.includes(WHOLE_SITUATION_MARKER)) {
    return "whole";
  }
  if (lookback.includes(DELTA_SITUATION_MARKER)) {
    return "delta";
  }
  try {
    const parsed: unknown = JSON.parse(innerText.trim());
    if (!Array.isArray(parsed)) {
      return "unknown";
    }
    let hasBareId = false;
    for (const item of parsed) {
      if (typeof item === "number" && Number.isFinite(item)) {
        hasBareId = true;
      } else if (
        !(
          Array.isArray(item) &&
          item.length === 2 &&
          typeof item[0] === "number" &&
          typeof item[1] === "string"
        )
      ) {
        return "unknown";
      }
    }
    return hasBareId ? "delta" : "whole";
  } catch {
    return "unknown";
  }
};

interface MessageMeasurement {
  blockCounts: Map<SourceBucket, number>;
  reconciled: boolean;
  residualFramingChars: number;
  situations: { chars: number; kind: SituationKind }[];
  sourceChars: Map<SourceBucket, number>;
  strayClosingTags: number;
  totalBlocks: number;
  totalChars: number;
  unclosedTags: number;
}

export const measureMessage = (text: string): MessageMeasurement => {
  const sourceChars = new Map<SourceBucket, number>();
  const blockCounts = new Map<SourceBucket, number>();
  const situations: { chars: number; kind: SituationKind }[] = [];
  let residualFramingChars = 0;
  let strayClosingTags = 0;
  let unclosedTags = 0;
  let totalBlocks = 0;
  let cursor = 0;
  let open:
    | { attrs: string | undefined; end: number; start: number }
    | undefined;

  TAG_RE.lastIndex = 0;
  for (
    let match = TAG_RE.exec(text);
    match !== null;
    match = TAG_RE.exec(text)
  ) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[0] === "</life-data>") {
      if (open === undefined) {
        strayClosingTags += 1;
        continue;
      }
      residualFramingChars += unicodeCharsOf(text.slice(cursor, open.start));
      const bucket = bucketOf(open.attrs);
      // asDataOf adds one newline on each side. Preserve the payload's own whitespace.
      const inner = text.slice(open.end, start);
      const body =
        inner.length >= 2 && inner.startsWith("\n") && inner.endsWith("\n")
          ? inner.slice(1, -1)
          : inner;
      const blockChars = unicodeCharsOf(body);
      residualFramingChars +=
        unicodeCharsOf(text.slice(open.start, open.end)) +
        (end - start) +
        (inner.length - body.length);
      sourceChars.set(bucket, (sourceChars.get(bucket) ?? 0) + blockChars);
      blockCounts.set(bucket, (blockCounts.get(bucket) ?? 0) + 1);
      totalBlocks += 1;
      if (bucket === "owner_situation") {
        situations.push({
          chars: blockChars,
          kind: classifySituationBlock(
            text.slice(cursor, open.start),
            text.slice(open.end, start)
          ),
        });
      }
      cursor = end;
      open = undefined;
    } else {
      if (open !== undefined) {
        unclosedTags += 1;
      }
      open = { attrs: match[1], end, start };
    }
  }

  if (open !== undefined) {
    unclosedTags += 1;
  }
  residualFramingChars += unicodeCharsOf(text.slice(cursor));

  const totalChars = unicodeCharsOf(text);
  let sumSources = 0;
  for (const chars of sourceChars.values()) {
    sumSources += chars;
  }

  return {
    blockCounts,
    reconciled: sumSources + residualFramingChars === totalChars,
    residualFramingChars,
    situations,
    sourceChars,
    strayClosingTags,
    totalBlocks,
    totalChars,
    unclosedTags,
  };
};

const parseMessageText = (line: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(line);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      "text" in parsed &&
      typeof parsed.text === "string"
    ) {
      return parsed.text;
    }
    return undefined;
  } catch {
    return undefined;
  }
};

export const measureJsonl = (jsonl: string): ContextMeasureReport => {
  const totals: number[] = [];
  const residuals: number[] = [];
  const perSourceValues = new Map<SourceBucket, number[]>(
    ALL_BUCKETS.map((b) => [b, []])
  );
  const perSourceBlocks = new Map<SourceBucket, number>(
    ALL_BUCKETS.map((b) => [b, 0])
  );
  const situationValues: Record<SituationKind, number[]> = {
    delta: [],
    unknown: [],
    whole: [],
  };

  let malformedLines = 0;
  let strayClosingTags = 0;
  let unclosedTags = 0;
  let untagged = 0;
  let withTags = 0;
  let withRepeatedTags = 0;
  let withMalformedTags = 0;
  let allMessagesReconciled = true;

  for (const rawLine of jsonl.split(/\r?\n/u)) {
    if (rawLine.trim() === "") {
      continue;
    }
    const text = parseMessageText(rawLine);
    if (text === undefined) {
      malformedLines += 1;
      continue;
    }
    const measured = measureMessage(text);
    totals.push(measured.totalChars);
    residuals.push(measured.residualFramingChars);
    if (!measured.reconciled) {
      allMessagesReconciled = false;
    }
    if (measured.totalBlocks === 0) {
      untagged += 1;
    } else {
      withTags += 1;
    }
    if (measured.strayClosingTags > 0 || measured.unclosedTags > 0) {
      withMalformedTags += 1;
      strayClosingTags += measured.strayClosingTags;
      unclosedTags += measured.unclosedTags;
    }
    let repeated = false;
    for (const [bucket, count] of measured.blockCounts) {
      if (count >= 2) {
        repeated = true;
      }
      perSourceBlocks.set(bucket, (perSourceBlocks.get(bucket) ?? 0) + count);
    }
    if (repeated) {
      withRepeatedTags += 1;
    }
    for (const [bucket, chars] of measured.sourceChars) {
      perSourceValues.get(bucket)?.push(chars);
    }
    for (const s of measured.situations) {
      situationValues[s.kind].push(s.chars);
    }
  }

  const totalDist = distributionOf(totals);
  const residualDist = distributionOf(residuals);
  let sourcesChars = 0;
  const aggregateOf = (bucket: SourceBucket): SourceAggregate => {
    const dist = distributionOf(perSourceValues.get(bucket) ?? []);
    sourcesChars += dist.sum;
    return {
      blocks: perSourceBlocks.get(bucket) ?? 0,
      chars: dist.sum,
      messages: dist.count,
      perPresentMessage: dist,
      shareOfTotal:
        totalDist.sum === 0 ? 0 : roundTo(dist.sum / totalDist.sum, 4),
    };
  };
  const sources: Record<SourceBucket, SourceAggregate> = {
    answered_question: aggregateOf("answered_question"),
    attached_file: aggregateOf("attached_file"),
    carried_exchanges: aggregateOf("carried_exchanges"),
    computer_now: aggregateOf("computer_now"),
    host_update_facts: aggregateOf("host_update_facts"),
    host_update_release_notes: aggregateOf("host_update_release_notes"),
    interrupted_asks: aggregateOf("interrupted_asks"),
    latest_calls: aggregateOf("latest_calls"),
    latest_messages: aggregateOf("latest_messages"),
    learned_skills: aggregateOf("learned_skills"),
    life_health: aggregateOf("life_health"),
    missed_exchanges: aggregateOf("missed_exchanges"),
    not_connected: aggregateOf("not_connected"),
    on_screen: aggregateOf("on_screen"),
    open_chat: aggregateOf("open_chat"),
    open_questions: aggregateOf("open_questions"),
    open_turn_entries: aggregateOf("open_turn_entries"),
    other: aggregateOf("other"),
    owner_situation: aggregateOf("owner_situation"),
    reminders: aggregateOf("reminders"),
    running_matters: aggregateOf("running_matters"),
    since_last_ask: aggregateOf("since_last_ask"),
    still_open: aggregateOf("still_open"),
  };

  const diff = totalDist.sum - (sourcesChars + residualDist.sum);

  return {
    excludes: ["standing_instructions", "tool_output", "provider_usage"],
    malformed: {
      lines: malformedLines,
      strayClosingTags,
      unclosedTags,
    },
    messages: {
      untagged,
      valid: totals.length,
      withMalformedTags,
      withRepeatedTags,
      withTags,
    },
    reconciliation: {
      diff,
      ok: allMessagesReconciled && diff === 0,
      residualFramingChars: residualDist.sum,
      sourcesChars,
      totalChars: totalDist.sum,
    },
    residualFraming: residualDist,
    scope: "main_thread_user_messages",
    situation: {
      delta: distributionOf(situationValues.delta),
      unknown: distributionOf(situationValues.unknown),
      whole: distributionOf(situationValues.whole),
    },
    sources,
    total: totalDist,
  };
};

const USAGE =
  "Usage: bun scripts/evals/ask-life-context-measure.ts < messages.jsonl";

const runCli = async (argv: readonly string[]) => {
  // Reject unexpected input before the shared parser could echo a private argument.
  if (
    argv.length > 1 ||
    (argv.length === 1 && !["-h", "--help"].includes(argv[0] ?? ""))
  ) {
    process.stderr.write(`Invalid CLI arguments.\n${USAGE}\n`);
    return 2;
  }
  parseScriptArgs({ usage: USAGE }, argv);
  try {
    const input = await Bun.stdin.text();
    const report = measureJsonl(input);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  } catch {
    process.stderr.write("Failed to measure stdin JSONL.\n");
    return 1;
  }
};

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
