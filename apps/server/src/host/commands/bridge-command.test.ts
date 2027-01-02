import { describe, expect, test as it } from "bun:test";

describe("bridge sign-in interrupt", (): void => {
  it("host-bridge-signin-interrupt-cleans-profile: Ctrl-C waits for the browser boundary to finish cleanup before exit 130", async (): Promise<void> => {
    // Isolated process: the real command owns SIGINT and exit; only external network/browser operations are replaced.
    const code = `
    import { mock, spyOn } from "bun:test";
    const bridges = await import("./apps/server/src/host/bridges/bridges");
    mock.module("./apps/server/src/host/bridges/bridges", () => ({ ...bridges, isAdded: () => true }));
    const keys = await import("./apps/server/src/host/bridges/app-keys");
    spyOn(keys, "pendingAppKeys").mockResolvedValue([]);
    const { matrixService } = await import("./apps/server/src/sources/matrix/matrix-service");
    spyOn(matrixService, "startLogin").mockResolvedValue({ type: "cookies", step_id: "test", cookies: {} });
    mock.module("./apps/server/src/host/bridges/sign-in-browser", () => ({
      hasSignInBrowser: () => true,
      signInWithChrome: async (_step, signal) => {
        try {
          await new Promise(resolve => {
            signal.addEventListener("abort", resolve, { once: true });
            queueMicrotask(() => process.emit("SIGINT"));
          });
          return new Map();
        } finally {
          await Promise.resolve();
          console.log("profile-cleaned");
        }
      },
    }));
    const { buildBridgeCommand } = await import("./apps/server/src/host/commands/bridge-command");
    await buildBridgeCommand({ code: 0 }).parseAsync(["link", "telegram"], { from: "user" });
  `;
    const child = Bun.spawn([process.execPath, "--eval", code], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, errors, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(errors).toBe("");
    const Interrupted = 130;
    expect(exit).toBe(Interrupted);
    expect(output).toContain("profile-cleaned");
  });

  it("bridge restart restarts only the bridge job via restartBridges", async (): Promise<void> => {
    const code = `
    import { mock } from "bun:test";
    const bridges = await import("./apps/server/src/host/bridges/bridges");
    let restarted = 0;
    mock.module("./apps/server/src/host/bridges/bridges", () => ({
      ...bridges,
      inBridgeTurn: async (fn) => await fn(),
      restartBridges: async () => { restarted += 1; },
    }));
    const { buildBridgeCommand } = await import("./apps/server/src/host/commands/bridge-command");
    const slot = { code: -1 };
    await buildBridgeCommand(slot).parseAsync(["restart"], { from: "user" });
    console.log(JSON.stringify({ code: slot.code, restarted }));
  `;
    const child = Bun.spawn([process.execPath, "--eval", code], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, errors, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(errors).toBe("");
    expect(exit).toBe(0);
    expect(JSON.parse(output.trim())).toEqual({ code: 0, restarted: 1 });
  });

  it.each([[["restart"]], [["add", "line"]]])(
    "bridge %p says why in words alone, exit 2, when it is refused",
    async (args): Promise<void> => {
      const code = `
    import { mock } from "bun:test";
    const bridges = await import("./apps/server/src/host/bridges/bridges");
    const { notDone } = await import("./apps/server/src/core/refused");
    mock.module("./apps/server/src/host/bridges/bridges", () => ({
      ...bridges,
      inBridgeTurn: async (fn) => await fn(),
      ensureBridgeAdded: async () => { throw notDone("Life is updating."); },
      restartBridges: async () => { throw notDone("Life is updating."); },
    }));
    const { buildBridgeCommand } = await import("./apps/server/src/host/commands/bridge-command");
    const slot = { code: -1 };
    await buildBridgeCommand(slot).parseAsync(${JSON.stringify(args)}, { from: "user" });
    process.exit(slot.code);
  `;
      const child = Bun.spawn([process.execPath, "--eval", code], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [errors, exit] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(errors).toBe("Not done: Life is updating.\n");
      expect(exit).toBe(2);
    }
  );

  it("bridge link reads multiple lines from piped stdin across prompts", async (): Promise<void> => {
    const code = `
    import { mock, spyOn } from "bun:test";
    const bridges = await import("./apps/server/src/host/bridges/bridges");
    mock.module("./apps/server/src/host/bridges/bridges", () => ({
      ...bridges,
      isAdded: () => true,
      afterLinked: () => false,
    }));
    const keys = await import("./apps/server/src/host/bridges/app-keys");
    spyOn(keys, "pendingAppKeys").mockResolvedValue([]);
    const { matrixService } = await import("./apps/server/src/sources/matrix/matrix-service");
    const submitted = [];
    spyOn(matrixService, "startLogin").mockResolvedValue({
      type: "user_input",
      step_id: "step1",
      user_input: { fields: [{ id: "first", name: "First" }] },
    });
    spyOn(matrixService, "submitLoginStep").mockImplementation(async (_name, step, answers) => {
      submitted.push(answers);
      if (step.step_id === "step1") {
        return {
          type: "user_input",
          step_id: "step2",
          user_input: { fields: [{ id: "second", name: "Second" }] },
        };
      }
      return { type: "complete", step_id: "done" };
    });
    spyOn(matrixService, "rememberForm").mockImplementation(() => undefined);
    const { buildBridgeCommand } = await import("./apps/server/src/host/commands/bridge-command");
    const slot = { code: -1 };
    await buildBridgeCommand(slot).parseAsync(["link", "telegram"], { from: "user" });
    process.stderr.write(JSON.stringify({ code: slot.code, submitted }));
  `;
    const child = Bun.spawn([process.execPath, "--eval", code], {
      stdin: new TextEncoder().encode("first\nsecond\n"),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [errors, exit] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exit).toBe(0);
    expect(JSON.parse(errors)).toEqual({
      code: 0,
      submitted: [{ first: "first" }, { second: "second" }],
    });
  });

  it("bridge add skips readBlock when needsKeys is true", async (): Promise<void> => {
    const code = `
    import { mock, spyOn } from "bun:test";
    const bridges = await import("./apps/server/src/host/bridges/bridges");
    mock.module("./apps/server/src/host/bridges/bridges", () => ({
      ...bridges,
      ensureBridgeAdded: async () => ({ needsKeys: true }),
    }));
    const { matrixService } = await import("./apps/server/src/sources/matrix/matrix-service");
    let readBlockCalls = 0;
    spyOn(matrixService, "readBlock").mockImplementation(async () => {
      readBlockCalls += 1;
      return undefined;
    });
    const { buildBridgeCommand } = await import("./apps/server/src/host/commands/bridge-command");
    const slot = { code: -1 };
    await buildBridgeCommand(slot).parseAsync(["add", "telegram"], { from: "user" });
    process.stderr.write(JSON.stringify({ code: slot.code, readBlockCalls }));
  `;
    const child = Bun.spawn([process.execPath, "--eval", code], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [errors, exit] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exit).toBe(0);
    expect(JSON.parse(errors)).toEqual({ code: 0, readBlockCalls: 0 });
  });
});
