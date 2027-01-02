import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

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
  prepareChat,
  readChatThread,
  uploadChatAttachment,
} from "../runtimes/plugin-chat-runtime";
import type { AgentService } from "../store/agent-service-writes";
import {
  parsePluginChatSendBody,
  readChatFileResponse,
  streamPluginChat,
} from "./plugin-chat-http";
import { createPluginChatLifecycle } from "./plugin-chat-lifecycle";
import {
  chatFailureOf,
  chatText,
  MAX_PLUGIN_CHAT_MESSAGE_CHARS,
  messagesOf,
  prepareChatFiles,
} from "./plugin-chat-messages";
import type {
  IncomingChatFile,
  PreparedChatFile,
} from "./plugin-chat-messages";
import {
  addUpload,
  chatPrefix,
  clearChatTmp,
  readChat,
  readChatPreferences,
  saveChat,
  savePreferences,
  Switches,
} from "./plugin-chat-record";
import type { ChatRecord } from "./plugin-chat-record";
import { chatPrompt, runChatTurn } from "./plugin-chat-turn";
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
let revision = 0;
const changed = () => {
  revision++;
};

const lifecycle = createPluginChatLifecycle({
  getActive: () => active,
  onChanged: changed,
});

const sameStep = (a: ChatStep | undefined, b: ChatStep | undefined) =>
  a?.verb === b?.verb && a?.what === b?.what;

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
      lifecycle.hasDeletion()
    )
      throw new Error(missing);
    return { ...p.chat, key, models, model, access, signal };
  });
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
  const models = p ? await lifecycle.modelsFor(p).catch(() => []) : [];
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
  const left = p && lifecycle.budgetFor(plugins, p, isOpen);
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

async function resolveSendInput(
  service: AgentService,
  record: ChatRecord | undefined,
  body: z.infer<typeof Send>,
  switches: ChatRecord["switches"],
  model: ChatModelDisplay,
  incomingFiles: readonly IncomingChatFile[],
  signal: AbortSignal
): Promise<
  | {
      attachments: ChatAttachment[];
      holds: ChatRecord["told"];
      ok: true;
      preparedFiles?: PreparedChatFile[];
      prompt: string;
    }
  | { ok: false; response: Response }
