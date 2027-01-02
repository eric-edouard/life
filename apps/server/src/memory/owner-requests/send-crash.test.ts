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
import * as hostLease from "../../core/host-lease";
import * as files from "../../core/jsonl";
import { refusalOfWords } from "../../core/refused";
import { source } from "../../test-data/draft-sources";
import type { MessageDraft, StoredDraft } from "../asks/draft";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import * as sourcesModule from "../units/sources";
import type { AnsweredSend } from "./owner-request-send";
import type {
  Answered,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

// A crash at each step of a card's send (requests.server.send-once): the started line is written before the send and
// its outcome after; a crash between leaves the send unknown ("may have gone") and nothing ever sends it again. The
// crash is the process dying at one append (`appendJsonl` throws), the send itself the injected `deliver`.

/** Thrown where the process dies. */
class Crash extends Error {}

const NOW = new Date("2026-11-18T09:00:00.000Z");
/** Well past every send limit and grace. */
const LATER = new Date(NOW.getTime() + HOUR);

const readChat = (d: MessageDraft): Promise<StoredDraft> => {
  const { files: _files, ...rest } = d;
  return Promise.resolve({ ...rest, chat: d.to, to: "Mai Tran" });
};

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
  return spyOn(files, "appendJsonl").mockImplementation(
    (path, schema, rows) => {
      if (
        path === OWNER_REQUESTS &&
        rows.some(
          (r) =>
            typeof r === "object" &&
            r !== null &&
            "kind" in r &&
            r.kind === kind
        )
      ) {
        throw new Crash(`crashed writing ${kind}`);
      }
      return real(path, schema, rows);
    }
  );
};

/** His Send, the process dying where `crash` says; `sends` counts what `deliver` handed off. */
async function sendAndCrash(
  crash: string | undefined,
  deliver: (onHanded: () => void) => Promise<string[]>
) {
  const { id } = await submitRequestForOwner();
  let sends = 0;
  const spy =
    typeof crash === "string" && crash !== "" ? crashAt(crash) : undefined;
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: async (_d, _txn, steps) => {
      await steps.beforeHandOff?.();
      sends += 1;
      return await deliver(() => steps.onStep?.("handed"));
    },
    now: NOW,
    via: "connector",
  }).catch((e: unknown) => {
    if (!(e instanceof Crash)) {
      throw e;
    }
  });
  spy?.mockRestore();
  const card = agentQuestionsNow(LATER).find((d) => d.id === id);
  return { card, sends: () => sends };
}

let sources: { mockRestore: () => void };
beforeEach(() => {
  setSystemTime(NOW);
  rmSync(OWNER_REQUESTS, { force: true });
  sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([
    source("whatsapp", []),
  ]);
});
afterEach(() => {
  setSystemTime();
  sources.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("send-crash-after-answer-before-started: nothing was handed off, nothing ever sends it, and past the limit it reopens as not sent", async () => {
  const { card, sends } = await sendAndCrash("send-started", () =>
    Promise.resolve(["$ev"])
  );
  expect(sends()).toBe(0);
  expect(card?.state).toBe("open");
  expect(card?.sendStarted).toBeUndefined();
  expect(card?.send).toBeUndefined();
  // Since #6436 writes `send-started` right before hand-off, a crash before it means nothing left: past the limit
  // the fold voids the answer as `not sent:` so the draft stays open and never sends on its own.
  expect(card?.notSent?.error).toContain("not sent:");
});

test("send-crash-after-started-may-have-gone: started, crash before its outcome: may have gone, never sent again", async () => {
  const { card, sends } = await sendAndCrash("send-failed", () =>
    Promise.reject(new Error("the bridge dropped"))
  );
  expect(sends()).toBe(1);
  expect(card?.sendStarted).toBeDefined();
  expect(card?.send?.kind).toBe("send-failed");
  expect(
    refusalOfWords(card?.send?.kind === "send-failed" ? card.send.error : "")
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
    refusalOfWords(card?.send?.kind === "send-failed" ? card.send.error : "")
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
  const send = (_d: AnsweredSend) => undefined;
  const checkShape = (
    card: Omit<SubmittedRequestForOwner, "state"> & { draft: StoredDraft },
    answer: Answered
  ) => {
    // @ts-expect-error a card with no answer of his is no send
    send(card);
    // @ts-expect-error words are no card
    send({ text: "hi" });
    send({ ...card, answer });
  };
  expect(typeof checkShape).toBe("function");
});

test("host takeover during readySend before beforeHandOff stops the send before send-started", async () => {
  const { id } = await submitRequestForOwner();
  let handed = false;
  let takeover = false;
  const leaseSpy = spyOn(hostLease, "checkHostTakeover").mockImplementation(
    () => (takeover ? { reason: "parked", stopped: true } : { stopped: false })
  );
  try {
    await answerSubmittedRequest(id, ["send"], undefined, {
      deliver: async (_d, _txn, steps) => {
        // Another computer takes over Life while `readySend` runs, before `beforeHandOff`.
        takeover = true;
        await steps.beforeHandOff?.();
        handed = true;
        return ["$ev_should_never_send"];
      },
      now: NOW,
      via: "connector",
    });
  } finally {
    leaseSpy.mockRestore();
  }
  expect(handed).toBe(false);
  const card = agentQuestionsNow(NOW).find((d) => d.id === id);
  expect(card?.state).toBe("open");
  expect(card?.sendStarted).toBeUndefined();
  expect(card?.notSent?.error).toBe(
    "not sent: Another computer took over Life."
  );
});
