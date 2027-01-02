import { basename, join } from "node:path";

import { readJsonIfThere } from "../../../core/files";
import { sha256Hex } from "../../../core/hash";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import {
  LIFE_SKILLS,
  LIFE_STATE_DIR,
  lifeSkillFileOf,
} from "../../../core/paths";
import { WINDOWS, isMac, isOwnLife } from "../../../core/platform";
import { settings } from "../../../core/settings";
import { briefText } from "../../../models/prompt-parts";
import { payments } from "../../../payments/backend";
import type { Agent, Runtime, Update } from "../../contracts/contract";
import type { T3Client } from "./t3-client";
import { T3CallFailed } from "./t3-client";
import { newestCompactionOf } from "./t3-compaction";
import type { T3ProcessHost, T3RuntimeDeps } from "./t3-process-host";
import { observed, threadError, toolDoorsOf } from "./t3-process-host";
import type { ActiveT3Turn, RunningT3, T3TurnContext } from "./t3-turn";
import { T3ProviderThread, t3RowsOf } from "./t3-wire";

/** What a read-only turn is told of its limit up front, by the tool servers it has; the guard enforces it. Pure. */
export const readsLimitOf = (servers: string[]) =>
  `On this turn you can call only the tools of ${servers.map((n) => `\`${n}\``).join(" and ")}; your provider's tool-schema lookup also runs; any other tool call is refused here.`;

/** What holds for a task the agent delegates (`delegate_task`), the facts Life's code enforces. */
const DELEGATED_TASKS =
  "Tasks you delegate with `delegate_task` live within this turn: it stays open until each has delivered its result to you, and Stop stops them with it.";

/** Life's own skills, named by file: no provider lists them, and none of the owner's own reaches an agent on Claude. */
const SKILL_GUIDE = [
  "Life's built-in skills. Read the relevant file before that work.",
  ...LIFE_SKILLS.map(([name, task]) => `${task}: \`${lifeSkillFileOf(name)}\``),
].join("\n");

/** How a file reaches the owner: said up front, as an agent that found no way put one on a provider's page (23 Dec 2026) or gave a path his phone can't open. */
const MADE_FILES =
  "A file you made or found for the owner (a document, a spreadsheet, an image) opens in Life's thread itself: `keep_file`, then the block it returns, in your final answer or work result. A path on this computer opens nothing on the owner's phone. `life:visual` is for what you draw in code.";

/**
 * Where a page or anything shared through a link goes, on every provider (the owner's rulings of 23 Dec 2026). The
 * guard knows provider tools by name alone (`providerPublishRefusalOf`); this holds for one that appears later.
 */
const LIFE_WEB_PAGES =
  "Anything made to open or share through a link (a page, site, report, game or \"artifact\") is a Life web page, on the owner's own address: `create_web_page_draft`, then `publish_web_page` when the owner asked for it. Never an AI provider's own artifacts, sites or hosting.";

/**
 * A turn's own instructions: the agent's standing rules, then what holds on every request (`Agent.inForce`: Life's
 * voice, his standing instructions), then a read-only turn's limit (`readsLimitOf` its
 * tool servers, `toolDoorsOf`'s) or, on a full turn, what holds for its delegated tasks (a worker's), where Life's skills are, where a page to share goes and, on the
 * owner's own Life, how a picture shows and the computer it runs on (`host-access`), then which instances its scope lets see its work (`Agent.recipients`). All go at instruction priority,
 * never into the message as quoted text. Pure.
 */
