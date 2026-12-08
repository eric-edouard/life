import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../../core/hash";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { type Desk, openDesk } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { register } from "./agent-actions";
import { doorFetch } from "./desk-door";
import { doorOf } from "./door-keys";

// The nine writes the connector and the door share (one definition each, `host/http/tools/shared-write.ts`): what each
// surface lists for them, name, description, schema and annotations, pinned as a digest of its `tools/list` entry. A
// digest changes only with a deliberate change of what a client reads: update it in that change's PR.

const SHARED_WRITES: Record<string, Record<"connector" | "door", string>> = {
  change_appointment: {
    connector: "f2c466855ae7af4a",
    door: "044cb13e2aaf3b01",
  },
  change_directory_entry: {
    connector: "9d4befb350811695",
    door: "2878fb83056d075b",
  },
  change_registered_agent: {
    connector: "e38a2fb17e39a1a2",
    door: "a03c4a2ab48695f6",
  },
  change_setting: { connector: "7785866504ee27a4", door: "49ca929ae89f7f94" },
  change_todo_item: { connector: "5078b0f8a805024c", door: "89d33b2819b82709" },
  correct_memory: { connector: "5b3d70c7bc2fa59b", door: "78e2028d41ab55da" },
  delete_from_memory: {
    connector: "707b5e36b924e1dc",
    door: "feabe2f81d5fc9e3",
  },
  request_decision: { connector: "673ed197cd579cb8", door: "7ee6b33d1c2378f2" },
  tell_life: { connector: "88f8cd47f807770b", door: "6fb5e6bde29a2927" },
};

const dir = mkdtempSync(join(tmpdir(), "life-shared-writes-"));
const desk: Desk = {
  db: openDesk(join(dir, "desk.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

type Listed = { name: string }[];

async function doorTools() {
  const id = register(desk, {
    brief: "Test brief",
    folder: dir,
    runtime: "fake",
  });
  const res = await doorFetch(desk)(
    new Request(`http://127.0.0.1/mcp/${id}`, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${doorOf(id).key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const data = (await res.text())
    .split("\n")
    .find((l) => l.startsWith("data:"));
  return JSON.parse(data?.slice(5) ?? "{}").result.tools as Listed;
}

const digestsOf = (tools: Listed) =>
  Object.fromEntries(
    tools
      .filter((t) => t.name in SHARED_WRITES)
      .map((t) => [t.name, digest("sha256", JSON.stringify(t), 16)])
  );

test("each shared write lists exactly as before on the connector and at the door", async () => {
  const { json } = await rpc(await token(), "tools/list");
  const connector = digestsOf(json.result.tools);
  const door = digestsOf(await doorTools());
  expect(
    Object.fromEntries(
      Object.keys(SHARED_WRITES).map((name) => [
        name,
        { connector: connector[name], door: door[name] },
      ])
    )
  ).toEqual(SHARED_WRITES);
});
