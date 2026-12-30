import { expect, test } from "bun:test";

import { namesHeardAs } from "./names-heard";

const known = [
  { aliases: [], name: "Nora Lindqvist" },
  { aliases: ["Steph"], name: "Stéphanie Marchetti" },
  { aliases: [], name: "Yannick Kowalczyk" },
  { aliases: [], name: "Annalisa Ferro" },
  { aliases: [], name: "Nora" },
  { aliases: [], name: "Bo" },
  { aliases: [], name: "Атlas Works" },
  { aliases: [], name: "สมชาย" },
];
const heard = (said: string) => namesHeardAs(said, known).map((p) => p.name);

test("a name misheard in every word is still found, by how it sounds", () => {
  expect(heard("Janik Kovalchik")[0]).toBe("Yannick Kowalczyk");
  expect(heard("Stefany Markety")[0]).toBe("Stéphanie Marchetti");
  expect(heard("Nora Lindkvist")[0]).toBe("Nora Lindqvist");
  expect(heard("Anna Lisa")[0]).toBe("Annalisa Ferro");
  expect(heard("สมชาย")).toEqual(["สมชาย"]);
});

test("the plain name comes first, then those that hold it", () => {
  expect(heard("nora")).toEqual(["Nora", "Nora Lindqvist"]);
  expect(heard("Nora Smith")).toContain("Nora");
});

test("a name no one has finds no one, and never more than five", () => {
  expect(heard("Zebulon Quartz")).toEqual([]);
  expect(heard("Jo")).toEqual([]);
  expect(heard("  ?! ")).toEqual([]);
  const many = Array.from({ length: 9 }, (_, i) => ({
    aliases: [],
    name: `Nora ${i}`,
  }));
  expect(namesHeardAs("Nora", many)).toHaveLength(5);
  const twice = many.flatMap((entry) => [entry, entry]);
  expect(namesHeardAs("Nora", twice)).toEqual(many.slice(0, 5));
});
