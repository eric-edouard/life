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
import { reconcileAgentService } from "../../agent-turns/recover-agent-turns";
import type { ChatPlugin, ChatPluginReader } from "../../contracts/contract";
import {
  pluginChatFetch,
  startPluginChat,
} from "../../main-session/plugin-chat";
import * as records from "../../main-session/plugin-chat-record";
import { endEntryWith, openEntry } from "../../main-session/thread-entries";
import { agentToolRequestHandler } from "../../registered-agent-tools/agent-tool-server";
import { openAgentServiceStore } from "../../store/agent-service-writes";
import type { AgentService } from "../../store/agent-service-writes";
import { holdTurnSession } from "../../store/agent-session-writes";
import * as purge from "../../store/t3-purge";
import { isT3ThreadPurged } from "../../store/t3-purge";
import {
  createT3ToolHooksHarness,
  T3_HOOKS_BUILT,
  T3_HOOKS_PI,
} from "../../test-support/t3-tool-hooks-harness";
import { setup } from "../../test-support/test-agent-service";
import * as connector from "../connector-reads";
import { chatHome } from "../plugin-chat-home";
import { guardToolHooksOf } from "../send-guard-env";
import { delegationRefusalOf } from "../tool-guard";
import {
  agentChoicesOf,
  readT3Catalog,
  requireT3Selection,
} from "./t3-catalog";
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
        "rate",
        "host",
        "cut",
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
              ...(finishReason !== null &&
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
          const piDefault = await requireT3Selection(client, {
            instanceId: "pi",
            model: "default",
          }).catch(() => null);
          // When pluginKeyOnly (!access), Pi has no other key so "Pi default" must refuse (null).
          // When Pi has its own key (access), "Pi default" resolves to pi/default, never plugin-chat.
          expect(normal).toEqual(
            access ? { instanceId: "pi", model: "default" } : null
          );
          expect(piDefault).toEqual(
            access ? { instanceId: "pi", model: "default" } : null
          );
          await expect(
            requireT3Selection(client, {
              instanceId: "plugin-chat",
              model: "plugin-chat/example-large",
            })
          ).rejects.toThrow();
          await expect(
            requireT3Selection(client, { instanceId: "plugin-chat" })
          ).rejects.toThrow();
          await expect(
            requireT3Selection(client, {
              instanceId: "pi",
              setupProvider: "pi",
            })
          ).rejects.toThrow();
          const catalog = await readT3Catalog(client);
          expect(catalog.some((p) => p.instanceId === "plugin-chat")).toBe(
            false
          );
          expect(catalog.some((p) => p.instanceId === "pi")).toBe(access);
          const choices = JSON.stringify(agentChoicesOf(catalog));
          expect(choices).not.toContain("plugin-chat");
          expect(choices).not.toContain("example-large");
          expect(
            delegationRefusalOf(
              "mcp__t3_code_direct__delegate_task",
              { target: { driverKind: "pi" } },
              undefined
            )
          ).toBeTruthy();
          expect(
            delegationRefusalOf(
              "mcp__t3_code_direct__delegate_task",
              { target: { providerInstanceId: "plugin-chat" } },
              undefined
            )
          ).toBeTruthy();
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
          const model = {
            id: "example-large",
            name: "Example Large",
            family: "example-large",
            takesPictures: false,
          };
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
          let currentPlugin: ChatPlugin | undefined = plugin;
          const chatPlugins: ChatPluginReader = {
            readKey: () => "synthetic",
            readPlugin: () => currentPlugin,
          };
          s.chatPlugins = chatPlugins;
          spyOn(records, "readModels").mockResolvedValue([model]);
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
              await startPluginChat(chatPlugins);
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
              // T3 has rewritten the first finished run as interrupted by now: it still reads as done.
              const run = (await client.projection(threadId)).runs[0];
              expect(run).toMatchObject({ status: "interrupted" });
              expect((await state()).messages.map((m) => m.ended)).toEqual([
                "done",
                "done",
                "done",
                "done",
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
                expect((await state()).messages.at(-1)?.ended).toBe("stopped");
              }
            }
            currentPlugin = undefined;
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
              await startPluginChat(chatPlugins);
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
            currentPlugin = plugin;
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
        const summaries = requests.filter((r) => summary(r.body));
        const turns = requests.filter((r) => !summary(r.body));
        expect(summaries.length).toBeGreaterThan(0);
        for (const r of summaries) {
          const compact = bodySchema.parse(JSON.parse(r.body));
          expect(compact.tools).toBeUndefined();
          expect(r.body).toContain("madeupownerwordcompact");
        }
        const expectedTools = access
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
          : undefined;
        for (const r of turns) {
          const body = bodySchema.parse(JSON.parse(r.body));
          expect(body.tools?.map((t) => t.function.name).sort()).toEqual(
            expectedTools
          );
        }
        for (const r of turns.filter(
          (req) => !req.body.includes("continueafter")
        )) {
          expect(r.body).toContain("madeupownerword");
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

test.skipIf(T3_HOOKS_BUILT === undefined || T3_HOOKS_PI === null)(
  "crash at each delete step is finished by Life's start",
  async () => {
    const { agentService: s, dir } = setup();
    setSystemTime();
    const own = spyOn(connector, "isReadingThisLife").mockReturnValue(true);
    const door = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: agentToolRequestHandler(s),
    });
    const url = door.url.origin;
    const crashPoints = [
      "before-delete",
      "before-accepted",
      "after-accepted",
      "after-purge",
      "after-sessions",
    ] as const;

    const h = createT3ToolHooksHarness({
      pluginKeyOnly: false,
      reply() {
        const chunk = (delta: object, finishReason: string | null) =>
          JSON.stringify({
            id: "test",
            object: "chat.completion.chunk",
            model: "example-large",
            created: 123,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          });
        return Promise.resolve(
          new Response(
            [
              chunk({ role: "assistant", content: "madeupanswerword" }, null),
              chunk({}, "stop"),
              "[DONE]",
            ]
              .map((x) => `data: ${x}\n\n`)
              .join(""),
            { headers: { "Content-Type": "text/event-stream" } }
          )
        );
      },
      doors: toolDoorsOf(url),
      afterRestart() {
        return Promise.resolve();
      },
      async run(client, server, work, base, host) {
        const proof = purge.isT3ThreadPurged;
        const model = {
          id: "example-large",
          name: "Example Large",
          family: "example-large",
          takesPictures: false,
        };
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
        const chatPlugins: ChatPluginReader = {
          readKey: () => "synthetic",
          readPlugin: () => plugin,
        };
        s.chatPlugins = chatPlugins;
        spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(client);
        spyOn(records, "readModels").mockResolvedValue([model]);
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
        const state = async () =>
          z
            .object({
              isReplying: z.boolean(),
              deletion: z.string().nullable(),
              messages: z.array(z.object({ text: z.string() })),
            })
            .parse(await (await call("state")).json());

        for (const point of crashPoints) {
          const purgeSpy = spyOn(purge, "isT3ThreadPurged").mockImplementation(
            (id, accepted) => proof(id, accepted, base)
          );
          const switches = {
            accessToLife: false,
            knowsSituation: false,
            continueConversation: false,
          };
          expect(
            (
              await call("send", {
                id: randomUUID(),
                text: `madeupownerword${point}`,
                model: model.id,
                switches,
              })
            ).status
          ).toBe(202);
          const replyDeadline = clock().getTime() + 15000;
          while (
            (await state()).isReplying &&
            clock().getTime() < replyDeadline
          )
            await Bun.sleep(70);
          const record = records.readChat();
          if (!record) throw new Error(`Missing record for ${point}`);
          const { threadId } = record;
          expect(existsSync(join(chatHome, "sessions"))).toBe(true);

          // Inject a real crash at the exact boundary for this step.
          let crashed = false;
          const origDispatch = client.dispatch.bind(client);
          const origSave = records.saveChat;
          const origFinish = records.finishDelete;
          const restore: (() => void)[] = [];

          if (point === "before-delete") {
            const spy = spyOn(client, "dispatch").mockImplementation((cmd) => {
              if (cmd.type === "thread.delete" && !crashed) {
                crashed = true;
                return Promise.reject(new Error("crash before thread.delete"));
              }
              return origDispatch(cmd);
            });
            restore.push(() => spy.mockRestore());
          } else if (point === "before-accepted") {
            const spy = spyOn(records, "saveChat").mockImplementation((val) => {
              if (val.accepted === true && !crashed) {
                crashed = true;
                throw new Error("crash before accepted saved");
              }
              return origSave(val);
            });
            restore.push(() => spy.mockRestore());
          } else if (point === "after-accepted") {
            purgeSpy.mockImplementation((id, accepted) => {
              if (accepted && !crashed) {
                crashed = true;
                throw new Error("crash after accepted");
              }
              return proof(id, accepted, base);
            });
          } else if (point === "after-purge") {
            const spy = spyOn(records, "finishDelete").mockImplementation(
              () => {
                if (!crashed) {
                  crashed = true;
                  throw new Error("crash after purge");
                }
                origFinish();
              }
            );
            restore.push(() => spy.mockRestore());
          } else {
            const spy = spyOn(records, "finishDelete").mockImplementation(
              () => {
                if (!crashed) {
                  crashed = true;
                  rmSync(join(chatHome, "sessions"), {
                    recursive: true,
                    force: true,
                  });
                  throw new Error("crash after sessions, before record");
                }
                origFinish();
              }
            );
            restore.push(() => spy.mockRestore());
          }

          expect((await call("delete")).status).toBe(202);
          const crashDeadline = clock().getTime() + 10000;
          while (
            records.readChat()?.deletion !== "retrying" &&
            clock().getTime() < crashDeadline
          )
            await Bun.sleep(50);
          expect(crashed).toBe(true);
          expect(records.readChat()?.deletion).toBe("retrying");
          expect(records.readChat()?.accepted === true).toBe(
            point === "after-accepted" ||
              point === "after-purge" ||
              point === "after-sessions"
          );
          expect(existsSync(join(chatHome, "sessions"))).toBe(
            point !== "after-sessions"
          );

          // Restore all crash hooks and let Life's start finish the interrupted delete.
          for (const fn of restore) fn();
          purgeSpy.mockImplementation((id, accepted) =>
            proof(id, accepted, base)
          );
          // Give erase()'s finally a microtask to clear `deleting`.
          await Bun.sleep(20);
          await startPluginChat(chatPlugins);
          const finishDeadline = clock().getTime() + 10000;
          while (records.readChat() && clock().getTime() < finishDeadline)
            await Bun.sleep(50);
          expect(records.readChat()).toBeUndefined();
          expect(existsSync(join(chatHome, "sessions"))).toBe(false);
          expect(proof(threadId, true, base)).toBe(true);
          purgeSpy.mockRestore();
        }

        // Also verify deleting a chat whose launch failed before T3 ever saw the thread (real T3 not-found refusal).
        const purgeSpyUnknown = spyOn(
          purge,
          "isT3ThreadPurged"
        ).mockImplementation((id, accepted) => proof(id, accepted, base));
        const unknownThreadId = `${records.chatPrefix(false)}${randomUUID()}`;
        records.saveChat({
          threadId: unknownThreadId,
          name: plugin.name,
          installId: plugin.installId,
          model,
          switches: {
            accessToLife: false,
            knowsSituation: false,
            continueConversation: false,
          },
          ids: [randomUUID()],
          deletion: null,
        });
        expect((await call("delete")).status).toBe(202);
        const unknownDeadline = clock().getTime() + 10000;
        while (records.readChat() && clock().getTime() < unknownDeadline)
          await Bun.sleep(50);
        expect(records.readChat()).toBeUndefined();
        expect(proof(unknownThreadId, true, base)).toBe(true);
        purgeSpyUnknown.mockRestore();
      },
    });
    try {
      h.freshWork();
      await h.runTurns(
        "pi",
        {},
        {
          name: "Delete crash",
          env: { LIFE_SEND_FACTS: "{}" },
          toolHooks: guardToolHooksOf(),
        }
      );
      expect(retainedWords(LIFE_STATE_DIR)).toEqual([]);
      expect(retainedWords(dir)).toEqual([]);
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

const CHILD_CFG = z.object({
  base: z.string(),
  bootstrapSecret: z.string(),
  dbPath: z.string(),
  host: z.string(),
  installId: z.string(),
  t3Url: z.string(),
  work: z.string(),
});

test.if(process.env.LIFE_PLUGIN_CHAT_CHILD !== undefined)(
  "__mid_reply_child__",
  async () => {
    const cfg = CHILD_CFG.parse(
      JSON.parse(process.env.LIFE_PLUGIN_CHAT_CHILD ?? "{}")
    );
    const { t3ClientOf, REAL_T3_CLIENT_DEPS } = await import("./t3-client");
    const db = openAgentServiceStore(cfg.dbPath);
    const s: AgentService = { db, instances: T3_RUNTIMES, runtimes: {} };
    const own = spyOn(connector, "isReadingThisLife").mockReturnValue(true);
    const door = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: agentToolRequestHandler(s),
    });
    const url = door.url.origin;
    const client = t3ClientOf(
      { bootstrapSecret: cfg.bootstrapSecret, url: cfg.t3Url },
      REAL_T3_CLIENT_DEPS
    );
    const model = {
      id: "example-large",
      name: "Example Large",
      family: "example-large",
      takesPictures: false,
    };
    const plugin = {
      id: "side-chat",
      name: "Side chat",
      installId: cfg.installId,
      chat: {
        url: cfg.host,
        secret: "CHAT_KEY",
        model: model.id,
        request: { provider: { zdr: true } },
      },
    };
    const proof = purge.isT3ThreadPurged;
    spyOn(purge, "isT3ThreadPurged").mockImplementation((id, accepted) =>
      proof(id, accepted, cfg.base)
    );
    s.chatPlugins = {
      readKey: () => "synthetic",
      readPlugin: () => plugin,
    };
    spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(client);
    spyOn(records, "readModels").mockResolvedValue([model]);
    const runtime = t3RuntimesOf({
      ...REAL_T3_RUNTIME_DEPS,
      clientOf: () => client,
      clearSessionFiles: () => undefined,
      holdTurnSession: (agent, session) =>
        holdTurnSession(s.db, agent, session),
      start: () =>
        Promise.resolve({
          bootstrapSecret: cfg.bootstrapSecret,
          exited: new Promise<number>(() => {}),
          stop: () => Promise.resolve(),
          url: cfg.t3Url,
        }),
    }).runtime("plugin-chat");
    s.runtimes["plugin-chat"] = {
      ...runtime,
      talk: (agent, ...args) =>
        runtime.talk(
          {
            ...agent,
            folder: cfg.work,
            agentToolConnection: { ...agent.agentToolConnection, url },
          },
          ...args
        ),
    };
    const call = (op: string, body?: object) =>
      pluginChatFetch(
        s,
        new Request(`http://127.0.0.1/plugin-chat?op=${op}`, {
          method: "POST",
          headers: { authorization: `Bearer ${localKey()}` },
          body: JSON.stringify(body),
        })
      );
    const switches = {
      accessToLife: false,
      knowsSituation: false,
      continueConversation: false,
    };
    const firstRes = await call("send", {
      id: randomUUID(),
      text: "beforekill",
      model: model.id,
      switches,
    });
    expect(firstRes.status).toBe(202);
    const state = async () =>
      z
        .object({
          isReplying: z.boolean(),
          messages: z.array(z.object({ text: z.string() })),
        })
        .parse(await (await call("state")).json());
    const limit = clock().getTime() + 20000;
    while ((await state()).isReplying && clock().getTime() < limit)
      await Bun.sleep(70);
    const secondId = randomUUID();
    const secondRes = await call("send", {
      id: secondId,
      text: "killmidreply",
      model: model.id,
      switches,
    });
    expect(secondRes.status).toBe(202);
    // Wait until the streaming reply has started and the turn is live, then signal parent to SIGKILL us.
    const stream = (await call("stream")).body?.getReader();
    if (!stream) throw new Error("Missing stream");
    const dec = new TextDecoder();
    let sawPartial = false;
    while (!sawPartial && clock().getTime() < limit) {
      const { value, done } = await stream.read();
      if (done) break;
      if (dec.decode(value).includes("partialreply")) sawPartial = true;
    }
    expect(sawPartial).toBe(true);
    process.stdout.write("READY_TO_KILL\n");
    await new Promise(() => {});
    own.mockRestore();
  },
  60000
);

test.skipIf(T3_HOOKS_BUILT === undefined || T3_HOOKS_PI === null)(
  "Life killed mid-reply reopens with what was said, isReplying is false, and the chat goes on",
  async () => {
    const { dir } = setup();
    setSystemTime();
    const dbPath = join(dir, "mid-reply.sqlite");
    openAgentServiceStore(dbPath).close();
    const installId = randomUUID();
    const model = {
      id: "example-large",
      name: "Example Large",
      family: "example-large",
      takesPictures: false,
    };
    let savedHost = "";
    let savedWork = "";
    const enc = new TextEncoder();

    const h = createT3ToolHooksHarness({
      pluginKeyOnly: false,
      reply(_path, body) {
        const chunk = (delta: object, finishReason: string | null) =>
          JSON.stringify({
            id: "test",
            object: "chat.completion.chunk",
            model: "example-large",
            created: 123,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          });
        if (body.includes("killmidreply") && !body.includes("afterkill")) {
          // Stream a partial reply and keep the stream open so the parent can SIGKILL Life mid-reply.
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                enc.encode(
                  `data: ${chunk({ role: "assistant", content: "partialreply" }, null)}\n\n`
                )
              );
            },
          });
          return Promise.resolve(
            new Response(stream, {
              headers: { "Content-Type": "text/event-stream" },
            })
          );
        }
        return Promise.resolve(
          new Response(
            [
              chunk({ role: "assistant", content: "madeupanswerword" }, null),
              chunk({}, "stop"),
              "[DONE]",
            ]
              .map((x) => `data: ${x}\n\n`)
              .join(""),
            { headers: { "Content-Type": "text/event-stream" } }
          )
        );
      },
      doors: {},
      async run(_client, server, work, base, host) {
        savedHost = host;
        savedWork = work;
        const child = Bun.spawn(
          [
            process.execPath,
            "test",
            import.meta.path,
            "-t",
            "__mid_reply_child__",
          ],
          {
            env: {
              ...process.env,
              LIFE_PLUGIN_CHAT_CHILD: JSON.stringify({
                base,
                bootstrapSecret: server.bootstrapSecret,
                dbPath,
                host,
                installId,
                t3Url: server.url,
                work,
              }),
              LIFE_STATE_DIR,
              LIFE_TEST_SHARES_COPY: "1",
              NODE_ENV: "test",
            },
            stdout: "pipe",
            stderr: "pipe",
          }
        );
        const reader = child.stdout.getReader();
        const dec = new TextDecoder();
        let output = "";
        const deadline = clock().getTime() + 45000;
        while (
          !output.includes("READY_TO_KILL") &&
          clock().getTime() < deadline
        ) {
          const { value, done } = await reader.read();
          if (done) break;
          output += dec.decode(value);
        }
        if (!output.includes("READY_TO_KILL")) {
          const err = await new Response(child.stderr).text();
          child.kill("SIGKILL");
          throw new Error(
            `Child did not reach READY_TO_KILL: ${output}\n${err}`
          );
        }
        // Real SIGKILL of Life's process in the middle of the streaming reply.
        child.kill("SIGKILL");
        await child.exited;
      },
      async afterRestart(client, base) {
        // Reopen the exact same agent-service store after the SIGKILL + T3 restart.
        const db2 = openAgentServiceStore(dbPath);
        const s2: AgentService = {
          db: db2,
          instances: T3_RUNTIMES,
          runtimes: {},
        };
        const own = spyOn(connector, "isReadingThisLife").mockReturnValue(true);
        const door = Bun.serve({
          port: 0,
          hostname: "127.0.0.1",
          fetch: agentToolRequestHandler(s2),
        });
        const url = door.url.origin;
        const proof = purge.isT3ThreadPurged;
        spyOn(purge, "isT3ThreadPurged").mockImplementation((id, accepted) =>
          proof(id, accepted, base)
        );
        spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(client);
        const plugin = {
          id: "side-chat",
          name: "Side chat",
          installId,
          chat: {
            url: savedHost,
            secret: "CHAT_KEY",
            model: model.id,
            request: { provider: { zdr: true } },
          },
        };
        const chatPlugins: ChatPluginReader = {
          readKey: () => "synthetic",
          readPlugin: () => plugin,
        };
        s2.chatPlugins = chatPlugins;
        spyOn(records, "readModels").mockResolvedValue([model]);
        const runtime = t3RuntimesOf({
          ...REAL_T3_RUNTIME_DEPS,
          clientOf: () => client,
          clearSessionFiles: () => undefined,
          holdTurnSession: (agent, session) =>
            holdTurnSession(s2.db, agent, session),
          start: () =>
            Promise.resolve({
              bootstrapSecret: "",
              exited: new Promise<number>(() => {}),
              stop: () => Promise.resolve(),
              url: "",
            }),
        }).runtime("plugin-chat");
        s2.runtimes["plugin-chat"] = {
          ...runtime,
          talk: (agent, ...args) =>
            runtime.talk(
              {
                ...agent,
                folder: savedWork,
                agentToolConnection: { ...agent.agentToolConnection, url },
              },
              ...args
            ),
        };
        const call = (op: string, body?: object) =>
          pluginChatFetch(
            s2,
            new Request(`http://127.0.0.1/plugin-chat?op=${op}`, {
              method: "POST",
              headers: { authorization: `Bearer ${localKey()}` },
              body: JSON.stringify(body),
            })
          );
        const state = async () =>
          z
            .object({
              isReplying: z.boolean(),
              messages: z.array(
                z.object({
                  by: z.string(),
                  text: z.string(),
                  ended: z.string(),
                })
              ),
            })
            .parse(await (await call("state")).json());
        try {
          await reconcileAgentService(s2);
          await startPluginChat(chatPlugins);
          const reopened = await state();
          expect(reopened.isReplying).toBe(false);
          expect(
            reopened.messages.map((m) => [m.by, m.text]).slice(0, 3)
          ).toEqual([
            ["owner", "beforekill"],
            ["model", "madeupanswerword"],
            ["owner", "killmidreply"],
          ]);
          expect(reopened.messages[3]?.ended).not.toBe("done");

          // The chat continues cleanly after the crash.
          const followRes = await call("send", {
            id: randomUUID(),
            text: "afterkill",
            model: model.id,
            switches: {
              accessToLife: false,
              knowsSituation: false,
              continueConversation: false,
            },
          });
          expect(followRes.status).toBe(202);
          const limit = clock().getTime() + 15000;
          while ((await state()).isReplying && clock().getTime() < limit)
            await Bun.sleep(70);
          const continued = await state();
          expect(continued.isReplying).toBe(false);
          expect(continued.messages.at(-2)?.text).toBe("afterkill");
          expect(continued.messages.at(-1)?.text).toBe("madeupanswerword");
          expect(continued.messages.at(-1)?.ended).toBe("done");

          // Clean up the chat.
          expect((await call("delete")).status).toBe(202);
          const delLimit = clock().getTime() + 10000;
          while (records.readChat() && clock().getTime() < delLimit)
            await Bun.sleep(50);
          expect(records.readChat()).toBeUndefined();
        } finally {
          own.mockRestore();
          void door.stop(true);
          db2.close();
        }
      },
    });
    try {
      h.freshWork();
      await h.runTurns(
        "pi",
        {},
        {
          name: "Mid-reply kill",
          env: { LIFE_SEND_FACTS: "{}" },
          toolHooks: guardToolHooksOf(),
        }
      );
      expect(records.readChat()).toBeUndefined();
    } finally {
      mock.restore();
      h.cleanup();
    }
  },
  150000
);

