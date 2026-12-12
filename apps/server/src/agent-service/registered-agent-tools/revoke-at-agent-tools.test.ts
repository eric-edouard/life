import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { agentInRole } from "../../agent-service-reads/agent-service-read";
import { SECRETS, writeSecret } from "../../core/secret";
import { setSettings } from "../../core/settings";
import { readPairedApps } from "../../host/connector/oauth-store";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  setup,
} from "../test-support/test-agent-service";

// Ask Life revokes a paired app only on his typed words of that ask: words he never said, or words spoken to Life, are
// refused, changing nothing. Made-up apps and words.

const kept = existsSync(SECRETS.oauth)
  ? readFileSync(SECRETS.oauth, "utf8")
  : null;
let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  writeSecret(
    "oauth",
    JSON.stringify({
      clients: { "chat-app": { name: "Test Chat", redirects: [] } },
      refresh: {},
    })
  );
});
afterEach(() =>
  kept === null
    ? rmSync(SECRETS.oauth, { force: true })
    : writeSecret("oauth", kept)
);
afterAll(() => setSettings({ desk: null }));

test("the main session revokes an app on his typed words, never on words he did not say", async () => {
  const main = () => agentInRole(t.agentService.db, "main")?.id ?? "";
  const words = "Revoke Test Chat";
  const results: string[] = [];
  await askedOf(t, words, async (r) => {
    results.push(
      await callAgentToolOf(t, main(), "revoke_paired_app", {
        client: "chat-app",
        said: "Revoke every app",
      })
    );
    expect(readPairedApps().map((a) => a.client)).toEqual(["chat-app"]);
    results.push(
      await callAgentToolOf(t, main(), "revoke_paired_app", {
        client: "chat-app",
        said: words,
      })
    );
    t.fake.hear(r, { kind: "words", text: "Revoked." });
  });
  expect(results[0]).toContain("must be his own words");
  expect(results[1]).toContain('\\"revoked\\":true');
  expect(readPairedApps()).toEqual([]);
});
