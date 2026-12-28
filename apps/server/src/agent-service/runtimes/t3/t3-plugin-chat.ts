import { join } from "node:path";

import { z } from "zod";

import { cliEnv } from "../../../core/cli-env";
import { clock } from "../../../core/clock";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { writePrivate } from "../../../core/secret";
import { requireT3Selection } from "./t3-catalog";
import type { T3Client } from "./t3-client";

export const chatHome = join(LIFE_STATE_DIR, "plugin-chat");
export const chatInstance = "plugin-chat";
export const ChatModel = z.object({
  id: z.string().trim().min(1),
  name: z.string(),
});
export type ChatModel = z.infer<typeof ChatModel>;
const Settings = z.object({
  settings: z.object({
    providerInstances: z.record(
      z.string(),
      z
        .object({
          config: z
            .object({ launchArgs: z.string().optional() })
            .loose()
            .optional(),
        })
        .loose()
    ),
  }),
});

// One isolated Pi home. Provider secrets never enter the T3 settings or the process environment.
export async function prepareChatProvider(
  client: T3Client,
  input: {
    access: boolean;
    key: string;
    url: string;
    request?: Record<string, unknown>;
    models: ChatModel[];
    model: string;
    signal?: AbortSignal;
  },
  home = chatHome,
  binaryPath = Bun.which("pi", { PATH: cliEnv().PATH })
) {
  input.signal?.throwIfAborted();
  if (binaryPath === null) throw new Error("Pi is unavailable.");
  const sessions = join(home, "sessions");
  if (sessions.includes('"')) throw new Error("Invalid session folder.");
  const launchArgs = `--session-dir "${sessions.replaceAll("\\", "/")}" ${input.access ? '--no-builtin-tools --tools "mcp__life_connector__*"' : "--no-tools"}`;
  writePrivate(
    join(home, "auth.json"),
    JSON.stringify({ [chatInstance]: { type: "api_key", key: input.key } })
  );
  writePrivate(
    join(home, "models.json"),
    JSON.stringify({
      providers: {
        [chatInstance]: {
          api: "openai-completions",
          baseUrl: input.url,
          models: input.models.map((m) => ({
            ...m,
            samplingParams: input.request,
          })),
        },
      },
    })
  );
  const instance = {
    driver: "pi",
    enabled: true,
    config: { binaryPath, launchArgs },
    environment: [
      { name: "PI_CODING_AGENT_DIR", sensitive: false, value: home },
      { name: "PI_OFFLINE", sensitive: false, value: "1" },
    ],
  };
  await client.rpc("server.updateSettings", {
    patch: {},
    providerInstanceMutation: {
      operation: "upsert",
      instanceId: chatInstance,
      instance,
    },
  });
  const selection = {
    instanceId: chatInstance,
    model: `${chatInstance}/${input.model}`,
  };
  const deadline = clock().getTime() + 15000;
  do {
    input.signal?.throwIfAborted();
    await client.refreshProvider(chatInstance);
    const current = Settings.parse(await client.config()).settings
      .providerInstances[chatInstance];
    if (current?.config?.launchArgs === launchArgs) {
      const ready = await requireT3Selection(client, selection, true).catch(
        () => null
      );
      if (ready?.model === selection.model) return selection;
    }
    await Bun.sleep(200);
  } while (clock().getTime() < deadline);
  throw new Error("Pi could not load the chat model.");
}
