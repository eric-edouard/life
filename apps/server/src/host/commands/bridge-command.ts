import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { forgetCached } from "../../core/cached";
import { execOk } from "../../core/proc";
import { forgetSignIn } from "../../memory/decisions/fix-decisions";
import type {
  MatrixCookieStep as CookieStep,
  MatrixLoginStep as LoginStep,
} from "../../sources/matrix/matrix-service";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";
import { NETWORKS } from "../../sources/shared/networks";
import { pendingAppKeys } from "../messaging/app-keys";
import { forgetBridgeChecks } from "../messaging/bridge-check";
import {
  afterLinked,
  changeBridgeSource,
  ensureBridgeAdded,
  HOMESERVER_YAML,
  inBridgeTurn,
  isAdded,
  restartBridges,
  saveAppKeys,
  setRegistration,
} from "../messaging/bridges";
import { hasChrome, signInWithChrome } from "../messaging/sign-in-browser";
import { hostPlatform } from "../platform/host-platform";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";
import { messagingStatus } from "./messaging-status-command";

const INTERRUPTED = 130;

const {
  BRIDGES,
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
      join(BRIDGES, "synapse", ".venv", "bin", "python"),
      "-I",
      "-c",
      "import qrcode,sys;q=qrcode.QRCode(border=1);q.add_data(sys.argv[1]);q.print_ascii(invert=True)",
      data,
    ],
    { stdout: "inherit", windowsHide: true }
  );
}

function echo(isOn: boolean) {
  return Bun.spawnSync(["stty", isOn ? "echo" : "-echo"], {
    stdin: "inherit",
    windowsHide: true,
  });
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
  } else if (keys) {
    console.log(
      `${n.label} needs your own keys first: bun life bridge link ${n.name}`
    );
  } else {
    console.log(`Link it in a terminal: bun life bridge link ${n.name}`);
  }
}

function ask(name: string, isHidden: boolean): string {
  if (!isHidden) {
    // biome-ignore lint/suspicious/noAlert: the CLI asks him in his terminal
    return prompt(`${name}:`) ?? "";
  }
  // Ctrl-C still ends the CLI, its echo given back first.
  const abort = (): never => {
    echo(true);
    process.exit(INTERRUPTED);
  };
  process.once("SIGINT", abort);
  echo(false);
  try {
    // biome-ignore lint/suspicious/noAlert: the CLI asks him in his terminal
    return prompt(`${name}:`) ?? "";
  } finally {
    echo(true);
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
  if (hasChrome()) {
    console.log(
      `Sign in to ${step.url} in the Chrome window that opens; it closes by itself once you're in.`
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
  // biome-ignore lint/suspicious/noAlert: the CLI asks him in his terminal
  prompt(
    `Signed in at ${step.url}: developer tools → Network, reload, right-click a request to it → Copy as cURL, then press Enter.`
  );
  return cookieValues(
    step.fields ?? [],
    pastedValues(await execOk(["pbpaste"]))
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
  if (pending.length > 0) {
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
    // biome-ignore lint/performance/noAwaitInLoops: each step follows the last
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
    await unlinkBridge(n.name).catch((e: Error): void =>
      console.error(`logout: ${e.message}`)
    );
    rmSync(join(BRIDGES, n.name), { force: true, recursive: true });
    forgetForm(n.name);
    if (existsSync(HOMESERVER_YAML)) {
      setRegistration(join(BRIDGES, n.name, "registration.yaml"), false);
      await restartBridges();
    }
    changeBridgeSource(n, false);
    forgetSignIn(n.name);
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
  const isBridgeUnavailable = (): boolean => {
    if (hostPlatform.bridges) {
      return false;
    }
    console.error(hostPlatform.bridgeProblem?.message);
    return true;
  };
  const runNetwork = async (
    verb: "add" | "link" | "remove",
    name: string,
    flow: string | undefined
  ): Promise<0 | 2> => {
    if (isBridgeUnavailable()) {
      return 2;
    }
    const n = readNetworkArgument(name);
    if (!n) {
      return 2;
    }
    if (verb !== "add" && !isAdded(n)) {
      console.error(`${n.label} isn't added: bun life bridge add ${n.name}`);
      return 2;
    }
    await {
      add: (): Promise<void> => add(n),
      link: (): Promise<void> => link(n, flow),
      remove: (): Promise<void> => remove(n),
    }[verb]();
    return 0;
  };

  addSub(
    cmd,
    "status",
    slot,
    () => (isBridgeUnavailable() ? 2 : messagingStatus()),
    {
      cmd: { isDefault: true },
    }
  );
  for (const verb of ["add", "remove"] as const) {
    addSub(
      cmd,
      `${verb} <network>`,
      slot,
      (name: string): Promise<0 | 2> => runNetwork(verb, name, undefined)
    );
  }
  addSub(
    cmd,
    "link <network> [flow]",
    slot,
    (name: string, flow?: string): Promise<0 | 2> =>
      runNetwork("link", name, flow)
  );
  return cmd;
}
