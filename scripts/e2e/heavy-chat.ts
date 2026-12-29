import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Deterministic generator for a heavy, realistic Life chat (made-up people only).
// Produces ~300 known cards of mixed kinds and states (with `remainderOf` and `replacedBy` chains,
// plus several open drafts), ~200 turns (including long markdown answers and `life:visual` blocks),
// and a matching E2E scenario with a paced streaming reply. Shared shape for iOS LifeE2E and Android.

export interface HeavyChatOptions {
  /** Number of known cards to include (default 300). */
  cards?: number;
  /** Number of conversation turns to include (default 200). */
  turns?: number;
}

const PEOPLE = [
  { handle: "+15550101", line: "A friend", name: "Ana", ref: "person:ana" },
  {
    handle: "+15550102",
    line: "Your partner on the Northwind work",
    name: "Ben",
    ref: "person:ben",
  },
  { handle: "+15550103", line: "A friend", name: "Lena", ref: "person:lena" },
  {
    handle: "+15550104",
    line: "Neighbour on Rue Haute",
    name: "Morgan",
    ref: "person:morgan",
  },
  { handle: "+15550105", line: "Plumber", name: "Paul", ref: "person:paul" },
  {
    handle: "+15550106",
    line: "Clinic receptionist",
    name: "Clara",
    ref: "person:clara",
  },
  {
    handle: "+15550107",
    line: "Design collaborator",
    name: "Theo",
    ref: "person:theo",
  },
  { handle: "+15550108", line: "A friend", name: "Nora", ref: "person:nora" },
] as const;

const CHANNELS = [
  { channel: "whatsapp", network: "WhatsApp" },
  { channel: "imessage", network: "iMessage" },
  { channel: "email", network: "Mail" },
] as const;

const TOPICS = [
  "bathroom tiles quote",
  "boiler inspection invoice",
  "Friday train tickets",
  "clinic appointment move",
  "Sunday lake photos",
  "Northwind sprint recap",
  "canal dinner reservation",
  "parcel pickup at the post office",
  "watch repair estimate",
  "roof gutter cleaning",
] as const;

const LONG_MARKDOWN = (i: number, person: string, topic: string): string =>
  [
    `### Update on ${topic} (#${i})`,
    "",
    `Here is where things stand with **${person}** after reviewing the notes from this week:`,
    "",
    "- **Confirmed:** the main schedule is locked in for Thursday morning at `10:30`.",
    "- **Pending:** two small items still wait on a reply before Friday afternoon.",
    "- **Cost check:** the revised estimate sits at **1,240 €**, down from the earlier draft.",
    "",
    "#### Next steps",
    "1. Confirm the delivery window so nobody misses the courier between four and six.",
    "2. Keep the receipts grouped under the house folder for the end-of-month tally.",
    "3. Send a short follow-up if nothing arrives by tomorrow noon.",
    "",
    "> Nothing urgent blocks today, and every earlier message is already archived.",
  ].join("\n");

const VISUAL_ANSWER = (i: number, topic: string): string => {
  const payload = JSON.stringify({
    fallback: `Timeline for ${topic}: step 1 logged Monday, step 2 confirmed Wednesday, wrap-up Friday.`,
    html: `<div class="stack"><h3>${topic} (#${i})</h3><p>Monday: initial quote received.</p><p>Wednesday: revised schedule confirmed.</p><p>Friday: final handoff at 17:00.</p></div>`,
    title: `Summary: ${topic}`,
  });
  return `Here is the timeline for ${topic}.\n\n\`\`\`life:visual\n${payload}\n\`\`\`\n\nEverything is on track for Friday.`;
};

const padRef = (n: number): string =>
  `dec_${String(n).padStart(12, "0")}`;

const isoAt = (baseMs: number, offsetMinutes: number): string =>
  new Date(baseMs + offsetMinutes * 60_000).toISOString();

