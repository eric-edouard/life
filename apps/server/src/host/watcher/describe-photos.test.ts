import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readDescriptions } from "../../sources/photos/photos-descriptions";
import { describePhotos } from "./describe-photos";

// A made-up library: a database with three photos, the newest with no image, the others with a preview.
function library() {
  const dir = join(mkdtempSync(join(tmpdir(), "describe-")), "database");
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, "Photos.sqlite"));
  db.run(`create table ZASSET (Z_PK integer primary key, ZUUID text, ZCLOUDASSETGUID text, ZDATECREATED real,
    ZWIDTH integer, ZHEIGHT integer, ZKIND integer, ZTRASHEDSTATE integer,
    ZHIDDEN integer, ZISDETECTEDSCREENSHOT integer, ZVISIBILITYSTATE integer, ZDIRECTORY text, ZFILENAME text)`);
  db.run(
    "create table ZADDITIONALASSETATTRIBUTES (Z_PK integer primary key, ZASSET integer, ZORIGINALFILENAME text, ZORIGINALFILESIZE integer)"
  );
  for (const [i, uuid] of ["AA1", "BB2", "CC3"].entries()) {
    db.run(
      "insert into ZASSET values (?, ?, null, ?, 4032, 3024, 0, 0, 0, 0, 0, ?, ?)",
      [i + 1, uuid, 800_000_000 + i, uuid.slice(0, 1), `${uuid}.heic`]
    );
    db.run("insert into ZADDITIONALASSETATTRIBUTES values (?, ?, ?, ?)", [
      i + 1,
      i + 1,
      `IMG_${uuid}.HEIC`,
      1_500_000 + i,
    ]);
  }
  db.close();
  for (const uuid of ["AA1", "BB2"]) {
    const file = join(
      dirname(dir),
      "resources",
      "derivatives",
      uuid.slice(0, 1),
      `${uuid}_1_105_c.jpeg`
    );
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `image of ${uuid}`);
  }
  return dir;
}

test("a pass describes what has an image, one fails, one has none; the model runs only for the ones with an image and is stopped", async () => {
  const library_ = library();
  const descriptions = join(dirname(library_), "descriptions.sqlite");
  let stopped = false;
  const seen: string[] = [];
  const start = () =>
    Promise.resolve({
      describe: (image: Uint8Array, prompt: string) => {
        const what = new TextDecoder().decode(image);
        seen.push(what);
        if (what.endsWith("AA1")) {
          return Promise.reject(new Error("the describer answered 503"));
        }
        expect(prompt).toContain("factual");
        return Promise.resolve("Two people at a table.");
      },
      stop: () => {
        stopped = true;
        return Promise.resolve();
      },
    });
  await describePhotos("2000-01-01", {
    descriptions,
    library: library_,
    start,
  });
  expect(seen).toEqual(["image of BB2", "image of AA1"]);
  expect(stopped).toBe(true);
  expect(readDescriptions(["AA1", "BB2", "CC3"], descriptions)).toEqual(
    new Map([["BB2", "Two people at a table."]])
  );
  // Nothing is waiting but the failed one, which waits a day: a second pass starts no model.
  await describePhotos("2000-01-01", {
    descriptions,
    library: library_,
    start: () => {
      throw new Error("started");
    },
  });

  // A moved destination library with a brand-new local UUID for the already-described photo reuses the stored
  // description via metadata fingerprint and starts no model.
  const movedDir = join(
    mkdtempSync(join(tmpdir(), "describe-moved-")),
    "database"
  );
  mkdirSync(movedDir, { recursive: true });
  const movedDb = new Database(join(movedDir, "Photos.sqlite"));
  movedDb.run(`create table ZASSET (Z_PK integer primary key, ZUUID text, ZCLOUDASSETGUID text, ZDATECREATED real,
    ZWIDTH integer, ZHEIGHT integer, ZKIND integer, ZTRASHEDSTATE integer,
    ZHIDDEN integer, ZISDETECTEDSCREENSHOT integer, ZVISIBILITYSTATE integer, ZDIRECTORY text, ZFILENAME text)`);
  movedDb.run(
    "create table ZADDITIONALASSETATTRIBUTES (Z_PK integer primary key, ZASSET integer, ZORIGINALFILENAME text, ZORIGINALFILESIZE integer)"
  );
  movedDb.run(
    "insert into ZASSET values (1, 'MOVED-BB2', null, ?, 4032, 3024, 0, 0, 0, 0, 0, 'M', 'MOVED-BB2.heic')",
    [800_000_001]
  );
  movedDb.run(
    "insert into ZADDITIONALASSETATTRIBUTES values (1, 1, 'IMG_BB2.HEIC', 1500001)"
  );
  movedDb.close();
  await describePhotos("2000-01-01", {
    descriptions,
    library: movedDir,
    start: () => {
      throw new Error("started");
    },
  });
  expect(readDescriptions(["MOVED-BB2"], descriptions)).toEqual(
    new Map([["MOVED-BB2", "Two people at a table."]])
  );
});
