import "./only-in-tests";
// A second Life process for the owner-requests lock's race tests (`owner-requests-lock.test.ts`): spawned by a test with
// its environment (the same made-up data copy), it runs one action and says each step on its own stdout line, so the
// test orders the two processes by what this one printed. Never run outside a test.
import { OWNER_DATA_DIR, real, TEST } from "../core/paths";
import { editDraftByHand } from "../memory/owner-requests/hand-edit";
import { inOwnerRequestsTurn } from "../memory/owner-requests/owner-requests-lock";

const [action = "", id = "", holdMs = "0"] = process.argv.slice(2);
// Only ever on a test's copy: refuses to run on anything else.
if (!(TEST && OWNER_DATA_DIR === real(process.env.LIFE_TEST_DATA_COPY ?? ""))) {
  throw new Error("not a test's copy of the made-up data");
}

/** One step, on its own line. */
const say = (step: string, detail: unknown = null) =>
  process.stdout.write(`${JSON.stringify({ detail, step })}\n`);

/** His edit of card `id`'s only bubble, in made-up words. */
const edit = () =>
  editDraftByHand(id, {
    bubbles: [{ i: 0, text: "Edited in the other process" }],
  });

if (action === "hold-and-edit") {
  // Takes the turn, says so, edits inside it, then keeps it `holdMs` longer before letting go.
  await inOwnerRequestsTurn(async () => {
    say("held");
    say("edited", await edit());
    await Bun.sleep(Number(holdMs));
  });
  say("released");
} else if (action === "edit") {
  say(
    "edited",
    await edit().catch((e: unknown) => ({
      refused: e instanceof Error ? e.message : String(e),
    }))
  );
} else {
  throw new Error(`unknown action ${action}`);
}
