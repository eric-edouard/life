import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import type { ReplayEvent } from "./replay";
import { replayTokens } from "./replay-connector";
import {
  decisionLogOf,
  readHermesSession,
  readRakazoSession,
  whyOf,
} from "./replay-log";
import {
  atReplayInstant,
  onLifeRoute,
  throughPass,
  wakeOf,
  wakeTextOf,
} from "./replay-outside";
import { voiceLineOf } from "./replay-upgrade";

// Made-up arrivals, people and drafts.
const arrival = (id: string, at: string): ReplayEvent => ({
  at,
  id,
  kind: "arrival",
  people: ["person:kit"],
  source: "whatsapp",
});

test("the replay's connector takes only the run's tokens, each with its agent's claim", async () => {
  const verify = replayTokens({ "token-a": "hermes", "token-b": "rakazo" });
  expect(await verify("token-a")).toMatchObject({ extra: { agent: "hermes" } });
  expect(await verify("token-b")).toMatchObject({ extra: { agent: "rakazo" } });
  const wrongs = await Promise.all(
    ["", "token-c", "token-a ", "token", "token-é"].map((t) => verify(t))
  );
  for (const w of wrongs) {
    expect(w).toMatchObject({ refusal: "invalid" });
  }
});

test("an outside agent wakes every few replay hours, at once on his answers and at the end", () => {
  let p = wakeOf(
    { arrivals: [] },
    arrival("unit_1", "2026-03-01T08:00:00.000Z"),
    3
  ).pending;
  const quiet = wakeOf(p, arrival("unit_2", "2026-03-01T10:00:00.000Z"), 3);
  expect(quiet.wake).toBeUndefined();
  p = quiet.pending;
  const due = wakeOf(p, arrival("unit_3", "2026-03-01T11:00:00.000Z"), 3);
  expect(due.wake?.arrivals.map((a) => a.id)).toEqual([
    "unit_1",
    "unit_2",
    "unit_3",
  ]);
  expect(due.pending).toEqual({
    arrivals: [],
    lastWake: "2026-03-01T11:00:00.000Z",
  });
  const held = wakeOf(
    due.pending,
    arrival("unit_4", "2026-03-01T12:00:00.000Z"),
    3
  );
  const end = wakeOf(
    held.pending,
    { at: "2026-03-01T12:30:00.000Z", kind: "end" },
    3
  );
  expect(end.wake?.arrivals.map((a) => a.id)).toEqual(["unit_4"]);
  const answered = wakeOf(
    due.pending,
    {
      answers: [{ act: "handle", key: "plumber" }],
      at: "2026-03-01T11:30:00.000Z",
      kind: "answers",
    },
    3
  );
  expect(answered.wake?.answers).toEqual([{ act: "handle", key: "plumber" }]);
  expect(wakeTextOf(answered.wake ?? { arrivals: [], at: "" })).toContain(
    '"key":"plumber"'
  );
  expect(wakeTextOf(due.wake ?? { arrivals: [], at: "" })).toContain("unit_3");
});

test("every model request goes on Life's route: its model, its hosts only, no data kept", () => {
  const route = {
    baseUrl: "https://openrouter.ai/api/v1",
    contextTokens: 1,
    effort: "high",
    hosts: ["host/a"],
    model: "lab/model",
  };
  expect(
    onLifeRoute(
      {
        messages: [],
        model: "other/model",
        provider: { allow_fallbacks: true, only: ["anyone"] },
      },
      route
    )
  ).toEqual({
    messages: [],
    model: "lab/model",
    provider: {
      allow_fallbacks: false,
      data_collection: "deny",
      only: ["host/a"],
      order: ["host/a"],
      zdr: true,
    },
    reasoning: { effort: "high" },
  });
});

