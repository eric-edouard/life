import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { HEADERS, text } from "../../host/connector/connector-http";
import { withResolvedPluginIcon } from "../../wire/plugin-icon";
import type {
  ChatAttachment,
  ChatPlugin,
  ChatPluginReader,
} from "../contracts/contract";
import { admissionOf } from "../runtimes/agent-tool-port-requests";
import { chatHome, displayModelOf } from "../runtimes/plugin-chat-home";
import type { ChatModelDisplay } from "../runtimes/plugin-chat-home";
import {
  deleteChatPendingUpload,
  deleteChatThread,
  prepareChat,
  readChatAttachment,
  readChatThread,
  startChatRuntime,
  uploadChatAttachment,
} from "../runtimes/plugin-chat-runtime";
import type { AgentService } from "../store/agent-service-writes";
import {
  isT3ThreadPurged,
  purgeT3PendingUploads,
  purgeT3ThreadFiles,
} from "../store/t3-purge";
import {
  chatText,
  MAX_PLUGIN_CHAT_MESSAGE_CHARS,
  messagesOf,
  prepareChatFiles,
} from "./plugin-chat-messages";
import type { IncomingChatFile } from "./plugin-chat-messages";
import {
  addUpload,
  budgetViewOf,
  chatPrefix,
  clearChatTmp,
  finishDelete,
  readBalance,
  readChat,
  readChatPreferences,
  readModels,
  readUploads,
  removeUploads,
  saveBalance,
  saveChat,
  savePreferences,
  Switches,
} from "./plugin-chat-record";
import type { ChatBudget, ChatRecord } from "./plugin-chat-record";
import { chatFailureOf, chatPrompt, runChatTurn } from "./plugin-chat-turn";
import type { ChatStep } from "./plugin-chat-turn";

const Send = z.strictObject({
  again: z.uuid().optional(),
  id: z.uuid(),
  model: z.string().min(1),
  switches: Switches,
  text: z.string(),
});
const Model = z.strictObject({ model: z.string().min(1) });
const accepted = () => new Response(null, { status: 202, headers: HEADERS });
const unavailable =
  "This chat plugin is no longer available. You can still read or delete the chat.";
const busy = "Wait for the current reply or deletion to finish.";
const stopped = "The message was stopped before it was sent.";
const missing =
  "The chat model is unavailable. Check the plugin and Pi, then try again.";
const noKey = "Add the plugin’s chat key before sending a message.";
const tooLong = "This message and its files are too long to send.";
const missingMessage = "That message is no longer in this chat.";
const defaults = {
  accessToLife: false,
  knowsSituation: false,
  continueConversation: false,
};
const noPlugins: ChatPluginReader = {
  readKey: () => "",
  readPlugin: () => undefined,
};
const pluginsOf = (service: AgentService) => service.chatPlugins ?? noPlugins;
let catalog:
  | { id: string; models: ChatModelDisplay[]; until: number }
  | undefined;
async function modelsFor(p: ChatPlugin, signal?: AbortSignal) {
  if (catalog?.id === p.installId && catalog.until > clock().getTime())
    return catalog.models;
  const models = await readModels(p, signal);
  catalog = { id: p.installId, models, until: clock().getTime() + 60000 };
  return models;
}
let budget:
  | { asking: boolean; id: string; until: number; value?: ChatBudget }
  | undefined;
/**
 * What is left, as last read. Only an open chat asks (`isOpen`): on the side, one read at a time, at most once a
 * minute and after each reply. Never a wait.
 */
