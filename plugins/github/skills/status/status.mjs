#!/usr/bin/env node
// /github:status: read-only overview (read token only).
//   node plugins/github/skills/status/status.mjs
import {
  ciChecks,
  currentBranch,
  ghJson,
  git,
  gitAuthed,
  mergeEligibility,
  parseMergeCommit,
} from "../../lib/github.mjs";

function main() {
  const f = gitAuthed(["fetch", "--prune", "origin"], "read");
  if (f.status !== 0) throw new Error(`git fetch failed: ${f.stderr.trim()}`);
  const out = [];

  const branch = currentBranch();
  const dirty = git(["status", "--porcelain"]).split("\n").filter(Boolean).length;
  let upstream = "";
  try {
    upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    // no upstream: branch not pushed yet
  }
  out.push(
    `Local: ${branch}${dirty ? ` (${dirty} uncommitted change(s))` : ""}${upstream ? ` → ${upstream}` : " (not pushed)"}`,
  );

  const prs = ghJson(
    [
      "pr",
      "list",
      "--state",
      "open",
      "--json",
      "number,title,baseRefName,headRefName,headRefOid,isDraft,mergeable,state,url",
    ],
    "read",
  );
  out.push("", `Open PRs: ${prs.length}`);
  for (const pr of prs) {
    const e = mergeEligibility(pr, ciChecks(pr.headRefOid));
    out.push(
      `  #${pr.number} ${pr.title}  [${pr.headRefName} → ${pr.baseRefName}]${pr.isDraft ? " (draft)" : ""}`,
      `     ${e.ok ? "ready to merge (CI green, mergeable)" : `not ready: ${e.problems.join("; ")}`}`,
    );
  }

  const log = git(["log", "--first-parent", "--format=%s%x00%b%x01", "origin/main..origin/develop"]);
  const unreleased = log
    .split("\x01")
    .map((e) => e.replace(/^\s+/, "").split("\0"))
    .filter(([s]) => s)
    .map(([s, b]) => parseMergeCommit(s, b))
    .filter(Boolean);
  out.push("", `Unreleased on develop (not on main): ${unreleased.length} PR(s)`);
  for (const p of unreleased) out.push(`  #${p.number} ${p.title}`);

  const gone = git(["for-each-ref", "--format=%(refname:short) %(upstream:track)", "refs/heads"])
    .split("\n")
    .filter((l) => l.endsWith("[gone]"))
    .map((l) => l.split(" ")[0]);
  const merged = git(["branch", "--merged", "origin/develop", "--format=%(refname:short)"])
    .split("\n")
    .filter((b) => b && !["main", "develop", branch].includes(b));
  const cleanup = [...new Set([...gone, ...merged])].filter((b) => b !== branch);
  if (cleanup.length) out.push("", `Local branches that can be deleted (merged or remote gone): ${cleanup.join(", ")}`);

  process.stdout.write(`${out.join("\n")}\n`);
}

try {
  main();
} catch (err) {
  process.stderr.write(`github:status: ${err.message}\n`);
  process.exitCode = 1;
}
