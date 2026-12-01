#!/usr/bin/env node
// /github:start: create a work branch from the latest origin/develop.
//   node plugins/github/skills/start/start.mjs <name> | <type>/<name>     (type defaults to feature)
// Uncommitted changes are carried over to the new branch (git switch -c), so you can branch late.
import { BRANCH_TYPES, currentBranch, git, gitAuthed, PROTECTED } from "../../lib/github.mjs";

function main() {
  const arg = process.argv[2];
  if (!arg) throw new Error(`usage: start.mjs <name> | <type>/<name>  (types: ${BRANCH_TYPES.join(", ")})`);
  const [type, ...rest] = arg.includes("/") ? arg.split("/") : ["feature", arg];
  const name = rest.join("/");
  if (!BRANCH_TYPES.includes(type)) throw new Error(`unknown branch type "${type}" (use: ${BRANCH_TYPES.join(", ")})`);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error(`branch name must be lowercase kebab-case: "${name}"`);
  const branch = `${type}/${name}`;
  if (PROTECTED.includes(branch)) throw new Error("that name is reserved");
  if (git(["branch", "--list", branch])) throw new Error(`branch ${branch} already exists locally`);

  const f = gitAuthed(["fetch", "--prune", "origin"], "read");
  if (f.status !== 0) throw new Error(`git fetch failed: ${f.stderr.trim()}`);
  // Keep local develop in step with origin/develop (fast-forward only; skipped if develop is checked out).
  if (currentBranch() !== "develop") {
    const ff = gitAuthed(["fetch", "origin", "develop:develop"], "read");
    if (ff.status !== 0)
      process.stdout.write(`note: local develop not fast-forwarded (${ff.stderr.trim().split("\n")[0]})\n`);
  }
  git(["switch", "-c", branch, "origin/develop"], { stdio: ["ignore", "pipe", "pipe"] });
  const dirty = git(["status", "--porcelain"]);
  process.stdout.write(
    `Created ${branch} from origin/develop (${git(["rev-parse", "--short", "origin/develop"])}).` +
      (dirty ? `\nCarried over ${dirty.split("\n").length} uncommitted change(s).` : "") +
      "\n",
  );
}

try {
  main();
} catch (err) {
  process.stderr.write(`github:start: ${err.message}\n`);
  process.exitCode = 1;
}
