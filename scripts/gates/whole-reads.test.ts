import { expect, test } from "bun:test";
import { dirname } from "node:path";
import {
  calledOf,
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";
import { isExempt } from "./exemptions";

const WHOLE = new Set([
  "readObservations",
  "readEpisodes",
  "observationsNow",
  "agentQuestionsNow",
]);
/** Indexed readers whose bound argument is required: calling one with fewer than its required args counts as a whole read. */
const REQUIRED_BOUND_MIN_ARGS: Record<string, number> = {
  readAgentQuestionById: 1,
  readAgentQuestionsForRefs: 1,
  readEpisodeLineById: 1,
  readEpisodeLinesForUnits: 1,
  readEpisodeLinesForWindow: 1,
  readEpisodesByIds: 2,
  readEpisodesForUnits: 2,
  readEpisodesOverlapping: 2,
  readLedgerAskById: 1,
  readLedgerByKind: 1,
  readLedgerForTodoPrefix: 1,
  readLedgerNearDay: 1,
  readObservationById: 1,
  readObservationsAhead: 2,
  readObservationsForDays: 2,
  readObservationsForExtract: 2,
  readObservationsForRefs: 1,
  readObservationsForSubjects: 2,
  readObservationsForUnits: 2,
  readObservationsInRange: 2,
  readPastEvents: 2,
  readRecentEpisodesForPeople: 3,
  readVoiceUnitsForPeople: 2,
};
function isWholeCall(name: string, args: unknown[]) {
  const minArgs = REQUIRED_BOUND_MIN_ARGS[name];
  if (minArgs !== undefined && args.length < minArgs) {
    return true;
  }
  return (
    WHOLE.has(name) ||
    ((name === "readUnits" || name === "readLedger") && args.length === 0) ||
    (name === "episodesWhere" && nodeOf(nodeOf(args[0])?.body)?.value === true)
  );
}

const callNameOf = (value: unknown, aliases: Map<string, string>): string =>
  aliases.get(calledOf(value)) ?? calledOf(value);

function chainCallsOf(
  value: unknown,
  bindings: Map<string, unknown>,
  seen = new Set<string>()
): string[] {
  const node = nodeOf(value);
  if (!node) {
    return [];
  }
  if (node.type === "Identifier" && !seen.has(codeNameOf(node))) {
    seen.add(codeNameOf(node));
    const binding = bindings.get(codeNameOf(node));
    return chainCallsOf(binding, bindings, seen);
  }
  if (node.type === "CallExpression") {
    return [
      calledOf(node.callee),
      ...chainCallsOf(node.callee, bindings, seen),
    ];
  }
  if (node.type === "MemberExpression") {
    return chainCallsOf(node.object, bindings, seen);
  }
  return [];
}

function wholeReadsOf(source: string, file = "code.ts") {
  const nodes = parseCode(source, file);
  const aliases = new Map<string, string>();
  const bindings = new Map<string, unknown>();
  for (const node of nodes.filter(
    (part) => part.type === "VariableDeclarator"
  )) {
    bindings.set(codeNameOf(node.id), node.init);
  }
  for (const n of nodes) {
    if (n.type === "ImportSpecifier") {
      aliases.set(codeNameOf(n.local), codeNameOf(n.imported));
    }
  }
  const found: string[] = [];
  const epoch = nodes.filter(
    (node) =>
      node.type === "NewExpression" &&
      codeNameOf(node.callee) === "Date" &&
      (node.arguments as unknown[]).length === 1 &&
      nodeOf((node.arguments as unknown[])[0])?.value === 0
  ).length;
  for (const n of nodes) {
    if (n.type !== "CallExpression" && n.type !== "OptionalCallExpression") {
      continue;
    }
    const name = callNameOf(n.callee, aliases);
    const args = n.arguments as unknown[];
    if (isWholeCall(name, args)) {
      found.push(name);
    }
    if (file.startsWith("apps/voice/") && name === "all") {
      const chain = chainCallsOf(n.callee, bindings);
      if (chain.includes("from") && !chain.includes("where")) {
        found.push("voice-unfiltered-all");
      }
    }
  }
  return { calls: found.toSorted(), epoch };
}

const BASELINE: Record<string, Record<string, number>> = {
  "apps/server/src/desk/agent-turns:agentQuestionsNow": {
    "apps/server/src/desk/agent-turns/recover-agent-turns.ts": 1,
  },
  "apps/server/src/desk/assignments:agentQuestionsNow": {
    "apps/server/src/desk/assignments/packet-records.ts": 3,
  },
  "apps/server/src/desk/caretaker:readLedger": {
    "apps/server/src/desk/caretaker/complaint-intake.ts": 1,
  },
  "apps/server/src/desk/decisions:agentQuestionsNow": {
    "apps/server/src/desk/decisions/answer-poll.ts": 1,
    "apps/server/src/desk/decisions/decision-asks.ts": 8,
    "apps/server/src/desk/decisions/gate.ts": 1,
    "apps/server/src/desk/decisions/spending-stop.ts": 1,
  },
  "apps/server/src/desk/door:agentQuestionsNow": {
    "apps/server/src/desk/door/apify-reads.ts": 1,
    "apps/server/src/desk/door/turn-refusal.ts": 1,
  },
  "apps/server/src/desk/moves:agentQuestionsNow": {
    "apps/server/src/desk/moves/agent-moves.ts": 2,
  },
  "apps/server/src/desk/wakes:agentQuestionsNow": {
    "apps/server/src/desk/wakes/desk-polls.ts": 1,
    "apps/server/src/desk/wakes/hand-out-tick.ts": 2,
  },
  "apps/server/src/events:agentQuestionsNow": {
    "apps/server/src/events/events.ts": 1,
  },
  "apps/server/src/host/acts:readLedger": {
    "apps/server/src/host/acts/change-todo-item.ts": 5,
  },
  "apps/server/src/host/agents:agentQuestionsNow": {
    "apps/server/src/host/agents/action-log.ts": 1,
    "apps/server/src/host/agents/registered-agents.ts": 3,
  },
  "apps/server/src/host/cards:agentQuestionsNow": {
    "apps/server/src/host/cards/answer-result.ts": 1,
    "apps/server/src/host/cards/answer-undo.ts": 1,
    "apps/server/src/host/cards/decision-push.ts": 2,
    "apps/server/src/host/cards/done-seen.ts": 4,
    "apps/server/src/host/cards/draft-files.ts": 1,
    "apps/server/src/host/cards/life-thread.ts": 1,
  },
  "apps/server/src/host/matters:readLedger": {
    "apps/server/src/host/matters/correct-matter.ts": 1,
  },
  "apps/server/src/host/messaging:agentQuestionsNow": {
    "apps/server/src/host/messaging/chat-changes.ts": 1,
    "apps/server/src/host/messaging/chat-fold.ts": 1,
    "apps/server/src/host/messaging/quick-suggestions.ts": 1,
  },
  "apps/server/src/host/night:observationsNow": {
    "apps/server/src/host/night/nightly.ts": 1,
  },
  "apps/server/src/host/night:readLedger": {
    "apps/server/src/host/night/nightly.ts": 1,
  },
  "apps/server/src/host/outputs:agentQuestionsNow": {
    "apps/server/src/host/outputs/spending.ts": 1,
  },
  "apps/server/src/host/settings:readLedger": {
    "apps/server/src/host/settings/settings-gate.ts": 1,
  },
  "apps/server/src/host/status:readLedger": {
    "apps/server/src/host/status/snapshot.ts": 1,
  },
  "apps/server/src/host/watcher:agentQuestionsNow": {
    "apps/server/src/host/watcher/style-refresh.ts": 1,
  },
  "apps/server/src/memory/decisions:agentQuestionsNow": {
    "apps/server/src/memory/decisions/agent-questions.ts": 5,
    "apps/server/src/memory/decisions/answer-agent-question.ts": 2,
  },
  "apps/server/src/memory/episodes:readEpisodes": {
    "apps/server/src/memory/episodes/read-episodes.ts": 1,
  },
  "apps/server/src/memory/observations:readObservations": {
    "apps/server/src/memory/observations/observations-now.ts": 1,
  },
  "apps/voice/apps/server/src/intelligence:voice-unfiltered-all": {
    "apps/voice/apps/server/src/intelligence/voices-input.ts": 1,
  },
  "apps/voice/apps/server/src/naming:voice-unfiltered-all": {
    "apps/voice/apps/server/src/naming/naming-clips.ts": 1,
    "apps/voice/apps/server/src/naming/naming-queue.ts": 3,
    "apps/voice/apps/server/src/naming/voice-map.ts": 1,
  },
  "apps/voice/apps/server/src/reads:voice-unfiltered-all": {
    "apps/voice/apps/server/src/reads/feed.ts": 1,
  },
  "apps/voice/apps/server/src/speakers:voice-unfiltered-all": {
    "apps/voice/apps/server/src/speakers/assignments.ts": 1,
    "apps/voice/apps/server/src/speakers/profiles.ts": 2,
    "apps/voice/apps/server/src/speakers/recognize-fixture.ts": 2,
  },
  "apps/voice/apps/server/src/transcribe:voice-unfiltered-all": {
    "apps/voice/apps/server/src/transcribe/vocabulary.ts": 2,
  },
};
const EPOCH_BASELINE: Record<string, number> = {
  "apps/server/src/host/messaging/chat-fold.ts": 1,
  "apps/server/src/host/messaging/chat-page.ts": 1,
  "apps/server/src/host/night/nightly.ts": 2,
  "apps/server/src/host/night/processing-steps.ts": 1,
  "apps/server/src/host/watcher/watch.ts": 2,
  "apps/server/src/memory/people/read-people.ts": 1,
  "apps/server/src/memory/units/historical-zones.ts": 1,
  "apps/server/src/sources/phone.ts": 1,
  "apps/voice/apps/server/src/mac/mac-socket.ts": 1,
  "apps/voice/apps/server/src/testing.ts": 2,
  "apps/voice/apps/server/src/transcribe/job-bench.ts": 2,
};

test("architecture-whole-read-ratchet: no new caller or whole-history call per folder", () => {
  const found: typeof BASELINE = {};
  const epochs: typeof EPOCH_BASELINE = {};
  for (const { file, source } of readGateCode([
    "apps/server/src",
    "apps/voice/apps/server/src",
  ])) {
    if (isExempt("whole-reads", file)) {
      continue;
    }
    const { calls, epoch } = wholeReadsOf(source, file);
    if (epoch) {
      epochs[file] = epoch;
    }
    for (const call of calls) {
      const key = `${dirname(file)}:${call}`;
      found[key] ??= {};
      const callers = found[key];
      callers[file] = (callers[file] ?? 0) + 1;
    }
  }
  expect(found).toEqual(BASELINE);
  expect(epochs).toEqual(EPOCH_BASELINE);
});

test("architecture-whole-read-ratchet: every epoch constructor counts regardless of callee or binding", () => {
  expect(
    wholeReadsOf(`// new Date(0)
    const [since] = [new Date(0)]; renamedReader(since);
    source.read(new Date(0)); new Date(100);`)
  ).toEqual({ calls: [], epoch: 2 });
  expect(
    wholeReadsOf(`import { readObservations as r } from './memory';
    r(); readUnits(); readLedger(); episodesWhere(() => true);`)
  ).toEqual({
    calls: ["episodesWhere", "readLedger", "readObservations", "readUnits"],
    epoch: 0,
  });
  expect(
    wholeReadsOf(
      "const q = db.select().from(table); q.all(); db.select().from(table).where(p).all();",
      "apps/voice/code.ts"
    )
  ).toEqual({ calls: ["voice-unfiltered-all"], epoch: 0 });
  // Required-bound indexed readers called without their required bound count as whole reads.
  expect(
    wholeReadsOf(
      "readPastEvents(now); readEpisodesOverlapping(range); readObservationsInRange(people); readLedgerNearDay(); readAgentQuestionById();"
    )
  ).toEqual({
    calls: [
      "readAgentQuestionById",
      "readEpisodesOverlapping",
      "readLedgerNearDay",
      "readObservationsInRange",
      "readPastEvents",
    ],
    epoch: 0,
  });
});
