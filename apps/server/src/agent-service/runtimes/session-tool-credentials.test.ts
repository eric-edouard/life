import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import {
  issueChildTurnCredential,
  issueTurnCredential,
  revokeTurnCredential,
  verifyTurnCredential,
} from "./session-tool-credentials";

test("a delegated thread's key is its own, dies with its root turn, and a revoked turn issues none", () => {
  const db = new Database(":memory:");
  const root = issueTurnCredential(db, {
    agentId: "agt_test",
    assignmentId: "asg_test",
    power: "full",
    turnId: 1,
  });
  const child = issueChildTurnCredential(db, root.key) ?? "";
  expect(child).not.toBe(root.key);
  expect(verifyTurnCredential(db, "agt_test", child)).toBe(root);
  revokeTurnCredential(db, root.turnId);
  expect(verifyTurnCredential(db, "agt_test", child)).toBeUndefined();
  expect(issueChildTurnCredential(db, root.key)).toBeUndefined();
});
