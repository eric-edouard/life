import { expect, test } from "bun:test";

import { areaFor } from "./read-area-page";

const area = (id: string, name: string) => ({
  id,
  name,
  schemaVersion: 1 as const,
});
const project = (areaId: string, id: string, name: string) => ({
  area: areaId,
  chats: [] as string[],
  deadlines: [],
  id,
  name,
  notes: "",
  people: [] as string[],
  repos: [] as string[],
  schemaVersion: 1 as const,
  status: "active" as const,
});

test("area: an area's or a project's id or name, never a part of one", () => {
  const truth: Parameters<typeof areaFor>[1] = {
    areas: [area("construction", "Construction")],
    projects: [project("construction", "house", "The House")],
  };
  expect(areaFor("construction", truth)).toEqual({
    id: "construction",
    project: undefined,
  });
  expect(areaFor("CONSTRUCTION", truth).id).toBe("construction");
  expect(areaFor("house", truth).project?.id).toBe("house");
  expect(areaFor("the house", truth).id).toBe("construction");
  expect(areaFor("constr", truth).id).toBeUndefined();
});

test("area: a project named in another script is found by its name, and no other word finds it", () => {
  const truth: Parameters<typeof areaFor>[1] = {
    areas: [area("home", "Дом")],
    projects: [project("home", "wall", "王的墙")],
  };
  expect(areaFor("王的墙", truth).project?.id).toBe("wall");
  expect(areaFor("дом", truth).id).toBe("home");
  expect(areaFor("แม่", truth).id).toBeUndefined();
});
