import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";
import type { AutomationAct } from "../../core/imessage-automation";
import {
  AUTOMATION_ACTS,
  automationBuildNow,
  changeImessageAutomation,
} from "../../core/imessage-automation";
import { releasePath, takeOwned } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone, refusalKindOf } from "../../core/refused";
import { messageIdOf, textFromAttributedBody, toAppleNs } from "./imessage";
import type { Options } from "./imessage-app";
import { CONFIRM_MS, messagesApp } from "./imessage-app";
import type { Refusals } from "./imessage-app-automation";
import { DONE, installImessageCli } from "./imessage-app-automation";

/** How many confirmation windows the live test waits for its first message after `may have gone`: two minutes. */
const LATE_CONFIRMS = 6;
/** The text of every message the live test sends: its reply and edit start with it, its tapbacks quote it. */
export const AUTOMATION_TEST_TEXT = "Life automation check";

/** Each act the live test tried: proven, or why not. */
export type AutomationProof = { act: AutomationAct; why?: string }[];

/** Held while the live test runs, by whichever process runs it (the app, or the Mac step's `life imessage-automation check`). */
const AUTOMATION_CHECK_LOCK = join(LIFE_STATE_DIR, "imessage-automation.lock");

/**
 * iMessage automation's live test, run only on his tap (the Mac's setup step): in his note-to-self chat (the iMessage
 * 1:1 chat whose `chat_identifier` is one of `handles`, his own), it sends `AUTOMATION_TEST_TEXT`, reacts and unreacts,
 * replies, edits, unsends both, marks the chat read and reads its typing, each read back from chat.db. Every row it
 * makes is recorded in `testRows` as it is read, before the next act, so memory never reads it as his; then the acts
 * that passed are written for this build (none passed: the proof stays as it was, so a stale one still asks again).
 * One test at a time on this Mac: a second throws at once, before it returns. iMessage carries these through Apple: his tap is what
 * sends them.
 */
export function proveAutomation(
  handles: readonly string[],
  o: Options & { install?: () => Promise<void> } = {}
): Promise<AutomationProof> {
  mkdirSync(LIFE_STATE_DIR, { recursive: true });
  const owner = takeOwned(AUTOMATION_CHECK_LOCK);
  if (owner === null) {
    throw notDone("a check of Messages is already running");
  }
  return testAutomation(handles, o).finally(() => {
    releasePath(AUTOMATION_CHECK_LOCK, owner);
  });
}

async function testAutomation(
  handles: readonly string[],
  o: Options & { install?: () => Promise<void> }
): Promise<AutomationProof> {
  const m = messagesApp(o);
  const chat = m.read((db) =>
    db
      .query<{ guid: string }, [string]>(
        `select guid from chat where style = 45 and guid is not null
           and chat_identifier in (select value from json_each(?)) order by (service_name = 'iMessage') desc limit 1`
      )
      .get(JSON.stringify(handles.map((h) => h.toLowerCase())))
  )?.guid;
  if (chat === undefined || chat === "") {
    throw notDone("Messages has no chat with yourself yet");
  }
  if (await m.isInFront()) {
    throw notDone("Messages is in use");
  }
  await (o.install ?? installImessageCli)();
  const from = toAppleNs(clock());
  const all: Refusals = { ...DONE, acts: AUTOMATION_ACTS };
  let message: string | null = null;
  /**
   * Every row in the chat since the test began that is the test's own, recorded: its text (or, `text` empty as on
   * current macOS, its `attributedBody`'s; a received copy of a note to himself included), or a tapback or reply on its
   * message.
   */
  const keep = () => {
    const rows = m.read((db) =>
      db
        .query<
          {
            attributedBody: Uint8Array | null;
            guid: string;
            linked: number;
            text: string | null;
          },
          [string, bigint, string | null]
        >(
          `select m.guid, m.text, m.attributedBody, (m.guid = ?3 or m.associated_message_guid like '%' || ?3
                  or m.thread_originator_guid = ?3) as linked
             from message m join chat_message_join j on j.message_id = m.ROWID
             join chat c on c.ROWID = j.chat_id
            where c.guid = ?1 and m.date >= ?2`
        )
        .all(chat, from, message)
    );
    changeImessageAutomation({
      testRows: rows
        .filter(
          (r) =>
            r.linked !== 0 ||
            (r.text !== null && r.text !== ""
              ? r.text
              : textFromAttributedBody(r.attributedBody)
            ).includes(AUTOMATION_TEST_TEXT)
        )
        .map((r) => messageIdOf(r.guid)),
    });
  };
  try {
    message = await m.tell(chat, { text: AUTOMATION_TEST_TEXT });
  } catch (e) {
    // `may have gone`: it can still land; waited for a while longer, recorded and unsent, so it never reads as his.
    // ponytail: a row Messages writes past this window is missed; a test row read at import is the upgrade.
    message =
      refusalKindOf(e) === "may_have_gone"
        ? await m
            .confirmed(
              chat,
              from,
              { text: AUTOMATION_TEST_TEXT },
              performance.now() + LATE_CONFIRMS * (o.confirmMs ?? CONFIRM_MS)
            )
            .catch(() => null)
        : null;
    keep();
    if (message !== null && message !== "") {
      try {
        await m.retract(chat, message, all);
      } catch {
        // Best-effort cleanup before rethrowing the original send error.
      }
    }
    throw e;
  }
  keep();
  const proof: AutomationProof = [];
  const step = async (act: AutomationAct, run: () => Promise<unknown>) => {
    try {
      await run();
      proof.push({ act });
    } catch (e) {
      proof.push({ act, why: e instanceof Error ? e.message : String(e) });
    } finally {
      keep();
    }
  };
  let replied: string | undefined;
  await step("reaction", async () => {
    await m.tapback("react", chat, message, "❤️", all);
    keep();
    await m.tapback("unreact", chat, message, "❤️", all);
  });
  await step("reply", async () => {
    replied = await m.reply(
      chat,
      message,
      `${AUTOMATION_TEST_TEXT}: a reply`,
      all
    );
  });
  await step("edit", () =>
    m.replaceText(chat, message, `${AUTOMATION_TEST_TEXT}: edited`, all)
  );
  await step("unsend", async () => {
    if (replied !== undefined && replied !== "") {
      await m.retract(chat, replied, all);
    }
    await m.retract(chat, message, all);
  });
  await step("read", () => m.markChatRead(chat, all));
  await step("typing", () => m.isTyping(chat, all));
  const acts = proof.flatMap((p) =>
    p.why !== undefined && p.why !== "" ? [] : [p.act]
  );
  if (acts.length > 0) {
    changeImessageAutomation({ acts, provenFor: automationBuildNow() });
  }
  return proof;
}
