import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "../../core/paths";
import { MatterResolve, MatterUpsert } from "../../records/matter-version";
import type { Observation } from "../../records/observation";
import { OWNER } from "../read-truth";
import { observeMatter } from "./matter-observer";
import { type MatterRecords, ownerStepsOf } from "./matter-steps";

test("memory-matter-observer.v11 prompt JSON examples validate against strict Zod schemas", () => {
  const prompt = readFileSync(
    join(LIFE_CODE_DIR, "prompts", "memory-matter-observer.v11.md"),
    "utf8"
  );
  const blocks = [...prompt.matchAll(/```json\n([\s\S]*?)```/g)].map(
    (m) => m[1]
  );
  expect(blocks.length).toBeGreaterThanOrEqual(2);
  const mutations = JSON.parse(blocks[1] ?? "{}") as {
    resolves: unknown[];
    upserts: unknown[];
  };
  expect(mutations.upserts).toHaveLength(1);
  expect(mutations.resolves).toHaveLength(1);
  expect(() => MatterUpsert.parse(mutations.upserts[0])).not.toThrow();
  expect(() => MatterResolve.parse(mutations.resolves[0])).not.toThrow();
});

test("reply-owed-admission: only an evidenced reply watch or open owner step carries an obligation", async () => {
  const item = {
    at: "2026-12-02T10:00:00Z",
    channel: "whatsapp",
    chat: "test-room",
    people: ["person:ash"],
    sourceRef: "msg:whatsapp|request",
    text: "Would you send me the reference?",
  };
  const given = {
    evidence: "strong",
    goal: "Ash receives the reference",
    impact: "low",
    matterKey: "reference",
    people: item.people,
    sources: [{ at: item.at, quote: item.text, sourceRef: item.sourceRef }],
    title: "Send the reference",
  };
  const run = (chat?: string) =>
    observeMatter(
      { items: [item], matters: [] },
      {
        ask: async () => ({
          upserts: [
            {
              ...given,
              ...(chat
                ? {
                    wait: {
                      events: [{ chat, from_me: true }],
                      expects: "Owner replies to Ash",
                    },
                  }
                : {}),
            },
          ],
        }),
      }
    );
  expect((await run(item.chat)).applied).toHaveLength(1);
  expect((await run("unrelated")).rejected[0]?.reason).toBe(
    "reply_chat_not_in_source"
  );
  expect((await run()).rejected[0]?.reason).toBe("missing_carrier");
});

const obs = (n: number, over: Partial<Observation>) =>
  ({
    area: "home",
    at: "2026-11-02T09:00:00.000Z",
    date: "2026-11-02",
    id: `obs_${String(n).padStart(12, "0")}`,
    importance: 2,
    quote: "I'll send you the forms by Friday",
    source: { channel: "whatsapp", ref: `m${n}` },
    speaker: OWNER,
    subjects: [OWNER, "person:p-one", "project:house", "project:inf_guess"],
    text: "Send the forms to P-one",
    type: "promise",
    unit: `unit_${String(n).padStart(12, "0")}`,
    when: "2026-11-06",
    ...over,
  }) as Observation;

const recordsOf = (observations: Observation[]): MatterRecords => ({
  directions: [],
  episodeOf: new Map(),
  icons: [],
  important: [],
  isMailer: () => false,
  ledger: [],
  observations,
  projects: [],
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [],
});

test("conditional-promise-no-matter: an unfulfilled condition creates no owner step", () => {
  const promise = obs(1, {});
  const conditional = obs(2, { modality: "conditional" });
  const views = ownerStepsOf(
    recordsOf([conditional, promise]),
    new Set(),
    "2026-12-05"
  );
  expect(views.flatMap((v) => v.steps.map((s) => s.ref))).toEqual([promise.id]);
});
