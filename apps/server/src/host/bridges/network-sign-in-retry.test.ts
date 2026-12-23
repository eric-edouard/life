import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { isAbortError, untilAnswers } from "../../core/proc";
import { BRIDGES, readYaml } from "../../sources/matrix/matrix-homeserver";
import { ensureBridgeAdded, HOMESERVER_YAML } from "./bridges";
import { signInToNetwork } from "./network-sign-in";

// Apart from `network-sign-in.test.ts`: that file writes the phone's wire fixtures, and a file that does may skip no test.

const tgConfig = join(BRIDGES, "telegram", "config.yaml");
const tgReg = join(BRIDGES, "telegram", "registration.yaml");

// Its made-up bridge is a shell script, which Windows can't run as a program.
test.skipIf(WINDOWS)(
  "Telegram Retry through signInToNetwork repairs missing registration before returning pending app_keys",
  async (): Promise<void> => {
    const saved = [HOMESERVER_YAML, tgConfig, tgReg].map((path) => ({
      path,
      text: existsSync(path) ? readFileSync(path, "utf8") : undefined,
    }));

    const tmp = mkdtempSync(join(tmpdir(), "tg-reg-recover-"));
    const marker = join(tmp, "tg-gen-started");
    const fakeTg = join(tmp, "fake-tg-bridge");
    writeFileSync(
      fakeTg,
      `#!/bin/sh
mode=""
cfg=""
reg=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -e) mode="e"; shift ;;
    -g) mode="g"; shift ;;
    -c) cfg="$2"; shift 2 ;;
    -r) reg="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$mode" = "e" ]; then
  cat > "$cfg" <<'YAML'
appservice:
  port: 1
bridge: {}
database: {}
homeserver: {}
network:
  api_id: 12345
  api_hash: put your api_hash here
YAML
  exit 0
fi
if [ "$mode" = "g" ]; then
  if [ ! -f "${marker}" ]; then
    touch "${marker}"
    sleep 30
  fi
  printf 'id: telegram\\nas_token: tg-test-token\\n' > "$reg"
  exit 0
fi
exit 1
`
    );
    chmodSync(fakeTg, 0o755);

    rmSync(tgConfig, { force: true });
    rmSync(tgReg, { force: true });
    mkdirSync(dirname(HOMESERVER_YAML), { recursive: true });
    mkdirSync(dirname(tgConfig), { recursive: true });
    writeFileSync(HOMESERVER_YAML, "app_service_config_files: []\n");

    const realEnsure: typeof ensureBridgeAdded = (n, opts) =>
      ensureBridgeAdded(n, {
        ...opts,
        deps: {
          addHomeserver: () => Promise.resolve(),
          bundledBridge: () => fakeTg,
          needsAppKeys: () => Promise.resolve(true),
          readLogins: () => Promise.resolve([]),
          restartBridges: () => Promise.resolve(),
        },
      });
    const pendingAppKeys = () =>
      Promise.resolve([
        { isNumber: true, path: "network.api_id" },
        { isNumber: false, path: "network.api_hash" },
      ]);

    try {
      // 1. First Telegram sign-in attempt is cancelled during registration (-g), leaving config.yaml present without registration.yaml.
      const ac = new AbortController();
      const first = signInToNetwork(
        { network: "telegram" },
        undefined,
        { ensureBridgeAdded: realEnsure, pendingAppKeys },
        { signal: ac.signal }
      );
      await untilAnswers(
        () => Promise.resolve(existsSync(marker) || undefined),
        "the made-up bridge's registration",
        10_000,
        20
      );
      ac.abort();
      await expect(first).rejects.toSatisfy((e: unknown) => isAbortError(e));
      expect(existsSync(tgConfig)).toBe(true);
      expect(existsSync(tgReg)).toBe(false);

      // 2. Retry through signInToNetwork MUST repair registration.yaml + homeserver.yaml BEFORE returning app_keys.
      const retried = await signInToNetwork(
        { network: "telegram" },
        undefined,
        {
          ensureBridgeAdded: realEnsure,
          pendingAppKeys,
        }
      );
      expect(retried).toMatchObject({
        status: "step",
        step: { loginId: "app_keys", stepId: "app_keys", type: "app_keys" },
      });
      expect(existsSync(tgReg)).toBe(true);
      expect(readYaml(HOMESERVER_YAML).app_service_config_files).toContain(
        tgReg
      );
    } finally {
      rmSync(tmp, { force: true, recursive: true });
      for (const { path, text } of saved) {
        if (text === undefined) {
          rmSync(path, { force: true });
        } else {
          writeFileSync(path, text);
        }
      }
    }
  }
);
