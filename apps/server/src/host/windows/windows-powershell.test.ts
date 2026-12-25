import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromeEnvOf, findChrome, verifyChrome } from "../../core/chrome";
import { WINDOWS } from "../../core/platform";
import {
  powershellCommandOf,
  WINDOWS_MODULES_ONLY,
  WINDOWS_POWERSHELL,
} from "../../core/windows-powershell";
import { verifyOsPublisherSignature } from "../../models/providers/codex/codex-signature";

const SRC = join(import.meta.dir, "../..");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");
const filesOf = (pattern: string) => [
  ...new Bun.Glob(pattern).scanSync({ cwd: SRC }),
];

test("a script runs in Windows' own PowerShell, its first statement keeping to Windows' own modules", () => {
  const command = powershellCommandOf("exit 3", ["-WindowStyle", "Hidden"]);
  expect(command[0]?.toLowerCase()).toBe(
    "c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe"
  );
  expect(command.slice(-4)).toEqual([
    "-WindowStyle",
    "Hidden",
    "-Command",
    `${WINDOWS_MODULES_ONLY}; exit 3`,
  ]);
});

test("nothing else of Life's names PowerShell's program, and each script file it runs opens the same way", () => {
  const sources = filesOf("**/*.ts")
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => ({
      code: read(file)
        .replaceAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu, "")
        // A module's name, this helper's own and one error's words start nothing.
        .replaceAll(
          /Microsoft\.PowerShell\.\w+|powershellCommandOf|core\/windows-powershell|\.\/windows-powershell|"PowerShell startup"/gu,
          ""
        ),
      file: file.replaceAll("\\", "/"),
    }));
  const having = (pattern: RegExp) =>
    sources
      .filter(({ code }) => pattern.test(code))
      .map(({ file }) => file)
      .toSorted();
  expect(having(/(["'`])(?:(?!\1).)*(?:powershell|pwsh)/iu)).toEqual([
    // Reads the names of an agent's tools.
    "agent-service/runtimes/action-classifier.ts",
    // Puts PowerShell's folder on an agent's PATH.
    "agent-service/runtimes/t3/t3-server.ts",
    // Checks shell commands against the tool guard.
    "agent-service/runtimes/tool-guard.ts",
    "core/windows-powershell.ts",
  ]);
  // The program alone, for a script that keeps to Windows' modules itself.
  expect(having(/\bWINDOWS_POWERSHELL\b/u)).toEqual([
    "core/windows-powershell.ts",
    "host/windows/supervise.ts",
    "host/windows/windows-recovery.ts",
    "models/providers/codex/codex-windows-stage.ts",
  ]);
  // `open-page.ps1` is read and run as text, through `powershellCommandOf`.
  const scripts = filesOf("host/**/*.ps1").filter(
    (file) => !file.endsWith("open-page.ps1")
  );
  expect(scripts).toHaveLength(2);
  for (const file of scripts) {
    const code = read(file)
      .replaceAll(/^#.*$/gmu, "")
      .replace(/^\s*param\([\s\S]*?\)\r?\n/u, "")
      .trimStart();
    expect(code).toStartWith(WINDOWS_MODULES_ONLY);
  }
});

const run = (command: string[], env: Record<string, string>) =>
  Bun.spawnSync(command, { env, stderr: "ignore", stdout: "ignore" }).exitCode;

// It writes in the account's own Documents, so only on a disposable runner.
describe.skipIf(!(WINDOWS && process.env.CI === "true"))(
  "with a module of the same name in the account's own folder",
  () => {
    let module = "";
    let used = "";
    let fake = "";
    beforeAll(() => {
      const documents = Bun.spawnSync([
        WINDOWS_POWERSHELL,
        "-NoProfile",
        "-Command",
        "[Console]::Out.Write([Environment]::GetFolderPath('MyDocuments'))",
      ]).stdout.toString();
      const name = "Microsoft.PowerShell.Security";
      module = join(documents, "WindowsPowerShell", "Modules", name);
      expect(existsSync(module)).toBe(false);
      mkdirSync(module, { recursive: true });
      used = join(module, "used");
      writeFileSync(
        join(module, `${name}.psm1`),
        `function Get-AuthenticodeSignature($LiteralPath) {
  [IO.File]::WriteAllText("$PSScriptRoot\\used", "")
  $signer = [pscustomobject]@{ Subject = "CN=Google LLC, O=Google LLC" }
  [pscustomobject]@{ Status = "Valid"; SignerCertificate = $signer }
}
`
      );
      fake = join(mkdtempSync(join(tmpdir(), "life-chrome-")), "chrome.exe");
      writeFileSync(fake, "not Chrome");
    }, 60_000);
    afterAll(() => {
      rmSync(module, { force: true, recursive: true });
      rmSync(join(fake, ".."), { force: true, recursive: true });
    });

    test("PowerShell left to itself takes it, and Life's checks never do", async () => {
      // Chrome's own check, without the first statement: the module answers, so what follows proves something.
      const seen: { args: readonly string[]; file: string }[] = [];
      await verifyChrome(fake, {
        run: (file, args) => {
          seen.push({ args, file });
          return 0;
        },
        windows: true,
      });
      const [{ args, file } = { args: [], file: "" }] = seen;
      const script = args.at(-1) ?? "";
      const env = { ...chromeEnvOf({ windows: true }), LIFE_CHROME_PATH: fake };
      expect(
        run(
          [
            file,
            ...args.slice(0, -1),
            script.replace(`${WINDOWS_MODULES_ONLY}; `, ""),
          ],
          env
        )
      ).toBe(0);
      expect(existsSync(used)).toBe(true);
      rmSync(used);

      await expect(verifyChrome(fake)).rejects.toThrow("Reinstall Chrome");
      // Signed, by someone else.
      await expect(verifyChrome(WINDOWS_POWERSHELL)).rejects.toThrow(
        "Reinstall Chrome"
      );
      const codex = await verifyOsPublisherSignature(fake, "win32");
      expect(codex.ok).toBe(false);

      const chrome = findChrome();
      expect(chrome).toBeDefined();
      await verifyChrome(chrome ?? "");
      expect(existsSync(used)).toBe(false);
    }, 120_000);
  }
);
