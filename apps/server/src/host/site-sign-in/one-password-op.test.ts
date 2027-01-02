import { describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";

import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import type { OpItemDetail, OpListItem, OpRunner } from "./one-password-op";
import {
  classifyOpFailure,
  extractOnePasswordCredentials,
  extractOnePasswordOtp,
  findOpBinary,
  hasUniqueOnePasswordOtp,
  isOpId,
  isSupportedOpVersion,
  matchesForOrigin,
  onePasswordOtpCount,
  opEnvOf,
  parseOpVersion,
  runOp,
  scrubOpText,
} from "./one-password-op";

const VAULT = "vault123abc";
const ORIGIN = "https://accounts.example.com";

const itemOf = (over: Partial<OpListItem> = {}): OpListItem => ({
  additional_information: "avery@example.com",
  category: "LOGIN",
  id: "item123abc",
  title: "Acme Billing",
  urls: [{ href: "https://accounts.example.com/login" }],
  vault: { id: VAULT, name: "Life" },
  version: "3",
  ...over,
});

const detailOf = (over: Partial<OpItemDetail> = {}): OpItemDetail => ({
  ...itemOf(),
  fields: [
    { purpose: "USERNAME", value: "avery@example.com" },
    { purpose: "PASSWORD", value: "synthetic-op-pass-77a1" },
  ],
  ...over,
});

describe("opEnvOf and runOp isolation", () => {
  test("clean environment includes only the allowed variables and strips inherited OP_*, XDG_* and session vars", () => {
    const env = opEnvOf("/tmp/throwaway-op", "ops_synthetic_token", {
      HOME: "/Users/someone",
      OP_ACCOUNT: "personal.1password.com",
      OP_BIOMETRIC_UNLOCK_ENABLED: "true",
      OP_CACHE: "true",
      OP_CONFIG_DIR: "/Users/someone/.config/op",
      OP_SESSION_my: "leaked-desktop-session",
      PATH: "/opt/homebrew/bin:/usr/bin",
      SHELL: "/bin/zsh",
      SSH_AUTH_SOCK: "/tmp/ssh.sock",
      TMPDIR: "/tmp/custom-tmp",
      XDG_CONFIG_HOME: "/Users/someone/.config",
    });
    expect(env).toStrictEqual({
      HOME: "/tmp/throwaway-op",
      OP_BIOMETRIC_UNLOCK_ENABLED: "false",
      OP_CACHE: "false",
      OP_CONFIG_DIR: "/tmp/throwaway-op",
      OP_SERVICE_ACCOUNT_TOKEN: "ops_synthetic_token",
      PATH: "/opt/homebrew/bin:/usr/bin",
      TMPDIR: "/tmp/custom-tmp",
    });
  });

  test("preserves standard Windows system env vars while still stripping OP_* and session vars", () => {
    const env = opEnvOf("C:\\Temp\\life-op", "ops_win_token", {
      APPDATA: "C:\\Users\\test\\AppData\\Roaming",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local",
      OP_ACCOUNT: "leaked.1password.com",
      OP_SESSION_my: "leaked-session",
      PATH: "C:\\Program Files\\1Password CLI;C:\\Windows\\System32",
      PATHEXT: ".COM;.EXE;.BAT",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Users\\test\\AppData\\Local\\Temp",
      TMP: "C:\\Users\\test\\AppData\\Local\\Temp",
      TMPDIR: "C:\\Temp",
      USERPROFILE: "C:\\Users\\test",
      WINDIR: "C:\\Windows",
      XDG_CONFIG_HOME: "C:\\Users\\test\\.config",
    });
    expect(env).toStrictEqual({
      APPDATA: "C:\\Users\\test\\AppData\\Roaming",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      HOME: "C:\\Temp\\life-op",
      LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local",
      OP_BIOMETRIC_UNLOCK_ENABLED: "false",
      OP_CACHE: "false",
      OP_CONFIG_DIR: "C:\\Temp\\life-op",
      OP_SERVICE_ACCOUNT_TOKEN: "ops_win_token",
      PATH: "C:\\Program Files\\1Password CLI;C:\\Windows\\System32",
      PATHEXT: ".COM;.EXE;.BAT",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Users\\test\\AppData\\Local\\Temp",
      TMP: "C:\\Users\\test\\AppData\\Local\\Temp",
      TMPDIR: "C:\\Temp",
      USERPROFILE: "C:\\Users\\test",
      WINDIR: "C:\\Windows",
    });
  });

  test("findOpBinary splits PATH by platform delimiter, excludes POSIX and Windows node_modules/.bin, and checks op.exe on win32", () => {
    const winCalls: { bin: string; path: string }[] = [];
    const winFound = findOpBinary(
      "C:\\repo\\node_modules\\.bin;C:\\Program Files\\1Password CLI;C:\\repo\\NODE_MODULES\\.BIN\\",
      {
        isWindows: true,
        which: (bin, { PATH }) => {
          winCalls.push({ bin, path: PATH });
          return bin === "op.exe"
            ? "C:\\Program Files\\1Password CLI\\op.exe"
            : null;
        },
      }
    );
    expect(winFound).toBe("C:\\Program Files\\1Password CLI\\op.exe");
    expect(winCalls).toStrictEqual([
      { bin: "op.exe", path: "C:\\Program Files\\1Password CLI" },
    ]);

    const posixCalls: { bin: string; path: string }[] = [];
    const posixFound = findOpBinary(
      "/repo/node_modules/.bin:/opt/homebrew/bin:/other/node_modules/.bin/",
      {
        isWindows: false,
        pathDelimiter: ":",
        which: (bin, { PATH }) => {
          posixCalls.push({ bin, path: PATH });
          return "/opt/homebrew/bin/op";
        },
      }
    );
    expect(posixFound).toBe("/opt/homebrew/bin/op");
    expect(posixCalls).toStrictEqual([
      { bin: "op", path: "/opt/homebrew/bin" },
    ]);

    expect(
      findOpBinary("C:\\repo\\node_modules\\.bin", {
        isWindows: true,
        which: () => "should-not-be-called",
      })
    ).toBeUndefined();
  });

  test("findOpBinary defaults platform selection to hostPlatform.windows for macOS and Windows", () => {
    const saved = hostPlatform.windows;
    const mutable = hostPlatform as { windows: boolean };
    try {
      mutable.windows = hostPlatformFor(false).windows;
      const macCalls: { bin: string; path: string }[] = [];
      expect(
        findOpBinary("/repo/node_modules/.bin:/opt/homebrew/bin", {
          pathDelimiter: ":",
          which: (bin, { PATH }) => {
            macCalls.push({ bin, path: PATH });
            return "/opt/homebrew/bin/op";
          },
        })
      ).toBe("/opt/homebrew/bin/op");
      expect(macCalls).toStrictEqual([
        { bin: "op", path: "/opt/homebrew/bin" },
      ]);

      mutable.windows = hostPlatformFor(true).windows;
      const winCalls: { bin: string; path: string }[] = [];
      expect(
        findOpBinary(
          "C:\\repo\\node_modules\\.bin;C:\\Program Files\\1Password CLI",
          {
            which: (bin, { PATH }) => {
              winCalls.push({ bin, path: PATH });
              return bin === "op.exe"
                ? "C:\\Program Files\\1Password CLI\\op.exe"
                : null;
            },
          }
        )
      ).toBe("C:\\Program Files\\1Password CLI\\op.exe");
      expect(winCalls).toStrictEqual([
        { bin: "op.exe", path: "C:\\Program Files\\1Password CLI" },
      ]);
    } finally {
      mutable.windows = saved;
    }
  });

  test("empty-token guard refuses before finding or spawning op", async () => {
    let called = false;
    const runner: OpRunner = {
      exec: () => {
        called = true;
        return Promise.resolve({
          code: 0,
          stderr: "",
          stdout: "[]",
          timedOut: false,
        });
      },
      findBinary: () => {
        called = true;
        return "/usr/local/bin/op";
      },
    };
    await expect(
      runOp(["vault", "list"], { requireToken: true, runner, token: "" })
    ).rejects.toThrow("token is empty");
    await expect(
      runOp(["vault", "list"], { requireToken: true, runner, token: "   " })
    ).rejects.toThrow("token is empty");
    expect(called).toBe(false);
  });

  test("creates a 0700 throwaway OP_CONFIG_DIR/HOME and removes it even when op throws", async () => {
    let seenDir = "";
    let seenMode = 0;
    const runner: OpRunner = {
      exec: (_args, options) => {
        seenDir = options.env.OP_CONFIG_DIR ?? "";
        expect(options.env.HOME).toBe(seenDir);
        expect(existsSync(seenDir)).toBe(true);
        seenMode = statSync(seenDir).mode % 0o1000;
        return Promise.reject(new Error("boom"));
      },
      findBinary: () => "/opt/homebrew/bin/op",
    };
    await expect(
      runOp(["vault", "list"], {
        requireToken: true,
        runner,
        token: "ops_synthetic_cleanup",
      })
    ).rejects.toThrow("boom");
    expect(seenMode).toBe(0o700);
    expect(existsSync(seenDir)).toBe(false);
  });
});

describe("version and id checks", () => {
  test("requires op >= 2.18", () => {
    expect(parseOpVersion("2.17.9\n")).toStrictEqual({
      major: 2,
      minor: 17,
      raw: "2.17.9",
    });
    expect(isSupportedOpVersion({ major: 2, minor: 17 })).toBe(false);
    expect(isSupportedOpVersion({ major: 2, minor: 18 })).toBe(true);
    expect(isSupportedOpVersion({ major: 2, minor: 30 })).toBe(true);
    expect(isSupportedOpVersion({ major: 3, minor: 0 })).toBe(true);
    expect(parseOpVersion("2.18.0-beta.01")).toStrictEqual({
      major: 2,
      minor: 18,
      raw: "2.18.0-beta.01",
    });
    expect(parseOpVersion("not a version")).toBeUndefined();
  });

  test("accepts alphanumeric 1Password ids and refuses flag-shaped or malformed ids", () => {
    expect(isOpId("abc123XYZ")).toBe(true);
    expect(isOpId("-v")).toBe(false);
    expect(isOpId("--vault")).toBe(false);
    expect(isOpId("abc-123")).toBe(false);
    expect(isOpId("../etc")).toBe(false);
    expect(isOpId("")).toBe(false);
    expect(isOpId("with space")).toBe(false);
  });
});

describe("origin matching", () => {
  test("matches exact https origin with multiple URLs, :443 normalization and case-blind host, rejecting ports, http, bare hosts, www, lookalikes and other categories", () => {
    const items: OpListItem[] = [
      // Multiple URLs: second matches
      itemOf({
        id: "multi1",
        title: "Multi URL",
        urls: [
          { href: "https://other.example.com" },
          { href: "https://accounts.example.com/signin" },
        ],
      }),
      // :443 normalized + uppercase host
      itemOf({
        id: "norm443",
        title: "Normalized 443",
        urls: [{ href: "https://ACCOUNTS.Example.COM:443/auth" }],
      }),
      // Different port: rejected against default origin
      itemOf({
        id: "port8443",
        title: "Custom port",
        urls: [{ href: "https://accounts.example.com:8443/login" }],
      }),
      // Plain http: rejected
      itemOf({
        id: "plainhttp",
        title: "Plain HTTP",
        urls: [{ href: "http://accounts.example.com/login" }],
      }),
      // Bare host: rejected
      itemOf({
        id: "barehost",
        title: "Bare host",
        urls: [{ href: "accounts.example.com/login" }],
      }),
      // www against apex (and subdomain): rejected
      itemOf({
        id: "wwwsub",
        title: "WWW subdomain",
        urls: [{ href: "https://www.accounts.example.com/login" }],
      }),
      // Lookalikes: suffix, prefix, userinfo
      itemOf({
        id: "look1",
        title: "Lookalike suffix",
        urls: [{ href: "https://accounts.example.com.evil.test/login" }],
      }),
      itemOf({
        id: "look2",
        title: "Lookalike prefix",
        urls: [{ href: "https://evil-accounts.example.com/login" }],
      }),
      itemOf({
        id: "look3",
        title: "Lookalike userinfo",
        urls: [{ href: "https://accounts.example.com@evil.test/login" }],
      }),
      // Non-Login category: rejected
      itemOf({
        category: "SECURE_NOTE",
        id: "note1",
        title: "Not a login",
        urls: [{ href: "https://accounts.example.com/login" }],
      }),
      // Foreign vault: rejected
      itemOf({
        id: "foreign1",
        title: "Wrong vault",
        urls: [{ href: "https://accounts.example.com/login" }],
        vault: { id: "othervault99" },
      }),
    ];

    const matched = matchesForOrigin(items, VAULT, ORIGIN);
    expect(matched.map((m) => m.itemId)).toStrictEqual(["multi1", "norm443"]);
    expect(matched[0]).toStrictEqual({
      itemId: "multi1",
      itemVersion: "3",
      source: "1password",
      title: "Multi URL",
      username: "avery@example.com",
      vaultId: VAULT,
    });

    // Exact port match succeeds only for matching port
    const portMatched = matchesForOrigin(
      items,
      VAULT,
      "https://accounts.example.com:8443"
    );
    expect(portMatched.map((m) => m.itemId)).toStrictEqual(["port8443"]);

    // Apex vs www. never match each other
    const apexItems = [
      itemOf({
        id: "wwwonly",
        urls: [{ href: "https://www.example.com/login" }],
      }),
    ];
    expect(matchesForOrigin(apexItems, VAULT, "https://example.com")).toEqual(
      []
    );
  });
});

describe("extractOnePasswordCredentials", () => {
  const expected = {
    itemId: "item123abc",
    itemVersion: "3",
    origin: ORIGIN,
    vaultId: VAULT,
  };

  test("reads password and username by purpose, falling back to card account when username is absent", () => {
    const full = extractOnePasswordCredentials(detailOf(), expected);
    expect(full.account).toBe("avery@example.com");
    expect(full.password).toBe("synthetic-op-pass-77a1");

    const noUserItem = detailOf({
      fields: [{ purpose: "PASSWORD", value: "synthetic-op-pass-77a1" }],
    });
    const fallback = extractOnePasswordCredentials(
      noUserItem,
      expected,
      "card-user@example.com"
    );
    expect(fallback.account).toBe("card-user@example.com");

    expect(() => extractOnePasswordCredentials(noUserItem, expected)).toThrow(
      "no username, and the card names no account"
    );
  });

  test("reports unique OTP availability only when exactly one OTP field exists", () => {
    const none = detailOf({
      fields: [{ purpose: "PASSWORD", value: "synthetic-op-pass-77a1" }],
    });
    const one = detailOf({
      fields: [
        { purpose: "PASSWORD", value: "synthetic-op-pass-77a1" },
        { id: "otp1", label: "one-time password", type: "OTP" },
      ],
    });
    const two = detailOf({
      fields: [
        { purpose: "PASSWORD", value: "synthetic-op-pass-77a1" },
        { id: "otp1", type: "OTP" },
        { id: "otp2", type: "OTP" },
      ],
    });
    expect([
      onePasswordOtpCount(none),
      onePasswordOtpCount(one),
      onePasswordOtpCount(two),
    ]).toStrictEqual([0, 1, 2]);
    expect([
      hasUniqueOnePasswordOtp(none),
      hasUniqueOnePasswordOtp(one),
      hasUniqueOnePasswordOtp(two),
    ]).toStrictEqual([false, true, false]);
    expect(extractOnePasswordOtp(" 482 910 \n")).toBe("482910");
    expect(() => extractOnePasswordOtp("not-a-code")).toThrow(
      "no valid one-time code"
    );
    expect(() => extractOnePasswordOtp("12")).toThrow("no valid one-time code");
  });

  test("rejects mismatched id, vault, category, version, origin, or missing password", () => {
    expect(() =>
      extractOnePasswordCredentials(detailOf({ id: "other99" }), expected)
    ).toThrow("different login");
    expect(() =>
      extractOnePasswordCredentials(
        detailOf({ vault: { id: "movedvault" } }),
        expected
      )
    ).toThrow("moved out of the connected 1Password vault");
    expect(() =>
      extractOnePasswordCredentials(
        detailOf({ category: "API_CREDENTIAL" }),
        expected
      )
    ).toThrow("no longer a login");
    expect(() =>
      extractOnePasswordCredentials(detailOf({ version: "4" }), expected)
    ).toThrow("changed in 1Password");
    expect(() =>
      extractOnePasswordCredentials(
        detailOf({ urls: [{ href: "https://other.example.com/login" }] }),
        expected
      )
    ).toThrow("no longer for this site");
    expect(() =>
      extractOnePasswordCredentials(
        detailOf({
          fields: [{ purpose: "USERNAME", value: "avery@example.com" }],
        }),
        expected
      )
    ).toThrow("has no password");
  });
});

describe("error classification and scrubbing", () => {
  test("hides a password whole when a shorter field (the username) sits inside it, in any order", () => {
    const username = "avery";
    const password = "avery-synthetic-42!";
    const pin = "42";
    for (const order of [
      [username, pin, password],
      [password, username, pin],
    ]) {
      const clean = scrubOpText(`refused ${password} for ${username}`, order);
      expect(clean).toBe("refused [hidden] for [hidden]");
      expect(clean).not.toContain("synthetic");
    }
  });

  test("scrubs tokens and field values and classifies every planned failure", () => {
    const token = "ops_synthetic_secret_token_999";
    const fieldVal = "synthetic-revealed-pass-888";

    expect(
      scrubOpText(`bad token ${token} and ${fieldVal}`, [token, fieldVal])
    ).toBe("bad token [hidden] and [hidden]");

    expect(
      classifyOpFailure({ code: 1, stderr: "", stdout: "", timedOut: true }, [
        token,
      ]).kind
    ).toBe("timeout");
    expect(
      classifyOpFailure(
        { code: -1, stderr: "ENOENT", stdout: "", timedOut: false },
        [token]
      ).kind
    ).toBe("missing");
    expect(
      classifyOpFailure(
        {
          code: 1,
          stderr: `[ERROR] dial tcp: no such host (${token})`,
          stdout: "",
          timedOut: false,
        },
        [token]
      )
    ).toMatchObject({ kind: "offline" });
    expect(
      classifyOpFailure(
        {
          code: 1,
          stderr: `[ERROR] 401 Unauthorized: invalid service account token ${token}`,
          stdout: "",
          timedOut: false,
        },
        [token]
      ).message
    ).not.toContain(token);
    expect(
      classifyOpFailure(
        {
          code: 1,
          stderr: "[ERROR] 429 Too Many Requests: hourly limit exceeded",
          stdout: "",
          timedOut: false,
        },
        [token]
      ).kind
    ).toBe("rateLimit");
    expect(
      classifyOpFailure(
        {
          code: 1,
          stderr: "[ERROR] daily limit exceeded for account",
          stdout: "",
          timedOut: false,
        },
        [token]
      ).kind
    ).toBe("rateLimit");
    expect(
      classifyOpFailure(
        {
          code: 1,
          stderr: `[ERROR] "item123" isn't an item`,
          stdout: "",
          timedOut: false,
        },
        [token]
      ).kind
    ).toBe("notFound");
    const generic = classifyOpFailure(
      {
        code: 1,
        stderr: `unexpected failure with ${token} and ${fieldVal}`,
        stdout: `{"value":"${fieldVal}"}`,
        timedOut: false,
      },
      [token, fieldVal]
    );
    expect(generic.message).not.toContain(token);
    expect(generic.message).not.toContain(fieldVal);
  });
});