function budgetFor(plugins: ChatPluginReader, p: ChatPlugin, isOpen: boolean) {
  const key = plugins.readKey(p);
  if (!key) return undefined;
  if (isOpen && budget?.id !== p.installId)
    budget = { asking: false, id: p.installId, until: 0 };
  const known = budget?.id === p.installId ? budget : undefined;
  if (isOpen && known && !known.asking && known.until <= clock().getTime()) {
    known.asking = true;
    known.until = clock().getTime() + 60000;
    void refreshBudget(known, p, key);
  }
  return known?.value && budgetViewOf(known.value);
}
async function refreshBudget(
  known: NonNullable<typeof budget>,
  p: ChatPlugin,
  key: string
) {
  let value: ChatBudget | undefined;
  try {
    const balance = await readBalance(p, key);
    // Another plugin took its place meanwhile.
    if (budget !== known) return;
    if (balance !== undefined) value = saveBalance(p.installId, balance);
  } catch (error) {
    // Unknown is shown as nothing.
    log("agent-service.runtime", {
      ok: false,
      what: "chat plugin balance",
      why: error instanceof Error ? error.name : "unknown",
    });
  } finally {
    known.asking = false;
  }
  if (known.value?.left === value?.left) return;
  known.value = value;
  changed();
}
async function prepare(
  plugins: ChatPluginReader,
  p: ChatPlugin,
  models: ChatModelDisplay[],
  model: string,
  access: boolean,
  signal?: AbortSignal
) {
  await prepareChat(() => {
    const key = plugins.readKey(p);
    if (
      signal?.aborted === true ||
      !key ||
      !plugins.readPlugin(p.installId) ||
      readChat()?.deletion ||
      deleting
    )
      throw new Error(missing);
    return { ...p.chat, key, models, model, access, signal };
  });
}

let active:
  | {
      abort: AbortController;
      id: string;
      reply: string;
      step?: ChatStep;
      done: Promise<void>;
    }
  | undefined;
let mutating = false;
let deleting: Promise<void> | undefined;
let revision = 0;
const changed = () => {
  revision++;
};

const sameStep = (a: ChatStep | undefined, b: ChatStep | undefined) =>
  a?.verb === b?.verb && a?.what === b?.what;

async function cleanupPendingUploads(
  withRpc: boolean,
  onlyIds?: readonly string[]
): Promise<boolean> {
  try {
    const ids = [...new Set(onlyIds ?? readUploads())];
    if (ids.length === 0) return true;
    if (withRpc) {
      await Promise.allSettled(ids.map((id) => deleteChatPendingUpload(id)));
    }
    const remaining = new Set(purgeT3PendingUploads(ids));
    const gone = ids.filter((id) => !remaining.has(id));
    removeUploads(gone);
    return remaining.size === 0;
  } catch {
    return false;
  }
}

let retryTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleCleanupRetry() {
  if (retryTimer !== undefined) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (readChat()?.deletion) {
      resumeDelete();
      return;
    }
    if (readUploads().length > 0 && active === undefined) {
      void cleanupPendingUploads(true).then((ok) => {
        if (!ok) scheduleCleanupRetry();
      });
    }
  }, 5000);
  retryTimer.unref();
}

