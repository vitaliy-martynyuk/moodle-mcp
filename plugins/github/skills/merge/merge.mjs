#!/usr/bin/env node
// /github:merge: merge ONE pull request, only on the user's explicit request.
//   node plugins/github/skills/merge/merge.mjs <PR number>
// Safeguards: the skill can only be invoked by the user (disable-model-invocation); the Claude Code guard only lets
// Claude run this script for a PR the user requested by typing /github:merge <PR#> (single-use merge ticket);
// and the script refuses unless the PR satisfies the flow (CI green, mergeable, not draft, feature→develop or
// develop→main). Merge commit, never squash or rebase.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { ciChecks, currentBranch, gh, ghJson, git, gitAuthed, mergeEligibility, repoSlug } from "../../lib/github.mjs";

function main() {
  const n = (process.argv[2] ?? "").replace(/^#/, "");
  if (!/^\d+$/.test(n)) throw new Error("usage: merge.mjs <PR number>");
  const pr = ghJson(
    ["pr", "view", n, "--json", "number,title,state,isDraft,baseRefName,headRefName,headRefOid,mergeable,url"],
    "read",
  );
  const e = mergeEligibility(pr, ciChecks(pr.headRefOid));
  if (!e.ok) throw new Error(`PR #${n} can't be merged under the project flow:\n  - ${e.problems.join("\n  - ")}`);

  const slug = repoSlug();
  gh(["api", "-X", "PUT", `repos/${slug}/pulls/${n}/merge`, "-f", "merge_method=merge"], "write");
  process.stdout.write(`Merged #${n} "${pr.title}" (${pr.headRefName} → ${pr.baseRefName}): ${pr.url}\n`);

  // The user's merge ticket for this PR is single-use.
  const ticket = path.join(git(["rev-parse", "--absolute-git-dir"]), "claude-merge-tickets", n);
  if (existsSync(ticket)) rmSync(ticket);

  // Feature branches are deleted after merging into develop; develop itself is never deleted.
  if (pr.baseRefName === "develop" && pr.headRefName !== "develop") {
    try {
      gh(["api", "-X", "DELETE", `repos/${slug}/git/refs/heads/${pr.headRefName}`], "write");
      process.stdout.write(`Deleted remote branch ${pr.headRefName}.\n`);
    } catch (err) {
      process.stdout.write(`note: remote branch not deleted (${err.message.split("\n")[0]})\n`);
    }
  }

  // Sync local: fetch, fast-forward the base branch, drop the merged local branch if it's not checked out.
  gitAuthed(["fetch", "--prune", "origin"], "read");
  const here = currentBranch();
  if (here === pr.baseRefName) {
    const ff = gitAuthed(["merge", "--ff-only", `origin/${pr.baseRefName}`], "read");
    if (ff.status === 0) process.stdout.write(`Fast-forwarded local ${pr.baseRefName}.\n`);
  } else {
    gitAuthed(["fetch", "origin", `${pr.baseRefName}:${pr.baseRefName}`], "read");
  }
  if (pr.baseRefName === "develop" && here !== pr.headRefName && git(["branch", "--list", pr.headRefName])) {
    try {
      git(["branch", "-d", pr.headRefName], { stdio: ["ignore", "pipe", "pipe"] });
      process.stdout.write(`Deleted local branch ${pr.headRefName}.\n`);
    } catch {
      process.stdout.write(`note: local branch ${pr.headRefName} kept (not fully merged locally)\n`);
    }
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`github:merge: ${err.message}\n`);
  process.exitCode = 1;
}
