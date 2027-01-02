import { expect, test as it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "../core/hash";
import { LIFE_CODE_DIR } from "../core/paths";
import { setSettings, settings } from "../core/settings";
import { stamp } from "./llm";
import {
  briefText,
  IN_PERSON,
  isPromptFamily,
  isPromptVersion,
  MAY_KEEP,
  partsIn,
  promptNameOf,
  promptText,
  readOwnerName,
  renderedOf,
} from "./prompt-parts";

// The prompts with add-on parts: with every part on, each keeps its own name, so its cached outputs stay.
const WITH_PARTS = [
  "memory-chat-style.v1",
  "memory-communication-style.v3",
  "memory-conversation-summary.v2",
  "memory-episodes.v13",
  "memory-extract.v12",
  "memory-history-month.v1",
  "memory-mentions.v2",
  "memory-pages.v6",
  "memory-persona.v3",
  "message-file-description.v3",
];
const file = (p: string) =>
  readFileSync(join(LIFE_CODE_DIR, "prompts", `${p}.md`), "utf-8");

it("with every part on, each prompt keeps its own name", () => {
  const was = settings().personal;
  try {
    setSettings({ personal: { aboutMe: {}, relationships: {} } });
    for (const prompt of WITH_PARTS) {
      expect(promptNameOf(prompt)).toBe(prompt);
      expect(
        stamp({ effort: undefined, engine: "claude", model: "m" }, prompt, "r")
          .prompt
      ).toBe(prompt);
    }
  } finally {
    setSettings({ personal: was ?? null });
  }
});

/** Agents' standing texts (`briefText`): no owner rule; the two whole briefs open with their own line of who {{owner}} is. */
const BRIEFS = new Set([
  "event-revision-asked.v3",
  "event-message.v2",
  "connector-instructions.v4",
  "draft-ask.v2",
  "ask-qr-page.v3",
  "ask-account-page.v2",
  "ask-access-page.v4",
  "ask-admin-page.v1",
  "ask-browser-page.v1",
  "answer-first.v3",
  "ask-pages.v14",
  "approvals-preference.v1",
  "ask-push-page.v2",
  "ask-sign-in-page.v3",
  "owner-request-rules.v9",
  "owner-request-self-check.v2",
  "agent-service-brief.v34",
  "first-turn.v8",
  "host-access.v5",
  "life-voice.v2",
  "move-lines.v1",
  "main-session-carried.v2",
  "main-session-steer.v4",
  "main-session.v48",
  "reminder-judge.v2",
  "setup-interview.v4",
  "send-guard-t3-refusal.v2",
  "spending-stop.v2",
  "spending-stop-waiting.v2",
  "worker-brief.v2",
]);
/** Pieces of a text, never a call's own: the owner rule itself, and the contract's words an agent reads about him (`briefText` fills). */
const FRAGMENTS = new Set(["owner-rule.v1"]);
/** Double-quoted text: examples and words cited, where any pronoun may stand. */
const QUOTED = /"[^"\n]*"|“[^”\n]*”/g;
const MD = /\.md$/;
const PRONOUN = /\b(he|him|his|himself)\b/i;
const THE_OWNER = /the owner\b/i;
/** A reflexive rewritten word for word ("he opened himself" into "{{owner}} opened {{owner}},"). */
const REFLEXIVE = /\{\{owner\}\} \w+ \{\{owner\}\}[,.;:]/;

