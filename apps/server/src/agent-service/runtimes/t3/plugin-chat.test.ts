import { Database } from "bun:sqlite";
import { setSystemTime, spyOn, mock, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../../core/clock";
import { LIFE_STATE_DIR } from "../../../core/paths";
import { localKey } from "../../../host/connector/local-key";
import * as secrets from "../../../plugins/plugin-secrets";
import {
  pluginChatFetch,
  startPluginChat,
} from "../../main-session/plugin-chat";
import * as records from "../../main-session/plugin-chat-record";
import { endEntryWith, openEntry } from "../../main-session/thread-entries";
import { agentToolRequestHandler } from "../../registered-agent-tools/agent-tool-server";
import { holdTurnSession } from "../../store/agent-session-writes";
import {
  createT3ToolHooksHarness,
  T3_HOOKS_BUILT,
  T3_HOOKS_PI,
} from "../../test-support/t3-tool-hooks-harness";
import { setup } from "../../test-support/test-agent-service";
import * as connector from "../connector-reads";
import { guardToolHooksOf } from "../send-guard-env";
import { readT3Catalog, requireT3Selection } from "./t3-catalog";
import { chatHome } from "./t3-plugin-chat";
import * as purge from "./t3-purge";
import { isT3ThreadPurged } from "./t3-purge";
import {
  T3_RUNTIMES,
  t3RuntimesOf,
  toolDoorsOf,
  REAL_T3_RUNTIME_DEPS,
} from "./t3-runtime";

// Read live SQLite rows, not free pages and WAL frames, which can retain deleted bytes.
function retainedWords(dir: string) {
  const found: string[] = [];
  const hasWords = (value: string) =>
    /madeupownerword|madeupanswerword|madeuperrorword/.test(value);
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const path = join(dir, name);
    if (!statSync(path).isFile() || /-(shm|wal)$/.test(name)) continue;
    if (name.endsWith(".sqlite")) {
      // Reopen a copy after shutdown so SQLite can recover its own WAL without touching the evidence.
      const folder = mkdtempSync(join(dir, "inspect-"));
      const copy = join(folder, "copy.sqlite");
      copyFileSync(path, copy);
      if (existsSync(`${path}-wal`)) copyFileSync(`${path}-wal`, `${copy}-wal`);
      const db = new Database(copy);
      try {
        for (const { tableName } of db
          .query<{ tableName: string }, []>(
            "select name as tableName from sqlite_schema where type='table'"
          )
          .all()) {
          const table = tableName.replaceAll('"', '""');
          const rows = db.query(`select * from "${table}"`).iterate();
          for (const row of rows)
            if (hasWords(JSON.stringify(row))) {
              found.push(`${name}/${table}`);
              break;
            }
        }
      } finally {
        db.close();
        rmSync(folder, { recursive: true, force: true });
      }
    } else if (hasWords(readFileSync(path, "utf8"))) found.push(name);
  }
  return found;
}
const bodySchema = z.object({
  model: z.literal("example-large"),
  stream: z.literal(true),
  provider: z.object({ zdr: z.literal(true) }),
  tools: z
    .array(z.object({ function: z.object({ name: z.string() }) }))
    .optional(),
});

