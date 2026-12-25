import { afterEach, expect, spyOn, test } from "bun:test";

import * as logs from "../../../core/log";
import { notDone } from "../../../core/refused";
import { PROVIDER_SETUP_PATH } from "../../../host/connector/connector-http";
import { localKey } from "../../../host/connector/local-key";
import { UNSURE_STATUS } from "../../../host/connector/provider-setup-call";
import { ProviderActUnsure } from "./t3-provider-account-acts";
import { t3ProviderSetupFetch } from "./t3-requests";
import { T3_RUNTIMES } from "./t3-runtime";

const ran = spyOn(T3_RUNTIMES, "providerSetup");
afterEach(() => ran.mockReset());

test("provider-setup-door: the local key alone; an act that may have happened is no refusal", async () => {
  const post = async (body: unknown, key = localKey()) => {
    const r = await t3ProviderSetupFetch(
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
  ran.mockRejectedValueOnce(notDone("None left."));
  expect(await post(use)).toEqual({ status: 422, text: "None left." });
  ran.mockRejectedValueOnce(new ProviderActUnsure("May have been used."));
  expect(await post(use)).toEqual({
    status: UNSURE_STATUS,
    text: "May have been used.",
  });
  // T3's own words stay in the log, with no email.
  const logged = spyOn(logs, "log").mockImplementation(() => undefined);
  ran.mockRejectedValueOnce(
    new Error('{"detail":"someone@example.test is locked"}')
  );
  expect(await post({ instanceId: "beta_2", op: "sign-in" })).toEqual({
    status: 422,
    text: "Life couldn't confirm that. Check the account, then try again.",
  });
  expect(logged.mock.calls[0]?.[1]).toMatchObject({
    error: '{"detail":"[email] is locked"}',
    op: "sign-in",
  });
  logged.mockRestore();
  expect(ran).toHaveBeenCalledTimes(4);
});