async function state(plugins: ChatPluginReader, isOpen = false) {
  const record = readChat();
  const p = plugins.readPlugin(record?.installId);
  if (!p && !record) return null;
  const last = record ?? readChatPreferences();
  const modelId = last?.model.id ?? p?.chat.model ?? "";
  // Derive display from the id so build detail never vanishes when the provider's list can't be read.
  const storedModel = displayModelOf({ id: modelId });
  const appearance = withResolvedPluginIcon(p?.appearance);
  const base = {
    ...(appearance ? { appearance } : {}),
    name: record?.name ?? p?.name,
    pluginId: p?.id,
    model: storedModel,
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
    : !plugins.readKey(p)
      ? noKey
      : !models.length
        ? missing
        : null;
  let messages: ReturnType<typeof messagesOf> = [];
  if (record) {
    try {
      const thread = await readChatThread(record.threadId);
      // The reply may have finished during that read: the record says so, T3's rewritten run does not.
      messages = messagesOf(readChat() ?? record, thread, active?.id);
    } catch {
      if (!active) why = "Life couldn’t open this chat. Try again.";
    }
  }
  if (record?.threadId !== readChat()?.threadId || readChat()?.deletion)
    return await state(plugins, isOpen);
  const currentStep = active && !active.reply ? active.step : undefined;
  const left = p && budgetFor(plugins, p, isOpen);
  return {
    ...base,
    model:
      models.find((m) => m.id === modelId) ??
      (record
        ? storedModel
        : (models.find((m) => m.id === p?.chat.model) ??
          models[0] ??
          storedModel)),
    models,
    messages,
    isReplying: !!active,
    ...(currentStep ? { step: currentStep } : {}),
    ...(left ? { budget: left } : {}),
    unavailable: why,
  };
}

function stream(
  plugins: ChatPluginReader,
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
            const chat = await state(plugins, true);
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
  if (!record?.deletion) {
    await cleanupPendingUploads(true);
    return;
  }
  const { threadId } = record;
  if (!isT3ThreadPurged(threadId, record.accepted === true)) {
    await startChatRuntime();
    if (record.accepted !== true && !isT3ThreadPurged(threadId, false)) {
      await deleteChatThread(threadId);
      record.accepted = true;
      saveChat(record);
    }
    const limit = clock().getTime() + 10000;
    while (!isT3ThreadPurged(threadId, record.accepted === true)) {
      if (clock().getTime() > limit) throw new Error("Waiting for deletion.");
      await Bun.sleep(150);
    }
  }
  if (!(await cleanupPendingUploads(true)))
    throw new Error("Waiting for upload deletion.");
  if (!purgeT3ThreadFiles(threadId))
    throw new Error("Waiting for file deletion.");
  finishDelete();
  catalog = undefined;
}
function resumeDelete() {
  if (retryTimer !== undefined) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  if (deleting || !readChat()?.deletion) return;
  deleting = erase()
    .catch(() => {
      const record = readChat();
      if (record?.deletion) {
        saveChat({ ...record, deletion: "retrying" });
        scheduleCleanupRetry();
      }
    })
    .finally(() => {
      deleting = undefined;
      changed();
    });
}

async function readFile(id: string, signal?: AbortSignal) {
  const record = readChat();
  if (!record || record.deletion || deleting || !id)
    return text("not found", 404);
  try {
    const thread = await readChatThread(record.threadId);
    let found: { id: string; mimeType: string; name: string } | undefined;
    for (const m of thread.messages) {
      if (!record.ids.includes(m.id)) continue;
      const match = m.attachments?.find((a) => a.id === id);
      if (match) {
        found = match;
        break;
      }
    }
    if (!found) return text("not found", 404);
    const res = await readChatAttachment(found, signal);
    if (!res) return text("not found", 404);
    return new Response(res.body, {
      headers: {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.name)}`,
        "content-type": found.mimeType,
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return text("not found", 404);
  }
}

async function parseSendBody(
  req: Request
): Promise<{ files: IncomingChatFile[]; raw: unknown }> {
  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    return { files: [], raw: await req.json().catch(() => null) };
  }
  const form = await req.formData().catch(() => null);
  if (!form) return { files: [], raw: null };
  const messagePart = form.get("message");
  let raw: unknown = null;
  if (typeof messagePart === "string" || messagePart instanceof Blob) {
    try {
      const textPart =
        typeof messagePart === "string"
          ? messagePart
          : await messagePart.text();
      raw = JSON.parse(textPart);
    } catch {
      raw = null;
    }
  }
  const files: IncomingChatFile[] = [];
  for (const entry of form.getAll("files")) {
    if (!(entry instanceof Blob)) {
      return { files: [], raw: null };
    }
    files.push({
      bytes: new Uint8Array(await entry.arrayBuffer()),
      mimeType: entry.type || "application/octet-stream",
      name: entry instanceof File ? entry.name : "file",
    });
  }
  return { files, raw };
}

async function send(
  service: AgentService,
  plugins: ChatPluginReader,
  p: ChatPlugin,
  record: ChatRecord | undefined,
  body: z.infer<typeof Send>,
  incomingFiles: readonly IncomingChatFile[]
) {
  if (body.again !== undefined && incomingFiles.length > 0)
    return text("Check the message and model.", 400);
  if (
    body.again === undefined &&
    incomingFiles.length === 0 &&
    !body.text.trim()
  )
    return text("Check the message and model.", 400);

  const abort = new AbortController();
  const done = Promise.withResolvers<void>();
  const job: {
    abort: AbortController;
    id: string;
    reply: string;
    step?: ChatStep;
    done: Promise<void>;
  } = { abort, id: body.id, reply: "", done: done.promise };
  active = job;
  let launched = false;
  const ownUploads: string[] = [];
  const noteUpload = (id: string) => {
    ownUploads.push(id);
    addUpload(id);
  };
  const settleOwnUploads = () => {
    if (ownUploads.length === 0) return;
    void cleanupPendingUploads(true, ownUploads).then((ok) => {
      if (!ok) scheduleCleanupRetry();
    });
  };
  const isAborted = () => abort.signal.aborted;
  const aborted = () => text(hasDeletion() ? busy : stopped, 409);
  try {
    const models = await modelsFor(p, abort.signal);
    if (isAborted()) return aborted();
    const model = models.find((m) => m.id === body.model);
    if (!model) return text(missing, 409);
    const switches = record?.switches ?? body.switches;

    let prompt: string;
    let holds = record?.told;
    let attachments: ChatAttachment[] = [];
    let preparedFiles:
      | Extract<
          Awaited<ReturnType<typeof prepareChatFiles>>,
          { ok: true }
        >["files"]
      | undefined;

    if (body.again !== undefined) {
      if (!record || !record.ids.includes(body.again))
        return text(missingMessage, 404);
      const thread = await readChatThread(record.threadId);
      if (isAborted()) return aborted();
      const previous = thread.messages.find(
        (m) => m.id === body.again && m.role === "user"
      );
      if (!previous) return text(missingMessage, 404);
      attachments = (previous.attachments ?? []).map((a) => ({
        id: a.id,
        mimeType: a.mimeType,
        name: a.name,
        sizeBytes: a.sizeBytes,
        type: a.type === "image" ? "image" : "file",
      }));
      if (
        !model.takesPictures &&
        attachments.some(
          (a) => a.type === "image" || a.mimeType.startsWith("image/")
        )
      )
        return text("This model can’t read pictures.", 422);
      prompt = previous.text;
    } else {
      const prepared = await prepareChatFiles(
        incomingFiles,
        model.takesPictures,
        undefined,
        abort.signal
      );
      if (!prepared.ok) return text(prepared.why, prepared.status);
      if (isAborted()) return aborted();
      const context = await chatPrompt(
        service,
        switches,
        !record,
        record?.told
      );
      if (isAborted()) return aborted();
      holds = context.holds;
      prompt = chatText(`${context.prefix}${prepared.prefix}`, body.text);
      preparedFiles = prepared.files;
    }

    if (prompt.length > MAX_PLUGIN_CHAT_MESSAGE_CHARS)
      return text(tooLong, 413);

    await prepare(
      plugins,
      p,
      models,
      model.id,
      switches.accessToLife,
      abort.signal
    );
    if (isAborted()) return aborted();
    if (!plugins.readPlugin(p.installId)) return text(unavailable, 409);

    if (preparedFiles && preparedFiles.length > 0) {
      for (const file of preparedFiles) {
        if (isAborted()) return aborted();
        const uploaded = await uploadChatAttachment({
          bytes: file.bytes,
          mimeType: file.mimeType,
          name: file.name,
          onId: noteUpload,
          signal: abort.signal,
          type: file.type,
        });
        attachments.push(uploaded);
      }
      if (isAborted()) return aborted();
    }

    const threadId =
      record?.threadId ?? chatPrefix(switches.accessToLife) + randomUUID();
    const storedModel = { id: model.id, name: model.name };
    const chat: ChatRecord = {
      ...record,
      threadId,
      name: p.name,
      installId: p.installId,
      model: storedModel,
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
      !!plugins.readPlugin(p.installId) &&
      !!plugins.readKey(p);
    savePreferences({ model: storedModel, switches });
    const watch = setInterval(() => {
      if (!allowed()) abort.abort();
    }, 500);
    launched = true;
    let refusedText: string | undefined;
    void runChatTurn(service, {
      access: switches.accessToLife,
      ...(attachments.length > 0 ? { attachments } : {}),
      messageId: body.id,
      threadId,
      switches,
      fresh: !record,
      model: model.id,
      prompt,
      signal: abort.signal,
      onRefusal: (line) => {
        refusedText = line;
      },
      update: (words) => {
        job.reply += words;
        if (job.step !== undefined) {
          job.step = undefined;
          changed();
        }
      },
      onStep: (step) => {
        if (job.reply || sameStep(job.step, step)) return;
        job.step = step;
        changed();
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
          told: why !== undefined ? current.told : holds,
          ...(why === undefined
            ? { finished: [...(current.finished ?? []), body.id] }
            : {}),
          ...(why !== undefined && !abort.signal.aborted
            ? { failure: { id: body.id, why } }
            : {}),
        });
      })
      .finally(() => {
        dispatched.resolve(false);
        clearInterval(watch);
        active = undefined;
        // The reply was just paid for.
        if (budget) budget.until = 0;
        done.resolve();
        changed();
        settleOwnUploads();
      });
    changed();
    if (await dispatched.promise) return accepted();
    return isAborted() ? aborted() : text(refusedText ?? missing, 503);
  } catch (error) {
    if (isAborted()) return aborted();
    throw error;
  } finally {
    if (!launched) {
      active = undefined;
      done.resolve();
      changed();
      settleOwnUploads();
    }
  }
}

async function beginDelete() {
  const record = readChat();
  if (record) {
    if (!record.deletion) saveChat({ ...record, deletion: "deleting" });
    active?.abort.abort();
    resumeDelete();
  } else {
    if (active) {
      active.abort.abort();
      await active.done;
    }
    const after = readChat();
    if (after) {
      if (!after.deletion) saveChat({ ...after, deletion: "deleting" });
      resumeDelete();
    } else {
      clearChatTmp();
      if (!(await cleanupPendingUploads(true))) scheduleCleanupRetry();
    }
  }
  changed();
  return accepted();
}

async function mutate(
  service: AgentService,
  plugins: ChatPluginReader,
  op: string,
  raw: unknown,
  files: readonly IncomingChatFile[]
) {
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
  const p = plugins.readPlugin(record?.installId);
  if (!p) return text(unavailable, 409);
  if (!plugins.readKey(p)) return text(noKey, 409);
  if (body) return await send(service, plugins, p, record, body, files);
  const models = await modelsFor(p);
  const model = models.find((m) => m.id === choice.model);
  if (!model) return text(missing, 409);
  const latest = readChat();
  if (hasDeletion()) return text(busy, 409);
  const storedModel = { id: model.id, name: model.name };
  if (latest) saveChat({ ...latest, model: storedModel });
  savePreferences({
    model: storedModel,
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
    const url = new URL(req.url);
    const op = url.searchParams.get("op") ?? "";
    const plugins = pluginsOf(service);
    if (op === "state") {
      const value = await state(plugins);
      return value
        ? Response.json(value, { headers: HEADERS })
        : new Response(null, { status: 204 });
    }
    if (op === "stream") {
      const initial = await state(plugins, true);
      if (!initial) return new Response(null, { status: 204 });
      return stream(plugins, req.signal, initial);
    }
    if (op === "file") {
      return await readFile(url.searchParams.get("id") ?? "", req.signal);
    }
    if (op === "stop") {
      active?.abort.abort();
      return accepted();
    }
    if (op === "delete") return await beginDelete();
    if (mutating || hasDeletion()) return text(busy, 409);
    const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
    if (
      op === "send" &&
      active !== undefined &&
      contentType.startsWith("multipart/form-data")
    )
      return text(busy, 409);
    mutating = true;
    try {
      const parsed =
        op === "send"
          ? await parseSendBody(req)
          : {
              files: [] as IncomingChatFile[],
              raw: (await req.json().catch(() => null)) as unknown,
            };
      const { files, raw } = parsed;
      return await mutate(service, plugins, op, raw, files);
    } finally {
      mutating = false;
    }
  } catch {
    return text(missing, 503);
  }
}

const hasDeletion = () =>
  Boolean(readChat()?.deletion) || deleting !== undefined;

export async function startPluginChat(plugins: ChatPluginReader = noPlugins) {
  clearChatTmp();
  if (!(await cleanupPendingUploads(false))) scheduleCleanupRetry();
  const record = readChat();
  if (record?.deletion) {
    resumeDelete();
    return;
  }
  const p = plugins.readPlugin(record?.installId);
  if (!p || !plugins.readKey(p)) {
    rmSync(join(chatHome, "auth.json"), { force: true });
    return;
  }
  const last = record ?? readChatPreferences();
  const models = await modelsFor(p);
  if (hasDeletion() || active !== undefined) return;
  await prepare(
    plugins,
    p,
    models,
    last?.model.id ?? p.chat.model,
    last?.switches.accessToLife ?? false
  );
}