test("a Hermes session reads as the tools it called and its last words", () => {
  const path = join(mkdtempSync(join(tmpdir(), "hermes-")), "state.db");
  const db = new Database(path);
  db.run(
    "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT)"
  );
  const add = db.prepare(
    "INSERT INTO messages (session_id, role, content, tool_calls) VALUES (?, ?, ?, ?)"
  );
  add.run("s1", "user", "It is …", null);
  add.run(
    "s1",
    "assistant",
    null,
    JSON.stringify([{ function: { name: "mcp_life_read_matters" } }])
  );
  add.run("s1", "tool", "…", null);
  add.run("s1", "assistant", "[SILENT]", null);
  add.run("s2", "assistant", "other", null);
  db.close();
  expect(readHermesSession(path, "s1")).toEqual({
    answer: "[SILENT]",
    calls: [{ args: "", tool: "mcp_life_read_matters", why: "[SILENT]" }],
  });
});

test("a model request tells the wake's replay instant, never the real present", () => {
  const body = JSON.stringify({
    messages: [
      {
        content:
          "Hi\n\nCurrent date and time: Thursday, 2026-12-03T15:44:56Z (UTC). Use it to judge.",
      },
      {
        content:
          "Current date and time for the user: Thursday 3 December, 22:44 (Asia/Bangkok). That is 2026-12-03T15:44:56Z (UTC). Use it.",
      },
    ],
  });
  const out = atReplayInstant(body, "2026-03-02T08:00:00.000Z");
  expect(out).not.toContain("2026-12-03");
  expect(out.match(/2026-03-02T08:00:00.000Z \(UTC\)\. Use it/g)).toHaveLength(
    2
  );
});

