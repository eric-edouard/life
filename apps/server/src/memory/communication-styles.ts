import { z } from "zod";
import { clock } from "../core/clock";
import { newestWithin } from "../core/lists";
import {
  type CommunicationStyle,
  CommunicationStyleLine,
} from "../records/communication-style";
import type { SourceEvent } from "../records/source";
import { directChats, pagedNow, type WithPeople } from "./closeness";
import {
  chatOfRef,
  chatStyleSampleOf,
  communicationStylePath,
  hasWritingFor,
  hasWritingOf,
  mailStyleSampleOf,
  messagingOfSource,
  REBUILD_AFTER,
  readStyleOf,
  type StyleSample,
  type StyleSampleMessage,
  type StyleWant,
  sentDraftsOf,
  styleSampleOf,
} from "./communication-style-read";
import { agentQuestionsNow } from "./decisions/agent-questions";
import { meContext } from "./model-context";
import { foundQuotesAt } from "./quote-check";
import { OWNER } from "./read-truth";
import {
  begin,
  derivedRecordWriter,
  inBatches,
  inputsOf,
  isDue,
  readsOf,
  replyLines,
  type Step,
} from "./run";
import { readPeople } from "./who";
import { localTime } from "./zones";

// `bun life memory communication-styles`: how each person with a page writes to him and he to them (docs/architecture.md,
// "The pipeline"), for an agent drafting a message for him. One call per person reads their newest 1:1 chat messages and
// mails (the night's `readWithPeople`, never older), both ways, and writes the style whole when those changed and it is a
// week old. The one writer of `communication-styles/` (under the lock): the night, and `makeCommunicationStyle` for a
// style want (`host/style-refresh.ts`): a chat's own style, an address's, or a person's from the chat that wanted it.
// Reading one is `communication-style-read.ts`. Nothing is sent.

const COMMUNICATION_STYLE_PROMPT = "memory-communication-style.v3";
/** A chat's style (a group, a 1:1 with no paged person): how he writes in that chat. */
const CHAT_STYLE_PROMPT = "memory-chat-style.v1";
/** The most calls a night makes (the newest messages first): a first run over everyone spreads over nights. */
const STYLE_CALLS = 200;

/** The sample as the prompt reads it: `him` or `them` on each message. */
export const inputOf = (person: string, sample: StyleSample) => {
  const shown = (m: StyleSampleMessage) => ({
    at: localTime(m.at),
    source: m.source,
    text: m.text,
    who: m.fromMe ? "me" : "them",
  });
  return {
    chat: sample.chat.map(shown),
    mail: sample.mail.map(shown),
    person,
  };
};

const ReplyLine = z.object({
  kind: z.string().nullish(),
  quotes: z.array(z.string()).catch([]),
  source: z.string().nullish(),
  text: z.string(),
  writer: z.string(),
});

/**
 * The reply's lines, each quote kept only as words found in a chat message that writer sent in the sample (a mail's text
 * holds quoted history), with the message's time. A line of no known shape goes; a `source` not shown goes.
 */
export function styleLines(reply: unknown, sample: StyleSample) {
  const sources = new Set(
    [...sample.chat, ...sample.mail].map((m) => m.source)
  );
  return replyLines(reply, ReplyLine).flatMap((r) => {
    const quotes = foundQuotesAt(
      r.quotes,
      sample.chat.filter((m) => m.fromMe === (r.writer === "owner"))
    );
    const { kind, source, text, writer } = r;
    const l = CommunicationStyleLine.safeParse({
      kind: kind ?? null,
      quotes,
      text,
      writer,
      ...(source && sources.has(source as SourceEvent["source"]) && { source }),
    });
    return l.success ? [l.data] : [];
  });
}

/** Each paged person's sample, those with any 1:1 chat or mail only. */
export const communicationStyleTargetsOf = (
  paged: Set<string>,
  direct: Map<string, SourceEvent[]>,
  sent = new Set<string>()
) =>
  [...paged].flatMap((ref) => {
    const sample = styleSampleOf(
      ref === OWNER ? [] : (direct.get(ref) ?? []),
      sent
    );
    return hasWritingOf(sample) ? [{ ref, sample }] : [];
  });

