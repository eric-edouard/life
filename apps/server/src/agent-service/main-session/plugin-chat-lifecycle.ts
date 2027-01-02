import { clock } from "../../core/clock";
import { log } from "../../core/log";
import type { ChatPlugin, ChatPluginReader } from "../contracts/contract";
import type { ChatModelDisplay } from "../runtimes/plugin-chat-home";
import {
  deleteChatPendingUpload,
  deleteChatThread,
  startChatRuntime,
} from "../runtimes/plugin-chat-runtime";
import {
  isT3ThreadPurged,
  purgeT3PendingUploads,
  purgeT3ThreadFiles,
} from "../store/t3-purge";
import {
  budgetViewOf,
  clearChatTmp,
  finishDelete,
  readBalance,
  readChat,
  readModels,
  readUploads,
  removeUploads,
  saveBalance,
  saveChat,
} from "./plugin-chat-record";
import type { ChatBudget } from "./plugin-chat-record";

// Cohesive lifecycle controller for Plugin Chat's model catalog cache, prepaid balance refresh,
// pending upload cleanup, retry timer, and deletion state machine.

export interface ActivePluginChat {
  abort: AbortController;
  done: Promise<void>;
}

export function createPluginChatLifecycle(deps: {
  getActive: () => ActivePluginChat | undefined;
  onChanged: () => void;
}) {
  let catalog:
    | { id: string; models: ChatModelDisplay[]; until: number }
    | undefined;
  let budget:
    | { asking: boolean; id: string; until: number; value?: ChatBudget }
    | undefined;
  let deleting: Promise<void> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  async function modelsFor(p: ChatPlugin, signal?: AbortSignal) {
    if (catalog?.id === p.installId && catalog.until > clock().getTime())
      return catalog.models;
    const models = await readModels(p, signal);
    catalog = { id: p.installId, models, until: clock().getTime() + 60000 };
    return models;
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
    deps.onChanged();
  }

  /**
   * What is left, as last read. Only an open chat asks (`isOpen`): on the side, one read at a time, at most once a
   * minute and after each reply. Never a wait.
   */
  function budgetFor(
    plugins: ChatPluginReader,
    p: ChatPlugin,
    isOpen: boolean
  ) {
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

  function markBudgetStale() {
    if (budget) budget.until = 0;
  }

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

  function scheduleCleanupRetry() {
    if (retryTimer !== undefined) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (readChat()?.deletion) {
        resumeDelete();
        return;
      }
      if (readUploads().length > 0 && deps.getActive() === undefined) {
        void cleanupPendingUploads(true).then((ok) => {
          if (!ok) scheduleCleanupRetry();
        });
      }
    }, 5000);
    retryTimer.unref();
  }

  async function erase() {
    await deps.getActive()?.done;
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
        deps.onChanged();
      });
  }

  async function beginDelete() {
    const record = readChat();
    if (record) {
      if (!record.deletion) saveChat({ ...record, deletion: "deleting" });
      deps.getActive()?.abort.abort();
      resumeDelete();
    } else {
      const running = deps.getActive();
      if (running) {
        running.abort.abort();
        await running.done;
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
    deps.onChanged();
  }

  const isDeleting = () => Boolean(deleting);
  const hasDeletion = () =>
    Boolean(readChat()?.deletion) || deleting !== undefined;

  return {
    beginDelete,
    budgetFor,
    cleanupPendingUploads,
    hasDeletion,
    isDeleting,
    markBudgetStale,
    modelsFor,
    resumeDelete,
    scheduleCleanupRetry,
  };
}
