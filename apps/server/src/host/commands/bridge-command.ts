import type { Interface } from "node:readline/promises";
import { createInterface } from "node:readline/promises";

import { Command } from "commander";

import { forgetCached } from "../../core/cached";
import { NO_SIGN_IN_BROWSER } from "../../core/chrome";
import type {
  MatrixCookieStep as CookieStep,
  MatrixLoginStep as LoginStep,
} from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import {
  carriedKeysFor,
  pendingAppKeys,
  takesOwnKeys,
} from "../bridges/app-keys";
import { forgetBridgeChecks } from "../bridges/bridge-check";
import { HOMESERVER_PYTHON } from "../bridges/bridge-programs";
import {
  afterLinked,
  ensureBridgeAdded,
  hasBridgeFiles,
  inBridgeTurn,
  isAdded,
  restartBridges,
  saveAppKeys,
} from "../bridges/bridges";
import { removeMessagingNetwork } from "../bridges/network-sign-in";
import { runBridges } from "../bridges/run-bridges";
import { hasSignInBrowser, signInWithChrome } from "../bridges/sign-in-browser";
import { hostPlatform } from "../platform/host-platform";
import type { ExitSlot } from "./cli-output";
import { addSub, refusingCommand } from "./cli-output";
import { messagingStatus } from "./messaging-status-command";

const INTERRUPTED = 130;

const {
  cookieValues,
  pastedValues,
  readBlock,
  startLogin,
  submitLoginStep,
  rememberForm,
} = matrixService;

/** Draws a QR code in the terminal (the homeserver's venv has `qrcode`). */
function drawQr(data: string) {
  return Bun.spawnSync(
    [
      HOMESERVER_PYTHON,
      "-I",
      "-c",
      "import qrcode,sys;q=qrcode.QRCode(border=1);q.add_data(sys.argv[1]);q.print_ascii(invert=True)",
      data,
    ],
    { stdout: "inherit", windowsHide: true }
  );
}

const writeOut = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const writeErr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

type ReadLine = (label: string) => Promise<string>;

function createLineReader(): { readLine: ReadLine; close: () => void } {
  let state: { rl: Interface; lines: AsyncIterator<string> } | undefined;
  return {
    readLine: async (label: string): Promise<string> => {
      process.stdout.write(`${label} `);
      if (!state) {
        const rl = createInterface({ input: process.stdin });
        state = { rl, lines: rl[Symbol.asyncIterator]() };
      }
      const next = await state.lines.next();
      return next.done === true ? "" : next.value;
    },
    close: (): void => {
      state?.rl.close();
      state = undefined;
    },
  };
}

async function add(n: Network): Promise<void> {
  const { needsKeys: keys } = await ensureBridgeAdded(n);
  if (!keys) {
    writeOut(`${n.label} bridge running.`);
  }
  const block = keys ? undefined : await readBlock(n.name);
  if (!keys && (block === undefined || block === "")) {
    writeOut(`${n.label} is linked already.`);
  } else if (process.stdin.isTTY) {
    await link(n);
  } else if (keys && takesOwnKeys(n)) {
    writeOut(
      `${n.label} needs your own keys first: bun life bridge link ${n.name}`
    );
  } else {
    writeOut(`Link it in a terminal: bun life bridge link ${n.name}`);
  }
}

async function ask(
  name: string,
  isHidden: boolean,
  readLine: ReadLine
): Promise<string> {
  if (!isHidden) {
    return await readLine(`${name}:`);
  }
  // Ctrl-C still ends the CLI, its echo given back first.
  const abort = (): never => {
    hostPlatform.setTerminalEcho(true);
    process.exit(INTERRUPTED);
  };
  process.once("SIGINT", abort);
  hostPlatform.setTerminalEcho(false);
  try {
    return await readLine(`${name}:`);
  } finally {
    hostPlatform.setTerminalEcho(true);
    process.off("SIGINT", abort);
    writeOut("");
  }
}

function show(step: LoginStep): void {
  if (step.instructions !== undefined && step.instructions !== "") {
    writeOut(step.instructions);
  }
  const shown = step.display_and_wait;
  if (shown?.type === "qr" && shown.data !== undefined && shown.data !== "") {
    drawQr(shown.data);
  } else if (shown?.data !== undefined && shown.data !== "") {
    writeOut(shown.data);
  }
}

async function signIn(step: CookieStep, readLine: ReadLine) {
  if (hasSignInBrowser()) {
    writeOut(
      `Sign in to ${step.url} in the window that opens; it closes by itself once you're in.`
    );
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    process.once("SIGINT", abort);
    try {
      return await signInWithChrome(step, controller.signal);
    } finally {
      process.off("SIGINT", abort);
      if (controller.signal.aborted) {
        process.exit(INTERRUPTED);
      }
    }
  }
  // Read from the clipboard: a copied request is several lines, longer than a terminal line can hold.
  await readLine(
    `${NO_SIGN_IN_BROWSER}\nOr, signed in at ${step.url} in another browser: developer tools → Network, reload, right-click a request to it → Copy as cURL, then press Enter.`
  );
  return cookieValues(
    step.fields ?? [],
    pastedValues(await hostPlatform.readClipboard())
  );
}

