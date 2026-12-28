import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { HEADERS, text } from "../../host/connector/connector-http";
import { readPluginSecrets } from "../../plugins/plugin-secrets";
import { admissionOf } from "../runtimes/agent-tool-port-requests";
import { T3CallFailed } from "../runtimes/t3/t3-client";
import { chatHome, prepareChatProvider } from "../runtimes/t3/t3-plugin-chat";
import type { ChatModel } from "../runtimes/t3/t3-plugin-chat";
import { isT3ThreadPurged } from "../runtimes/t3/t3-purge";
import { T3_RUNTIMES } from "../runtimes/t3/t3-runtime";
import type { AgentService } from "../store/agent-service-writes";
import { chatText, messagesOf } from "./plugin-chat-messages";
import {
  chatPrefix,
  finishDelete,
  readChat,
  readChatPlugin,
  readModels,
  readChatPreferences,
  saveChat,
  savePreferences,
  Switches,
} from "./plugin-chat-record";
import type { ChatPlugin, ChatRecord } from "./plugin-chat-record";
import { chatPrompt, runChatTurn, chatFailureOf } from "./plugin-chat-turn";

const Send = z.strictObject({
  id: z.uuid(),
  text: z.string().refine((s) => !!s.trim()),
  model: z.string().min(1),
  switches: Switches,
});
const Model = z.strictObject({ model: z.string().min(1) });
const accepted = () => new Response(null, { status: 202, headers: HEADERS });
const unavailable =
  "This chat plugin is no longer available. You can still read or delete the chat.";
const busy = "Wait for the current reply or deletion to finish.";
const stopped = "The message was stopped before it was sent.";
const isT3ThreadNotFound = (error: unknown) =>
  error instanceof T3CallFailed &&
  error.kind === "refused" &&
  /ThreadNotFound|\bthread\b[^\n]*\bnot found\b/iu.test(error.message);
const missing =
  "The chat model is unavailable. Check the plugin and Pi, then try again.";
const noKey = "Add the plugin’s chat key before sending a message.";
const defaults = {
  accessToLife: false,
  knowsSituation: false,
  continueConversation: false,
};
const keyOf = (p: ChatPlugin) => readPluginSecrets(p.id)[p.chat.secret] ?? "";
let catalog: { id: string; models: ChatModel[]; until: number } | undefined;
async function modelsFor(p: ChatPlugin, signal?: AbortSignal) {
  if (catalog?.id === p.installId && catalog.until > clock().getTime())
    return catalog.models;
  const models = await readModels(p, signal);
  catalog = { id: p.installId, models, until: clock().getTime() + 60000 };
  return models;
}
async function prepare(
  p: ChatPlugin,
  models: ChatModel[],
  model: string,
  access: boolean,
  signal?: AbortSignal
) {
  const client = await T3_RUNTIMES.chatClient();
  const key = keyOf(p);
  if (
    signal?.aborted === true ||
    !key ||
    !readChatPlugin(p.installId) ||
    readChat()?.deletion ||
    deleting
  )
    throw new Error(missing);
  await prepareChatProvider(client, {
    ...p.chat,
    key,
    models,
    model,
    access,
    signal,
  });
}

let active:
  | { abort: AbortController; id: string; reply: string; done: Promise<void> }
  | undefined;
let mutating = false;
let deleting: Promise<void> | undefined;
let revision = 0;
const changed = () => {
  revision++;
};

async function state() {
  const record = readChat();
  const p = readChatPlugin(record?.installId);
  if (!p && !record) return null;
  const last = record ?? readChatPreferences();
  const modelId = last?.model.id ?? p?.chat.model ?? "";
  const model = last?.model ?? { id: modelId, name: modelId };
  const base = {
    name: record?.name ?? p?.name,
    model,
    switches: last?.switches ?? defaults,
    deletion: record?.deletion ?? null,
  };
  if (record?.deletion)
    return {
      ...base,
      models: [],
      messages: [],
      isReplying: false,
      unavailable: null,
    };
  const models = p ? await modelsFor(p).catch(() => []) : [];
  let why = !p
    ? unavailable
    : !keyOf(p)
      ? noKey
      : !models.length
        ? missing
        : null;
  let messages: ReturnType<typeof messagesOf> = [];
  if (record) {
    try {
      const client = await T3_RUNTIMES.chatClient();
      messages = messagesOf(
        record,
        await client.projection(record.threadId),
        active?.id
      );
    } catch {
      if (!active) why = "Life couldn’t open this chat. Try again.";
    }
  }
  if (record?.threadId !== readChat()?.threadId || readChat()?.deletion)
    return await state();
  return {
    ...base,
    model:
      models.find((m) => m.id === modelId) ??
      (record
        ? model
        : (models.find((m) => m.id === p?.chat.model) ?? models[0] ?? model)),
    models,
    messages,
    isReplying: !!active,
    unavailable: why,
  };
}

