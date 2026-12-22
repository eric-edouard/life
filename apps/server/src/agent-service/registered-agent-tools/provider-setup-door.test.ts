import { afterEach, expect, spyOn, test } from "bun:test";

import { PROVIDER_SETUP_PATH } from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import { UNSURE_STATUS } from "../../host/connector/provider-setup-call";
import { ProviderActUnsure } from "../runtimes/t3/t3-provider-setup";
import { T3_RUNTIMES } from "../runtimes/t3/t3-runtime";
import { setup } from "../test-support/test-agent-service";
import { agentToolRequestHandler } from "./agent-tool-server";

const ran = spyOn(T3_RUNTIMES, "providerSetup");
afterEach(() => ran.mockReset());

test("provider-setup-door: the local key alone; an act that may have happened is no refusal", async () => {
  const door = agentToolRequestHandler(setup().agentService);
  const post = async (body: unknown, key = localKey()) => {
    const r = await door(
      new Request(`http://127.0.0.1${PROVIDER_SETUP_PATH}`, {
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${key}` },
        method: "POST",
      })
    );
    return { status: r.status, text: await r.text() };
  };
  const use = {
    confirmed: true,
    instanceId: "beta_2",
    op: "use-saved-reset",
    savedCount: 1,
  };
  expect((await post(use, "wrong")).status).toBe(401);
  const { confirmed: _yes, ...unconfirmed } = use;
  expect((await post(unconfirmed)).status).toBe(400);
  expect(ran).not.toHaveBeenCalled();

  ran.mockResolvedValueOnce({});
  expect(await post(use)).toEqual({ status: 200, text: "{}" });
  ran.mockRejectedValueOnce(new Error("None left."));
  expect(await post(use)).toEqual({ status: 422, text: "None left." });
  ran.mockRejectedValueOnce(new ProviderActUnsure("May have been used."));
  expect(await post(use)).toEqual({
    status: UNSURE_STATUS,
    text: "May have been used.",
  });
  expect(ran).toHaveBeenCalledTimes(3);
});
