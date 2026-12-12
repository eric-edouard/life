import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { DAY, HOUR } from "../../core/clock";
// biome-ignore lint/performance/noNamespaceImport: the test crashes the process at one append
import * as files from "../../core/jsonl";
import { refusalOfWords } from "../../core/refused";
import { source } from "../../test-data/draft-sources";
import type { MessageDraft, StoredDraft } from "../asks/draft";
// biome-ignore lint/performance/noNamespaceImport: a test stands in for the sources Life reads
import * as sourcesModule from "../units/sources";
import { answerSubmittedRequest } from "./answer-submitted-request";
import type { AnsweredSend } from "./owner-request-send";
import { submitOwnerRequest } from "./submit-owner-request";
import type {
  Answered,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import { DECISIONS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

// A crash at each step of a card's send (decisions.server.send-once): the started line is written before the send and
// its outcome after; a crash between leaves the send unknown ("may have gone") and nothing ever sends it again. The
// crash is the process dying at one append (`appendJsonl` throws), the send itself the injected `deliver`.

/** Thrown where the process dies. */
class Crash extends Error {}

const NOW = new Date("2026-11-18T09:00:00.000Z");
/** Well past every send limit and grace. */
const LATER = new Date(NOW.getTime() + HOUR);

const readChat = (d: MessageDraft) =>
  Promise.resolve({ ...d, chat: d.to, to: "Mai Tran" } as StoredDraft);

const submitRequestForOwner = () =>
  submitOwnerRequest(
    "planner",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(NOW.getTime() + DAY).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Running late",
        to: "166@s.whatsapp.net",
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Tell Mai you are late?",
      title: "Answer Mai",
    },
    NOW,
    readChat
  );

/** The process dies at the first append of a `kind` line. */
const crashAt = (kind: string) => {
  const real = files.appendJsonl;
  return spyOn(files, "appendJsonl").mockImplementation(((
    path: string,
    schema: never,
    rows: { kind?: string }[]
  ) => {
    if (path === DECISIONS && rows.some((r) => r.kind === kind)) {
      throw new Crash(`crashed writing ${kind}`);
    }
    return real(path, schema, rows as never);
  }) as never);
};

/** His Send, the process dying where `crash` says; `sends` counts what `deliver` handed off. */
async function sendAndCrash(
  crash: string | undefined,
  deliver: (onHanded: () => void) => Promise<string[]>
) {
  const { id } = await submitRequestForOwner();
  let sends = 0;
  const spy = crash ? crashAt(crash) : undefined;
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: (_d, _txn, steps) => {
      sends += 1;
      return deliver(() => steps.onStep?.("handed"));
    },
    now: NOW,
    via: "connector",
  }).catch((e) => {
    if (!(e instanceof Crash)) {
      throw e;
    }
  });
  spy?.mockRestore();
  const card = agentQuestionsNow(LATER).find((d) => d.id === id);
  return { card, sends: () => sends };
}

let sources: ReturnType<typeof spyOn>;
beforeEach(() => {
  setSystemTime(NOW);
  rmSync(DECISIONS, { force: true });
  sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([
    source("whatsapp", []),
  ]);
});
afterEach(() => {
  setSystemTime();
  sources.mockRestore();
  rmSync(DECISIONS, { force: true });
});

test("send-crash-after-answer-before-started: his answer stands, nothing was handed off, nothing ever sends it", async () => {
  const { card, sends } = await sendAndCrash("send-started", () =>
    Promise.resolve(["$ev"])
  );
  expect(sends()).toBe(0);
  expect(card?.state).toBe("answered");
  expect(card?.sendStarted).toBeUndefined();
  // What the fold makes of it past the limit, pinned: the safe side, "may have gone" (it cannot know the turn never
  // came), so it is never sent again and he reads the chat before asking.
  expect(card?.send?.kind).toBe("send-failed");
  expect(
    refusalOfWords((card?.send as { error: string } | undefined)?.error ?? "")
  ).toBe("may_have_gone");
});

test("send-crash-after-started-may-have-gone: started, crash before its outcome: may have gone, never sent again", async () => {
  const { card, sends } = await sendAndCrash("send-failed", () =>
    Promise.reject(new Error("the bridge dropped"))
  );
  expect(sends()).toBe(1);
  expect(card?.sendStarted).toBeDefined();
  expect(card?.send?.kind).toBe("send-failed");
  expect(
    refusalOfWords((card?.send as { error: string } | undefined)?.error ?? "")
  ).toBe("may_have_gone");
  expect(card?.state).toBe("answered");
});

test("send-crash-after-handed-may-have-gone: handed to the network, crash before its outcome: may have gone, never sent again", async () => {
  const { card, sends } = await sendAndCrash("sent", (onHanded) => {
    onHanded();
    return Promise.resolve(["$ev"]);
  });
  expect(sends()).toBe(1);
  expect(card?.send?.kind).toBe("send-failed");
  expect(
    refusalOfWords((card?.send as { error: string } | undefined)?.error ?? "")
  ).toBe("may_have_gone");
});

test("send-crash-after-outcome-sent: a crash after the outcome line leaves it sent, once", async () => {
  const { card, sends } = await sendAndCrash("never-written", () =>
    Promise.resolve(["$ev"])
  );
  expect(sends()).toBe(1);
  expect(card?.send?.kind).toBe("sent");
});

test("send-door-shape: the send entry takes only an answered card with its stored draft, never free text", () => {
  const card = {} as Omit<SubmittedRequestForOwner, "state"> & {
    draft: StoredDraft;
  };
  const send = (_d: AnsweredSend) => undefined;
  // @ts-expect-error a card with no answer of his is no send
  send(card);
  // @ts-expect-error words are no card
  send({ text: "hi" });
  send({ ...card, answer: {} as Answered });
});
