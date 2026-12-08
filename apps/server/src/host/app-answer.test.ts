import { test } from "bun:test";
import { expectWire } from "../test-data/connector/wire-fixture";
import { appAnswer } from "./app-answer";

test("`life app`'s answer, as Life.app decodes it (its LifeAppWireTests read this fixture), the local key masked", () => {
  const answer = appAnswer();
  expectWire("life_app", {
    ...answer,
    status: { ...answer.status, key: "local-key" },
  });
});