function stream(
  signal: AbortSignal,
  initial: NonNullable<Awaited<ReturnType<typeof state>>>
) {
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      closed = true;
    },
    async start(controller) {
      const enc = new TextEncoder();
      let seen = revision;
      let last = JSON.stringify({ chat: initial });
      let reply = "";
      let heartbeat = clock().getTime();
      let refresh = clock().getTime() + 3000;
      try {
        controller.enqueue(enc.encode(`${last}\n`));
        while (!signal.aborted) {
          if (closed) break;
          const force = seen !== revision;
          if (force || clock().getTime() >= refresh) {
            seen = revision;
            const chat = await state();
            if (!chat) break;
            const line = JSON.stringify({ chat });
            if (force || line !== last) {
              controller.enqueue(enc.encode(`${line}\n`));
              last = line;
            }
            refresh = clock().getTime() + 3000;
          }
          const current = active?.reply ?? "";
          if (current !== reply) {
            reply = current;
            if (current && !deleting)
              controller.enqueue(enc.encode(`${JSON.stringify({ reply })}\n`));
          }
          if (clock().getTime() - heartbeat >= 15000) {
            heartbeat = clock().getTime();
            controller.enqueue(enc.encode("\n"));
          }
          await Bun.sleep(100);
        }
      } finally {
        if (!closed) controller.close();
      }
    },
  });
  return new Response(body, {
    headers: { ...HEADERS, "content-type": "application/x-ndjson" },
  });
}

async function erase() {
  await active?.done;
  const record = readChat();
  if (!record?.deletion) return;
  const { threadId } = record;
  if (!isT3ThreadPurged(threadId, record.accepted === true)) {
    const client = await T3_RUNTIMES.chatClient();
    if (record.accepted !== true && !isT3ThreadPurged(threadId, false)) {
      try {
        await client.dispatch({
          type: "thread.stop",
          reason: "Delete chat",
          threadId,
          stopDelegatedTasks: true,
        });
        await client.unloadThread?.(threadId);
        await client.dispatch({ type: "thread.delete", threadId });
      } catch (error) {
        if (!isT3ThreadNotFound(error)) throw error;
      }
      record.accepted = true;
      saveChat(record);
    }
    const limit = clock().getTime() + 10000;
    while (!isT3ThreadPurged(threadId, record.accepted === true)) {
      if (clock().getTime() > limit) throw new Error("Waiting for deletion.");
      await Bun.sleep(150);
    }
  }
  finishDelete();
  catalog = undefined;
}
function resumeDelete() {
  if (deleting) return;
  deleting = erase()
    .catch(() => {
      const record = readChat();
      if (record?.deletion) {
        saveChat({ ...record, deletion: "retrying" });
        setTimeout(resumeDelete, 5000).unref();
      }
    })
    .finally(() => {
      deleting = undefined;
      changed();
    });
}

async function send(
  service: AgentService,
  p: ChatPlugin,
  record: ChatRecord | undefined,
  body: z.infer<typeof Send>
) {
  const abort = new AbortController();
  const done = Promise.withResolvers<void>();
  const job = { abort, id: body.id, reply: "", done: done.promise };
  active = job;
  let launched = false;
  const isAborted = () => abort.signal.aborted;
  const aborted = () => text(hasDeletion() ? busy : stopped, 409);
  try {
    const models = await modelsFor(p, abort.signal);
    if (isAborted()) return aborted();
    const model = models.find((m) => m.id === body.model);
    if (!model) return text(missing, 409);
    const switches = record?.switches ?? body.switches;
    const context = await chatPrompt(service, switches, !record, record?.told);
    if (isAborted()) return aborted();
    await prepare(p, models, model.id, switches.accessToLife, abort.signal);
    if (isAborted()) return aborted();
    if (!readChatPlugin(p.installId)) return text(unavailable, 409);
    const threadId =
      record?.threadId ?? chatPrefix(switches.accessToLife) + randomUUID();
    const chat: ChatRecord = {
      ...record,
      threadId,
      name: p.name,
      installId: p.installId,
      model,
      switches,
      ids: [...(record?.ids ?? []), body.id],
      pending: body.id,
      deletion: null,
    };
    let submitted = false;
    const dispatched = Promise.withResolvers<boolean>();
    const allowed = () =>
      !abort.signal.aborted &&
      !readChat()?.deletion &&
      !deleting &&
      !!readChatPlugin(p.installId) &&
      !!keyOf(p);
    savePreferences(chat);
    const watch = setInterval(() => {
      if (!allowed()) abort.abort();
    }, 500);
    launched = true;
    void runChatTurn(service, {
      access: switches.accessToLife,
      messageId: body.id,
      threadId,
      switches,
      fresh: !record,
      model: model.id,
      prompt: chatText(context.prefix, body.text),
      signal: abort.signal,
      update: (words) => {
        job.reply += words;
      },
      stillAllowed: () => {
        if (!allowed()) return false;
        saveChat(chat);
        submitted = true;
        return true;
      },
      dispatched: () => {
        dispatched.resolve(true);
        changed();
      },
    })
      .catch(() => chatFailureOf(""))
      .then((why) => {
        if (!submitted) return;
        const current = readChat();
        if (current?.threadId !== threadId || current.deletion) return;
        saveChat({
          ...current,
          pending: undefined,
          told: why !== undefined ? current.told : context.holds,
          ...(why !== undefined && !abort.signal.aborted
            ? { failure: { id: body.id, why } }
            : {}),
        });
      })
      .finally(() => {
        dispatched.resolve(false);
        clearInterval(watch);
        active = undefined;
        done.resolve();
        changed();
      });
    changed();
    if (await dispatched.promise) return accepted();
    return isAborted() ? aborted() : text(missing, 503);
  } catch (error) {
    if (isAborted()) return aborted();
    throw error;
  } finally {
    if (!launched) {
      active = undefined;
      done.resolve();
      changed();
    }
  }
}