async function readAnswers(step: LoginStep, readLine: ReadLine) {
  if (step.type !== "cookies") {
    const entries: [string, string][] = [];
    for (const f of step.user_input?.fields ?? []) {
      entries.push([
        f.id,
        await ask(f.name ?? f.id, f.type === "password", readLine),
      ]);
    }
    return Object.fromEntries(entries);
  }
  const found = await signIn(step.cookies ?? {}, readLine);
  for (const f of (step.cookies?.fields ?? []).filter(
    (x): boolean => x.required === true && !found.has(x.id)
  )) {
    found.set(f.id, await ask(f.id, true, readLine));
  }
  return Object.fromEntries(found);
}

async function link(n: Network, flow?: string): Promise<void> {
  const reader = createLineReader();
  try {
    const pending = await pendingAppKeys(n);
    const carried = carriedKeysFor(n, pending);
    if (carried) {
      await saveAppKeys(n, carried);
    } else if (pending.length > 0) {
      writeOut(
        `${n.label} needs your own keys, from ${n.appKeys?.opens}. ${n.appKeys?.hint}`
      );
      const entries: [string, string][] = [];
      for (const { path } of pending) {
        const key = path.split(".").at(-1) ?? path;
        entries.push([
          path,
          await ask(
            key,
            n.appKeys?.secret.includes(path) ?? false,
            reader.readLine
          ),
        ]);
      }
      await saveAppKeys(n, Object.fromEntries(entries));
    }
    const chosen = flow ?? n.loginFlow;
    writeOut(`Linking ${n.label} (${chosen})…`);
    let step = await startLogin(n.name, chosen);
    while (step.type !== "complete") {
      show(step);
      const answers = await readAnswers(step, reader.readLine);
      const next = await submitLoginStep(n.name, step, answers);
      rememberForm(n, step.step_id, answers, next);
      step = next;
    }
    if (afterLinked(n)) {
      writeOut(`${n.label} is on: Life copies it from now on.`);
    }
    writeOut(`${n.label} linked.`);
  } finally {
    reader.close();
  }
}

async function remove(n: Network): Promise<void> {
  const result = await removeMessagingNetwork(n.name);
  if (result.logoutWarning !== undefined) {
    writeErr(`logout: ${result.logoutWarning}`);
  }
  writeOut(`${n.label} removed; what Life archived of it stays.`);
}

const readNetworkArgument = (name: string): Network | undefined => {
  const n = NETWORKS.find((x): boolean => x.name === name);
  if (!n) {
    writeErr(
      `usage: bun life bridge [status] | add|link|remove <${NETWORKS.map((x): Network["name"] => x.name).join("|")}> [flow]`
    );
    return undefined;
  }
  return n;
};
export function buildBridgeCommand(slot: ExitSlot): Command {
  const cmd = new Command("bridge").description(
    "Messaging bridges status and setup"
  );
  const runNetwork = async (
    verb: "add" | "link" | "remove",
    name: string,
    flow: string | undefined
  ): Promise<number> => {
    const n = readNetworkArgument(name);
    if (!n) {
      return 2;
    }
    // A removal whose files another program held is tried again: its folder is what is left of it.
    const isHere = verb === "remove" ? hasBridgeFiles(n) : isAdded(n);
    if (verb !== "add" && !isHere) {
      writeErr(`${n.label} isn't added: bun life bridge add ${n.name}`);
      return 2;
    }
    // The words alone, never a crash's stack.
    return await refusingCommand(async () => {
      await {
        add: (): Promise<void> => add(n),
        link: (): Promise<void> => link(n, flow),
        remove: (): Promise<void> => remove(n),
      }[verb]();
      return 0;
    });
  };

  addSub(cmd, "status", slot, () => messagingStatus(), {
    cmd: { isDefault: true },
  });
  // The Windows supervisor's child. `stamp`: the restart it was started for.
  addSub(cmd, "run [stamp]", slot, (stamp?: string) => runBridges(stamp), {
    cmd: { hidden: true },
  });
  // Setup's page reads why from the last line of the errors: the words alone, never a crash's stack.
  addSub(cmd, "restart", slot, () =>
    refusingCommand(async () => {
      await inBridgeTurn(async (): Promise<void> => {
        await restartBridges();
        forgetBridgeChecks();
        forgetCached("integration mac");
      });
      return 0;
    })
  );
  for (const verb of ["add", "remove"] as const) {
    addSub(cmd, `${verb} <network>`, slot, (name: string): Promise<number> =>
      runNetwork(verb, name, undefined)
    );
  }
  addSub(
    cmd,
    "link <network> [flow]",
    slot,
    (name: string, flow?: string): Promise<number> =>
      runNetwork("link", name, flow)
  );
  return cmd;
}
