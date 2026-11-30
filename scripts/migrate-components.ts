// Ran once (30 Nov 2026): docs/design/components.json became docs/design/shown-kinds.json, each group an entry, each
// variation a state. A typed status becomes a `planned` note ("next", "waiting on <who>"); "designed" needs none, and
// "In the app" was never typed. migrate-components.test.ts proves nothing was lost.
import type { ShownKinds } from "../apps/design/src/catalog";

interface Components {
  about: string;
  groups: {
    name: string;
    variations: {
      name: string;
      on?: string;
      page?: string;
      part?: string;
      row: string | null;
      scene?: string[];
      status: string;
      wide?: boolean;
    }[];
  }[];
  leftOut: Record<string, string>;
}

const plannedOf = (status: string, on?: string) => {
  if (status === "waiting") {
    return `waiting on ${on}`;
  }
  return status === "designed" ? undefined : status;
};

export const shownKindsOf = (c: Components): ShownKinds => ({
  about:
    "Each shown kind's entry: its design states (an App v4 scene and the part it draws, or another page), each with its parity board row; `leftOut`, the side-panel scenes no state draws, with why. docs/design/README.md says how the designs app reads it.",
  entries: c.groups.map((g) => ({
    states: g.variations.map(({ on, row, status, ...v }) => ({
      ...v,
      parityRow: row,
      planned: plannedOf(status, on),
    })),
    title: g.name,
  })),
  leftOut: c.leftOut,
});

if (import.meta.main) {
  const dir = `${import.meta.dir}/../docs/design`;
  const shown = shownKindsOf(await Bun.file(`${dir}/components.json`).json());
  await Bun.write(
    `${dir}/shown-kinds.json`,
    `${JSON.stringify(shown, null, 2)}\n`
  );
}
