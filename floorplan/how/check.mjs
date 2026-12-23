#!/usr/bin/env node
// Checks one page of the "How it works" map: node floorplan/how/check.mjs floorplan/how/hey-life.json
import fs from "node:fs";
import path from "node:path";

import { problemsOf } from "../how.mjs";

const boxes = (file) => new Set(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8")).nodes.map((node) => node.id));
const known = { product: boxes("product/architecture.json"), technical: boxes("architecture.json") };
const problems = process.argv.slice(2).flatMap((file) => problemsOf(JSON.parse(fs.readFileSync(file, "utf8")), known));
console.log(problems.join("\n") || "OK");
process.exitCode = problems.length ? 1 : 0;
