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
import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { isAbortError } from "../../core/proc";
import { BRIDGES, readYaml } from "../../sources/matrix/matrix-homeserver";
import { ensureBridgeAdded, HOMESERVER_YAML } from "./bridges";
import { signInToNetwork } from "./network-sign-in";

const tgConfig = join(BRIDGES, "telegram", "config.yaml");
const tgReg = join(BRIDGES, "telegram", "registration.yaml");
const noop = () => undefined;

// Its made-up bridge is a shell script, which Windows can't run as a program.
test.skipIf(WINDOWS)(
  "Telegram Retry through signInToNetwork repairs missing registration before returning pending app_keys",
  async (): Promise<void> => {
    const savedHs = existsSync(HOMESERVER_YAML)
      ? readFileSync(HOMESERVER_YAML)
      : undefined;
    const savedTgConfig = existsSync(tgConfig)
      ? readFileSync(tgConfig, "utf8")
      : undefined;
    const savedTgReg = existsSync(tgReg)
      ? readFileSync(tgReg, "utf8")
      : undefined;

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
  port: 29317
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
    mkdirSync(join(HOMESERVER_YAML, ".."), { recursive: true });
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
        noop,
        { ensureBridgeAdded: realEnsure, pendingAppKeys },
        { signal: ac.signal }
      );
      const deadline = Date.now() + 3000;
      while (!existsSync(marker) && Date.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(existsSync(marker)).toBe(true);
      ac.abort();
      await expect(first).rejects.toSatisfy((e: unknown) => isAbortError(e));
      expect(existsSync(tgConfig)).toBe(true);
      expect(existsSync(tgReg)).toBe(false);

      // 2. Retry through signInToNetwork MUST repair registration.yaml + homeserver.yaml BEFORE returning app_keys.
      const retried = await signInToNetwork({ network: "telegram" }, noop, {
        ensureBridgeAdded: realEnsure,
        pendingAppKeys,
      });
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
      if (savedTgConfig === undefined) {
        rmSync(tgConfig, { force: true });
      } else {
        writeFileSync(tgConfig, savedTgConfig);
      }
      if (savedTgReg === undefined) {
        rmSync(tgReg, { force: true });
      } else {
        writeFileSync(tgReg, savedTgReg);
      }
      if (savedHs === undefined) {
        rmSync(HOMESERVER_YAML, { force: true });
      } else {
        writeFileSync(HOMESERVER_YAML, savedHs);
      }
    }
  }
);