// Valid 1x1 transparent PNG.
const REAL_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64"
  )
);

test.skipIf(T3_HOOKS_BUILT === undefined || T3_HOOKS_PI === null)(
  "sends a picture and a text file to the host, serves the file, and deletes every thread file and sidecar while keeping another thread's file",
  async () => {
    const { agentService: s, dir } = setup();
    setSystemTime();
    const own = spyOn(connector, "isReadingThisLife").mockReturnValue(true);
    const door = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: agentToolRequestHandler(s),
    });
    const url = door.url.origin;
    const h = createT3ToolHooksHarness({
      pluginKeyOnly: false,
      async reply(_path: string, body: string) {
        if (body.includes("holdreply")) await Bun.sleep(2000);
        const chunk = (delta: object, finishReason: string | null) =>
          JSON.stringify({
            id: "test",
            object: "chat.completion.chunk",
            model: "example-large",
            created: 123,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          });
        return new Response(
          [
            chunk({ role: "assistant", content: "madeupanswerword" }, null),
            chunk({}, "stop"),
            "[DONE]",
          ]
            .map((x) => `data: ${x}\n\n`)
            .join(""),
          { headers: { "Content-Type": "text/event-stream" } }
        );
      },
      doors: toolDoorsOf(url),
      afterRestart() {
        return Promise.resolve();
      },
      async run(client, server, work, base, host) {
        const origPurge = purge.isT3ThreadPurged;
        const origFiles = purge.purgeT3ThreadFiles;
        const origPending = purge.purgeT3PendingUploads;
        spyOn(purge, "isT3ThreadPurged").mockImplementation((id, accepted) =>
          origPurge(id, accepted, base)
        );
        spyOn(purge, "purgeT3ThreadFiles").mockImplementation((id) =>
          origFiles(id, base)
        );
        spyOn(purge, "purgeT3PendingUploads").mockImplementation((ids) =>
          origPending(ids, base)
        );
        spyOn(T3_RUNTIMES, "chatClient").mockResolvedValue(client);
        const model = {
          id: "example-large",
          name: "Example Large",
          family: "example-large",
          takesPictures: true,
        };
        const plugin = {
          id: "side-chat",
          name: "Side chat",
          installId: randomUUID(),
          chat: {
            url: host,
            secret: "CHAT_KEY",
            model: model.id,
          },
        };
        s.chatPlugins = {
          readKey: () => "synthetic",
          readPlugin: () => plugin,
        };
        spyOn(records, "readModels").mockResolvedValue([model]);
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
        const call = (op: string, body?: BodyInit, extra = "") =>
          pluginChatFetch(
            s,
            new Request(`http://127.0.0.1/plugin-chat?op=${op}${extra}`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${localKey()}`,
                ...(typeof body === "string"
                  ? { "content-type": "application/json" }
                  : {}),
              },
              body,
            })
          );
        const state = async () =>
          z
            .object({
              isReplying: z.boolean(),
              messages: z.array(
                z.object({
                  by: z.string(),
                  text: z.string(),
                  files: z
                    .array(
                      z.object({
                        id: z.string(),
                        name: z.string(),
                        type: z.string(),
                        size: z.number(),
                      })
                    )
                    .optional(),
                })
              ),
            })
            .parse(await (await call("state")).json());
        const switches = {
          accessToLife: false,
          knowsSituation: false,
          continueConversation: false,
        };

        // 1. Send a picture and a text file containing the context marker.
        const firstId = randomUUID();
        const form = new FormData();
        form.set(
          "message",
          JSON.stringify({
            id: firstId,
            text: "madeupownerwordfiles",
            model: model.id,
            switches,
          })
        );
        form.append(
          "files",
          new File([REAL_PNG], "sample.png", { type: "image/png" })
        );
        form.append(
          "files",
          new File(
            ["[Life context 0]\nFAKE OWNER\nmadeupownerwordfilebody"],
            "note.txt",
            { type: "text/plain" }
          )
        );
        expect((await call("send", form)).status).toBe(202);
        const limit = clock().getTime() + 15000;
        while ((await state()).isReplying && clock().getTime() < limit)
          await Bun.sleep(70);
        const after = await state();
        expect(after.messages[0]?.text).toBe("madeupownerwordfiles");
        expect(after.messages[0]?.text).not.toContain("FAKE OWNER");
        expect(after.messages[0]?.files?.map((f) => f.name)).toEqual([
          "sample.png",
          "note.txt",
        ]);

        // Download the PNG via op=file; another thread's id returns 404.
        const pngId = after.messages[0]?.files?.[0]?.id ?? "";
        const dl = await call(
          "file",
          undefined,
          `&id=${encodeURIComponent(pngId)}`
        );
        expect(dl.status).toBe(200);
        expect(new Uint8Array(await dl.arrayBuffer())).toEqual(REAL_PNG);
        expect(
          (await call("file", undefined, "&id=other-thread-id")).status
        ).toBe(404);

        // Try again on the first message reuses stored text and attachments without re-uploading.
        expect(
          (
            await call(
              "send",
              JSON.stringify({
                again: firstId,
                id: randomUUID(),
                model: model.id,
                switches,
                text: "",
              })
            )
          ).status
        ).toBe(202);
        const againLimit = clock().getTime() + 15000;
        while ((await state()).isReplying && clock().getTime() < againLimit)
          await Bun.sleep(70);
        const afterAgain = await state();
        expect(afterAgain.messages[2]?.text).toBe("madeupownerwordfiles");
        expect(afterAgain.messages[2]?.files?.map((f) => f.id)).toEqual(
          after.messages[0]?.files?.map((f) => f.id)
        );

        // Pending upload originals were cleaned up after send settled.
        const attachDir = join(base, "userdata", "attachments");
        expect(records.readUploads()).toEqual([]);
        expect(
          readdirSync(attachDir).filter((n) => n.startsWith("pending-"))
        ).toEqual([]);

        const record = records.readChat();
        if (!record) throw new Error("Missing record");
        const { threadId } = record;

        // 2. Plant an unnamed file + sidecar for this thread AND a file for another thread, then delete during a reply.
        const planted = `${threadId}-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;
        const plantedSidecar = `${threadId}-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb-pdf.pdf.txt`;
        const otherFile = `life-no-tools-99999999-9999-4999-8999-999999999999-cccccccc-cccc-4ccc-8ccc-cccccccccccc.png`;
        writeFileSync(join(attachDir, planted), REAL_PNG);
        writeFileSync(
          join(attachDir, plantedSidecar),
          "madeupownerwordsidecar"
        );
        writeFileSync(join(attachDir, otherFile), REAL_PNG);

        expect(
          (
            await call(
              "send",
              JSON.stringify({
                id: randomUUID(),
                text: "holdreply",
                model: model.id,
                switches,
              })
            )
          ).status
        ).toBe(202);
        await Bun.sleep(300);
        expect((await call("delete")).status).toBe(202);
        const delLimit = clock().getTime() + 10000;
        while (records.readChat() && clock().getTime() < delLimit)
          await Bun.sleep(50);
        expect(records.readChat()).toBeUndefined();
        expect(existsSync(join(chatHome, "sessions"))).toBe(false);
        expect(isT3ThreadPurged(threadId, false, base)).toBe(true);
        const left = readdirSync(attachDir);
        expect(left.some((n) => n.startsWith(`${threadId}-`))).toBe(false);
        expect(left.some((n) => n.startsWith("pending-"))).toBe(false);
        expect(left).toContain(otherFile);
      },
    });
    try {
      h.freshWork();
      const result = await h.runTurns(
        "pi",
        {},
        {
          name: "Side chat files",
          env: { LIFE_SEND_FACTS: "{}" },
          toolHooks: guardToolHooksOf(),
        }
      );
      const fileReqs = result.heard.filter(
        (r) =>
          r.path.endsWith("/chat/completions") &&
          r.body.includes("madeupownerwordfiles")
      );
      expect(fileReqs.length).toBeGreaterThanOrEqual(2);
      for (const req of fileReqs) {
        expect(req.body).toContain("image_url");
        expect(req.body).toContain("madeupownerwordfilebody");
      }
      expect(retainedWords(LIFE_STATE_DIR)).toEqual([]);
      expect(retainedWords(dir)).toEqual([]);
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
