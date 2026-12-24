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

import {
  NOT_PUT_BACK,
  OTHER_RULES_LEFT,
  REMOVE_SCRIPT,
  UNLOCK_FILES,
} from "./unlock-mac";

// The real removal script under `/bin/sh` with macOS' own PlistBuddy and plutil, against a made-up `security` that keeps
// the right in a temp folder, and with every file it deletes pointed into that folder. Nothing of this Mac is read or written.

const OURS = "app.life.unlock";
const APPLE = "use-login-window-ui";
const OTHER = "com.example.other";
const CARD = "smartcard";
const MDM = "com.example.mdm";

interface Right {
  k?: number;
  rules: string[];
}

const plistOf = ({ k, rules }: Right, hasClass = true) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${hasClass ? "<key>class</key><string>rule</string>" : ""}
<key>created</key><real>1</real><key>modified</key><real>2</real>
${k === undefined ? "" : `<key>k-of-n</key><integer>${k}</integer>`}
<key>rule</key><array>${rules.map((r) => `<string>${r}</string>`).join("")}</array>
</dict></plist>
`;

const rightOf = (plist: string): Right => {
  const k = /<key>k-of-n<\/key>\s*<integer>(\d+)<\/integer>/.exec(plist);
  const list =
    /<key>rule<\/key>\s*(?:<array\/>|<array>([\s\S]*?)<\/array>)/.exec(plist);
  return {
    ...(k && { k: Number(k[1]) }),
    rules: [...(list?.[1] ?? "").matchAll(/<string>(.*?)<\/string>/g)].map(
      (m) => String(m[1])
    ),
  };
};

/** `writes`: what each write in turn does, landing as sent unless it says otherwise. */
async function removalOver(
  plist: string,
  writes: readonly ("lost" | "wrong")[] = []
) {
  const dir = mkdtempSync(join(tmpdir(), "unlock-remove-"));
  try {
    const right = join(dir, "right.plist");
    const security = join(dir, "security");
    writeFileSync(right, plist);
    writeFileSync(join(dir, "writes"), writes.map((w) => `${w}\n`).join(""));
    writeFileSync(
      security,
      `#!/bin/sh
case $2 in
read) /bin/cat '${right}' ;;
write)
  echo x >> '${dir}/count'
  n=$(/usr/bin/wc -l < '${dir}/count' | /usr/bin/tr -d ' ')
  mode=$(/usr/bin/sed -n "\${n}p" '${dir}/writes')
  /bin/cat > '${dir}/sent'
  if [ "$mode" = lost ]; then exit 0; fi
  /bin/cp '${dir}/sent' '${right}'
  if [ "$mode" = wrong ]; then /usr/libexec/PlistBuddy -c "Add :added string x" '${right}'; fi ;;
esac
`
    );
    chmodSync(security, 0o700);
    const files = UNLOCK_FILES.map((file) => join(dir, file));
    for (const file of files) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "x");
    }
    const script = REMOVE_SCRIPT.replaceAll(
      "/usr/bin/security",
      security
    ).replaceAll(
      /(?<=[ ])\/(Library|var\/db|etc\/sudoers\.d)\//g,
      `${dir}/$1/`
    );
    // Never run a script that could still reach the real database or the real files.
    if (
      /(?<![-\w])\/(usr\/bin\/security|Library\/|var\/db\/|etc\/)/.test(script)
    ) {
      throw new Error("the script still names a real path");
    }
    const p = Bun.spawn(["/bin/sh"], {
      stderr: "pipe",
      stdin: new Blob([script]),
      stdout: "pipe",
    });
    const [code, out, err] = await Promise.all([
      p.exited,
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    return {
      code,
      err,
      filesLeft: files.filter((file) => existsSync(file)).length,
      isWritten: existsSync(join(dir, "count")),
      out: out.trim(),
      right: rightOf(readFileSync(right, "utf8")),
    };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** [name, before, after (undefined: not written), whether it says other rules stayed] */
const TABLE: [string, Right, Right | undefined, boolean][] = [
  ...([1, undefined, 2] as const).flatMap(
    (k): [string, Right, Right | undefined, boolean][] => {
      const rules = [OTHER, APPLE];
      const had = k === undefined ? {} : { k };
      return [
        [
          `ours beside two, k-of-n ${k}`,
          { ...had, rules: [...rules, OURS] },
          { ...had, rules },
          k !== 1,
        ],
        [
          `two without ours, k-of-n ${k}`,
          { ...had, rules },
          undefined,
          k !== 1,
        ],
      ];
    }
  ),
  [
    "smartcard and ours",
    { k: 1, rules: [CARD, OURS] },
    { rules: [CARD] },
    true,
  ],
  [
    "ours twice",
    { rules: [OURS, CARD, OURS, APPLE] },
    { rules: [CARD, APPLE] },
    true,
  ],
  ["smartcard alone", { rules: [CARD] }, undefined, true],
  [
    "Apple, a manager's and ours",
    { rules: [APPLE, MDM, OURS] },
    { rules: [APPLE, MDM] },
    true,
  ],
  ["Apple and a manager's", { rules: [APPLE, MDM] }, undefined, true],
  [
    "2 of 3 and ours",
    { k: 2, rules: [APPLE, MDM, OTHER, OURS] },
    { k: 2, rules: [APPLE, MDM, OTHER] },
    true,
  ],
  [
    "ours beside Apple's",
    { k: 1, rules: [APPLE, OURS] },
    { rules: [APPLE] },
    false,
  ],
  ["ours alone", { k: 1, rules: [OURS] }, { rules: [APPLE] }, false],
  ["no rule left", { rules: [] }, { rules: [APPLE] }, false],
  ["Apple's alone", { rules: [APPLE] }, undefined, false],
];

const onMac = test.skipIf(process.platform !== "darwin");

onMac(
  "unlock-remove-rules: no rule Life didn't write is loosened or changed, and every file goes",
  async () => {
    for (const [name, before, after, isSaid] of TABLE) {
      const r = await removalOver(plistOf(before));
      expect({ name, ...r, err: r.code === 0 ? "" : r.err }).toEqual({
        code: 0,
        err: "",
        filesLeft: 0,
        isWritten: after !== undefined,
        name,
        out: isSaid ? OTHER_RULES_LEFT : "",
        right: after ?? before,
      });
    }
  },
  60_000
);

onMac(
  "unlock-remove-wrong-write: a right that reads back wrong is put back and nothing is deleted",
  async () => {
    const before = { k: 1, rules: [OTHER, APPLE, OURS] };
    const r = await removalOver(plistOf(before), ["wrong"]);
    expect([r.code, r.right, r.filesLeft]).toEqual([1, before, 4]);
    expect(r.err).toContain("put back as it was");
    expect(r.err).not.toContain(NOT_PUT_BACK);
  }
);

onMac(
  "unlock-remove-put-back-fails: it says the right could not be put back, and nothing is deleted",
  async () => {
    const before = { k: 1, rules: [OTHER, APPLE, OURS] };
    const r = await removalOver(plistOf(before), ["wrong", "lost"]);
    expect([r.code, r.filesLeft]).toEqual([1, 4]);
    expect(r.err).toContain(NOT_PUT_BACK);
  }
);

onMac(
  "unlock-remove-unread-class: a class that can't be read stops it before any write or deletion",
  async () => {
    const r = await removalOver(plistOf({ k: 1, rules: [APPLE, OURS] }, false));
    expect([r.code === 0, r.isWritten, r.filesLeft]).toEqual([false, false, 4]);
  }
);
