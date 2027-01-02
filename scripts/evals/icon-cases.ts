// Life's icon picks, graded on made-up matters and steps (English, French, some too vague for any icon): each case
// lists the keys that are right, none for a vague one. `LIFE_OWNER_DATA_DIR=<a copy> bun scripts/evals/icon-cases.ts` asks
// the model (`pickIcons`, which appends to the copy's memory) and prints right, wrong (a wrong icon is worse than none)
// and none, then each step's line, to read: key words first, at most 60 characters, the step's language.
import type { IconItem } from "../../apps/server/src/memory/ledger/icon-picks";
import type { MatterView } from "../../apps/server/src/memory/matters/matters";
import { LifeIconKey } from "../../apps/server/src/wire/life-icons";
import { parseScriptArgs } from "../shared/script-cli";

type Case = [name: string, goal: string | undefined, right: LifeIconKey[]];

export const CASES: Case[] = [
  [
    "Get the deposit back from the old flat",
    "The landlord returns the deposit",
    ["key", "money"],
  ],
  ["Fix the leaking kitchen tap", undefined, ["water", "tools"]],
  ["Renew passport before the trip", "A new passport in hand", ["id"]],
  ["Book the dentist check-up", undefined, ["health", "doctor"]],
  ["Buy a birthday present for the niece", undefined, ["gift", "cake"]],
  [
    "Return the shoes that don't fit",
    "The refund for the shoes arrives",
    ["clothes", "box"],
  ],
  ["Dispute the double charge on the card", undefined, ["card"]],
  [
    "File the yearly tax return",
    "Taxes filed on time",
    ["tax", "bank", "paper"],
  ],
  [
    "Plan the summer trip to Portugal",
    "Flights and hotel booked",
    ["suitcase", "plane"],
  ],
  ["Find a new phone plan", undefined, ["phone", "iphone"]],
  ["Take the cat to the vet", undefined, ["pet"]],
  ["Hire a painter for the living room", undefined, ["paint"]],
  [
    "Answer the client's proposal by Friday",
    "The proposal answered",
    ["work", "mail", "talk", "paper"],
  ],
  ["Car service and new tyres", undefined, ["car"]],
  ["Fix the broadband dropping every evening", undefined, ["wifi"]],
  [
    "Récupérer la caution de l'appartement",
    "Le propriétaire rend la caution",
    ["key", "money"],
  ],
  ["Prendre rendez-vous chez le dermatologue", undefined, ["health", "doctor"]],
  ["Renouveler la carte de séjour", "Nouvelle carte de séjour reçue", ["id"]],
  ["Acheter un canapé pour le salon", undefined, ["sofa"]],
  [
    "Organiser l'anniversaire de maman",
    "Une fête surprise pour ses 60 ans",
    ["cake", "party", "family"],
  ],
  ["Résilier l'abonnement à la salle de sport", undefined, ["card", "gym"]],
  ["Réparer le vélo", undefined, ["bike"]],
  ["Réserver une table pour samedi soir", undefined, ["food"]],
  ["Envoyer le colis à ma sœur", "Le colis arrive chez elle", ["box"]],
  ["Signer le contrat de travail", undefined, ["sign", "work"]],
  ["Follow up", undefined, []],
  ["The thing with the neighbour", undefined, []],
  ["Sort it out", undefined, []],
  ["Le truc de mardi", undefined, []],
  ["Decision on that", "Done", []],
];

