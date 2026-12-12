import { describe, expect, it } from "bun:test";
import {
  agentInRole,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { MAIN_SESSION_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import { agentToolRequestHandler } from "../registered-agent-tools/agent-tool-server";
import { agentToolConnectionOf } from "../runtimes/session-tool-credentials";
import { flush, reply, setup } from "../test-support/test-agent-service";

const UNAUTHORIZED = 401;
const INVALID_REQUEST = 400;
const workerToolResponse = async (
  fetchAgentTool: ReturnType<typeof agentToolRequestHandler>,
  id: string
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
        authorization: `Bearer ${agentToolConnectionOf(id).key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  return call.text();
};

const postToSession =
  (fetchAgentTool: ReturnType<typeof agentToolRequestHandler>) =>
  (body: unknown, key = localKey()) =>
    fetchAgentTool(
      new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${key}` },
        method: "POST",
      })
    );

describe("main session HTTP", (): void => {
  it("local main session: his words by the local key stream NDJSON lines then the answer; no words keeps the session; a wrong key is refused; on its turn every other registered agent tool is refused", async (): Promise<void> => {
    const t = setup();
    t.agentService.runtimes = { pi: t.fake.runtime };
    const fetchAgentTool = agentToolRequestHandler(t.agentService);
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
    expect(openTurn(t.agentService.db, id)?.cause).toBe("main_ask");
    expect(await workerToolResponse(fetchAgentTool, id)).toContain(
      "Tool finish_assignment not found"
    );
    t.fake.exit(ref);
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { kind: "status", state: "received" },
      { kind: "thinking" },
      { kind: "words", text: "Hello." },
      { answer: reply("Hello."), kind: "answer" },
    ]);
    expect(await (await post({})).json()).toEqual({ done: true });
    expect(t.fake.kept).toEqual([ref]);
    // His reaction is kept on the entry and starts no turn; his keyed Stop with nothing running says so.
    expect(
      await (await post({ react: { entry: 1, with: "❤️" } })).json()
    ).toEqual({ done: true });
    expect(
      t.agentService.db
        .query("select reactions from thread_entry where id = 1")
        .get()
    ).toEqual({
      reactions: expect.stringContaining('"by":"owner","with":"❤️"'),
    });
    expect(t.fake.said).toHaveLength(1);
    expect(await (await post({ key: "k-none", stop: true })).json()).toEqual({
      done: false,
      why: "Life is not answering anything now.",
    });
  });
});
