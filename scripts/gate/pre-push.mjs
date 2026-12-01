#!/usr/bin/env node
// git pre-push hook (via .githooks/pre-push). The authoritative local gate: nothing is pushed unless
// every check passes on exactly the commit being pushed.
//   1. No pushes to main/develop (they only change through PRs merged on GitHub).
//   2. Only the checked-out commit may be pushed, from a clean working tree, so the checked state == the pushed state.
//   3. Full /tooling:verify, including commit messages + secret scan of every commit being pushed.
// Deleting a remote feature branch is allowed (nothing new is pushed).
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const PROTECTED = new Set(["refs/heads/main", "refs/heads/develop"]);
const ZERO = /^0+$/;
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const fail = (msg) => {
  process.stderr.write(`\n✗ pre-push: ${msg}\n\n`);
  process.exit(1);
};

// stdin: "<local ref> <local sha> <remote ref> <remote sha>" per ref being pushed
const updates = readFileSync(0, "utf8")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => {
    const [localRef, localSha, remoteRef, remoteSha] = l.split(" ");
    return { localRef, localSha, remoteRef, remoteSha };
  });

for (const u of updates) {
  if (PROTECTED.has(u.remoteRef)) {
    fail(`pushing to ${u.remoteRef.replace("refs/heads/", "")} is not allowed. Open a pull request instead.`);
  }
}
const pushes = updates.filter((u) => !ZERO.test(u.localSha)); // deletions push nothing
if (!pushes.length) process.exit(0);

const head = git("rev-parse", "HEAD");
for (const u of pushes) {
  if (u.localSha !== head) {
    fail(
      `only the checked-out commit can be pushed (${u.localRef} is not HEAD). Check out that branch and push from there.`,
    );
  }
}
const dirty = git("status", "--porcelain", "--untracked-files=all");
if (dirty) {
  fail(
    "the working tree has uncommitted or untracked files. Commit or stash them, so the checks run on exactly what gets pushed:\n" +
      dirty
        .split("\n")
        .slice(0, 15)
        .map((l) => `  ${l}`)
        .join("\n"),
  );
}

// Range of commits that are new to the remote: from the remote tip if the branch exists, else from develop.
const u = pushes[0];
let base = ZERO.test(u.remoteSha) ? "" : u.remoteSha;
if (!base) {
  try {
    base = git("merge-base", "HEAD", "origin/develop");
  } catch {
    base = "";
  }
}
const range = base ? `${base}..${head}` : head;

process.stderr.write(
  `pre-push: full verification of ${head.slice(0, 12)} (commits ${range.replace(/[0-9a-f]{40}/g, (s) => s.slice(0, 8))})…\n`,
);
const r = spawnSync(
  process.execPath,
  [path.join(root, "plugins/tooling/skills/verify/verify.mjs"), "--commits", range],
  {
    cwd: root,
    stdio: "inherit",
  },
);
if (r.status !== 0) fail("verification failed (see above). Nothing was pushed.");
