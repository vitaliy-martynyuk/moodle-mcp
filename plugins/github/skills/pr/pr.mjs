#!/usr/bin/env node
// /github:pr: push the current branch through the gate and open (or update) its PR into develop.
//   node plugins/github/skills/pr/pr.mjs --title "<conventional title>" --body-file <file> [--draft]
// Never merges. The push runs the pre-push hook (full /tooling:verify); if it fails, nothing is pushed.
import { readFileSync } from "node:fs";
import { checkMessage } from "../../../../scripts/gate/commit-msg.mjs";
import { currentBranch, ensureBody, gh, ghJson, git, gitAuthed, PROTECTED } from "../../lib/github.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function main() {
  const title = arg("--title");
  const bodyFile = arg("--body-file");
  const draft = process.argv.includes("--draft");
  if (!title || !bodyFile) throw new Error('usage: pr.mjs --title "feat: …" --body-file <file> [--draft]');
  const titleProblems = checkMessage(title);
  if (titleProblems.length)
    throw new Error(`PR title must be a Conventional Commit header: ${titleProblems.join("; ")}`);
  const body = ensureBody(readFileSync(bodyFile, "utf8"));

  const branch = currentBranch();
  if (PROTECTED.includes(branch) || branch === "HEAD")
    throw new Error(`can't open a PR from "${branch}". Use /github:start first`);
  if (git(["status", "--porcelain", "--untracked-files=all"])) {
    throw new Error(
      "uncommitted or untracked changes: commit them first (the push gate checks exactly what is pushed)",
    );
  }
  const ahead = Number(git(["rev-list", "--count", "origin/develop..HEAD"]) || 0);
  if (!ahead) throw new Error("no commits ahead of origin/develop: nothing to open a PR for");

  process.stdout.write(`Pushing ${branch} (pre-push gate runs the full verification)…\n`);
  const push = gitAuthed(["push", "-u", "origin", branch], "write", { stdio: "inherit" });
  if (push.status !== 0) {
    throw new Error(
      "push failed. See above: either the pre-push gate reported FAIL (fix, commit, retry) or GitHub rejected it " +
        "(e.g. the write token lacks a permission such as Workflows for .github/workflows changes)",
    );
  }

  const existing = ghJson(
    ["pr", "list", "--head", branch, "--state", "open", "--json", "number,url,baseRefName"],
    "read",
  );
  let url;
  if (existing?.length) {
    const pr = existing[0];
    if (pr.baseRefName !== "develop")
      throw new Error(`existing PR #${pr.number} targets ${pr.baseRefName}, expected develop`);
    gh(["pr", "edit", String(pr.number), "--title", title, "--body-file", "-"], "write", { input: body });
    url = pr.url;
    process.stdout.write(`Updated PR #${pr.number}: ${url}\n`);
  } else {
    const args = ["pr", "create", "--base", "develop", "--head", branch, "--title", title, "--body-file", "-"];
    if (draft) args.push("--draft");
    url = gh(args, "write", { input: body }).trim().split("\n").pop();
    process.stdout.write(`Opened PR: ${url}\n`);
  }
  process.stdout.write("Not merged: merging is done by the user (or /github:merge when the user asks).\n");
}

try {
  main();
} catch (err) {
  process.stderr.write(`github:pr: ${err.message}\n`);
  process.exitCode = 1;
}
