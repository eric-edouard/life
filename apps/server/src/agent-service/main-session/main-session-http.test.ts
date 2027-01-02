import { describe, expect, it } from "bun:test";

import { z } from "zod";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import { clock } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { MAIN_SESSION_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import { agentToolPortHandler } from "../agent-tool-port";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import { flush, reply, setup } from "../test-support/test-agent-service";
import { STOPPED } from "./main-turn-end";

const parseJsonLine = (l: string): unknown => z.unknown().parse(JSON.parse(l));

const UNAUTHORIZED = 401;
const INVALID_REQUEST = 400;
const workerToolResponse = async (
  fetchAgentTool: ReturnType<typeof agentToolPortHandler>,
  id: string,
  key: string
): Promise<string> => {
  const call = await fetchAgentTool(
    new Request(`http://127.0.0.1/mcp/${id}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: { outcome: "done" }, name: "finish_assignment" },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  return await call.text();
};

const postToSession =
  (fetchAgentTool: ReturnType<typeof agentToolPortHandler>) =>
  (body: unknown, key = localKey()) =>
    fetchAgentTool(
      new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${key}` },
        method: "POST",
      })
    );

describe("main session HTTP", (): void => {
  it("local main session: his words by the local key stream NDJSON lines then the answer; empty presence checks the provider; a wrong key is refused; on its turn every other registered agent tool is refused", async (): Promise<void> => {
    const t = setup();
    t.agentService.runtimes = { pi: t.fake.runtime };
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "pi", model: "default" },
      },
    });
    const fetchAgentTool = agentToolPortHandler(t.agentService);
    const post = postToSession(fetchAgentTool);
    expect((await post({ words: "Hi" }, "wrong")).status).toBe(UNAUTHORIZED);
    // Words go alone: never with a reaction or a Stop.
    expect((await post({ stop: true, words: "Hi" })).status).toBe(
      INVALID_REQUEST
    );
    expect(
      (await post({ react: { entry: 1, with: "👍" }, words: "Hi" })).status
    ).toBe(INVALID_REQUEST);
    const res = await post({ words: "Hi" });
    await flush();
    const ref = t.fake.said[0]?.ref ?? "";
    t.fake.hear(ref, { kind: "words", text: "Hello." });
    // Its agent tool server lists no worker's tool: `finish_assignment` is unknown to it.
    const id = agentInRole(t.agentService.db, "main")?.id ?? "";
    const turn = openTurn(t.agentService.db, id);
    expect(turn?.cause).toBe("main_ask");
    const turnKey = activeTurnCredentialOf(
      t.agentService.db,
      turn?.id ?? 0
    )?.key;
    expect(
      await workerToolResponse(fetchAgentTool, id, turnKey ?? "")
    ).toContain("Tool finish_assignment not found");
    t.fake.exit(ref);
    const lines = (await res.text()).trim().split("\n").map(parseJsonLine);
    expect(lines).toEqual([
      { kind: "status", state: "received" },
      { entry: 1, kind: "thinking" },
      { kind: "words", text: "Hello." },
      { answer: reply("Hello."), kind: "answer" },
    ]);
    const before = t.fake.interactiveChecks;
    expect(await (await post({})).json()).toEqual({ done: true });
    expect(t.fake.interactiveChecks).toBe(before + 1);
    // His reaction is kept on the entry and starts no turn; his keyed Stop with nothing running says so.
    expect(
      await (await post({ react: { entry: 1, with: "❤️" } })).json()
    ).toEqual({ done: true });
    const reactionRow = t.agentService.db
      .query<{ reactions: string }, []>(
        "select reactions from thread_entry where id = 1"
      )
      .get();
    expect(reactionRow?.reactions).toContain('"by":"owner","with":"❤️"');
    expect(t.fake.said).toHaveLength(1);
    // A Stop ahead of its ask is taken: that ask, arriving after it, never runs. One of an ask that ended says so.
    expect(await (await post({ key: "k-none", stop: true })).json()).toEqual({
      done: true,
    });
    const crossed = await post({ key: "k-none", words: "Book the plumber" });
    expect(await crossed.text()).toContain("You stopped this.");
    expect(t.fake.said).toHaveLength(1);
  });
  // The owner's ruling of 19 Dec 2026: what Siri hands over is his ask of the main session, off by default unless `phone.siri` is true.
  it("a Siri ask runs the main session's turn on his words, told it came through Siri; refused, asking nothing, while his Siri setting is absent or off", async (): Promise<void> => {
    const t = setup();
    t.agentService.runtimes = { pi: t.fake.runtime };
    const post = postToSession(agentToolPortHandler(t.agentService));
    for (const [key, phone] of [
      ["k-absent", null],
      ["k-off", { siri: false }],
    ] as const) {
      setSettings({
        agentService: {
          defaultSelection: { instanceId: "pi", model: "default" },
        },
        phone,
      });
      const refused = (
        await (await post({ key, siri: true, words: "Hi" })).text()
      )
        .trim()
        .split("\n")
        .map(parseJsonLine);
      expect(refused).toEqual([
        {
          answer: { kind: "error", what: "Siri is off in Life's settings." },
          kind: "answer",
        },
      ]);
    }
    expect(t.fake.said).toHaveLength(0);
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "pi", model: "default" },
      },
      phone: { siri: true },
    });
    const res = await post({
      key: "k-on",
      siri: true,
      words: "Add test milk to my list",
    });
    await flush();
    const ref = t.fake.said[0]?.ref ?? "";
    expect(t.fake.said[0]?.message).toContain(
      "His ask, through Siri on his iPhone (words Siri's model composed from what it heard, "
    );
    expect(
      openTurn(
        t.agentService.db,
        agentInRole(t.agentService.db, "main")?.id ?? ""
      )?.cause
    ).toBe("main_ask");
    t.fake.hear(ref, { kind: "words", text: "Added." });
    t.fake.exit(ref);
    expect(
      (await res.text()).trim().split("\n").map(parseJsonLine).at(-1)
    ).toEqual({
      answer: reply("Added."),
      kind: "answer",
    });
  });
  // Without `speechStart` the same stop ends the request he sent: his × on the rest must never read as one on the wake.
  it.each([
    { end: { ...reply("Added."), entry: 1 }, isRest: true },
    { end: { kind: "error", what: STOPPED }, isRest: false },
  ])(
    "his × on a Hey Life ask through its HTTP request (only what he said after it: $isRest)",
    async ({ end, isRest }): Promise<void> => {
      const t = setup();
      t.agentService.runtimes = { pi: t.fake.runtime };
      setSettings({
        agentService: {
          defaultSelection: { instanceId: "pi", model: "default" },
        },
      });
      const post = postToSession(agentToolPortHandler(t.agentService));
      const ago = (ms: number) =>
        new Date(clock().getTime() - ms).toISOString();
      const res = await post({
        key: "k-sent",
        wakeStart: ago(10_000),
        words: "add test oat milk",
        wroteAt: ago(6000),
      });
      await flush();
      const ref = t.fake.said[0]?.ref ?? "";
      const stop = await post({
        ...(isRest ? { speechStart: ago(6000) } : {}),
        stop: true,
        wakeStart: ago(10_000),
        wroteAt: ago(0),
      });
      expect(await stop.json()).toEqual({ done: true });
      if (isRest) {
        t.fake.hear(ref, { kind: "words", text: "Added." });
        t.fake.exit(ref);
      }
      const last = (await res.text()).trim().split("\n").at(-1) ?? "";
      expect(JSON.parse(last)).toMatchObject({ answer: end, kind: "answer" });
    }
  );
  it("keyed Stop targets only the exact accepted voice ask, guards concurrent turns, and preserves a completed reply on race", async (): Promise<void> => {
    const t = setup();
    t.fake.isSteerless = true;
    t.agentService.runtimes = { pi: t.fake.runtime };
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "pi", model: "default" },
      },
    });
    const post = postToSession(agentToolPortHandler(t.agentService));
    // 1. Concurrent turn guard: typed ask runs while accepted voice ask is queued behind it.
    const runningTyped = await post({
      key: "k-typed",
      words: "Check calendar",
    });
    await flush();
    const runningRef = t.fake.said[0]?.ref ?? "";
    const queuedVoice = await post({
      key: "entry_aabbccddeeff",
      words: "Hey Life, book dinner",
    });
    await flush();
    expect(
      await (await post({ key: "entry_aabbccddeeff", stop: true })).json()
    ).toEqual({ done: true });
    const voiceLast: unknown = JSON.parse(
      (await queuedVoice.text()).trim().split("\n").at(-1) ?? "{}"
    );
    expect(voiceLast).toMatchObject({
      answer: { kind: "error", what: STOPPED },
      kind: "answer",
    });
    // The concurrent typed ask is untouched and finishes normally.
    t.fake.hear(runningRef, { kind: "words", text: "Calendar clear." });
    t.fake.exit(runningRef);
    const typedLast: unknown = JSON.parse(
      (await runningTyped.text()).trim().split("\n").at(-1) ?? "{}"
    );
    expect(typedLast).toMatchObject({
      answer: reply("Calendar clear."),
      kind: "answer",
    });

    // 2. Completion race: spoken ask finishes normally, then late stop returns done: false without undoing it.
    const racingVoice = await post({
      key: "entry_112233445566",
      words: "Hey Life, dim the hall",
    });
    await flush();
    const voiceRef = t.fake.said[1]?.ref ?? "";
    t.fake.hear(voiceRef, { kind: "words", text: "Dimmed." });
    t.fake.exit(voiceRef);
    const racingLast: unknown = JSON.parse(
      (await racingVoice.text()).trim().split("\n").at(-1) ?? "{}"
    );
    expect(racingLast).toMatchObject({
      answer: { kind: "reply", text: "Dimmed." },
      kind: "answer",
    });
    expect(
      await (await post({ key: "entry_112233445566", stop: true })).json()
    ).toEqual({
      done: false,
      ended: true,
      why: "Life is not answering anything now.",
    });
  });
});