const makeCard = ({
  at,
  index,
  isDraft,
  isOpen,
  remainderOf,
  replacedBy,
  state,
  stopped,
}: {
  at: string;
  index: number;
  isDraft: boolean;
  isOpen: boolean;
  remainderOf: string | null;
  replacedBy: string | null;
  state: "needs_you" | "settled" | "dismissed" | "later";
  stopped: boolean;
}): Record<string, unknown> => {
  const ref = padRef(index + 1);
  const person = PEOPLE[index % PEOPLE.length]!;
  const topic = TOPICS[index % TOPICS.length]!;
  const chan = CHANNELS[index % CHANNELS.length]!;
  const chat = `${100 + (index % PEOPLE.length)}@s.whatsapp.net`;

  const draft = isDraft
    ? {
        bubbles: [
          `Hi ${person.name}, quick note about the ${topic}.`,
          "Does Thursday afternoon still work on your end?",
        ],
        channel: chan.channel,
        chat,
        recent: [
          {
            at,
            sender: { kind: "person", name: person.name, ref: person.ref },
            text: `Any update on the ${topic}?`,
          },
        ],
        to: person.name,
      }
    : null;

  const options = isDraft
    ? [
        { id: "send", label: `Send to ${person.name}`, outgoing: true, takes: null },
        { discards: true, id: "discard", label: "Don’t send", takes: null },
        { id: "wait", label: "Later", role: "put-off", takes: null },
      ]
    : [
        { doneLabel: "Confirmed", id: "confirm", label: "Confirm", outgoing: false, takes: null },
        { id: "other", label: "Not now", outgoing: false, takes: null },
      ];

  const requestForOwner: Record<string, unknown> = {
    about: [],
    agent: null,
    ask: null,
    asker: "planner",
    at,
    cardVersion: String(index + 1).padStart(16, "0"),
    changed: null,
    clips: [],
    context: isDraft ? null : `Prepared from your recent notes about ${topic} with ${person.name}.`,
    deadline: null,
    doneSeen: null,
    doneSeenBy: "tap",
    draft,
    edits: isDraft ? ["Shorter"] : [],
    gathered: null,
    group: "agent question",
    isPlan: false,
    isWaitingOnOwner: isOpen && state === "needs_you",
    kind: "agent question",
    likelyPeople: [
      {
        kind: "person",
        line: person.line,
        name: person.name,
        picture: null,
        ref: person.ref,
      },
    ],
    links: [],
    needs: [],
    notSent: null,
    onMatters: [],
    onSilence: "wait",
    options,
    plan: null,
    pushId: `push-${ref}`,
    question: isDraft
      ? `Send ${person.name} the message about ${topic}?`
      : `Confirm ${topic} with ${person.name}?`,
    recommended: isDraft ? "send" : "confirm",
    ref,
    replaces: null,
    title: isDraft ? `Reply to ${person.name}: ${topic}` : `${topic} (${person.name})`,
  };

  if (isDraft) {
    requestForOwner.networkIdentity = {
      chat,
      handle: person.handle,
      network: chan.network,
      newest: null,
      openUrl: `https://example.test/chat/${index}`,
      party: { kind: "person", name: person.name, ref: person.ref },
      shownName: person.name,
    };
  }
  if (remainderOf !== null) {
    requestForOwner.remainderOf = remainderOf;
  }
  if (replacedBy !== null) {
    requestForOwner.replacedBy = replacedBy;
  }
  if (state === "settled") {
    requestForOwner.answer = {
      at,
      note: null,
      options: [isDraft ? "send" : "confirm"],
    };
  }
  if (stopped) {
    requestForOwner.stopped = {
      of: 4,
      sent: 2,
      why: `${person.name} wrote since`,
    };
  }

  return {
    at,
    isOpen,
    kind: "ask",
    later: state === "later" ? isoAt(Date.parse(at), 180) : null,
    ref,
    requestForOwner,
    state,
  };
};

