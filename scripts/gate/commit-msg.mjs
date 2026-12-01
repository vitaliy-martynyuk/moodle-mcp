#!/usr/bin/env node
// Conventional Commits check for the push gate.
//
//   node scripts/gate/commit-msg.mjs <file>        # git commit-msg hook: validate the message being written
//   node scripts/gate/commit-msg.mjs --range A..B  # validate every non-merge commit in A..B (pre-push, CI)
//
// Rules: first line "<type>[(scope)][!]: <subject>", <= 100 chars, subject not empty and not ending with ".";
// a blank line between subject and body. Git-generated "Merge …" / "Revert …" messages are accepted.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"];
const HEADER = new RegExp(`^(${TYPES.join("|")})(\\([a-z0-9._/-]+\\))?!?: (\\S.*)$`);
const MAX = 100;

/** Returns a list of problems (empty = valid). */
export function checkMessage(message) {
  const lines = message
    .split(/\r?\n/)
    .filter((l) => !l.startsWith("#")) // git strips comment lines
    .map((l) => l.trimEnd());
  while (lines.length && lines[0] === "") lines.shift();
  const header = lines[0] ?? "";
  if (/^(Merge|Revert) /.test(header)) return [];
  const problems = [];
  const m = header.match(HEADER);
  if (!m) {
    problems.push(`first line must look like "<type>(<scope>): <subject>" with type one of: ${TYPES.join(", ")}`);
  } else if (m[3].endsWith(".")) {
    problems.push("subject must not end with a period");
  }
  if (header.length > MAX) problems.push(`first line is ${header.length} chars (max ${MAX})`);
  if (lines.length > 1 && lines[1] !== "") problems.push("leave a blank line between the subject and the body");
  return problems;
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--range") {
    const range = args[1];
    if (!range) throw new Error("--range needs A..B");
    const out = execFileSync("git", ["log", "--no-merges", "--format=%H%x00%B%x01", range], { encoding: "utf8" });
    let bad = 0;
    for (const entry of out.split("\x01")) {
      const [sha, body] = entry.replace(/^\s+/, "").split("\0");
      if (!sha) continue;
      const problems = checkMessage(body ?? "");
      if (problems.length) {
        bad++;
        process.stdout.write(
          `${sha.slice(0, 12)} "${(body ?? "").split("\n")[0]}"\n${problems.map((p) => `  - ${p}`).join("\n")}\n`,
        );
      }
    }
    if (bad) {
      process.stdout.write(`commit-msg: ${bad} commit(s) in ${range} don't follow Conventional Commits\n`);
      process.exitCode = 1;
    } else process.stdout.write(`commit-msg: all commits in ${range} OK\n`);
    return;
  }
  const file = args[0];
  if (!file) throw new Error("usage: commit-msg.mjs <message-file> | --range A..B");
  const problems = checkMessage(readFileSync(file, "utf8"));
  if (problems.length) {
    process.stderr.write(
      `\nCommit message rejected (Conventional Commits):\n${problems.map((p) => `  - ${p}`).join("\n")}\n` +
        `Example: "feat(moodle): add list_courses tool"\n\n`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`commit-msg: ${err.message}\n`);
    process.exitCode = 2;
  }
}
