import { expect, spyOn, test } from "bun:test";

import { forgetCached } from "../../core/cached";
import { recordGoogleConsentRevision } from "../../core/gog";
import * as proc from "../../core/proc";
import { readSettings, setSettings } from "../../core/settings";
import { readAgentIntegrations } from "./integrations";

test("an explicit agent read sees Google revocation and repair outside Life without changing the app cache", async () => {
  const account = "calendar@example.test";
  const before = readSettings();
  const password = process.env.GOG_KEYRING_PASSWORD;
  let state: "ok" | "revoked" | "refused" | "offline" | "unread" | "changed" =
    "ok";
  const calls: { kind: string | undefined; timeout?: number }[] = [];
  const original = proc.exec;
  const probe = spyOn(proc, "exec").mockImplementation((cmd, opts) => {
    if (cmd[0] !== "gog") return original(cmd, opts);
    const kind = cmd[1];
    calls.push({ kind, timeout: opts?.timeout });
    const answer = (value: object, code = 0, stderr = "") =>
      Promise.resolve({
        code,
        stderr,
        stdout: JSON.stringify(value),
        killed: null,
        timedOut: false,
      });
    if (kind === "auth") {
      if (state === "unread") return answer({}, -1);
      const valid = state !== "revoked";
      return answer({
        accounts: [
          { email: account, valid, ...(!valid && { error: "invalid_grant" }) },
        ],
      });
    }
    if (!cmd.includes("--readonly"))
      throw new Error("Expected a read-only probe");
    if (kind !== "calendar") return answer({});
    if (state === "changed") recordGoogleConsentRevision();
    if (state === "offline") return answer({}, 1, "insufficient disk space");
    return state === "refused"
      ? answer(
          {
            error: {
              code: 6,
              class: "permission_denied",
              message: "Google API error (403 insufficientPermissions)",
            },
          },
          6
        )
      : answer({});
  });
  const google = async (reason: "turn" | "tool") =>
    (await readAgentIntegrations(reason)).find((row) => row.id === "google");
  const clear = () => {
    forgetCached("gog accounts");
    forgetCached("google grants");
  };
  try {
    clear();
    process.env.GOG_KEYRING_PASSWORD = "synthetic";
    setSettings({
      todoList: { backend: "google", account },
      sources: [],
      appointmentsCalendar: null,
      pastCalendar: null,
    });
    expect((await google("turn"))?.state).toBe("working");
    calls.length = 0;
    state = "revoked";
    expect((await google("turn"))?.state).toBe("working");
    expect(calls).toHaveLength(0);
    const link = "life://open?screen=settings/privacy/google-accounts";
    expect((await google("tool"))?.fixAt).toBe(link);
    expect(calls.map((c) => c.kind)).toEqual(["auth"]);
    state = "refused";
    const refused = await google("tool");
    expect(refused?.fixAt).toBe(link);
    expect(refused?.why).toContain(account);
    state = "ok";
    expect((await google("tool"))?.state).toBe("working");
    for (state of ["offline", "unread"] as const) {
      const row = await google("tool");
      expect(row?.state).toBe("connecting");
      expect(row?.fixAt).toBeUndefined();
    }
    expect(calls.every((c) => c.timeout === 2000)).toBe(true);
    calls.length = 0;
    expect((await google("turn"))?.state).toBe("working");
    expect(calls).toHaveLength(0);
    state = "changed";
    expect((await google("tool"))?.state).toBe("connecting");
    setSettings({ todoList: null });
    calls.length = 0;
    expect((await google("tool"))?.state).toBe("off");
    expect(calls).toHaveLength(0);
  } finally {
    probe.mockRestore();
    clear();
    setSettings({
      todoList: before.todoList ?? null,
      sources: before.sources,
      appointmentsCalendar: before.appointmentsCalendar ?? null,
      pastCalendar: before.pastCalendar ?? null,
    });
    if (password === undefined) delete process.env.GOG_KEYRING_PASSWORD;
    else process.env.GOG_KEYRING_PASSWORD = password;
  }
});
