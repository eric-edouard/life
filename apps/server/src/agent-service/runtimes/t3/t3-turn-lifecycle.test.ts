import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_SERVICE_AGENT_FOLDERS,
  LIFE_STATE_DIR,
} from "../../../core/paths";
import { fakeT3Runtime } from "../../test-support/t3-runtime-harness";
import { dispatchT3TurnMessage } from "./t3-turn-lifecycle";

const OWN = join(AGENT_SERVICE_AGENT_FOLDERS, "agt_0123456789ab");
const ELSEWHERE = join(LIFE_STATE_DIR, "not-an-agent-folder");

afterEach(() => {
  rmSync(OWN, { force: true, recursive: true });
});

/** Dispatches a turn on `folder` and answers whether it was there when T3 was asked. */
async function wasThere(folder: string, ref: string | null) {
  let isThere: boolean | undefined;
  const { client } = fakeT3Runtime();
  const seen =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A) => {
      isThere ??= existsSync(folder);
      return call(...args);
    };
  await dispatchT3TurnMessage(
    {
      client: {
        ...client,
        createProject: seen(client.createProject),
        dispatch: seen(client.dispatch),
      },
      projectId: "life-1",
      projects: new Set(),
      projectTitle: "Life",
      retitle: () => undefined,
      title: "Trip",
      titles: new Map(),
    },
    {
      agentFolder: folder,
      messageId: "m1",
      modelSelection: { instanceId: "codex", model: "gpt" },
      ref,
      text: "Go on.",
      threadId: "thread-1",
    }
  );
  return isThere;
}

test("an agent's own folder that a move left behind is made again before T3 is asked", async () => {
  expect(await wasThere(OWN, null)).toBe(true);
  rmSync(OWN, { recursive: true });
  expect(await wasThere(OWN, "thread-1")).toBe(true);
});

test("a folder outside Life's own agent folders is never made", async () => {
  expect(await wasThere(ELSEWHERE, null)).toBe(false);
});