it("no prompt names the owner by a pronoun or as the owner: {{owner}} is his name", () => {
  const prompts = readdirSync(join(LIFE_CODE_DIR, "prompts"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(MD, ""));
  for (const prompt of prompts.filter((p) => !FRAGMENTS.has(p))) {
    const prose = file(prompt).replace(QUOTED, "");
    expect([prompt, PRONOUN.exec(prose)?.[0]]).toEqual([prompt, undefined]);
    expect([prompt, THE_OWNER.test(prose)]).toEqual([prompt, false]);
    expect([prompt, REFLEXIVE.exec(prose)?.[0]]).toEqual([prompt, undefined]);
    if (BRIEFS.has(prompt)) {
      continue;
    }
    const text = promptText(prompt);
    expect(text).not.toContain("{{");
    expect(text).toStartWith("Test is the person whose memory this is");
  }
});

/** The readings written for his own screen (.claude/rules/models-and-prompts.md: they address him as "you"); every other stored line keeps his name. */
const TO_HIM = [
  "memory-owner-situation.v2",
  "memory-project-situation.v3",
  "memory-situation.v6",
];
const SAYS_YOU =
  /saying "you" and "your" for \{\{owner\}\},\s+never\s+\{\{owner\}\}'s name/;

it('only the readings for his own screen are written to him as "you", their prompts still naming him {{owner}}', () => {
  const prompts = readdirSync(join(LIFE_CODE_DIR, "prompts"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(MD, ""))
    .filter((p) => SAYS_YOU.test(file(p)));
  expect(prompts.toSorted()).toEqual(TO_HIM);
});

it("{{language}} is the language his memory is written in", () => {
  const was = settings().memoryLanguage;
  try {
    expect(promptText("memory-extract.v12")).toContain("in English");
    setSettings({ memoryLanguage: "French" });
    expect(promptText("memory-extract.v12")).toContain("in French");
  } finally {
    setSettings({ memoryLanguage: was });
  }
});

it("a part that is off is cut out with its text and named in the prompt's name", () => {
  const was = settings().personal;
  try {
    setSettings({ personal: { aboutMe: {} } });
    const pages = promptText("memory-pages.v6");
    expect(file("memory-pages.v6")).toContain("## Between us");
    expect(pages).not.toContain("Between us");
    expect(pages).not.toContain("between_us");
    expect(pages).toContain("`views`");
    expect(pages).not.toContain("part:");
    expect(promptNameOf("memory-pages.v6")).toBe(
      "memory-pages.v6-without-relationships"
    );
    setSettings({ personal: null });
    expect(promptNameOf("memory-extract.v12")).toBe(
      "memory-extract.v12-without-relationships"
    );
    expect(promptNameOf("memory-pages.v6")).toBe(
      "memory-pages.v6-without-aboutMe-relationships"
    );
    expect(promptText("memory-extract.v12")).not.toContain(
      "Between Test and someone close"
    );
    // A prompt with no part keeps its name.
    expect(promptNameOf("memory-closeness.v1")).toBe("memory-closeness.v1");
  } finally {
    setSettings({ personal: was ?? null });
  }
});

it("every part of the prompts is an add-on, and an off part leaves no marker behind", () => {
  for (const prompt of WITH_PARTS) {
    for (const part of partsIn(file(prompt))) {
      expect(["aboutMe", "inPerson", "mayKeep", "relationships"]).toContain(
        part
      );
    }
    expect(renderedOf(file(prompt), () => false)).not.toContain("<!--");
  }
});

it("a stored name made under any variant of a prompt is its version", () => {
  expect(isPromptVersion("memory-pages.v6", "memory-pages.v6")).toBe(true);
  expect(
    isPromptVersion("memory-pages.v6-without-relationships", "memory-pages.v6")
  ).toBe(true);
  expect(isPromptVersion("memory-pages.v5", "memory-pages.v6")).toBe(false);
  expect(isPromptVersion("memory-pages.v60", "memory-pages.v6")).toBe(false);
});

// situation-says-you: the owner rule told the situations to name him while their own text said "you"; the rule now
// gives way to a prompt that writes to him.
it("case situation-says-you: the situations write to the owner as you, and the owner rule gives way to them", () => {
  for (const prompt of TO_HIM) {
    const text = promptText(prompt);
    expect(text).toContain('write to Test as "you": then always "you"');
    expect(file(prompt)).toContain('"you"');
  }
});

// bump-keeps-stored-replies: a read's bump applies to new input only; what an older version made still shows.
it("case bump-keeps-stored-replies: a stored reply of any version of a read's prompt is of its family, never another prompt's", () => {
  expect(isPromptFamily("memory-mentions.v1", "memory-mentions.v2")).toBe(true);
  expect(
    isPromptFamily(
      "memory-day-record.v2-without-relationships",
      "memory-day-record.v2"
    )
  ).toBe(true);
  expect(isPromptFamily("memory-mentions.v1", "memory-mention.v2")).toBe(false);
  expect(isPromptFamily("memory-mentions.v2-x", "memory-mentions.v2")).toBe(
    false
  );
});

it("his words on what Life may keep switch on one sentence per prompt, and a name that is still the prompt's version", () => {
  const was = settings().personal;
  try {
    setSettings({ personal: { aboutMe: {}, relationships: {} } });
    for (const prompt of WITH_PARTS) {
      const held = file(prompt).includes("part:mayKeep");
      const text = promptText(prompt, [MAY_KEEP]);
      expect(text.includes("own words on what Life must not keep")).toBe(held);
      expect(promptNameOf(prompt, [MAY_KEEP])).toBe(
        held ? `${prompt}-with-mayKeep` : prompt
      );
      expect(text).not.toContain("<!--");
    }
    expect(promptNameOf("memory-extract.v12", [MAY_KEEP])).toBe(
      "memory-extract.v12-with-mayKeep"
    );
    expect(
      isPromptVersion("memory-extract.v12-with-mayKeep", "memory-extract.v12")
    ).toBe(true);
    expect(
      isPromptVersion(
        "memory-extract.v12-without-relationships-with-mayKeep",
        "memory-extract.v12"
      )
    ).toBe(true);
    setSettings({ personal: null });
    expect(promptNameOf("memory-extract.v12", [MAY_KEEP])).toBe(
      "memory-extract.v12-without-relationships-with-mayKeep"
    );
    expect(promptNameOf("memory-closeness.v1", [MAY_KEEP])).toBe(
      "memory-closeness.v1"
    );
  } finally {
    setSettings({ personal: was ?? null });
  }
});

it("the situation prompt has the mayKeep sentence only when it is given", () => {
  expect(promptText("memory-situation.v6")).not.toContain("must not keep");
  expect(promptText("memory-situation.v6", [MAY_KEEP])).toContain(
    "must not keep"
  );
});

it("a month's in-person paragraph shows only on a call that has it on: off, the prompt is the file it was", () => {
  const month = "memory-history-month.v1";
  const sha = (text: string) => sha256Hex(text).slice(0, 16);
  // The render of a month with no conversation in person, pinned (it holds the owner rule).
  expect(sha(promptText(month))).toBe("01baacce62adb0d6");
  expect(promptText(month, [IN_PERSON])).toContain("## In person");
  expect(promptNameOf(month)).toBe(month);
  expect(promptNameOf(month, [MAY_KEEP, IN_PERSON])).toBe(
    `${month}-with-inPerson-mayKeep`
  );
  expect(isPromptVersion(promptNameOf(month, [IN_PERSON]), month)).toBe(true);
});

it("the owner is called by their `called`, else their name's first word", () => {
  const data = mkdtempSync(join(tmpdir(), "life-owner-"));
  mkdirSync(join(data, "truth"));
  const write = (extra: string) =>
    writeFileSync(
      join(data, "truth", "people.yaml"),
      `schemaVersion: 1\npeople:\n  - id: me\n    name: Jean Paul Dupont\n${extra}`
    );
  write("");
  expect(readOwnerName(data)).toBe("Jean");
  write("    called: Jean Paul\n");
  expect(readOwnerName(data)).toBe("Jean Paul");
});

const NAMED_PERSON_FAMILIES = [
  /^memory-extract\.v\d+$/,
  /^memory-matter-observer\.v\d+$/,
];

it("every prompt says to name a person by their name or who they are to the owner, never a family word from his notes (his pass of 21 Nov 2026)", () => {
  const files = readdirSync(join(LIFE_CODE_DIR, "prompts"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(MD, ""));
  for (const family of NAMED_PERSON_FAMILIES) {
    const prompts = files.filter((p) => family.test(p));
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      expect(promptText(prompt)).toContain(
        'never by a family word copied from notes, to-dos, chats or a ref\'s id ("Mum", "Dad", "Grandpa", `person:dad`)'
      );
    }
  }
});

// The prompt's line for case extract-3-pledge-not-promise (graded on the model by its trial, `bun scripts/evals/fact-eval.ts`): a
// pledge about his own conduct or habits, even for a set time ("I won't use it this week"), is no promise Life tracks.
it("extract-3-pledge-not-promise: the facts prompt keeps a pledge about his behaviour out of `promise`; only with relationships on is it how things are between them", () => {
  const was = settings().personal;
  const row = () =>
    promptText("memory-extract.v12")
      .split("\n")
      .find((l) => l.startsWith("| promise |")) ?? "";
  try {
    setSettings({ personal: { relationships: {} } });
    expect(row()).toContain("own conduct or habits, even for a set time");
    expect(row()).toContain("how things are between them (about_a_person)");
    setSettings({ personal: null });
    expect(row()).toContain("own conduct or habits, even for a set time");
    expect(row()).not.toContain("about_a_person");
  } finally {
    setSettings({ personal: was ?? null });
  }
});

it("an agent service brief starts with who {{owner}} is and names him, filled", () => {
  const brief = briefText("main-session.v48", [], {
    answerFirst: "",
    blockGuide: "",
    designHelper: "",
    developerContact: "",
    recipientRule: "",
  });
  expect(brief).toStartWith(
    "Test is the person whose memory this is: `me` in lines, `person:me` in refs. You are Life's main session, Test's own assistant"
  );
  expect(brief).not.toContain("{{");
});

it("main-session.v48 settles what is quick, hands on what takes digging or is to be made, and keeps authority and Matter contracts", () => {
  const brief = briefText("main-session.v48", [], {
    answerFirst: "",
    blockGuide: "",
    designHelper: "",
    developerContact: "",
    recipientRule: "",
  });
  expect(brief).toContain("settle what you can settle quickly");
  // No "unless": only `sendNow`, which code checks, sends at once for the main session.
  expect(brief).toContain(
    "A message to someone always goes on a card, and Life sends its draft on Test's Send. Report"
  );
  expect(brief).toContain("check current state before acting");
  expect(brief).toContain("otherwise say it is unchecked");
  expect(brief).toContain("hand on what takes digging");
  expect(brief).toContain("is a worker's, the small and urgent ones too");
  expect(brief).toContain("a project's owner when the project has one");
  expect(brief).toContain("Keep staffing out of what");
  expect(brief).toContain("wants to see it first");
  expect(brief).toContain("`to` its `assignment`");
  expect(brief).toContain("`sendNow`");
  expect(brief).toContain("`forward_owner_ask_to_agent`");
  expect(brief).toContain("act only on what ");
});
