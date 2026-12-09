import { expect, test } from "bun:test";
import { dirname } from "node:path";
import {
  calledOf,
  codeNameOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";

const WHOLE = new Set([
  "readObservations",
  "readEpisodes",
  "observationsNow",
  "agentQuestionsNow",
]);
function isWholeCall(name: string, args: unknown[]) {
  return (
    WHOLE.has(name) ||
    ((name === "readUnits" || name === "readLedger") && args.length === 0) ||
    (name === "episodesWhere" && nodeOf(nodeOf(args[0])?.body)?.value === true)
  );
}

function callNameOf(
  value: unknown,
  bindings: Map<string, unknown>,
  aliases: Map<string, string>,
  seen = new Set<string>()
): string {
  const name = calledOf(value);
  if (nodeOf(value)?.type !== "Identifier" || seen.has(name)) {
    return name;
  }
  seen.add(name);
  const binding = nodeOf(bindings.get(name));
  return binding &&
    (binding.type === "Identifier" || binding.type === "MemberExpression")
    ? callNameOf(binding, bindings, aliases, seen)
    : (aliases.get(name) ?? name);
}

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
    if (
      nodeOf(node.id)?.type === "ArrayPattern" &&
      nodeOf(node.init)?.type === "ArrayExpression"
    ) {
      const names = nodeOf(node.id)?.elements as unknown[];
      const values = nodeOf(node.init)?.elements as unknown[];
      names.forEach((name, index) => {
        bindings.set(codeNameOf(name), values[index]);
      });
    } else {
      bindings.set(codeNameOf(node.id), node.init);
    }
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
    const name = callNameOf(n.callee, bindings, aliases);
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
  "apps/server/src/host:agentQuestionsNow": {
    "apps/server/src/host/action-log.ts": 1,
    "apps/server/src/host/answer-result.ts": 3,
    "apps/server/src/host/answer-undo.ts": 1,
    "apps/server/src/host/chat-changes.ts": 1,
    "apps/server/src/host/chat-fold.ts": 1,
    "apps/server/src/host/decision-push.ts": 2,
    "apps/server/src/host/done-seen.ts": 4,
    "apps/server/src/host/draft-files.ts": 1,
    "apps/server/src/host/life-thread.ts": 1,
    "apps/server/src/host/quick-suggestions.ts": 1,
    "apps/server/src/host/registered-agents.ts": 3,
    "apps/server/src/host/spending.ts": 1,
    "apps/server/src/host/style-refresh.ts": 1,
  },
  "apps/server/src/host:observationsNow": {
    "apps/server/src/host/nightly.ts": 1,
  },
  "apps/server/src/host:readLedger": {
    "apps/server/src/host/action-log.ts": 1,
    "apps/server/src/host/change-todo-item.ts": 5,
    "apps/server/src/host/correct-matter.ts": 1,
    "apps/server/src/host/nightly.ts": 1,
    "apps/server/src/host/settings-gate.ts": 1,
    "apps/server/src/host/todo-list-read.ts": 1,
  },
  "apps/server/src/host/status:readLedger": {
    "apps/server/src/host/status/snapshot.ts": 1,
  },
  "apps/server/src/memory:agentQuestionsNow": {
    "apps/server/src/memory/answered-himself.ts": 1,
    "apps/server/src/memory/delete-from-memory.ts": 1,
    "apps/server/src/memory/deletion-targets.ts": 1,
    "apps/server/src/memory/hand-edit.ts": 1,
    "apps/server/src/memory/later-time.ts": 1,
    "apps/server/src/memory/payment-slip.ts": 1,
  },
  "apps/server/src/memory:episodesWhere": {
    "apps/server/src/memory/index-writer.ts": 1,
    "apps/server/src/memory/read-day.ts": 1,
    "apps/server/src/memory/search.ts": 1,
  },
  "apps/server/src/memory:observationsNow": {
    "apps/server/src/memory/appointments.ts": 1,
    "apps/server/src/memory/doubts.ts": 1,
    "apps/server/src/memory/extract.ts": 1,
    "apps/server/src/memory/index-writer.ts": 1,
    "apps/server/src/memory/naming-day.ts": 1,
    "apps/server/src/memory/pages.ts": 1,
  },
  "apps/server/src/memory:readEpisodes": {
    "apps/server/src/memory/deletion-targets.ts": 1,
    "apps/server/src/memory/doubts.ts": 1,
    "apps/server/src/memory/episodes.ts": 1,
    "apps/server/src/memory/extract.ts": 1,
    "apps/server/src/memory/memory-files.ts": 1,
    "apps/server/src/memory/past-events.ts": 1,
    "apps/server/src/memory/situations.ts": 1,
  },
  "apps/server/src/memory:readLedger": {
    "apps/server/src/memory/delete-from-memory.ts": 1,
    "apps/server/src/memory/memory-files.ts": 2,
    "apps/server/src/memory/read-day.ts": 1,
  },
  "apps/server/src/memory:readObservations": {
    "apps/server/src/memory/delete-from-memory.ts": 1,
    "apps/server/src/memory/deletion-targets.ts": 1,
    "apps/server/src/memory/who.ts": 1,
  },
  "apps/server/src/memory:readUnits": {
    "apps/server/src/memory/index-writer.ts": 1,
  },
  "apps/server/src/memory/decisions:agentQuestionsNow": {
    "apps/server/src/memory/decisions/agent-questions.ts": 5,
    "apps/server/src/memory/decisions/answer-agent-question.ts": 2,
    "apps/server/src/memory/decisions/decisions.ts": 1,
  },
  "apps/server/src/personal:readUnits": {
    "apps/server/src/personal/personas.ts": 1,
  },
  "apps/voice/apps/server/src:voice-unfiltered-all": {
    "apps/voice/apps/server/src/feed.ts": 1,
    "apps/voice/apps/server/src/naming-clips.ts": 1,
    "apps/voice/apps/server/src/naming-queue.ts": 3,
    "apps/voice/apps/server/src/vocabulary.ts": 2,
    "apps/voice/apps/server/src/voice-map.ts": 1,
    "apps/voice/apps/server/src/voices-input.ts": 1,
  },
  "apps/voice/apps/server/src/speakers:voice-unfiltered-all": {
    "apps/voice/apps/server/src/speakers/assignments.ts": 1,
    "apps/voice/apps/server/src/speakers/profiles.ts": 2,
    "apps/voice/apps/server/src/speakers/recognize-fixture.ts": 2,
  },
};
const EPOCH_BASELINE: Record<string, number> = {
  "apps/server/src/host/chat-fold.ts": 1,
  "apps/server/src/host/chat-page.ts": 1,
  "apps/server/src/host/command.ts": 5,
  "apps/server/src/host/nightly.ts": 2,
  "apps/server/src/host/watch.ts": 2,
  "apps/server/src/memory/historical-zones.ts": 1,
  "apps/server/src/memory/who.ts": 1,
  "apps/server/src/personal/personas.ts": 1,
  "apps/voice/apps/server/src/job-bench.ts": 2,
  "apps/voice/apps/server/src/mac-socket.ts": 1,
  "apps/voice/apps/server/src/testing.ts": 2,
};

test("architecture-whole-read-ratchet: no new caller or whole-history call per folder", () => {
  const found: typeof BASELINE = {};
  const epochs: typeof EPOCH_BASELINE = {};
  for (const { file, source } of readGateCode([
    "apps/server/src",
    "apps/voice/apps/server/src",
  ])) {
    if (file.startsWith("apps/server/src/memory/matters/")) {
      continue; // #2881 owns this inventory until its close.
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
});
