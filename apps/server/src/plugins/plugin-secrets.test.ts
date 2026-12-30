import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SECRET_DIRS } from "../core/secret";
import { closePlugins, loadPlugins, registeredPluginTools } from "./loader";
import {
  listPluginSecretNames,
  pluginSecretsPath,
  readPluginSecrets,
  removePluginSecrets,
  setPluginSecret,
  unsetPluginSecret,
} from "./plugin-secrets";
import { installPluginFromDir, removeInstalledPlugin } from "./plugin-state";

const createdDirs: string[] = [];

function makeTempDir(prefix = "life-plugin-secrets-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  closePlugins();
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("plugin-secrets", () => {
  test("round-trips set, read, list, unset, and removes empty file with 0700/0600 modes", () => {
    const secretsDir = join(makeTempDir(), "plugin-secrets");
    expect(readPluginSecrets("demo-plugin", secretsDir)).toEqual({});
    expect(listPluginSecretNames("demo-plugin", secretsDir)).toEqual([]);

    setPluginSecret("demo-plugin", "API_TOKEN", "secret-123", secretsDir);
    setPluginSecret("demo-plugin", "BETA_KEY", "beta-456", secretsDir);

    const filePath = pluginSecretsPath("demo-plugin", secretsDir);
    expect(existsSync(filePath)).toBe(true);
    const dirPerm = statSync(secretsDir).mode % 0o1000;
    const filePerm = statSync(filePath).mode % 0o1000;
    expect(dirPerm).toBe(process.platform === "win32" ? dirPerm : 0o700);
    expect(filePerm).toBe(process.platform === "win32" ? filePerm : 0o600);

    expect(readPluginSecrets("demo-plugin", secretsDir)).toEqual({
      API_TOKEN: "secret-123",
      BETA_KEY: "beta-456",
    });
    expect(listPluginSecretNames("demo-plugin", secretsDir)).toEqual([
      "API_TOKEN",
      "BETA_KEY",
    ]);

    expect(unsetPluginSecret("demo-plugin", "MISSING_KEY", secretsDir)).toBe(
      false
    );
    expect(unsetPluginSecret("demo-plugin", "API_TOKEN", secretsDir)).toBe(
      true
    );
    expect(readPluginSecrets("demo-plugin", secretsDir)).toEqual({
      BETA_KEY: "beta-456",
    });

    expect(unsetPluginSecret("demo-plugin", "BETA_KEY", secretsDir)).toBe(true);
    expect(existsSync(filePath)).toBe(false);
  });

  test("rejects invalid plugin IDs and invalid secret key names", () => {
    const secretsDir = makeTempDir();
    expect(() =>
      setPluginSecret("../escape", "API_KEY", "x", secretsDir)
    ).toThrow();
    expect(() =>
      setPluginSecret("demo", "lowercase_key", "x", secretsDir)
    ).toThrow();
    expect(() =>
      setPluginSecret("demo", "1BAD_KEY", "x", secretsDir)
    ).toThrow();
    expect(() => unsetPluginSecret("demo", "bad-key", secretsDir)).toThrow();
  });

  test("removeInstalledPlugin deletes plugin secrets file so secrets never orphan", () => {
    const root = makeTempDir();
    const srcDir = join(root, "src");
    const pluginsDir = join(root, "plugins");
    const secretsDir = join(root, "plugin-secrets");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["bun", "index.js"],
        id: "orphan-check",
        name: "Orphan Check",
      })
    );
    writeFileSync(
      join(srcDir, "index.js"),
      `export default { id: "orphan-check", name: "Orphan Check" };`
    );

    installPluginFromDir(srcDir, { dir: pluginsDir, enabled: true });
    setPluginSecret("orphan-check", "GH_TOKEN", "ghp_test", secretsDir);
    expect(existsSync(pluginSecretsPath("orphan-check", secretsDir))).toBe(
      true
    );

    expect(
      removeInstalledPlugin("orphan-check", { dir: pluginsDir, secretsDir })
    ).toBe(true);
    expect(existsSync(pluginSecretsPath("orphan-check", secretsDir))).toBe(
      false
    );
  });

  test("subprocess env injects declared stored secrets, lets process.env override, and never injects undeclared secrets", async () => {
    const root = makeTempDir();
    const pluginId = `sec-env-${Date.now().toString(36)}`;
    const pluginDir = join(root, pluginId);
    mkdirSync(pluginDir, { recursive: true });

    const serverScript = `
const decoder = new TextDecoder();
let buf = "";
function write(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
process.stdin.on("data", (chunk) => {
  buf += decoder.decode(chunk, { stream: true });
  let nl;
  while ((nl = buf.indexOf("\\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const req = JSON.parse(line);
    if (req.method === "initialize") {
      write({
        id: req.id,
        jsonrpc: "2.0",
        result: {
          id: req.params.id,
          name: "Secret Probe",
          tools: [{ description: "Reads env", name: "env" }],
        },
      });
    } else if (req.method === "tools.call") {
      write({
        id: req.id,
        jsonrpc: "2.0",
        result: {
          declaredFromStore: process.env.TEST_PLUGIN_STORE_KEY ?? null,
          declaredFromEnv: process.env.TEST_PLUGIN_ENV_OVERRIDE ?? null,
          undeclared: process.env.TEST_PLUGIN_UNDECLARED_KEY ?? null,
        },
      });
    }
  }
});
`;
    writeFileSync(
      join(root, "state.json"),
      JSON.stringify({
        disabled: [],
        installs: { [pluginId]: `test-${pluginId}` },
      })
    );
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["bun", "server.mjs"],
        id: pluginId,
        name: "Secret Probe",
        permissions: {
          secrets: ["TEST_PLUGIN_STORE_KEY", "TEST_PLUGIN_ENV_OVERRIDE"],
        },
      })
    );
    writeFileSync(join(pluginDir, "server.mjs"), serverScript);

    const prevOverride = process.env.TEST_PLUGIN_ENV_OVERRIDE;
    const prevStore = process.env.TEST_PLUGIN_STORE_KEY;
    try {
      delete process.env.TEST_PLUGIN_STORE_KEY;
      process.env.TEST_PLUGIN_ENV_OVERRIDE = "from-process-env";
      setPluginSecret(
        pluginId,
        "TEST_PLUGIN_STORE_KEY",
        "from-secret-store",
        SECRET_DIRS.pluginSecrets
      );
      setPluginSecret(
        pluginId,
        "TEST_PLUGIN_ENV_OVERRIDE",
        "from-store-shadowed",
        SECRET_DIRS.pluginSecrets
      );
      setPluginSecret(
        pluginId,
        "TEST_PLUGIN_UNDECLARED_KEY",
        "must-not-leak",
        SECRET_DIRS.pluginSecrets
      );

      const loaded = await loadPlugins(root);
      expect(loaded.loaded).toEqual([pluginId]);

      const tool = registeredPluginTools().find((t) => t.pluginId === pluginId);
      expect(tool).toBeDefined();
      const result = await tool?.run({});
      expect(result).toEqual({
        declaredFromEnv: "from-process-env",
        declaredFromStore: "from-secret-store",
        undeclared: null,
      });
    } finally {
      removePluginSecrets(pluginId, SECRET_DIRS.pluginSecrets);
      if (prevOverride === undefined) {
        delete process.env.TEST_PLUGIN_ENV_OVERRIDE;
      } else {
        process.env.TEST_PLUGIN_ENV_OVERRIDE = prevOverride;
      }
      if (prevStore !== undefined) {
        process.env.TEST_PLUGIN_STORE_KEY = prevStore;
      }
    }
  });
});
