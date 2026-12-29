import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import {
  issueChildTurnCredential,
  issueTurnCredential,
  revokeTurnCredential,
  setTurnCredentialPower,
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

test("only full roots delegate and a downgrade permanently retires their child keys", () => {
  const db = new Database(":memory:");
  try {
    const full = issueTurnCredential(db, {
      agentId: "agt_worker",
      assignmentId: "asg_work",
      power: "full",
      turnId: 1,
    });
    const reader = issueTurnCredential(db, {
      agentId: "agt_reader",
      assignmentId: "asg_read",
      power: "reads",
      turnId: 2,
    });
    const child = issueChildTurnCredential(db, full.key) ?? "";
    expect(verifyTurnCredential(db, full.agentId, child)).toBe(full);
    expect(issueChildTurnCredential(db, reader.key)).toBeUndefined();
    expect(issueChildTurnCredential(db, child)).toBeUndefined();
    expect(issueChildTurnCredential(db, "wrong")).toBeUndefined();
    expect(verifyTurnCredential(db, reader.agentId, child)).toBeUndefined();
    setTurnCredentialPower(db, full.turnId, "reads");
    expect(verifyTurnCredential(db, full.agentId, child)).toBeUndefined();
    expect(verifyTurnCredential(db, full.agentId, full.key)?.power).toBe(
      "reads"
    );
    setTurnCredentialPower(db, full.turnId, "full");
    expect(verifyTurnCredential(db, full.agentId, child)).toBeUndefined();
    expect(issueChildTurnCredential(db, full.key)).toBeTruthy();
    expect(verifyTurnCredential(db, reader.agentId, reader.key)).toBe(reader);
  } finally {
    db.close();
  }
});
