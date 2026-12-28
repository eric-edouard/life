import { Database } from "bun:sqlite";
import { describe, expect, test as it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "@life/server/src/core/files";
import { git } from "@life/server/src/core/git";

import { scanDirectory } from "../gates/scrub-check";
import { withScratchDir } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import {
  anonymizeDataset,
  assertNotInsideRepoWithRemote,
  parseHeliumVoiceOutput,
} from "./anonymize-dataset";

// Built at runtime so this test file never holds a credential-shaped string itself.
const FAKE_KEY = `sk-proj-${"z".repeat(24)}`;

function seedSourceFixture(dir: string) {
  const truth = join(dir, "truth");
  mkdirSync(join(truth, "projects"), { recursive: true });
  writeFileSync(
    join(truth, "people.yaml"),
    `schemaVersion: 1
people:
  - id: me
    name: Zara Kestrel
    aliases: [ZK]
    handles:
      email: [zara@kestrel.example]
      phone: ["+33611223344"]
      whatsapp: ["+33611223344"]
      github: zarakestrel
    projects: []
  - id: niko
    name: Niko Halvorsen
    aliases: [NikoH]
    handles:
      email: [niko@halvorsen.example]
      phone: ["+33655667788"]
      whatsapp: []
    projects: []
`
  );
  writeFileSync(
    join(truth, "organizations.yaml"),
    `schemaVersion: 1
organizations:
  - id: acme
    name: Veridian Labs
    aliases: [VLab]
    domains: [veridian.example]
    handles:
      email: [hello@veridian.example]
      phone: []
      whatsapp: []
    people:
      - id: niko
        role: Lead
    projects: []
`
  );
  writeFileSync(
    join(truth, "chats.yaml"),
    `schemaVersion: 1
chats:
  - id: "!secretroom:matrix.example"
    name: Veridian Founders
    whatsapp: "33655667788@s.whatsapp.net"
`
  );
  writeFileSync(
    join(truth, "areas.yaml"),
    `schemaVersion: 1
areas:
  - id: work
    name: Work
`
  );
  writeFileSync(
    join(truth, "me.md"),
    "# Zara Kestrel\n\nWorking with Niko Halvorsen at Veridian Labs.\nHome: /Users/madeupuser/Work/life\n"
  );

  // Time-sliced memory folders + top-level memory/*.jsonl + dropped folders.
  mkdirSync(join(dir, "memory", "units"), { recursive: true });
  mkdirSync(join(dir, "memory", "episodes"), { recursive: true });
  mkdirSync(join(dir, "memory", "observations"), { recursive: true });
  mkdirSync(join(dir, "memory", "histories"), { recursive: true });
  mkdirSync(join(dir, "memory", "read-replies"), { recursive: true });

  writeFileSync(
    join(dir, "memory", "units", "2026-12-01.jsonl"),
    '{"text":"Old unit outside window from Niko Halvorsen"}\n'
  );
  writeFileSync(
    join(dir, "memory", "units", "2026-12-24.jsonl"),
    `{"text":"Call Niko Halvorsen at +33 6 55 66 77 88 or niko@halvorsen.example in !secretroom:matrix.example token=${FAKE_KEY}"}\n`
  );
  writeFileSync(
    join(dir, "memory", "episodes", "2026-12-24.jsonl"),
    '{"summary":"Zara Kestrel met NikoH from Veridian Labs (veridian.example)"}\n'
  );
  writeFileSync(
    join(dir, "memory", "observations", "2026-12-24.jsonl"),
    '{"note":"WhatsApp 33655667788@s.whatsapp.net"}\n'
  );
  writeFileSync(
    join(dir, "memory", "corrections.jsonl"),
    '{"note":"Niko Halvorsen confirmed"}\n'
  );
  writeFileSync(
    join(dir, "memory", "histories", "2026-12-24.jsonl"),
    '{"raw":"must be dropped"}\n'
  );
  writeFileSync(
    join(dir, "memory", "read-replies", "2026-12-24.jsonl"),
    '{"raw":"must be dropped"}\n'
  );

  // Settings with outward configs that must be stripped.
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      agentService: { agentsRepo: "/Users/madeupuser/agents", enabled: true },
      appointmentsCalendar: "Work",
      backup: { target: "icloud" },
      connector: { tunnel: "relay.example" },
      engine: "claude",
      nightlyReportAccount: "zara@kestrel.example",
      pastCalendar: "Archive",
      todoList: { list: "Tasks" },
    })
  );

  // SQLite DB with PII in a TEXT column.
  const db = new Database(join(dir, "memory", "index.sqlite"));
  try {
    db.run("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
    db.run("INSERT INTO notes (body) VALUES (?)", [
      "Note from Zara Kestrel about Niko Halvorsen at /Users/madeupuser/notes",
    ]);
  } finally {
    db.close();
  }
}

