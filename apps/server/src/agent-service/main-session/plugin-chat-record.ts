import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import {
  NO_TOOLS_THREAD,
  PLUGIN_READS_THREAD,
} from "../../agent-service-reads/t3-thread-class";
import { writePrivate } from "../../core/secret";
import type { ChatPlugin } from "../contracts/contract";
import {
  chatHome,
  ChatModel,
  chatTmpDir,
  displayModelOf,
} from "../runtimes/plugin-chat-home";
import type { ChatModelDisplay } from "../runtimes/plugin-chat-home";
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
  /** The sends whose reply ended by itself: T3 rewrites a finished run as interrupted when its session is stopped. */
  finished: z.array(z.uuid()).optional(),
  pending: z.uuid().optional(),
  deletion: z.enum(["deleting", "retrying"]).nullable(),
  accepted: z.boolean().optional(),
  failure: z.object({ id: z.uuid(), why: z.string() }).optional(),
})
  .strict()
  .refine((c) => c.threadId.startsWith(chatPrefix(c.switches.accessToLife)));
export type ChatRecord = z.infer<typeof RecordSchema>;
const UploadsSchema = z.array(z.string().min(1));
const file = join(chatHome, "chat.json");
const prefs = join(chatHome, "preferences.json");
const uploadsFile = join(chatHome, "uploads.json");
const budgetFile = join(chatHome, "budget.json");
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
export function readUploads(): string[] {
  if (!existsSync(uploadsFile)) return [];
  try {
    return UploadsSchema.parse(JSON.parse(readFileSync(uploadsFile, "utf8")));
  } catch {
    return [];
  }
}
export function writeUploads(ids: readonly string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    rmSync(uploadsFile, { force: true });
    return;
  }
  writePrivate(uploadsFile, JSON.stringify(unique));
}
export function addUpload(id: string) {
  writeUploads([...readUploads(), id]);
}
export function removeUploads(gone: readonly string[]) {
  if (gone.length === 0) return;
  const removed = new Set(gone);
  writeUploads(readUploads().filter((id) => !removed.has(id)));
}
export function clearChatTmp() {
  rmSync(chatTmpDir, { recursive: true, force: true });
}
export function finishDelete() {
  rmSync(join(chatHome, "sessions"), { recursive: true, force: true });
  rmSync(file, { force: true });
  rmSync(uploadsFile, { force: true });
  clearChatTmp();
}

const Models = z.object({
  data: z
    .array(
      z.object({
        architecture: z
          .object({ input_modalities: z.array(z.string()).nullish() })
          .nullish(),
        id: z.string().min(1),
        input_modalities: z.array(z.string()).nullish(),
        name: z.string().nullish(),
      })
    )
    .min(1),
});
export async function readModels(
  plugin: ChatPlugin,
  signal?: AbortSignal,
  timeoutMs = 8000
): Promise<ChatModelDisplay[]> {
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
  return Models.parse(await response.json()).data.map((m) => {
    const modalities =
      m.architecture?.input_modalities ?? m.input_modalities ?? [];
    return displayModelOf({
      id: m.id,
      name: m.name,
      takesPictures: modalities.includes("image"),
    });
  });
}

/** Prepaid dollars left with the plugin's host, and what counts as full: the balance after the last top-up. */
const Budget = z.object({
  full: z.number(),
  installId: z.string(),
  left: z.number(),
});
export type ChatBudget = z.infer<typeof Budget>;
/** A rise this large is a top-up; a smaller one is a charge given back. */
const TOP_UP_DOLLARS = 1;
export function budgetAfter(
  before: ChatBudget | undefined,
  installId: string,
  balance: number
): ChatBudget {
  const left = Math.max(0, balance);
  const sameFull =
    before?.installId === installId && left - before.left < TOP_UP_DOLLARS
      ? before.full
      : 0;
  return { full: Math.max(sameFull, left), installId, left };
}
export const budgetViewOf = ({ full, left }: ChatBudget) => ({
  fraction: full > 0 ? left / full : 0,
  text:
    left > 0 && left < 0.01
      ? "Less than $0.01 left"
      : `$${left.toFixed(2)} left`,
});

const Credits = z.object({
  data: z.object({ total_credits: z.number(), total_usage: z.number() }),
});
/** The balance now. Undefined when the host doesn't tell this key. */
export async function readBalance(
  plugin: ChatPlugin,
  key: string
): Promise<number | undefined> {
  // Privacy: the enabled plugin's chosen host receives its own key, to say what is left on it. Disable the plugin to stop it.
  const response = await fetch(
    `${plugin.chat.url.replace(/\/+$/u, "")}/credits`,
    {
      headers: { authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    }
  );
  if (!response.ok) return undefined;
  const { data } = Credits.parse(await response.json());
  const balance = data.total_credits - data.total_usage;
  return Number.isFinite(balance) ? balance : undefined;
}
function readBudget(): ChatBudget | undefined {
  try {
    return Budget.parse(JSON.parse(readFileSync(budgetFile, "utf8")));
  } catch {
    // None yet, or unreadable: this balance is the new full.
    return undefined;
  }
}
/** Remembers a balance, so what counts as full outlives a restart. */
export function saveBalance(installId: string, balance: number): ChatBudget {
  const budget = budgetAfter(readBudget(), installId, balance);
  writePrivate(budgetFile, JSON.stringify(budget));
  return budget;
}
