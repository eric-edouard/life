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
  changeBridgeSource,
  ensureBridgeAdded,
  hasBridgeFiles,
  inBridgeTurn,
  isAdded,
  removeBridge,
  restartBridges,
  saveAppKeys,
} from "../bridges/bridges";
import { runBridges } from "../bridges/run-bridges";
import { hasSignInBrowser, signInWithChrome } from "../bridges/sign-in-browser";
import { forgetSignIn } from "../health/networks-to-sign-in";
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
  unlinkBridge,
  forgetForm,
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

async function add(n: Network): Promise<void> {
  const { needsKeys: keys } = await ensureBridgeAdded(n);
  if (!keys) {
    console.log(`${n.label} bridge running.`);
  }
  if (!(keys || (await readBlock(n.name)))) {
    console.log(`${n.label} is linked already.`);
  } else if (process.stdin.isTTY) {
    await link(n);
  } else if (keys && takesOwnKeys(n)) {
    console.log(
      `${n.label} needs your own keys first: bun life bridge link ${n.name}`
    );
  } else {
    console.log(`Link it in a terminal: bun life bridge link ${n.name}`);
  }
}

function ask(name: string, isHidden: boolean): string {
  if (!isHidden) {
    return prompt(`${name}:`) ?? "";
  }
  // Ctrl-C still ends the CLI, its echo given back first.
  const abort = (): never => {
    hostPlatform.setTerminalEcho(true);
    process.exit(INTERRUPTED);
  };
  process.once("SIGINT", abort);
  hostPlatform.setTerminalEcho(false);
  try {
    return prompt(`${name}:`) ?? "";
  } finally {
    hostPlatform.setTerminalEcho(true);
    process.off("SIGINT", abort);
    console.log("");
  }
}

function show(step: LoginStep): void {
  if (step.instructions) {
    console.log(step.instructions);
  }
  const shown = step.display_and_wait;
  if (shown?.type === "qr" && shown.data) {
    drawQr(shown.data);
  } else if (shown?.data) {
    console.log(shown.data);
  }
}

async function signIn(step: CookieStep) {
  if (hasSignInBrowser()) {
    console.log(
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
  prompt(
    `${NO_SIGN_IN_BROWSER}\nOr, signed in at ${step.url} in another browser: developer tools → Network, reload, right-click a request to it → Copy as cURL, then press Enter.`
  );
  return cookieValues(
    step.fields ?? [],
    pastedValues(await hostPlatform.readClipboard())
  );
}

async function readAnswers(step: LoginStep) {
  if (step.type !== "cookies") {
    return Object.fromEntries(
      (step.user_input?.fields ?? []).map((f) => [
        f.id,
        ask(f.name ?? f.id, f.type === "password"),
      ])
    );
  }
  const found = await signIn(step.cookies ?? {});
  for (const f of (step.cookies?.fields ?? []).filter(
    (x): boolean | undefined => x.required && !found.has(x.id)
  )) {
    found.set(f.id, ask(f.id, true));
  }
  return Object.fromEntries(found);
}

async function link(n: Network, flow?: string): Promise<void> {
  const pending = await pendingAppKeys(n);
  const carried = carriedKeysFor(n, pending);
  if (carried) {
    await saveAppKeys(n, carried);
  } else if (pending.length > 0) {
    console.log(
      `${n.label} needs your own keys, from ${n.appKeys?.opens}. ${n.appKeys?.hint}`
    );
    const answers = Object.fromEntries(
      pending.map(({ path }) => {
        const key = path.split(".").pop() as string;
        return [path, ask(key, n.appKeys?.secret.includes(path) ?? false)];
      })
    );
    await saveAppKeys(n, answers);
  }
  const chosen = flow ?? n.loginFlow;
  console.log(`Linking ${n.label} (${chosen})…`);
  let step = await startLogin(n.name, chosen);
  while (step.type !== "complete") {
    show(step);
    const answers = await readAnswers(step);
    const next = await submitLoginStep(n.name, step, answers);
    rememberForm(n, step.step_id, answers, next);
    step = next;
  }
  if (afterLinked(n)) {
    console.log(`${n.label} is on: Life copies it from now on.`);
  }
  console.log(`${n.label} linked.`);
}

async function remove(n: Network): Promise<void> {
  await inBridgeTurn(async (): Promise<void> => {
    await unlinkBridge(n.name).catch((e: unknown): void =>
      console.error(`logout: ${e instanceof Error ? e.message : String(e)}`)
    );
    // What Life itself keeps of it goes first: a restart or a deletion that fails leaves no source on without its bridge.
    forgetForm(n.name);
    changeBridgeSource(n, false);
    forgetSignIn(n.name);
    await removeBridge(n);
    forgetBridgeChecks();
    forgetCached("integration mac");
  });
  console.log(`${n.label} removed; what Life archived of it stays.`);
}

const readNetworkArgument = (name: string): Network | undefined => {
  const n = NETWORKS.find((x): boolean => x.name === name);
  if (!n) {
    console.error(
      `usage: bun life bridge [status] | add|link|remove <${NETWORKS.map((x): "whatsapp" | "telegram" | "line" | "instagram" | "messenger" | "linkedin" => x.name).join("|")}> [flow]`
    );
    return;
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
      console.error(`${n.label} isn't added: bun life bridge add ${n.name}`);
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
