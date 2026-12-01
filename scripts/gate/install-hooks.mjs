#!/usr/bin/env node
// Runs on `npm install` (package.json "prepare"): points git at the versioned hooks in .githooks/.
// No-op outside a git checkout (e.g. when installed as a package).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

if (existsSync(".git")) {
  execFileSync("git", ["config", "core.hooksPath", ".githooks"]);
  process.stdout.write("git hooks: core.hooksPath = .githooks (pre-commit, commit-msg, pre-push)\n");
}
