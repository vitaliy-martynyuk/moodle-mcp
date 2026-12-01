#!/usr/bin/env node
// git pre-commit hook (via .githooks/pre-commit). Fast checks; the authoritative gate is pre-push.
//   1. No commits on main/develop (they only change through PRs).
//   2. Secret scan of the staged content (incl. "secrets file staged").
//   3. /tooling:verify subset on the working tree: secrets-safety, lint, format, typecheck, test, manifest.
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { formatFindings, scanStaged } from "./secret-scan.mjs";

const PROTECTED = new Set(["main", "develop"]);
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const fail = (msg) => {
  process.stderr.write(`\n✗ pre-commit: ${msg}\n\n`);
  process.exit(1);
};

const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
if (PROTECTED.has(branch)) {
  fail(`commits on "${branch}" are not allowed. Create a branch: git switch -c feature/<name>`);
}

const findings = scanStaged(root);
if (findings.length) fail(`possible secrets in the staged changes:\n${formatFindings(findings)}`);

process.stderr.write("pre-commit: running checks (secrets-safety, lint, format, typecheck, test, manifest)…\n");
const r = spawnSync(
  process.execPath,
  [
    path.join(root, "plugins/tooling/skills/verify/verify.mjs"),
    "--only",
    "secrets-safety,lint,format,typecheck,test,manifest",
  ],
  { cwd: root, stdio: "inherit" },
);
if (r.status !== 0) fail("checks failed (see above). Fix them, or run /tooling:verify for details.");