export async function communicationStyles({ events, failed }: WithPeople) {
  const step = await begin("communication-style", "main", {
    prompt: COMMUNICATION_STYLE_PROMPT,
  });
  // A source that could not be read would look like they stopped writing there: nothing is written or removed.
  if (failed.length > 0) {
    return step.end({ unread: failed, written: 0 });
  }
  const people = await readPeople();
  const direct = directChats(events, people.resolve);
  const targets = communicationStyleTargetsOf(
    await pagedNow(people),
    direct,
    sentDraftsOf(agentQuestionsNow(clock(), { withTyped: true }))
  ).map((t) => {
    const input = inputOf(people.nameOf(t.ref), t.sample);
    return { ...t, input, inputs: inputsOf(COMMUNICATION_STYLE_PROMPT, input) };
  });
  const newest = (t: (typeof targets)[number]) =>
    [...t.sample.chat, ...t.sample.mail]
      .map((m) => m.at)
      .sort()
      .at(-1) ?? "";
  const due = newestWithin(
    targets.filter((t) =>
      isDue(readStyleOf(t.ref), t.inputs, step.now, REBUILD_AFTER)
    ),
    STYLE_CALLS,
    { at: newest, size: () => 1 }
  );
  const writer = derivedRecordWriter();
  await inBatches(due, step, (t, dir) =>
    step.attempt(
      () =>
        writeStyle(step, writer, {
          ...t,
          context: meContext(people.truth),
          dir,
          prompt: COMMUNICATION_STYLE_PROMPT,
        }),
      { page: t.ref }
    )
  );
  // A file is only overwritten when its person is due, never removed.
  return step.end({ styles: targets.length, written: writer.written });
}

/** One style asked of the model and written whole by the one writer; a reply with no line throws (the last style stays). */
async function writeStyle(
  step: Step,
  writer: ReturnType<typeof derivedRecordWriter>,
  t: {
    context: unknown;
    dir: string;
    input: unknown;
    inputs: string;
    prompt: string;
    ref: string;
    sample: StyleSample;
  }
) {
  const reply = await step.ask({
    context: t.context,
    dir: t.dir,
    input: t.input,
    prompt: t.prompt,
    reads: readsOf(
      [...t.sample.chat, ...t.sample.mail].map((m) => ({
        source: m.source,
        unit: m.unit,
      }))
    ),
  });
  const lines = styleLines(reply, t.sample);
  if (lines.length === 0) {
    throw new Error("no style line");
  }
  const style: CommunicationStyle = {
    built: step.now.toISOString(),
    inputs: t.inputs,
    lines,
    madeBy: step.madeBy(t.prompt),
    page: t.ref,
    schemaVersion: 2,
  };
  await writer.write(communicationStylePath(t.ref), style);
}

/** What making one wanted style came to: made, no writing yet (`"none"` stays the truthful style), or a failed call. */
export type StyleMade = "failed" | "made" | "no writing";

/**
 * One style made by its want (`host/style-refresh.ts`, the one maker, which holds the lock around it): `ref`'s sample is
 * `sample`'s (a chat's, or an address's), his drafts that are not his words left out. A chat's own style asks
 * `memory-chat-style.v1`; a person's and an address's, `memory-communication-style.v3`. Below `MIN_HIS_MESSAGES` of his,
 * no call.
 */
export async function makeCommunicationStyle(
  want: Pick<StyleWant, "ref" | "sample">,
  now = clock()
): Promise<StyleMade> {
  if (!hasWritingFor(want.sample, now)) {
    return "no writing";
  }
  const sent = sentDraftsOf(agentQuestionsNow(now, { withTyped: true }));
  const sample = want.sample.startsWith("chat:")
    ? chatStyleSampleOf(want.sample, sent)
    : mailStyleSampleOf(want.sample.slice("mail:".length), now, sent);
  const isChatStyle = want.ref.startsWith("chat:");
  const prompt = isChatStyle ? CHAT_STYLE_PROMPT : COMMUNICATION_STYLE_PROMPT;
  const step = await begin(
    isChatStyle ? "chat-style" : "communication-style",
    "main",
    {
      prompt,
    }
  );
  const people = await readPeople();
  const name = isChatStyle
    ? (chatNameOf(want.ref) ?? "this chat")
    : nameOf(want.ref, people);
  const input = isChatStyle
    ? chatStyleInputOf(name, sample)
    : inputOf(name, sample);
  const writer = derivedRecordWriter();
  await step.attempt(
    () =>
      writeStyle(step, writer, {
        context: meContext(people.truth),
        dir: step.dir,
        input,
        inputs: inputsOf(prompt, input),
        prompt,
        ref: want.ref,
        sample,
      }),
    { page: want.ref }
  );
  await step.end({ written: writer.written });
  return writer.written > 0 ? "made" : "failed";
}

/** A person's name, or an address as itself. */
const nameOf = (ref: string, people: Awaited<ReturnType<typeof readPeople>>) =>
  ref.startsWith("person:") ? people.nameOf(ref) : ref.slice("mail:".length);

/** A chat style's input: the chat's name and its messages, `me` on his. */
export const chatStyleInputOf = (chat: string, sample: StyleSample) => ({
  chat,
  messages: sample.chat.map((m) => ({
    at: localTime(m.at),
    source: m.source,
    text: m.text,
    who: m.fromMe ? "me" : "them",
  })),
});

/** A chat's name as its source lists it. */
function chatNameOf(chatRef: string) {
  const { chat, source } = chatOfRef(chatRef);
  const [summary] =
    messagingOfSource(source)?.chatList(clock(), undefined, {
      chats: [chat],
    }) ?? [];
  return summary?.name ?? undefined;
}