/** Steps as the matter observer writes them, each with its right keys: the line must drop the owner's name and lead with the act. */
export const STEP_CASES: [words: string, right: LifeIconKey[]][] = [
  [
    "Sam must email the notary to confirm who keeps the shares before the signing",
    ["legal", "mail", "sign"],
  ],
  [
    "Sam needs to book the flu jab at the pharmacy this week",
    ["vaccine", "health"],
  ],
  ["Sam should send the signed lease back to the agency", ["key", "sign"]],
  [
    "Sam doit répondre à Léa au sujet du devis du peintre",
    ["paint", "talk", "mail"],
  ],
  [
    "Sam must pay the March electricity bill of 84 euros",
    ["receipt", "power", "money"],
  ],
  [
    "Sam has to pick a date for the movers to come",
    ["truck", "box", "calendar"],
  ],
  ["Sam should follow up on it", []],
  // An outcome: Sam owes the answer, so the line must not turn into chasing her.
  [
    "Clara has an answer to her application for the shop internship",
    ["work", "people", "talk", "mail"],
  ],
];

/** Right, wrong and none over the cases, given each case's pick (null for none). Pure. */
export function gradeOf(
  picks: readonly (LifeIconKey | null | undefined)[],
  cases: readonly (readonly LifeIconKey[])[] = CASES.map((row) => row[2])
) {
  const tally = { none: 0, right: 0, vagueRight: 0, wrong: 0 };
  for (const [i, right] of cases.entries()) {
    const pick = picks[i] ?? null;
    if (pick === null) {
      tally[right.length === 0 ? "vagueRight" : "none"] += 1;
    } else {
      tally[right.includes(pick) ? "right" : "wrong"] += 1;
    }
  }
  return tally;
}

/** Runs the icon-cases CLI; `--check` validates every fixture key locally without querying any model or provider. */
export const runIconCasesCli = async (
  argv: readonly string[] = process.argv.slice(2)
): Promise<string | undefined> => {
  const { values } = parseScriptArgs(
    {
      options: { check: { type: "boolean" } },
      usage: "Usage: bun scripts/evals/icon-cases.ts [--check]",
    },
    argv
  );
  if (values.check === true) {
    for (const keys of [
      ...CASES.map((c) => c[2]),
      ...STEP_CASES.map((c) => c[1]),
    ]) {
      for (const key of keys) {
        LifeIconKey.parse(key);
      }
    }
    return `icon fixtures valid: ${CASES.length + STEP_CASES.length}`;
  }
  const { spendGuard } = await import("@life/server/src/host/health/spending");
  await spendGuard();
  const { iconNow, matterItemOf, pickOf, readIconPicks } =
    await import("../../apps/server/src/memory/ledger/icon-picks");
  const { pickIcons } =
    await import("../../apps/server/src/memory/ledger/pick-icons");
  const views = CASES.map(
    ([name, goal], i) =>
      ({
        goal:
          goal !== undefined && goal !== ""
            ? { at: "", by: "life", text: goal }
            : undefined,
        id: `matter_case${i}`,
        name,
      }) as MatterView
  );
  const steps: IconItem[] = STEP_CASES.map(([words]) => ({
    isStep: true,
    kind: "ask",
    words,
  }));
  process.stdout.write(
    `${Bun.inspect(await pickIcons([...views.map(matterItemOf), ...steps]))}\n`
  );
  const picks = readIconPicks();
  const chosen = views.map((v) => iconNow(v, picks)?.key ?? null);
  process.stdout.write(`${JSON.stringify(chosen)}\n`);
  process.stdout.write(`${Bun.inspect(gradeOf(chosen))}\n`);
  const stepPicks = steps.map((s) => pickOf(s, picks));
  process.stdout.write(
    `${Bun.inspect(
      gradeOf(
        stepPicks.map((p) => p?.icon),
        STEP_CASES.map(([, right]) => right)
      )
    )}\n`
  );
  for (const [i, p] of stepPicks.entries()) {
    process.stdout.write(
      `${p?.icon ?? "-"}\t${p?.line ?? "(no line)"}\t← ${STEP_CASES[i]?.[0]}\n`
    );
  }
  return undefined;
};

if (import.meta.main) {
  const summary = await runIconCasesCli();
  if (summary !== undefined) {
    process.stdout.write(`${summary}\n`);
    process.exit(0);
  }
}