> {
  const isAborted = () => signal.aborted;
  if (body.again !== undefined) {
    if (!record || !record.ids.includes(body.again))
      return { ok: false, response: text(missingMessage, 404) };
    const thread = await readChatThread(record.threadId);
    if (isAborted())
      return {
        ok: false,
        response: text(lifecycle.hasDeletion() ? busy : stopped, 409),
      };
    const previous = thread.messages.find(
      (m) => m.id === body.again && m.role === "user"
    );
    if (!previous) return { ok: false, response: text(missingMessage, 404) };
    const attachments: ChatAttachment[] = (previous.attachments ?? []).map(
      (a) => ({
        id: a.id,
        mimeType: a.mimeType,
        name: a.name,
        sizeBytes: a.sizeBytes,
        type: a.type === "image" ? "image" : "file",
      })
    );
    if (
      !model.takesPictures &&
      attachments.some(
        (a) => a.type === "image" || a.mimeType.startsWith("image/")
      )
    )
      return {
        ok: false,
        response: text("This model can’t read pictures.", 422),
      };
    if (previous.text.length > MAX_PLUGIN_CHAT_MESSAGE_CHARS)
      return { ok: false, response: text(tooLong, 413) };
    return {
      attachments,
      holds: record.told,
      ok: true,
      prompt: previous.text,
    };
  }

  const prepared = await prepareChatFiles(
    incomingFiles,
    model.takesPictures,
    undefined,
    signal
  );
  if (!prepared.ok)
    return { ok: false, response: text(prepared.why, prepared.status) };
  if (isAborted())
    return {
      ok: false,
      response: text(lifecycle.hasDeletion() ? busy : stopped, 409),
    };
  const context = await chatPrompt(service, switches, !record, record?.told);
  if (isAborted())
    return {
      ok: false,
      response: text(lifecycle.hasDeletion() ? busy : stopped, 409),
    };
  const prompt = chatText(`${context.prefix}${prepared.prefix}`, body.text);
  if (prompt.length > MAX_PLUGIN_CHAT_MESSAGE_CHARS)
    return { ok: false, response: text(tooLong, 413) };
  return {
    attachments: [],
    holds: context.holds,
    ok: true,
    preparedFiles: prepared.files,
    prompt,
  };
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
  const job: NonNullable<typeof active> = {
    abort,
    id: body.id,
    reply: "",
    done: done.promise,
  };
  active = job;
  let launched = false;
  const ownUploads: string[] = [];
  const noteUpload = (id: string) => {
    ownUploads.push(id);
    addUpload(id);
  };
  const settleOwnUploads = () => {
    if (ownUploads.length === 0) return;
    void lifecycle.cleanupPendingUploads(true, ownUploads).then((ok) => {
      if (!ok) lifecycle.scheduleCleanupRetry();
    });
  };
  const isAborted = () => abort.signal.aborted;
  const aborted = () => text(lifecycle.hasDeletion() ? busy : stopped, 409);
  try {
    const models = await lifecycle.modelsFor(p, abort.signal);
    if (isAborted()) return aborted();
    const model = models.find((m) => m.id === body.model);
    if (!model) return text(missing, 409);
    const switches = record?.switches ?? body.switches;

    const input = await resolveSendInput(
      service,
      record,
      body,
      switches,
      model,
      incomingFiles,
      abort.signal
    );
    if (!input.ok) return input.response;
    const { attachments, holds, preparedFiles, prompt } = input;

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
      !lifecycle.hasDeletion() &&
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
        lifecycle.markBudgetStale();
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
  if (active || lifecycle.hasDeletion()) return text(busy, 409);
  const choice = op === "model" ? Model.safeParse(raw).data : body;
  if (!choice) return text("Check the message and model.", 400);
  const p = plugins.readPlugin(record?.installId);
  if (!p) return text(unavailable, 409);
  if (!plugins.readKey(p)) return text(noKey, 409);
  if (body) return await send(service, plugins, p, record, body, files);
  const models = await lifecycle.modelsFor(p);
  const model = models.find((m) => m.id === choice.model);
  if (!model) return text(missing, 409);
  const latest = readChat();
  if (lifecycle.hasDeletion()) return text(busy, 409);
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
      return streamPluginChat({
        getActiveReply: () => active?.reply ?? "",
        getRevision: () => revision,
        initial,
        isDeleting: () => lifecycle.isDeleting(),
        readState: () => state(plugins, true),
        signal: req.signal,
      });
    }
    if (op === "file") {
      return await readChatFileResponse(
        url.searchParams.get("id") ?? "",
        lifecycle.isDeleting(),
        req.signal
      );
    }
    if (op === "stop") {
      active?.abort.abort();
      return accepted();
    }
    if (op === "delete") {
      await lifecycle.beginDelete();
      return accepted();
    }
    if (mutating || lifecycle.hasDeletion()) return text(busy, 409);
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
          ? await parsePluginChatSendBody(req)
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

export async function startPluginChat(plugins: ChatPluginReader = noPlugins) {
  clearChatTmp();
  if (!(await lifecycle.cleanupPendingUploads(false)))
    lifecycle.scheduleCleanupRetry();
  const record = readChat();
  if (record?.deletion) {
    lifecycle.resumeDelete();
    return;
  }
  const p = plugins.readPlugin(record?.installId);
  if (!p || !plugins.readKey(p)) {
    rmSync(join(chatHome, "auth.json"), { force: true });
    return;
  }
  const last = record ?? readChatPreferences();
  const models = await lifecycle.modelsFor(p);
  if (lifecycle.hasDeletion() || active !== undefined) return;
  await prepare(
    plugins,
    p,
    models,
    last?.model.id ?? p.chat.model,
    last?.switches.accessToLife ?? false
  );
}
