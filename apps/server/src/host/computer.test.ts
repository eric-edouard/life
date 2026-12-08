import { expect, test } from "bun:test";
import { expectWire } from "../test-data/connector/wire-fixture";
import {
  computerLineOf,
  freeSpaceOf,
  isCapable,
  LOCAL_LANGUAGES,
  macComputerOf,
} from "./computer";

test("the line names the Mac, its chip without Apple, its memory and its free space", () => {
  expect(
    computerLineOf({
      chip: "Apple M2",
      free: "212 GB",
      memory: "16 GB",
      name: "MacBook Air",
    })
  ).toBe("MacBook Air · M2 · 16 GB · 212 GB free");
  expect(
    computerLineOf({ chip: "Intel Core i7", free: "40 GB", name: "PC" })
  ).toBe("PC · Intel Core i7 · 40 GB free");
});

test("a free space reads as the Finder writes it, GB below 1 TB and one decimal for TB", () => {
  expect(freeSpaceOf(212 * 1e9)).toBe("212 GB");
  expect(freeSpaceOf(1.8 * 1e12)).toBe("1.8 TB");
});

test("only an Apple chip, macOS 14 and 16 GB of memory can hear his voice", () => {
  const apple = { chip: "Apple M2", gigabytes: 16, macosMajor: 14 };
  expect(isCapable(apple)).toBe(true);
  expect(isCapable({ ...apple, chip: "Intel Core i7" })).toBe(false);
  expect(isCapable({ ...apple, macosMajor: 13 })).toBe(false);
  expect(isCapable({ ...apple, gigabytes: 8 })).toBe(false);
  expect(LOCAL_LANGUAGES).toContain("English");
  expect(LOCAL_LANGUAGES).not.toContain("Thai");
});

test("a Mac's `life computer` answer, as Life.app decodes it (its LifeAppWireTests read this fixture)", () => {
  expectWire(
    "life_computer",
    macComputerOf(
      {
        chip_type: "Apple M2",
        machine_name: "MacBook Air",
        physical_memory: "16 GB",
      },
      "15.1\n",
      "212 GB"
    )
  );
});