export const instructionsOf = (
  agent: Pick<
    Agent,
    "inForce" | "isMainSession" | "power" | "recipients" | "rules"
  >,
  servers: string[],
  host: string = WINDOWS ? "Windows" : isMac ? "macOS" : "unknown",
  isOwn = isOwnLife()
) =>
  [
    agent.rules?.trim(),
    agent.inForce?.trim(),
    agent.power === "reads"
      ? readsLimitOf(servers)
      : // The main session delegates none (`mainHelperRefusalOf`): its long work is a worker's.
        [
          agent.isMainSession === true ? undefined : DELEGATED_TASKS,
          SKILL_GUIDE,
          LIFE_WEB_PAGES,
          isOwn ? MADE_FILES : undefined,
        ]
          .filter(Boolean)
          .join("\n"),
    // A second Life's owner is not whose computer this is.
    agent.power !== "reads" && isOwn
      ? briefText(
          "host-access.v5",
          [agent.isMainSession === true ? "main" : "worker"],
          { host }
        )
      : undefined,
    agent.recipients &&
      `This work's scope lets only these agent programs see it: ${agent.recipients.join(", ")}. A task you delegate names one of them as \`target.providerInstanceId\`; any other is refused.`,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n\n");

/** A thread's or project's title in the owner's T3 app, tagged as Life's ("Life · …"); a title already tagged, or Life's own name, kept. */
export const lifeTitleOf = (title: string) => {
  const t = title.trim();
  return t === "Life" || t.startsWith("Life · ") ? t : `Life · ${t}`;
};

export const projectIdOf = (folder: string) =>
  `life-${sha256Hex(folder).slice(0, 16)}`;

export const currentToolState = (): string =>
  `${JSON.stringify(readJsonIfThere(join(LIFE_STATE_DIR, "plugins", "state.json")) ?? null)}|${payments() ? "1" : "0"}|${settings().agentAccess ?? "full"}`;

/** Only the first assistant text can label this run. Keep at most a tag's worth across stream chunks. */
export const planKeeperOf = (
  deps: Pick<T3RuntimeDeps, "keepTurnPlan">,
  agentId: string
) => {
  let opening: string | undefined = "";
  return (u: Update) => {
    try {
      if (u.kind === "plan") {
        deps.keepTurnPlan(agentId, u.steps);
      } else if (u.kind === "words" && opening !== undefined) {
        opening = (opening + u.text.slice(0, 128)).slice(0, 128);
        if (opening.length < 128 && !opening.includes("</subject>")) return;
        const subject = /^\s*<subject>([^<>\p{Cc}]+)<\/subject>/u
          .exec(opening)?.[1]
          ?.trim();
        opening = undefined;
        if (
          subject !== undefined &&
          subject !== "" &&
          Array.from(subject).length <= 20
        ) {
          deps.keepTurnPlan(agentId, subject);
        }
      }
    } catch (error) {
      observed("turnPlan")(error);
    }
  };
};

export function createT3ThreadPool(deps: T3RuntimeDeps, host: T3ProcessHost) {
  const active = new Map<string, ActiveT3Turn>();
  /** Each thread's unload after its last run: the next turn on it waits for it. */
  const unloading = new Map<string, Promise<void>>();
  const unconfirmed = new Map<string, string>();
  /** Aborts a post-turn prompt-suggestion wait immediately when a new turn or stop begins. */
  const suggestionAborts = new Map<string, () => void>();
  /** Threads whose last unload/cleanup failed or saw unexpected activity: must cleanly unload before arming again. */
  const dirtyThreads = new Set<string>();
  /** Latest known T3 run id of a warm thread, to detect unexpected post-turn runs before rearming. */
  const lastKnownRuns = new Map<string, string>();
  /** Offered dynamic tool state last seen by a warm thread (`tools.listChanged` is false, so changes require unload). */
  const lastToolStates = new Map<string, string>();
  /** The title Life last gave each thread in this process: a turn renames its thread only when its title differs. */
  const titles = new Map<string, string>();

  /**
   * Gives thread `threadId` `title` (T3's own rename, `thread.metadata.update`, as T3's app sends it), unless Life gave
   * it that title already. Never awaited by a turn and never throws: a failed rename is logged and tried again next turn.
   */
  const retitle = (client: T3Client, threadId: string, title: string) => {
    if (titles.get(threadId) === title) {
      return;
    }
    titles.set(threadId, title);
    client
      .dispatch({ threadId, title, type: "thread.metadata.update" })
      .catch((error: unknown) => {
        if (titles.get(threadId) === title) {
          titles.delete(threadId);
        }
        log("agent-service.runtime", {
          runtime: "t3",
          thread: threadId,
          what: "t3.rename_failed",
          ...errorOf(threadError(threadId, error)),
        });
      });
  };

  /**
   * Unloads thread `threadId` across all active provider sessions and revokes its MCP credentials (patch 0015's
   * `host.unloadThread` when available, else `provider-session.detach` with `revokeMcpCredential: true`). Returns
   * true only when unload succeeded; on failure marks the thread dirty so the next turn fails closed until cleaned.
   */
  const unload = async (
    client: T3Client,
    threadId: string
  ): Promise<boolean> => {
    try {
      if (client.unloadThread) {
        await client.unloadThread(threadId);
      } else {
        const threads = t3RowsOf(
          T3ProviderThread,
          (await client.projection(threadId)).providerThreads
        );
        const sessions = new Set(
          threads.flatMap((t) =>
            t.providerSessionId !== null ? [t.providerSessionId] : []
          )
        );
        await Promise.all(
          [...sessions].map((providerSessionId) =>
            client.dispatch({
              providerSessionId,
              reason: "Life's turn ended",
              revokeMcpCredential: true,
              threadId,
              type: "provider-session.detach",
            })
          )
        );
      }
      dirtyThreads.delete(threadId);
      lastKnownRuns.delete(threadId);
      lastToolStates.delete(threadId);
      return true;
    } catch (error) {
      dirtyThreads.add(threadId);
      log("agent-service.runtime", {
        runtime: "t3",
        thread: threadId,
        what: "t3.unload_failed",
        ...errorOf(threadError(threadId, error)),
      });
      return false;
    }
  };

  /**
   * Stops whatever tasks thread `threadId` delegated once its turn ended. Returns true when confirmed, false on error
   * (callers treat false as non-quiescent and force an unload).
   */
  const stopLeftTasks = async (
    client: T3Client,
    threadId: string
  ): Promise<boolean> => {
    try {
      await client.dispatch({
        reason: "Life's turn ended",
        stopDelegatedTasks: true,
        threadId,
        type: "thread.stop",
      });
      return true;
    } catch (error) {
      observed("stop left tasks")(threadError(threadId, error));
      return false;
    }
  };

  const stopRun = async (threadId: string) => {
    const a = active.get(threadId);
    if (!a) {
      return;
    }
    a.stopping();
    const r = await host.up();
    await r.client.dispatch({
      reason: "Life stopped the turn",
      stopDelegatedTasks: true,
      threadId,
      type: "thread.stop",
    });
  };

  const sessionOf: Runtime["session"] = async (ref) => {
    if (active.has(ref)) {
      return { state: "running" };
    }
    const r = await host.up();
    try {
      const projection = await r.client.projection(ref);
      // A deleted thread keeps a tombstone T3 still answers for: never resumed.
      return typeof projection.thread?.deletedAt === "string"
        ? { state: "gone" }
        : { compaction: newestCompactionOf(projection), state: "idle" };
    } catch (error) {
      if (error instanceof T3CallFailed && error.kind === "refused") {
        return { state: "gone" };
      }
      throw error;
    }
  };

  /**
   * Gives the turn on `threadId` `text` now: steered into its run under way, or, while it waits for a task's result, a
   * run of the turn started at once with it (the waiting turn follows T3's next run). True once T3 took it, false when no
   * turn runs there or T3 refused; throws when unsure.
   */
  const steerInto = async (threadId: string, text: string) => {
    const a = active.get(threadId);
    const runId = a?.runId();
    if (!a || (runId === undefined && !a.isWaiting())) {
      return false;
    }
    const settle = runId === undefined ? a.starting() : undefined;
    const messageId = deps.newId();
    if (runId !== undefined) {
      a.noteSteered(messageId);
    }
    let isTaken = false;
    try {
      const r = await host.up();
      if (active.get(threadId) !== a || a.isAccessCurrent?.() === false) {
        a.dropSteered(messageId);
        return false;
      }
      await r.client.dispatch({
        attachments: [],
        createdBy: "user",
        creationSource: "server",
        dispatchMode:
          runId === undefined
            ? { type: "start_immediately" }
            : { targetRunId: runId, type: "steer_active" },
        messageId,
        text,
        threadId,
        type: "message.dispatch",
      });
      isTaken = true;
      return true;
    } catch (error) {
      if (error instanceof T3CallFailed && error.kind === "refused") {
        a.dropSteered(messageId);
        return false;
      }
      throw error;
    } finally {
      settle?.(isTaken);
    }
  };

  const turnContextOf = (
    r: RunningT3,
    agent: Agent,
    projectId: string
  ): T3TurnContext => ({
    active,
    deps,
    dirtyThreads,
    instructionsText: agent.isolated
      ? [
          agent.rules,
          agent.inForce,
          "Isolated work can use only the listed Life lookups. Report missing access and any uncertainty.",
        ]
          .filter(Boolean)
          .join("\n\n")
      : agent.pluginChat
        ? (agent.rules ?? "")
        : instructionsOf(agent, Object.keys(toolDoorsOf())),
    lastKnownRuns,
    observed: agent.pluginChat
      ? (what: string) => () => observed(what)(new Error("Plugin chat"))
      : observed,
    projectId,
    projectTitle: lifeTitleOf(basename(agent.folder) || "Life"),
    r,
    retitle,
    steerInto,
    stopLeftTasks,
    stopRun,
    suggestionAborts,
    title: lifeTitleOf(agent.title),
    titles,
    unload,
    unconfirmed,
    unloading,
  });

  const handleServerExit = (code: unknown) => {
    dirtyThreads.clear();
    lastKnownRuns.clear();
    lastToolStates.clear();
    for (const abort of [...suggestionAborts.values()]) {
      abort();
    }
    for (const a of active.values()) {
      a.cut({
        failure: "host",
        ok: false,
        why: `the embedded T3 server ended (${String(code)})`,
      });
    }
  };

  return {
    active,
    dirtyThreads,
    handleServerExit,
    lastKnownRuns,
    lastToolStates,
    retitle,
    sessionOf,
    steerInto,
    stopLeftTasks,
    stopRun,
    suggestionAborts,
    titles,
    turnContextOf,
    unconfirmed,
    unload,
    unloading,
  };
}
