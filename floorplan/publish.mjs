#!/usr/bin/env node
// Publishes floorplan/site as the whole gh-pages branch, one commit without history: the pages are large and generated.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.dirname(import.meta.dirname);
const site = path.join(import.meta.dirname, "site");
for (const page of ["index.html", "product.html", "technical.html"]) {
  const html = fs.readFileSync(path.join(site, page), "utf8");
  // A build path or a home folder must never reach the public page.
  for (const secret of [root, os.homedir()]) if (html.includes(secret)) throw new Error(`${page} contains a local path. Not published.`);
}
const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "life-maps-")), "index");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: index, GIT_WORK_TREE: site } }).trim();
git("add", "--force", "--all", ".");
const commit = git("commit-tree", git("write-tree"), "-m", `Maps of ${git("rev-parse", "--short", "HEAD")}`);
git("push", "--force", "--no-verify", "origin", `${commit}:refs/heads/gh-pages`);
console.log("Published to https://eric-edouard.github.io/life/");