test("the pass-through adds the key on /v1, the token on /mcp, whatever the agent sent, and serves nothing else", async () => {
  let allowed = true;
  const upstream = Bun.serve({
    async fetch(req) {
      return Response.json({
        auth: req.headers.get("authorization"),
        body: await req.text(),
        path: new URL(req.url).pathname,
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const base = `http://127.0.0.1:${upstream.port}`;
  try {
    await throughPass(
      {
        at: "2026-03-02T08:00:00.000Z",
        key: "or-key",
        mcpToken: "mcp-token",
        mcpUrl: `${base}/mcp`,
      },
      async (pass) => {
        const post = (path: string, body: unknown) =>
          fetch(`${pass}${path}`, {
            body: JSON.stringify(body),
            headers: { authorization: "Bearer agent-own" },
            method: "POST",
          }).then((r) => (r.ok ? r.json() : r.status));
        const model = z
          .object({ auth: z.string(), body: z.string(), path: z.string() })
          .parse(
            await post("/v1/chat/completions", {
              messages: [
                {
                  content:
                    "Current date and time: Thursday, 2026-12-03T15:44:56Z (UTC).",
                },
              ],
              model: "any",
            })
          );
        const parsedBody = z
          .object({ model: z.string() })
          .loose()
          .parse(JSON.parse(model.body));
        expect(model.path).toBe("/api/chat/completions");
        expect(parsedBody).toMatchObject({
          provider: {
            only: ["fixture"],
            zdr: true,
          },
        });
        expect(model.auth).toBe("Bearer or-key");
        expect(model.body).toContain("2026-03-02T08:00:00.000Z (UTC).");
        expect(onLifeRoute({}).model).toBe(parsedBody.model);
        expect(await post("/mcp", { method: "tools/list" })).toMatchObject({
          auth: "Bearer mcp-token",
          path: "/mcp",
        });
        allowed = false;
        expect(
          await post("/v1/chat/completions", { messages: ["secret"] })
        ).toBe(503);
        expect(await post("/v1foo", {})).toBe(404);
        expect(await post("/other", {})).toBe(404);
      },
      {
        openRouter: `${base}/api`,
        port: 0,
        resolveRoute: () =>
          Promise.resolve(
            allowed
              ? {
                  hosts: ["fixture"],
                  isCurrent: () => allowed,
                  until: Infinity,
                  provider: {
                    only: ["fixture"],
                    order: ["fixture"],
                    data_collection: "deny" as const,
                    allow_fallbacks: false,
                    zdr: true,
                  },
                }
              : { pause: "unchecked" as const, name: "Flash" }
          ),
      }
    );
  } finally {
    await upstream.stop(true);
  }
});

test("a connector call that fails answers 502 and leaves the pass-through serving", async () => {
  const gone = Bun.serve({
    fetch: () => new Response(),
    hostname: "127.0.0.1",
    port: 0,
  });
  const mcpUrl = `http://127.0.0.1:${gone.port}/mcp`;
  await gone.stop(true);
  await throughPass(
    { at: "2026-03-02T08:00:00.000Z", key: "k", mcpToken: "t", mcpUrl },
    async (pass) => {
      for (const _ of [1, 2]) {
        expect((await fetch(`${pass}/mcp`, { method: "POST" })).status).toBe(
          502
        );
      }
    },
    { port: 0 }
  );
});

test("a Rakazo pi session reads as the tools its model called and its last words", () => {
  const path = join(mkdtempSync(join(tmpdir(), "rakazo-")), "run.jsonl");
  const entry = (role: string, content: unknown[]) => ({
    kind: "entry",
    message: { content, role },
    type: "message",
  });
  writeFileSync(
    path,
    [
      { id: "run_1", kind: "header", v: 4 },
      [entry("user", [{ text: "It is …", type: "text" }])],
      [
        entry("assistant", [
          { arguments: {}, name: "read_matters", type: "toolCall" },
        ]),
        { key: "main", kind: "value" },
      ],
      [entry("toolResult", [{ text: "…", type: "text" }])],
      [entry("assistant", [{ text: "[SILENT]", type: "text" }])],
    ]
      .map((l) => JSON.stringify(l))
      .join("\n")
  );
  expect(
    readRakazoSession({
      agent: "rakazo",
      arrivals: [],
      at: "2026-03-02T08:00:00.000Z",
      dollars: 0,
      path,
      session: "run_1",
    })
  ).toEqual({
    answer: "[SILENT]",
    calls: [{ args: "{}", tool: "read_matters", why: "[SILENT]" }],
  });
});

test("the decision log: per case, his steps and arrivals, then each agent's decisions and quiet wakes", () => {
  const log = decisionLogOf({
    arrivals: new Map([
      ["unit_1", { at: "2026-03-02T08:00:00.000Z", source: "whatsapp" }],
      ["unit_9", { at: "2026-03-02T09:00:00.000Z", source: "mail" }],
    ]),
    intents: [
      {
        agent: "hermes",
        args: {
          draft: { channel: "whatsapp", text: "Tuesday works", to: "Kit" },
          question: "Send it?",
          sources: ["obs_aaaaaaaaaaaa"],
          title: "Reply to Kit",
        },
        at: "2026-03-02T11:00:00.000Z",
        tool: "submit_request_for_owner",
      },
      {
        agent: "agt_aaaaaaaaaaaa",
        args: { reason: "waits on Kit", sources: ["obs_aaaaaaaaaaaa"] },
        at: "2026-03-02T08:00:00.000Z",
        tool: "set_assignment_wake_conditions",
      },
    ],
    rows: [
      {
        answer: {},
        items: [
          {
            dates: ["2026-03-03"],
            evidence: ["obs_aaaaaaaaaaaa", "ep_aaaaaaaaaaaa"],
            how: "by hand",
            what: "Booked the plumber",
          },
        ],
        key: "plumber",
        life: { matters: [], verdict: "has it" },
      },
      {
        answer: {},
        items: [{ dates: [], evidence: ["ep_bbbbbbbbbbbb"], how: "not done" }],
        key: "gift",
        life: { matters: [], verdict: "missing" },
      },
    ],
    run: "run-1",
    unitsOf: new Map([
      ["ep_aaaaaaaaaaaa", ["unit_1"]],
      ["ep_bbbbbbbbbbbb", ["unit_9"]],
    ]),
    wakes: [
      {
        agent: "hermes",
        arrivals: ["unit_1"],
        at: "2026-03-02T11:00:00.000Z",
        dollars: 0,
        path: "",
        read: { answer: "Drafted the reply.", calls: [] },
        session: "s1",
      },
      {
        agent: "hermes",
        arrivals: ["unit_9"],
        at: "2026-03-02T14:00:00.000Z",
        dollars: 0,
        path: "",
        read: { answer: "[SILENT]", calls: [] },
        session: "s2",
      },
      {
        agent: "life",
        arrivals: ["unit_9"],
        at: "2026-03-02T09:00:00.000Z",
        dollars: 0,
        path: "",
        read: { answer: "", calls: [] },
        session: "",
      },
    ],
  });
  const [plumber, gift] = log.split("## gift");
  expect(plumber).toContain("2026-03-03, by hand: Booked the plumber");
  expect(plumber).toContain("2026-03-02T08:00:00.000Z whatsapp (unit_1)");
  expect(plumber).toContain('draft (whatsapp to "Kit")');
  expect(plumber).toContain("> Tuesday works");
  expect(plumber).toContain("why: Drafted the reply.");
  expect(plumber).not.toContain("stayed quiet");
  expect(gift).toContain(
    "2026-03-02T14:00:00.000Z: saw its arrival, stayed quiet\n  - why: [SILENT]"
  );
  // Life's column: its registered agents' intents (claims `agt_…`) and its wakes, a quiet one with no session.
  expect(plumber).toContain(
    "### life\n\n- 2026-03-02T08:00:00.000Z: set_assignment_wake_conditions"
  );
  expect(gift).toContain(
    "### life\n\n- 2026-03-02T09:00:00.000Z: saw its arrival, stayed quiet\n"
  );
});

// replay-reason-of-its-turn (life#2086): a wake holds several turns; each intent's reason is the last words of the turn
// that made it, not the session's very last words.
test("replay-reason-of-its-turn: an intent's reason is the last words of the turn that made it", () => {
  const path = join(mkdtempSync(join(tmpdir(), "replay-rakazo-")), "s.jsonl");
  const entry = (role: string, content: object[]) =>
    JSON.stringify({
      message: {
        content,
        role,
        timestamp: Date.parse("2026-03-02T08:00:00.000Z"),
      },
      type: "message",
    });
  const told = (text: string) => entry("user", [{ text, type: "text" }]);
  const did = (name: string, args: object) =>
    entry("assistant", [{ arguments: args, name, type: "toolCall" }]);
  const said = (text: string) => entry("assistant", [{ text, type: "text" }]);
  writeFileSync(
    path,
    [
      told("Woken: the plumber's card is due."),
      did("mcp__life__replace_matter_work_notes", {
        text: "Kit quoted 400",
      }),
      said("Waiting on Kit's date."),
      told("Woken: the gift's deadline."),
      did("mcp__life__replace_matter_work_notes", {
        text: "Gift bought",
      }),
      said("The gift is bought."),
    ].join("\n")
  );
  const wake = {
    agent: "rakazo",
    arrivals: [],
    at: "2026-03-02T08:00:00.000Z",
    dollars: 0,
    path,
    session: "s",
  };
  const wakes = [{ ...wake, read: readRakazoSession(wake) }];
  expect(wakes[0]?.read.answer).toBe("The gift is bought.");
  const intent = (text: string) => ({
    agent: "rakazo",
    args: { text },
    at: "2026-03-02T08:00:00.000Z",
    tool: "replace_matter_work_notes",
  });
  expect(whyOf(intent("Kit quoted 400"), wakes)).toBe("Waiting on Kit's date.");
  expect(whyOf(intent("Gift bought"), wakes)).toBe("The gift is bought.");
  // A second session woken at the same instant: its intent finds its own turn there.
  const other = {
    ...wake,
    path: "",
    read: {
      answer: "Asked about the boiler.",
      calls: [
        {
          args: '{"text":"Boiler"}',
          tool: "replace_matter_work_notes",
          why: "Asked about the boiler.",
        },
      ],
    },
  };
  expect(whyOf(intent("Boiler"), [...wakes, other])).toBe(
    "Asked about the boiler."
  );
});

test("a replayed copy's old voice lines read with today's source name, other lines byte for byte", () => {
  expect(
    voiceLineOf("units", '{"id":"unit_1","source":"lifelog","text":"lifelog"}')
  ).toBe('{"id":"unit_1","source":"voice","text":"lifelog"}');
  expect(
    voiceLineOf(
      "read-replies",
      '{"messages":["lifelog|c1|m1","whatsapp|c2|m2"]}'
    )
  ).toBe('{"messages":["voice|c1|m1","whatsapp|c2|m2"]}');
  const other = '{ "source": "lifelog" }';
  expect(voiceLineOf("people-inferred.jsonl", other)).toBe(other);
});