/** Generates a deterministic heavy `read_life_conversation` payload. */
export function buildHeavyConversation(
  opts: HeavyChatOptions = {}
): Record<string, unknown> {
  const cardCount = opts.cards ?? 300;
  const turnCount = opts.turns ?? 200;
  // Base clock ends just before the E2E clock (2026-11-18T10:00:00Z).
  const endMs = Date.parse("2026-11-18T09:50:00.000Z");
  const totalItems = cardCount + turnCount;
  const startMs = endMs - totalItems * 12 * 60_000;

  const cards: Record<string, unknown>[] = [];
  for (let i = 0; i < cardCount; i += 1) {
    const at = isoAt(startMs, i * 12);
    // Keep the last 18 cards open (including 8 open drafts) so the bottom of the thread is rich;
    // sprinkle remainderOf chains (every 15th card) and replacedBy chains (every 12th card).
    const isNearBottom = i >= cardCount - 18;
    const isRemainderChild = i > 0 && i % 15 === 1;
    const isStoppedParent = i % 15 === 0 && i + 1 < cardCount;
    const isReplacedParent = !isStoppedParent && !isRemainderChild && i % 12 === 4 && i + 1 < cardCount;
    const isDraft =
      isStoppedParent ||
      isRemainderChild ||
      (isNearBottom && i % 2 === 0) ||
      i % 5 === 0;

    let state: "needs_you" | "settled" | "dismissed" | "later";
    let isOpen: boolean;
    if (isStoppedParent) {
      state = "settled";
      isOpen = false;
    } else if (isNearBottom) {
      state = "needs_you";
      isOpen = true;
    } else if (isRemainderChild && i >= cardCount - 60) {
      state = "needs_you";
      isOpen = true;
    } else if (i % 7 === 0) {
      state = "later";
      isOpen = true;
    } else if (i % 11 === 0) {
      state = "dismissed";
      isOpen = false;
    } else {
      state = "settled";
      isOpen = false;
    }

    cards.push(
      makeCard({
        at,
        index: i,
        isDraft,
        isOpen,
        remainderOf: isRemainderChild ? padRef(i) : null,
        replacedBy: isReplacedParent ? padRef(i + 2) : null,
        state,
        stopped: isStoppedParent,
      })
    );
  }

  const turns: Record<string, unknown>[] = [];
  for (let t = 0; t < turnCount; t += 1) {
    const at = isoAt(startMs, (cardCount + t) * 12);
    const person = PEOPLE[t % PEOPLE.length]!;
    const topic = TOPICS[t % TOPICS.length]!;
    const isVisual = t >= turnCount - 24 && t % 6 === 0; // 4 visuals near the bottom
    const isLong = !isVisual && t % 3 === 0;

    // Attach 1-2 card refs on recent turns so TurnView renders inline card rows as well.
    const refs: string[] = [];
    if (t >= turnCount - 16 && t % 2 === 0) {
      const cardIdx = Math.max(0, cardCount - 18 + (t - (turnCount - 16)));
      if (cardIdx < cardCount) {
        refs.push(padRef(cardIdx + 1));
      }
    }

    let answer: string;
    if (isVisual) {
      answer = VISUAL_ANSWER(t + 1, topic);
    } else if (isLong) {
      answer = LONG_MARKDOWN(t + 1, person.name, topic);
    } else {
      answer = `${person.name} confirmed the ${topic} for Thursday at 10:30. Nothing else is needed right now.`;
    }
    if (refs.length > 0) {
      answer += `\n\n\`\`\`life:items\n${JSON.stringify(refs)}\n\`\`\``;
    }

    turns.push({
      answer,
      answeredAt: at,
      at,
      error: null,
      files: [],
      follows: null,
      handed: [],
      id: 1000 + t,
      kind: "entry",
      reactions: [],
      refs,
      timeZone: "UTC",
      words: `What is the latest with ${person.name} on the ${topic}?`,
    });
  }

  // Interleave cards and turns chronologically so scrolling up traverses a realistic mix.
  const items: Record<string, unknown>[] = [];
  let ci = 0;
  let ti = 0;
  while (ci < cards.length || ti < turns.length) {
    if (ci < cards.length && (ti >= turns.length || ci * turnCount <= ti * cardCount)) {
      items.push(cards[ci]!);
      ci += 1;
    } else {
      items.push(turns[ti]!);
      ti += 1;
    }
  }

  // Re-stamp timestamps monotonically so chronological ordering is exact.
  for (let k = 0; k < items.length; k += 1) {
    const ts = isoAt(startMs, k * 12);
    items[k]!.at = ts;
    if (items[k]!.kind === "entry") {
      items[k]!.answeredAt = ts;
    }
  }

  return {
    deleted: [],
    earlier: null,
    items,
    version: "heavy-chat-1",
  };
}

/** Generates the E2E scenario JSON referencing `e2e/heavy_chat.json` with a paced streamed reply. */
export function buildHeavyScenario(): Record<string, unknown> {
  return {
    answers: [],
    items: [],
    name: "Heavy chat speed check (300 cards, 200 turns, visuals, drafts)",
    origins: { a: "ABC234" },
    pace: 0.06,
    steps: [
      {
        reads: {
          read_life_conversation: "e2e/heavy_chat.json",
        },
      },
    ],
    text: [
      "### Weekly summary",
      "",
      "Monday stays light with one morning call and time to wrap up the notes from last week.",
      "",
      "- **Tuesday:** clinic visit at ten and lunch with Morgan near the station.",
      "- **Wednesday:** long afternoon at the workshop; leave early for road works.",
      "- **Thursday:** open for paperwork and the bank call.",
      "- **Friday:** six o'clock train, tickets booked, parcel pickup before five.",
      "",
      "Everything else can wait until next week. Weekly summary complete.",
    ].join("\n"),
  };
}

/**
 * Materializes the generated heavy chat and scenario into `outDir`, returning the paths to pass
 * as `-e2eScenario` and `-e2eFixtures`. Symlinks existing repo fixture subdirectories so any
 * secondary fixture reads still resolve.
 */
export function materializeHeavyChat(
  repoFixturesDir: string,
  outDir: string,
  opts: HeavyChatOptions = {}
): { fixturesDir: string; scenarioPath: string } {
  const fixturesDir = join(outDir, "fixtures");
  const e2eFixturesDir = join(fixturesDir, "e2e");
  mkdirSync(e2eFixturesDir, { recursive: true });
  for (const sub of ["wire", "design", "overview"]) {
    try {
      symlinkSync(join(repoFixturesDir, sub), join(fixturesDir, sub));
    } catch {
      // Already linked or absent in a minimal checkout.
    }
  }
  writeFileSync(
    join(e2eFixturesDir, "heavy_chat.json"),
    JSON.stringify(buildHeavyConversation(opts))
  );
  const scenarioPath = join(outDir, "heavy_scenario.json");
  writeFileSync(scenarioPath, JSON.stringify(buildHeavyScenario(), null, 2));
  return { fixturesDir, scenarioPath };
}
