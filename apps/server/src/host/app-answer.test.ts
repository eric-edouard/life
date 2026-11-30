import { expect, test } from "bun:test";
import { appAnswer } from "./app-answer";

test("`life app` names the gateway among the commands a host keeps running: the phone's path in starts with the app", () => {
  expect(appAnswer().supervised).toContainEqual(["gateway"]);
});
