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

import { LIFE_CODE_DIR } from "../../../core/paths";
import { seedDefaultSkills } from "./default-skills";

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

describe("seedDefaultSkills", () => {
  test("fresh home seeds ~/.agents/skills/web-automation, links ~/.claude/skills/web-automation, and runs once", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const first = seedDefaultSkills({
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

    const second = seedDefaultSkills({
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    expect(second).toEqual({ changed: false, skipped: "already-seeded" });
  });

  test("deleting the canonical skill never resurrects it across restarts", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    seedDefaultSkills({
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    const agentsSkill = join(home, ".agents", "skills", "web-automation");
    const claudeSkill = join(home, ".claude", "skills", "web-automation");
    rmSync(agentsSkill, { force: true, recursive: true });

    expect(existsSync(join(claudeSkill, "SKILL.md"))).toBe(false);
    const again = seedDefaultSkills({
      bundledDir: BUNDLED,
      home,
      isOwn: true,
      stateFile,
      windows: false,
    });
    expect(again).toEqual({ changed: false, skipped: "already-seeded" });
    expect(existsSync(agentsSkill)).toBe(false);
    expect(existsSync(join(claudeSkill, "SKILL.md"))).toBe(false);
  });

  test("preserves existing ~/.claude or ~/.agents skill and links the other side to it", () => {
    for (const existing of ["agents", "claude"] as const) {
      const root = makeTemp();
      const home = join(root, "home");
      const stateFile = join(root, "machine", "default-skills.json");
      const agentsSkill = join(home, ".agents", "skills", "web-automation");
      const claudeSkill = join(home, ".claude", "skills", "web-automation");
      const src = existing === "agents" ? agentsSkill : claudeSkill;
      const dst = existing === "agents" ? claudeSkill : agentsSkill;
      writeSkill(src, `# owner ${existing} skill\n`);

      const res = seedDefaultSkills({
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
    }
  });

  test("skips seeding on non-own Life without touching home", () => {
    const root = makeTemp();
    const home = join(root, "home");
    const stateFile = join(root, "machine", "default-skills.json");
    mkdirSync(home, { recursive: true });

    const res = seedDefaultSkills({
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

    const res = seedDefaultSkills({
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
    const res = seedDefaultSkills({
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
});