async function beginDelete() {
  const record = readChat();
  if (record) {
    if (!record.deletion) saveChat({ ...record, deletion: "deleting" });
    active?.abort.abort();
    resumeDelete();
  } else if (active) {
    active.abort.abort();
    await active.done;
    const after = readChat();
    if (after) {
      if (!after.deletion) saveChat({ ...after, deletion: "deleting" });
      resumeDelete();
    }
  }
  changed();
  return accepted();
}

async function mutate(service: AgentService, op: string, raw: unknown) {
  const record = readChat();
  const body = op === "send" ? Send.safeParse(raw).data : undefined;
  if (
    body &&
    (body.id === active?.id || record?.ids.includes(body.id) === true)
  )
    return accepted();
  if (active || record?.deletion || deleting) return text(busy, 409);
  const choice = op === "model" ? Model.safeParse(raw).data : body;
  if (!choice) return text("Check the message and model.", 400);
  const p = readChatPlugin(record?.installId);
  if (!p) return text(unavailable, 409);
  if (!keyOf(p)) return text(noKey, 409);
  if (body) return await send(service, p, record, body);
  const models = await modelsFor(p);
  const model = models.find((m) => m.id === choice.model);
  if (!model) return text(missing, 409);
  const latest = readChat();
  if (hasDeletion()) return text(busy, 409);
  if (latest) saveChat({ ...latest, model });
  savePreferences({
    model,
    switches: latest?.switches ?? readChatPreferences()?.switches ?? defaults,
  });
  changed();
  return accepted();
}

export async function pluginChatFetch(service: AgentService, req: Request) {
  const refusal = await admissionOf()(req);
  if (refusal) return refusal;
  if (req.method !== "POST") return text("POST only", 405);
  try {
    const op = new URL(req.url).searchParams.get("op") ?? "";
    if (op === "state") {
      const value = await state();
      return value
        ? Response.json(value, { headers: HEADERS })
        : new Response(null, { status: 204 });
    }
    if (op === "stream") {
      const initial = await state();
      if (!initial) return new Response(null, { status: 204 });
      return stream(req.signal, initial);
    }
    if (op === "stop") {
      active?.abort.abort();
      return accepted();
    }
    if (op === "delete") return await beginDelete();
    const raw: unknown = await req.json().catch(() => null);
    if (mutating) return text(busy, 409);
    mutating = true;
    try {
      return await mutate(service, op, raw);
    } finally {
      mutating = false;
    }
  } catch {
    return text(missing, 503);
  }
}

const hasDeletion = () =>
  Boolean(readChat()?.deletion) || deleting !== undefined;

export async function startPluginChat() {
  const record = readChat();
  if (record?.deletion) {
    resumeDelete();
    return;
  }
  const p = readChatPlugin(record?.installId);
  if (!p || !keyOf(p)) {
    rmSync(join(chatHome, "auth.json"), { force: true });
    return;
  }
  const last = record ?? readChatPreferences();
  const models = await modelsFor(p);
  if (hasDeletion() || active !== undefined) return;
  await prepare(
    p,
    models,
    last?.model.id ?? p.chat.model,
    last?.switches.accessToLife ?? false
  );
}
