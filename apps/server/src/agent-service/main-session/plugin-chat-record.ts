import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writePrivate } from "../../core/secret";
import { listInstalledPlugins } from "../../plugins/plugin-state";
import { chatHome, ChatModel } from "../runtimes/t3/t3-plugin-chat";
import { NO_TOOLS_THREAD, PLUGIN_READS_THREAD } from "../runtimes/tool-guard";
import { ToldSituation } from "./main-session-situation";

export const Switches = z
  .strictObject({
    accessToLife: z.boolean(),
    continueConversation: z.boolean(),
    knowsSituation: z.boolean(),
  })
  .transform((s) => ({
    ...s,
    knowsSituation: s.accessToLife || s.knowsSituation,
  }));
export const chatPrefix = (access: boolean) =>
  access ? PLUGIN_READS_THREAD : NO_TOOLS_THREAD;
const Preferences = z.object({ model: ChatModel, switches: Switches });
const RecordSchema = Preferences.extend({
  installId: z.string(),
  name: z.string(),
  threadId: z.string().regex(/^life-(?:reads-plugin|no-tools)-[a-f0-9-]{36}$/u),
  told: ToldSituation.optional(),
  ids: z.array(z.uuid()),
  pending: z.uuid().optional(),
  deletion: z.enum(["deleting", "retrying"]).nullable(),
  accepted: z.boolean().optional(),
  failure: z.object({ id: z.uuid(), why: z.string() }).optional(),
})
  .strict()
  .refine((c) => c.threadId.startsWith(chatPrefix(c.switches.accessToLife)));
export type ChatRecord = z.infer<typeof RecordSchema>;
const file = join(chatHome, "chat.json");
const prefs = join(chatHome, "preferences.json");
export const readChat = () =>
  existsSync(file)
    ? RecordSchema.parse(JSON.parse(readFileSync(file, "utf8")))
    : undefined;
export const readChatPreferences = () =>
  existsSync(prefs)
    ? Preferences.parse(JSON.parse(readFileSync(prefs, "utf8")))
    : undefined;
export const savePreferences = (value: z.infer<typeof Preferences>) =>
  writePrivate(prefs, JSON.stringify(Preferences.parse(value)));
export const saveChat = (value: ChatRecord) =>
  writePrivate(file, JSON.stringify(RecordSchema.parse(value)));
export function finishDelete() {
  rmSync(join(chatHome, "sessions"), { recursive: true, force: true });
  rmSync(file, { force: true });
}

export function readChatPlugin(installId?: string, dir?: string) {
  const on = listInstalledPlugins(dir).filter(
    (p) => p.enabled && p.error === undefined && p.chat !== undefined
  );
  const p = on[0];
  if (
    on.length !== 1 ||
    !p?.chat ||
    p.installId === undefined ||
    p.id === undefined ||
    p.name === undefined ||
    (installId !== undefined && p.installId !== installId)
  )
    return undefined;
  return { id: p.id, name: p.name, chat: p.chat, installId: p.installId };
}
export type ChatPlugin = NonNullable<ReturnType<typeof readChatPlugin>>;

const Models = z.object({
  data: z
    .array(z.object({ id: z.string().min(1), name: z.string().nullish() }))
    .min(1),
});
export async function readModels(
  plugin: ChatPlugin,
  signal?: AbortSignal,
  timeoutMs = 8000
) {
  // Privacy: the enabled plugin's chosen host receives a public model-list request. Disable the plugin to stop it.
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(
    `${plugin.chat.url.replace(/\/+$/u, "")}/models`,
    {
      redirect: "error",
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    }
  );
  if (!response.ok) throw new Error("Chat models unavailable.");
  return Models.parse(await response.json()).data.map((m) => ({
    id: m.id,
    name: m.name ?? m.id,
  }));
}