describe("anonymize-dataset", () => {
  it("deterministically replaces PII across YAML, JSONL, Markdown, and SQLite, slices window, drops histories/read-replies, and strips settings", async () => {
    using src = testWorkspace();
    seedSourceFixture(src.path);

    await withScratchDir("life-anon-out-", async (outParent) => {
      const outDir = join(outParent, "anon-copy");
      const result = await anonymizeDataset({
        days: 3,
        home: "/Users/madeupuser",
        now: "2026-12-25",
        outDir,
        sourceDir: src.path,
      });

      expect(result.replacementCount).toBeGreaterThan(5);
      expect(
        existsSync(join(outDir, "memory", "units", "2026-12-24.jsonl"))
      ).toBe(true);
      expect(
        existsSync(join(outDir, "memory", "units", "2026-12-01.jsonl"))
      ).toBe(false);
      expect(existsSync(join(outDir, "memory", "histories"))).toBe(false);
      expect(existsSync(join(outDir, "memory", "read-replies"))).toBe(false);

      // Verify outward settings stripped.
      const scrubbedSettings =
        readJson<Record<string, unknown>>(join(outDir, "settings.json")) ?? {};
      expect(scrubbedSettings.backup).toBeUndefined();
      expect(scrubbedSettings.connector).toBeUndefined();
      expect(scrubbedSettings.nightlyReportAccount).toBeUndefined();
      expect(scrubbedSettings.todoList).toBeUndefined();
      expect(scrubbedSettings.appointmentsCalendar).toBeUndefined();
      expect(scrubbedSettings.pastCalendar).toBeUndefined();
      const agentService = scrubbedSettings.agentService;
      expect(
        typeof agentService === "object" &&
          agentService !== null &&
          "agentsRepo" in agentService
          ? agentService.agentsRepo
          : undefined
      ).toBeUndefined();
      expect(scrubbedSettings.engine).toBe("claude");

      // Verify SQLite text column was scrubbed.
      const db = new Database(join(outDir, "memory", "index.sqlite"), {
        readonly: true,
      });
      try {
        const row = db
          .query<{ body: string }, []>("SELECT body FROM notes")
          .get();
        expect(row?.body).not.toContain("Zara Kestrel");
        expect(row?.body).not.toContain("Niko Halvorsen");
        expect(row?.body).not.toContain("/Users/madeupuser");
        expect(row?.body).toContain("Synth Owner");
      } finally {
        db.close();
      }

      // Verify determinism: a second run produces identical output.
      const outDir2 = join(outParent, "anon-copy-2");
      await anonymizeDataset({
        days: 3,
        home: "/Users/madeupuser",
        now: "2026-12-25",
        outDir: outDir2,
        sourceDir: src.path,
      });
      expect(
        readFileSync(
          join(outDir, "memory", "units", "2026-12-24.jsonl"),
          "utf8"
        )
      ).toBe(
        readFileSync(
          join(outDir2, "memory", "units", "2026-12-24.jsonl"),
          "utf8"
        )
      );

      // Final scan against original truth/ is clean.
      const scan = await scanDirectory(outDir, {
        home: "/Users/madeupuser",
        truthDir: join(src.path, "truth"),
      });
      expect(scan).toStrictEqual({ clean: true, findings: [] });
    });
  });

  it("refuses --out inside any git repository that has a remote", async () => {
    await withScratchDir("life-anon-repo-", (repoPath) => {
      expect(git(repoPath, ["init", "-q"]).exitCode).toBe(0);
      // Without a remote, local-only repo is allowed.
      expect(() =>
        assertNotInsideRepoWithRemote(join(repoPath, "nested", "out"))
      ).not.toThrow();

      // Once a remote is configured, any path inside the repo is refused.
      expect(
        git(repoPath, [
          "remote",
          "add",
          "origin",
          "https://example.test/repo.git",
        ]).exitCode
      ).toBe(0);
      expect(() =>
        assertNotInsideRepoWithRemote(join(repoPath, "nested", "out"))
      ).toThrow("git repository with a remote");
    });
  });

  it("runs --helium scrubText hook ONLY AFTER deterministic replacement so the hook never sees raw truth/ PII or credentials", async () => {
    using src = testWorkspace();
    seedSourceFixture(src.path);

    await withScratchDir("life-anon-helium-", async (outParent) => {
      const seenInputs: { file: string; text: string }[] = [];
      const outDir = join(outParent, "helium-copy");

      await anonymizeDataset({
        days: 3,
        home: "/Users/madeupuser",
        now: "2026-12-25",
        outDir,
        scrubText: (text, { file }) => {
          seenInputs.push({ file, text });
          return Promise.resolve(
            text.replaceAll("Synthetic Chat 1", "Refined Chat 1")
          );
        },
        sourceDir: src.path,
      });

      expect(seenInputs.length).toBeGreaterThan(0);
      for (const { text } of seenInputs) {
        expect(text).not.toContain("Zara Kestrel");
        expect(text).not.toContain("Niko Halvorsen");
        expect(text).not.toContain("+33611223344");
        expect(text).not.toContain("zara@kestrel.example");
        expect(text).not.toContain("Veridian Labs");
        expect(text).not.toContain("/Users/madeupuser");
        expect(text).not.toContain(FAKE_KEY);
      }
      expect(
        readFileSync(join(outDir, "truth", "chats.yaml"), "utf8")
      ).toContain("Refined Chat 1");
    });
  });

  it("fails privacy gate, removes output dir, and never prints raw secrets if any finding remains", async () => {
    using src = testWorkspace();
    seedSourceFixture(src.path);

    await withScratchDir("life-anon-leak-", async (outParent) => {
      const outDir = join(outParent, "leaked-copy");
      let caught: Error | undefined;
      try {
        await anonymizeDataset({
          days: 3,
          home: "/Users/madeupuser",
          now: "2026-12-25",
          outDir,
          // Simulate a faulty pass that re-introduces a credential and a real name.
          scrubText: (text, { file }) =>
            Promise.resolve(
              file === "truth/me.md"
                ? `${text}\nLeaked Niko Halvorsen ${FAKE_KEY}\n`
                : text
            ),
          sourceDir: src.path,
        });
      } catch (error) {
        caught = error instanceof Error ? error : new Error(String(error));
      }

      expect(caught).toBeDefined();
      expect(caught?.message).toContain("truth/me.md (credential)");
      expect(caught?.message).toContain("truth/me.md (personal)");
      // Never print the raw secret or raw PII term in the failure report.
      expect(caught?.message).not.toContain(FAKE_KEY);
      expect(caught?.message).not.toContain("Niko Halvorsen");
      // Output directory was removed on privacy gate failure.
      expect(existsSync(outDir)).toBe(false);
    });
  });

  it("handles SQLite FTS5 virtual tables and WITHOUT ROWID tables without crashing", async () => {
    using src = testWorkspace();
    seedSourceFixture(src.path);

    const ftsDbPath = join(src.path, "memory", "search-fts.sqlite");
    const ftsDb = new Database(ftsDbPath);
    try {
      ftsDb.run(
        "CREATE TABLE docs (id INTEGER PRIMARY KEY, body TEXT); CREATE VIRTUAL TABLE docs_fts USING fts5(body, content='docs', content_rowid='id'); CREATE VIRTUAL TABLE search USING fts5(body); CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;"
      );
      ftsDb.run(
        "INSERT INTO docs (id, body) VALUES (1, 'Met Niko Halvorsen at Nordwind Labs')"
      );
      ftsDb.run("INSERT INTO docs_fts(docs_fts) VALUES('rebuild')");
      ftsDb.run("INSERT INTO search (body) VALUES ('Called Niko Halvorsen')");
      ftsDb.run("INSERT INTO kv (k, v) VALUES ('tag', 'keep')");
    } finally {
      ftsDb.close();
    }

    await withScratchDir("life-anon-fts-", async (outParent) => {
      const outDir = join(outParent, "fts-copy");
      await anonymizeDataset({
        days: 3,
        home: "/Users/madeupuser",
        now: "2026-12-25",
        outDir,
        sourceDir: src.path,
      });

      const outDb = new Database(join(outDir, "memory", "search-fts.sqlite"), {
        readonly: true,
      });
      try {
        const rows = outDb
          .query<{ body: string }, []>("SELECT body FROM docs_fts")
          .all();
        expect(rows.length).toBe(1);
        expect(rows[0]?.body).not.toContain("Niko Halvorsen");
        expect(rows[0]?.body).toContain("Owner Bramwell");

        const standaloneRows = outDb
          .query<{ body: string }, []>("SELECT body FROM search")
          .all();
        expect(standaloneRows.length).toBe(1);
        expect(standaloneRows[0]?.body).not.toContain("Niko Halvorsen");
        expect(standaloneRows[0]?.body).toContain("Owner Bramwell");
      } finally {
        outDb.close();
      }
    });
  });

  it("parses claude structured_output, codex final, openrouter text, and unrun outputs in parseHeliumVoiceOutput", () => {
    expect(
      parseHeliumVoiceOutput({
        status: 0,
        stderr: "",
        stdout: JSON.stringify({
          is_error: false,
          result: "",
          structured_output: { text: "scrubbed-claude" },
        }),
        timedOut: false,
      })
    ).toBe("scrubbed-claude");

    expect(
      parseHeliumVoiceOutput({
        final: JSON.stringify({ text: "scrubbed-codex" }),
        status: 0,
        stderr: "",
        stdout: "",
        timedOut: false,
      })
    ).toBe("scrubbed-codex");

    expect(
      parseHeliumVoiceOutput({
        status: 0,
        stderr: "",
        stdout: JSON.stringify({
          text: JSON.stringify({ text: "scrubbed-openrouter" }),
        }),
        timedOut: false,
      })
    ).toBe("scrubbed-openrouter");

    expect(() =>
      parseHeliumVoiceOutput({ canRetryLater: true, unrun: "no sign-in" })
    ).toThrow("helium scrub unavailable: no sign-in");
  });

  it("refuses an existing non-empty output directory without deleting pre-existing files", async () => {
    using src = testWorkspace();
    seedSourceFixture(src.path);

    await withScratchDir("life-anon-nonempty-", async (outDir) => {
      const existingFile = join(outDir, "keep.txt");
      writeFileSync(existingFile, "important");

      let caught: Error | undefined;
      try {
        await anonymizeDataset({
          days: 3,
          home: "/Users/madeupuser",
          now: "2026-12-25",
          outDir,
          sourceDir: src.path,
        });
      } catch (error) {
        caught = error instanceof Error ? error : new Error(String(error));
      }

      expect(caught?.message).toContain("non-empty output directory");
      expect(readFileSync(existingFile, "utf8")).toBe("important");
    });
  });
});
