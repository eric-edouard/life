import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { z } from "zod";

interface MockNode {
  addEventListener: (
    _event: string,
    action: (...args: unknown[]) => unknown
  ) => void;
  append: (...children: MockNode[]) => void;
  checked: boolean;
  children: MockNode[];
  click: ((...args: unknown[]) => unknown) | null;
  disabled: boolean;
  hidden: boolean;
  on: (_event: string, action: (...args: unknown[]) => unknown) => void;
  onchange: (() => void) | null;
  onclick: (() => unknown) | null;
  pause: () => void;
  querySelectorAll: (selector?: string) => MockNode[];
  removeAllListeners: () => void;
  removeAttribute: () => void;
  replaceChildren: (...children: MockNode[]) => void;
  setAttribute: () => void;
  style: Record<string, string>;
  textContent: string;
  value: string;
}

interface MockTrace {
  customdata: string[];
  marker: {
    color: string;
    line: { color: string };
    size: number[];
    symbol: string[];
  };
  visible: boolean;
}

interface MockLayout {
  scene: { xaxis: { autorange?: boolean; range: number[] } };
  showlegend: boolean;
}

const targetBodySchema = z.object({
  target: z.object({ id: z.string() }),
});

test("sidebar toggles whole clouds independently, keeps choices on refresh and preserves naming", async () => {
  const owner = "owner";
  const guest = "guest";
  const pointOf = (id: string, personId: string | null, kind: string) => ({
    basis: kind === "sample" ? "owner" : null,
    id,
    kind,
    personId,
    position: [0, 0, 0],
    ranking: [],
    words: personId !== null && personId !== "" ? 0 : 420,
  });
  const data = {
    candidateThreshold: 0.5,
    cards: [
      {
        clips: [
          {
            audio: null,
            jobId: "job",
            personId: null,
            speakerLabel: "a",
            text: "Made-up clip",
            turnIndex: 0,
          },
        ],
        conversations: 1,
        id: "group",
        name: null,
        scope: "speaker",
        words: 420,
      },
    ],
    models: [
      {
        model: "first@r1",
        points: [
          pointOf(owner, owner, "centroid"),
          pointOf(guest, guest, "centroid"),
          pointOf("group", null, "unnamed"),
          pointOf("owner-sample", owner, "sample"),
          pointOf("guest-sample", guest, "sample"),
        ],
      },
    ],
    people: [
      { id: owner, name: "Owner" },
      { id: guest, name: "Guest" },
    ],
  };
  // Point kind, not the id shape, chooses centroid size; basis chooses solid/hollow.
  const model = data.models.at(0);
  if (!model) {
    throw new Error("Missing seeded model");
  }
  const ownerSample = model.points.find(
    (p) => p.kind === "sample" && p.personId === owner
  );
  if (!ownerSample) {
    throw new Error("Missing seeded cloud");
  }
  for (const point of model.points) {
    if (point.kind === "centroid" && point.personId === owner) {
      point.id = "not-a-person-id";
    }
  }
  model.points.push({ ...ownerSample, basis: "recognized", id: owner });
  // Duplicate display names must still toggle different people.
  for (const person of data.people) {
    person.name = "Made-up name";
  }
  const loaded = Promise.withResolvers<void>();
  const initial = Promise.withResolvers<void>();
  const clipSaved = Promise.withResolvers<void>();
  const polls: (() => Promise<void>)[] = [];
  const requests: {
    path: string;
    options: { body?: string; method?: string };
  }[] = [];
  let mapReads = 0;
  const nodes = new Map<string, MockNode>();
  const noop = () => undefined;
  const node = (text = ""): MockNode => ({
    addEventListener(_event, action) {
      this.click = action;
    },
    append(...children) {
      this.children.push(...children);
    },
    checked: false,
    children: [],
    click: null,
    disabled: false,
    hidden: true,
    on(_event, action) {
      this.click = action;
    },
    onchange: null,
    onclick: null,
    pause: noop,
    querySelectorAll(selector = "") {
      const inputs = this.children.flatMap((label) =>
        label.children[0] ? [label.children[0]] : []
      );
      return selector === "input:checked"
        ? inputs.filter((input) => input.checked)
        : inputs;
    },
    removeAllListeners: noop,
    removeAttribute: noop,
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute: noop,
    style: {},
    textContent: text,
    value: "first@r1",
  });
  const el = (id: string): MockNode => {
    const key = id.startsWith("#") ? id.slice(1) : id;
    const existing = nodes.get(key);
    if (existing) {
      return existing;
    }
    const created = node();
    nodes.set(key, created);
    return created;
  };
  let traces: MockTrace[] = [];
  let layout: MockLayout | undefined;
  const restyles: unknown[] = [];
  const plotly = {
    react(_plot: unknown, next: MockTrace[], nextLayout: MockLayout) {
      traces = next;
      layout = nextLayout;
      return Promise.resolve();
    },
    restyle(_plot: unknown, value: unknown, indices: unknown) {
      restyles.push([value, indices]);
      return Promise.resolve();
    },
  };
  let statusText = "";
  Object.defineProperty(el("status"), "textContent", {
    get() {
      return statusText;
    },
    set(value: string) {
      statusText = value;
      if (value === "") {
        loaded.resolve();
      } else if (value === "Building the voice map…") {
        initial.resolve();
      } else if (value.startsWith("Clip saved.")) {
        clipSaved.resolve();
      }
    },
  });
  // The page's two scripts, in the order index.html loads them.
  runInNewContext(
    ["cloud", "page"]
      .map((name) =>
        readFileSync(new URL(`${name}.js`, import.meta.url), "utf8")
      )
      .join("\n"),
    {
      clearTimeout: noop,
      crypto,
      document: {
        createElement: () => node(),
        createTextNode: (text: string) => node(text),
        querySelector: el,
      },
      fetch: (path: string, options: { body?: string; method?: string }) => {
        requests.push({ options, path });
        if (path !== "/speakers/map") {
          return Promise.resolve({ ok: true, status: 200 });
        }
        mapReads += 1;
        const first = mapReads === 1;
        return Promise.resolve({
          json: () =>
            Promise.resolve(
              first
                ? { building: true }
                : {
                    ...structuredClone(data),
                    building: mapReads === 2,
                  }
            ),
          ok: true,
          status: first ? 202 : 200,
        });
      },
      history: { replaceState: noop },
      location: { hash: "#token=made-up-token", pathname: "/voices" },
      setTimeout: (action: () => Promise<void>, milliseconds: number) => {
        expect(milliseconds).toBe(500);
        polls.push(action);
        return polls.length;
      },
      URLSearchParams,
      window: { addEventListener: noop, Plotly: plotly },
    }
  );
  await initial.promise;
  expect(polls).toHaveLength(1);
  expect(el("detail").hidden).toBe(true);
  await polls[0]?.();
  await loaded.promise;
  expect(polls).toHaveLength(2);
  const checkboxes = el("visibility").querySelectorAll();
  expect(checkboxes).toHaveLength(3);
  expect(layout?.showlegend).toBe(false);
  // The axes span every voice, so toggling one never rescales the others.
  expect(layout?.scene.xaxis.range).toHaveLength(2);
  expect(layout?.scene.xaxis.autorange).toBeUndefined();
  expect(traces.find((t) => t.customdata[0] === owner)?.customdata).toEqual([
    owner,
    owner,
    owner,
  ]);
  expect(traces[0]?.marker.size).toEqual([9, 4, 4]);
  // A hollow sample's ring is its person's colour, never the default white.
  expect(traces[0]?.marker.line.color).toBe(traces[0]?.marker.color);
  expect(traces[0]?.marker.symbol).toEqual(["circle", "circle", "circle-open"]);
  expect(traces.find((t) => t.customdata[0] === guest)?.customdata).toEqual([
    guest,
    guest,
  ]);
  const [firstBox, secondBox] = checkboxes;
  if (!(firstBox && secondBox)) {
    throw new Error("Missing visibility checkboxes");
  }
  firstBox.checked = false;
  firstBox.onchange?.();
  expect(restyles.at(-1)).toEqual([{ visible: false }, [0]]);
  expect(secondBox.checked).toBe(true);
  await el("refresh").onclick?.();
  expect(traces.map((t) => t.visible)).toEqual([false, true, true]);
  el("show-none").onclick?.();
  expect(
    el("visibility")
      .querySelectorAll()
      .every((c) => !c.checked)
  ).toBe(true);
  el("show-all").onclick?.();
  await el("refresh").onclick?.();
  expect(traces.map((t) => t.visible)).toEqual([true, true, true]);
  el("plot").click?.({ points: [{ customdata: "group" }] });
  expect(el("detail").hidden).toBe(false);
  expect(el("context").textContent).toContain("420 words");
  el("several").onclick?.();
  const chosen = el("several-people")
    .querySelectorAll()
    .find((input) => input.value === guest);
  if (!chosen) {
    throw new Error("Missing guest checkbox");
  }
  chosen.checked = true;
  const form = el("clips").children[0]?.children[2];
  const nameInput = form?.children[1];
  const saveButton = form?.children[2];
  if (!(nameInput && saveButton)) {
    throw new Error("Missing clip form controls");
  }
  nameInput.value = "New made-up person";
  saveButton.click?.();
  await clipSaved.promise;
  expect(requests.at(-1)?.options.method).toBe("PUT");
  const { target } = targetBodySchema.parse(
    JSON.parse(requests.at(-1)?.options.body ?? "{}")
  );
  const savedClips = el("clips").children;
  const savedPeople = el("several-people").children;
  expect(savedClips[0]?.children[2]?.children[0]?.value).toBe(target.id);
  expect(
    el("several-people")
      .querySelectorAll()
      .find((input) => input.value === guest)?.checked
  ).toBe(true);
  // A fresh server snapshot still has the old clip; polling must preserve the edit in progress.
  await polls[1]?.();
  expect(el("done").hidden).toBe(false);
  expect(el("name-form").hidden).toBe(true);
  expect(el("several-people").hidden).toBe(false);
  expect(el("clips").children).toBe(savedClips);
  expect(el("several-people").children).toBe(savedPeople);
  expect(savedClips[0]?.children[2]?.children[0]?.value).toBe(target.id);
  expect(
    el("several-people")
      .querySelectorAll()
      .find((input) => input.value === guest)?.checked
  ).toBe(true);
});