for (const access of [false, true])
  test.skipIf(T3_HOOKS_BUILT === undefined || T3_HOOKS_PI === null)(
    `real Pi with Access ${access} filters the request, but T3 hides the purged tombstone`,
    async () => {
      const { agentService: s, dir } = setup();
      setSystemTime();
      endEntryWith(
        s.db,
        openEntry(s.db, { words: "fictitioushistory" }),
        "ended",
        true,
        true
      );
      s.ownerSituation = () =>
        Promise.resolve({ built: "", text: "fictitioussituation" });
      const own = spyOn(connector, "isReadingThisLife").mockReturnValue(true);
      const door = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: agentToolRequestHandler(s),
      });
      const url = door.url.origin;
      const failures: Record<string, string> = {
        history: "credit",
        rate: "busy",
        host: "No host",
        cut: "interrupted",
      };
      const cases = [
        "none",
        "history",
        "situation",
        "both",
        "compact",
        ...(access ? [] : ["rate", "host", "cut"]),
      ];
      mkdirSync(chatHome, { recursive: true });
      writeFileSync(
        join(chatHome, "settings.json"),
        JSON.stringify({
          retry: { enabled: false, provider: { maxRetries: 0 } },
          compaction: { keepRecentTokens: 1 },
        })
      );
      const summary = (s: string) =>
        s.includes("You are a context summarization assistant");

      const h = createT3ToolHooksHarness({
        pluginKeyOnly: !access,
        async reply(path: string, body: string) {
          expect(path.endsWith("/chat/completions")).toBe(true);
          // A host error can quote the request. The quote must disappear with the chat.
          if (body.includes("declinereply")) {
            const code = body.includes("madeupownerwordrate")
              ? 429
              : body.includes("madeupownerwordhost")
                ? 404
                : 402;
            if (body.includes("madeupownerwordcut"))
              return new Response(
                'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"partial"}}]}\n\n',
                { headers: { "Content-Type": "text/event-stream" } }
              );
            return Response.json(
              {
                error: {
                  message: `${code} madeuperrorword ${/madeupownerword\w+/u.exec(body)?.[0] ?? ""}`,
                  code,
                },
              },
              { status: code }
            );
          }
          const chunk = (delta: object, finishReason: string | null) =>
            JSON.stringify({
              id: "test",
              object: "chat.completion.chunk",
              model: "example-large",
              created: 123,
              ...(finishReason &&
              body.includes("madeupownerwordcompact") &&
              !summary(body) &&
              !body.includes("continueafter")
                ? {
                    usage: {
                      prompt_tokens: 120000,
                      completion_tokens: 10,
                      total_tokens: 120010,
                    },
                  }
                : {}),
              choices: [{ index: 0, delta, finish_reason: finishReason }],
            });
          const lookup =
            body.includes("followupwithlookup") &&
            !body.includes('"role":"tool"');
          if (body.includes("holdreply")) await Bun.sleep(2000);
          return new Response(
            [
              ...(lookup
                ? [
                    chunk(
                      {
                        role: "assistant",
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_1",
                            type: "function",
                            function: {
                              name: "mcp__life_connector__read_open_todo_items",
                              arguments: "{}",
                            },
                          },
                        ],
                      },
                      null
                    ),
                    chunk({}, "tool_calls"),
                  ]
                : [
                    chunk(
                      { role: "assistant", content: "madeupanswerword" },
                      null
                    ),
                    chunk({}, "stop"),
                  ]),
              "[DONE]",
            ]
              .map((x) => `data: ${x}\n\n`)
              .join(""),
            { headers: { "Content-Type": "text/event-stream" } }
          );
        },
        doors: toolDoorsOf(url),
        async afterRestart(client) {
          await client.refreshProvider("plugin-chat");
          await client.refreshProvider("pi");
          const config = z
            .object({
              providers: z.array(
                z.object({
                  instanceId: z.string(),
                  models: z.array(z.object({ slug: z.string() })),
                })
              ),
            })
            .parse(await client.config());
          const normal = await requireT3Selection(client, {
            instanceId: "pi",
          }).catch(() => null);
          expect(normal?.model?.startsWith("plugin-chat/") ?? false).toBe(
            false
          );
          expect(
            config.providers
              .find((p) => p.instanceId === "plugin-chat")
              ?.models.some((m) => m.slug === "plugin-chat/example-large")
          ).toBe(true);
          expect(
            config.providers
              .find((p) => p.instanceId === "pi")
              ?.models.some((m) => m.slug.startsWith("plugin-chat/"))
          ).toBe(false);
        },
        async run(client, server, work, base, host) {
          const proof = purge.isT3ThreadPurged;
          spyOn(purge, "isT3ThreadPurged").mockImplementation((id, accepted) =>
            proof(id, accepted, base)
          );
          const connection = spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(
            client
          );
          const model = { id: "example-large", name: "Example Large" };
          const plugin = {
            id: "side-chat",
            name: "Side chat",
            installId: randomUUID(),
            chat: {
              url: host,
              secret: "CHAT_KEY",
              model: model.id,
              request: { provider: { zdr: true } },
            },
          };
          const installed = spyOn(records, "readChatPlugin").mockReturnValue(
            plugin
          );
          spyOn(records, "readModels").mockResolvedValue([model]);
          spyOn(secrets, "readPluginSecrets").mockReturnValue({
            CHAT_KEY: "synthetic",
          });
          const call = (op: string, body?: object) =>
            pluginChatFetch(
              s,
              new Request(`http://127.0.0.1/plugin-chat?op=${op}`, {
                method: "POST",
                headers: { authorization: `Bearer ${localKey()}` },
                body: JSON.stringify(body),
              })
            );
          const runtime = t3RuntimesOf({
            ...REAL_T3_RUNTIME_DEPS,
            clientOf: () => client,
            clearSessionFiles: () => undefined,
            holdTurnSession: (agent, session) =>
              holdTurnSession(s.db, agent, session),
            start: () => Promise.resolve(server),
          }).runtime("plugin-chat");
          s.runtimes["plugin-chat"] = {
            ...runtime,
            talk: (agent, ...args) =>
              runtime.talk(
                {
                  ...agent,
                  folder: work,
                  agentToolConnection: { ...agent.agentToolConnection, url },
                },
                ...args
              ),
          };
          for (const scenario of cases) {
            const switches = {
              accessToLife: access,
              continueConversation: ["both", "history"].includes(scenario),
              knowsSituation: ["both", "situation"].includes(scenario),
            };
            const body = {
              id: randomUUID(),
              text: `madeupownerword${scenario}`,
              model: model.id,
              switches,
            };
            expect((await call("model", { model: model.id })).status).toBe(202);
            const stream = (await call("stream")).body?.getReader();
            if (!stream) throw new Error("Missing stream");
            const initial = new TextDecoder().decode(
              (await stream.read()).value
            );
            expect(initial).toContain('"chat":');
            await stream.cancel();
            const first = call("send", body);
            expect(
              (await call("send", { ...body, id: randomUUID() })).status
            ).toBe(409);
            expect((await first).status).toBe(202);
            expect((await call("send", body)).status).toBe(202);
            const limit = clock().getTime() + 15000;
            const state = async () =>
              z
                .object({
                  isReplying: z.boolean(),
                  messages: z.array(
                    z.object({
                      text: z.string(),
                      ended: z.string(),
                      why: z.string().optional(),
                    })
                  ),
                  unavailable: z.string().nullable(),
                })
                .parse(await (await call("state")).json());
            while ((await state()).isReplying && clock().getTime() < limit)
              await Bun.sleep(70);
            expect((await state()).messages.map((m) => m.text)).toEqual([
              body.text,
              "madeupanswerword",
            ]);
            const record = records.readChat();
            if (!record) throw new Error("Missing record");
            const { threadId } = record;

            const before = await client.projection(threadId);
            expect(JSON.stringify(before.messages)).toContain(
              "madeupanswerword"
            );

            expect(JSON.stringify(await readT3Catalog(client))).not.toContain(
              "plugin-chat"
            );
            await expect(
              requireT3Selection(client, {
                instanceId: "plugin-chat",
                model: "plugin-chat/example-large",
              })
            ).rejects.toThrow();
            await expect(
              requireT3Selection(client, {
                instanceId: "pi",
                model: "plugin-chat/example-large",
              })
            ).rejects.toThrow();
            if (failures[scenario] !== undefined) {
              expect(
                (
                  await call("send", {
                    ...body,
                    id: randomUUID(),
                    text: "declinereply",
                  })
                ).status
              ).toBe(202);
              while ((await state()).isReplying && clock().getTime() < limit)
                await Bun.sleep(70);
              const failed = (await state()).messages.at(-1);
              expect(failed?.ended).toBe("failed");
              expect(failed?.why).toContain(failures[scenario]);
              expect(JSON.stringify(failed)).not.toContain("madeuperrorword");
            }
            if (scenario === "compact") {
              expect(
                (
                  await call("send", {
                    ...body,
                    id: randomUUID(),
                    text: "continueafter",
                  })
                ).status
              ).toBe(202);
              while ((await state()).isReplying && clock().getTime() < limit)
                await Bun.sleep(70);
            }
            if (scenario === "both") {
              await startPluginChat();
              const second = {
                ...body,
                id: randomUUID(),
                text: access ? "followupwithlookup" : "followupwithout",
                switches: { ...switches, accessToLife: !access },
              };
              expect((await call("send", second)).status).toBe(202);
              while ((await state()).isReplying && clock().getTime() < limit)
                await Bun.sleep(70);
              expect((await state()).messages.map((m) => m.text)).toEqual([
                body.text,
                "madeupanswerword",
                second.text,
                "madeupanswerword",
              ]);
              expect(records.readChat()?.threadId).toBe(threadId);
              expect(records.readChat()?.switches.accessToLife).toBe(access);
            }
            if (scenario === "none") {
              expect(
                (
                  await call("send", {
                    ...body,
                    id: randomUUID(),
                    text: "holdreply",
                  })
                ).status
              ).toBe(202);
              await Bun.sleep(500);
              expect((await state()).isReplying).toBe(true);
              if (!access) {
                expect((await call("stop")).status).toBe(202);
                while ((await state()).isReplying && clock().getTime() < limit)
                  await Bun.sleep(70);
                expect((await state()).isReplying).toBe(false);
              }
            }
            installed.mockReturnValue(undefined);
            expect((await state()).unavailable).toBeTruthy();
            expect(
              (await call("send", { ...body, id: randomUUID() })).status
            ).toBe(409);
            if (scenario === "situation")
              connection.mockRejectedValueOnce(new Error("offline"));
            expect((await call("delete")).status).toBe(202);
            if (scenario === "situation") {
              await Bun.sleep(50);
              expect(records.readChat()?.deletion).toBe("retrying");
              await startPluginChat();
            }
            expect((await state()).messages).toEqual([]);
            expect(
              (await call("send", { ...body, id: randomUUID() })).status
            ).toBe(409);
            // A missing projection alone cannot establish that the asynchronous purge finished.
            const deadline = clock().getTime() + 10000;
            while (records.readChat() && clock().getTime() < deadline)
              await Bun.sleep(50);
            expect(records.readChat()).toBeUndefined();
            expect(existsSync(join(chatHome, "sessions"))).toBe(false);
            installed.mockReturnValue(plugin);
            expect(isT3ThreadPurged(threadId, false, base)).toBe(true);
            expect(isT3ThreadPurged("missing", false, base)).toBe(false);
            expect(isT3ThreadPurged("missing", true, base)).toBe(true);
            await expect(client.projection(threadId)).rejects.toThrow(
              "ProjectionStoreThreadNotFoundError"
            );
          }
        },
      });
      try {
        h.freshWork();
        const result = await h.runTurns(
          "pi",
          {},
          {
            name: "Side chat",
            env: { LIFE_SEND_FACTS: "{}" },
            toolHooks: guardToolHooksOf(),
          }
        );

        expect(retainedWords(LIFE_STATE_DIR)).toEqual([]);
        expect(retainedWords(dir)).toEqual([]);

        const requests = result.heard.filter((r) =>
          r.path.endsWith("/chat/completions")
        );
        const firsts = requests.filter(
          (r) =>
            !summary(r.body) &&
            !r.body.includes("continueafter") &&
            !r.body.includes("declinereply") &&
            !r.body.includes("holdreply") &&
            !r.body.includes("followupwith")
        );
        expect(firsts).toHaveLength(cases.length);
        expect(requests.some((r) => r.body.includes('"role":"tool"'))).toBe(
          access
        );
        for (const r of requests) {
          if (summary(r.body)) {
            const compact = bodySchema.parse(JSON.parse(r.body));
            expect(compact.tools).toBeUndefined();
            expect(r.body).toContain("madeupownerwordcompact");
            continue;
          }
          if (!r.body.includes("continueafter"))
            expect(r.body).toContain("madeupownerword");
          const body = bodySchema.parse(JSON.parse(r.body));
          const tools = body.tools?.map((t) => t.function.name);
          expect(tools?.sort()).toEqual(
            access
              ? [
                  "search",
                  "fetch",
                  "read_day",
                  "read_current_situation",
                  "read_people_and_organizations",
                  "read_area_page_by_area_or_project",
                  "read_chat_history",
                  "read_places_visited",
                  "read_observation",
                  "read_memory_changes",
                  "read_matters",
                  "read_matter",
                  "read_pending_owner_requests",
                  "read_open_todo_items",
                  "read_life_calendar_appointment",
                  "search_chat_messages",
                ]
                  .map((t) => `mcp__life_connector__${t}`)
                  .sort()
              : undefined
          );
          if (r.body.includes("continueafter")) continue;
          const name = cases.find((c) =>
            r.body.includes(`madeupownerword${c}`)
          );
          expect(r.body).toContain(`madeupownerword${name}`);
          expect(r.body.includes("fictitioushistory")).toBe(
            name === "history" || name === "both"
          );
          expect(r.body.includes("fictitioussituation")).toBe(
            access || name === "situation" || name === "both"
          );
        }
        expect(requests.some((r) => summary(r.body))).toBe(true);
        expect(retainedWords(h.dir)).toEqual([]);
      } finally {
        own.mockRestore();
        mock.restore();
        void door.stop(true);
        h.cleanup();
      }
    },
    150000
  );
