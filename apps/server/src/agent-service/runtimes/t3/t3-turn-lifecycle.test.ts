import { afterEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  AGENT_SERVICE_AGENT_FOLDERS,
  LIFE_STATE_DIR,
} from "../../../core/paths";
import type { T3Client } from "./t3-client";
import { dispatchT3TurnMessage } from "./t3-turn-lifecycle";

const OWN = join(AGENT_SERVICE_AGENT_FOLDERS, "agt_0123456789ab");
const ELSEWHERE = join(LIFE_STATE_DIR, "not-an-agent-folder");

afterEach(() => {
  rmSync(OWN, { force: true, recursive: true });
});

/** Dispatches a turn on `folder` and answers whether it was there when T3 was asked. */
async function wasThere(folder: string, ref: string | null) {
  let isThere: boolean | undefined;
  const asked = () => {
    isThere ??= existsSync(folder);
    return Promise.resolve();
  };
  await dispatchT3TurnMessage(
    {
      client: {
        createProject: asked,
        dispatch: asked,
        launch: asked,
      } as unknown as T3Client,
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
