#!/usr/bin/env node
// Claude Code UserPromptSubmit hook: when the USER types "/github:merge <PR#>", record a one-time merge ticket
// for that PR. The guard (guard-git.mjs) only lets the merge script run for a PR with a fresh ticket.
// Claude cannot create user prompts, so it cannot create tickets. That makes "merge only when the user
// explicitly asks" independent of permission mode (auto mode may auto-approve "ask" decisions).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** PR number if the prompt is an explicit merge request, else null. */
export function requestedMerge(prompt) {
  const m = String(prompt ?? "").match(/^\s*\/github:merge\s+#?(\d+)\b/);
  return m ? Number(m[1]) : null;
}

export function ticketDir(cwd) {
  const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  return path.join(gitDir, "claude-merge-tickets");
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return;
  }
  const pr = requestedMerge(input?.prompt);
  if (pr === null) return;
  const dir = ticketDir(input.cwd || process.cwd());
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, String(pr)), JSON.stringify({ pr, createdAt: Date.now() }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch {
    // never block the user's prompt because of this hook
  }
}
