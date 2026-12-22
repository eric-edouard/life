import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "../../../core/hash";
import { LIFE_CODE_DIR } from "../../../core/paths";
import { seedDefaultSkill } from "./default-skills";

const roots: string[] = [];
const makeTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-default-skills-"));
  roots.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const BUNDLED = join(
  LIFE_CODE_DIR,
  "assets",
  "default-skills",
  "web-automation"
);

function writeSkill(dir: string, body = "# custom web-automation\n") {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), body);
}

function makeBundle(root: string, skillBody: string, licenseBody = "MIT v1\n") {
  const dir = join(root, `bundle-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), skillBody);
  writeFileSync(join(dir, "LICENSE"), licenseBody);
  return dir;
}

describe("seedDefaultSkill", () => {
  test("fresh home seeds ~/.agents/skills/web-automation, links ~/.claude/skills/web-automation, and runs once", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const first = seedDefaultSkill("web-automation", {
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    expect(first).toEqual({ changed: true });

    const agentsSkill = join(home, ".agents", "skills", "web-automation");
    const claudeSkill = join(home, ".claude", "skills", "web-automation");
    expect(existsSync(join(agentsSkill, "SKILL.md"))).toBe(true);
    expect(existsSync(join(agentsSkill, "LICENSE"))).toBe(true);
    expect(readFileSync(join(agentsSkill, "SKILL.md"), "utf8")).toContain(
      "name: web-automation"
    );
    expect(lstatSync(claudeSkill).isSymbolicLink()).toBe(true);
    expect(realpathSync(claudeSkill)).toBe(realpathSync(agentsSkill));

    const second = seedDefaultSkill("web-automation", {
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    expect(second).toEqual({ changed: false, skipped: "already-seeded" });
  });

  test("fast-forwards untouched seeded files on bundle update while preserving edited SKILL.md or edited LICENSE", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const v1 = makeBundle(root, "# web-automation v1\n", "MIT v1\n");
    const v2 = makeBundle(root, "# web-automation v2\n", "MIT v2\n");
    const agentsSkill = join(home, ".agents", "skills", "web-automation");

    expect(
      seedDefaultSkill("web-automation", {
        bundledDir: v1,
        home,
        isOwn: true,
        stateFile,
        windows: false,
      })
    ).toEqual({ changed: true });

    // Edit LICENSE independently: SKILL.md should fast-forward, LICENSE must stay user's copy.
    writeFileSync(join(agentsSkill, "LICENSE"), "Owner custom license\n");

    expect(
      seedDefaultSkill("web-automation", {
        bundledDir: v2,
        home,
        isOwn: true,
        stateFile,
        windows: false,
      })
    ).toEqual({ changed: true });
    expect(readFileSync(join(agentsSkill, "SKILL.md"), "utf8")).toBe(
      "# web-automation v2\n"
    );
    expect(readFileSync(join(agentsSkill, "LICENSE"), "utf8")).toBe(
      "Owner custom license\n"
    );

    // Edit SKILL.md: further bundle updates must never overwrite it.
    writeFileSync(join(agentsSkill, "SKILL.md"), "# owner edited skill\n");
    const v3 = makeBundle(root, "# web-automation v3\n", "MIT v3\n");
    expect(
      seedDefaultSkill("web-automation", {
        bundledDir: v3,
        home,
        isOwn: true,
        stateFile,
        windows: false,
      })
    ).toEqual({ changed: false, skipped: "already-seeded" });
    expect(readFileSync(join(agentsSkill, "SKILL.md"), "utf8")).toBe(
      "# owner edited skill\n"
    );
  });

  test("upgrades a pre-hash install matching a known shipped digest without overwriting edited LICENSE", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    const agentsSkill = join(home, ".agents", "skills", "web-automation");
    mkdirSync(agentsSkill, { recursive: true });
    mkdirSync(join(root, "machine"), { recursive: true });

    const priorShippedSkill = "# shipped web-automation v1\n";
    const priorHash = sha256Hex(priorShippedSkill);
    writeFileSync(join(agentsSkill, "SKILL.md"), priorShippedSkill);
    writeFileSync(join(agentsSkill, "LICENSE"), "Owner custom license\n");
    writeFileSync(stateFile, JSON.stringify({ seeded: ["web-automation"] }));

    const upgraded = seedDefaultSkill("web-automation", {
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      shippedHashes: { "SKILL.md": [priorHash] },
      stateFile,
      windows: false,
    });
    expect(upgraded).toEqual({ changed: true });
    expect(readFileSync(join(agentsSkill, "SKILL.md"), "utf8")).toContain(
      "Authentication & Life Vault"
    );
    expect(readFileSync(join(agentsSkill, "LICENSE"), "utf8")).toBe(
      "Owner custom license\n"
    );
  });

  test("deleting the canonical skill never resurrects it even when a newer bundle ships", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const v1 = makeBundle(root, "# web-automation v1\n");
    const v2 = makeBundle(root, "# web-automation v2\n");

    seedDefaultSkill("web-automation", {
      bundledDir: v1,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    const agentsSkill = join(home, ".agents", "skills", "web-automation");
    const claudeSkill = join(home, ".claude", "skills", "web-automation");
    rmSync(agentsSkill, { force: true, recursive: true });

    expect(existsSync(join(claudeSkill, "SKILL.md"))).toBe(false);
    const again = seedDefaultSkill("web-automation", {
      bundledDir: v2,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    expect(again).toEqual({ changed: false, skipped: "already-seeded" });
    expect(existsSync(agentsSkill)).toBe(false);
    expect(existsSync(join(claudeSkill, "SKILL.md"))).toBe(false);
  });

  test("preserves existing ~/.claude or ~/.agents skill and never overwrites ambiguous user copies", () => {
    for (const existing of ["agents", "claude"] as const) {
      const root = makeTemp();
      const home = join(root, "home");
      const stateFile = join(root, "machine", "default-skills.json");
      const agentsSkill = join(home, ".agents", "skills", "web-automation");
      const claudeSkill = join(home, ".claude", "skills", "web-automation");
      const src = existing === "agents" ? agentsSkill : claudeSkill;
      const dst = existing === "agents" ? claudeSkill : agentsSkill;
      writeSkill(src, `# owner ${existing} skill\n`);

      const res = seedDefaultSkill("web-automation", {
        bundledDir: BUNDLED,
        home,
        isOwn: true,
        stateFile,
        windows: false,
      });
      expect(res).toEqual({ changed: true });
      expect(lstatSync(dst).isSymbolicLink()).toBe(true);
      expect(realpathSync(dst)).toBe(realpathSync(src));
      expect(readFileSync(join(dst, "SKILL.md"), "utf8")).toBe(
        `# owner ${existing} skill\n`
      );

      // A later bundle update must not overwrite the pre-existing user-owned skill.
      const later = makeBundle(root, "# newer bundled skill\n");
      expect(
        seedDefaultSkill("web-automation", {
          bundledDir: later,
          home,
          isOwn: true,
          stateFile,
          windows: false,
        })
      ).toEqual({ changed: false, skipped: "already-seeded" });
      expect(readFileSync(join(src, "SKILL.md"), "utf8")).toBe(
        `# owner ${existing} skill\n`
      );
    }
  });

  test("skips seeding on non-own Life without touching home", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const res = seedDefaultSkill("web-automation", {
      bundledDir: BUNDLED,
      home,
      isOwn: false,
      stateFile,
      windows: false,
    });
    expect(res).toEqual({ changed: false, skipped: "not-own-life" });
    expect(existsSync(stateFile)).toBe(false);
    expect(existsSync(join(home, ".agents"))).toBe(false);
  });

  test("link failure never creates an independent copy fallback and never throws", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const res = seedDefaultSkill("web-automation", {
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      linkDir: () => {
        throw new Error("EPERM: symlink blocked");
      },
      stateFile,
      windows: false,
    });
    expect(res).toEqual({ changed: true });
    expect(
      existsSync(join(home, ".agents", "skills", "web-automation", "SKILL.md"))
    ).toBe(true);
    expect(existsSync(join(home, ".claude", "skills", "web-automation"))).toBe(
      false
    );
  });

  test("Windows uses NTFS directory junctions for linking", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    const agentsSkill = join(home, ".agents", "skills", "web-automation");
    writeSkill(agentsSkill, "# win skill\n");

    const calls: { dest: string; target: string; type: "dir" | "junction" }[] =
      [];
    const res = seedDefaultSkill("web-automation", {
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      linkDir: (target, dest, type) => {
        calls.push({ dest, target, type });
      },
      stateFile,
      windows: true,
    });
    expect(res).toEqual({ changed: true });
    expect(calls).toEqual([
      {
        dest: join(home, ".claude", "skills", "web-automation"),
        target: agentsSkill,
        type: "junction",
      },
    ]);
  });

  test("frontend-design seeds beside web-automation, its license included, and never over the owner's own", () => {
    const root = makeTemp();
    const stateFile = join(root, "machine", "default-skills.json");
    const options = { home: root, isOwn: true, stateFile, windows: false };
    seedDefaultSkill("web-automation", options);
    expect(seedDefaultSkill("frontend-design", options)).toEqual({
      changed: true,
    });
    const seeded = join(root, ".claude", "skills", "frontend-design");
    expect(readFileSync(join(seeded, "SKILL.md"), "utf8")).toContain(
      "name: frontend-design"
    );
    expect(existsSync(join(seeded, "LICENSE.txt"))).toBe(true);
    for (const name of ["web-automation", "frontend-design"] as const) {
      expect(seedDefaultSkill(name, options)).toEqual({
        changed: false,
        skipped: "already-seeded",
      });
    }

    const other = makeTemp();
    const own = join(other, ".claude", "skills", "frontend-design");
    writeSkill(own, "# the owner's own\n");
    seedDefaultSkill("frontend-design", {
      ...options,
      home: other,
      stateFile: join(other, "default-skills.json"),
    });
    expect(readFileSync(join(own, "SKILL.md"), "utf8")).toBe(
      "# the owner's own\n"
    );
  });

  test("a state file that can't be read brings no deleted skill back and stays as it is", () => {
    const root = makeTemp();
    const stateFile = join(root, "default-skills.json");
    writeFileSync(stateFile, '{"seeded":["web-auto');
    for (const name of ["web-automation", "frontend-design"] as const) {
      const res = seedDefaultSkill(name, {
        home: root,
        isOwn: true,
        stateFile,
        windows: false,
      });
      expect(res.changed).toBe(false);
      expect(res.error).toBeDefined();
    }
    expect(existsSync(join(root, ".agents"))).toBe(false);
    expect(readFileSync(stateFile, "utf8")).toBe('{"seeded":["web-auto');
  });
});
