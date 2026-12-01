#!/usr/bin/env node
// /github:release: prepare a release. Never merges, never tags.
//   node plugins/github/skills/release/release.mjs                      # draft: unreleased PRs, notes, versions
//   node plugins/github/skills/release/release.mjs --bump X.Y.Z         # PR into develop: package.json → X.Y.Z
//   node plugins/github/skills/release/release.mjs --create --title "release: vX.Y.Z" --body-file <file>
// A release always contains its version bump: --create refuses until develop's package.json is X.Y.Z.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  bumpBranch,
  bumpTitle,
  currentBranch,
  ensureBody,
  gh,
  ghJson,
  git,
  gitAuthed,
  isNewerVersion,
  parseMergeCommit,
  releaseNotes,
  repoRoot,
  setLockVersion,
  setPackageVersion,
  suggestVersion,
} from "../../lib/github.mjs";

const CO_AUTHOR = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const versionOn = (ref) => JSON.parse(git(["show", `${ref}:package.json`])).version;

function fetchAndCollect() {
  const f = gitAuthed(["fetch", "--prune", "origin"], "read");
  if (f.status !== 0) throw new Error(`git fetch failed: ${f.stderr.trim()}`);
  const log = git(["log", "--first-parent", "--format=%H%x00%s%x00%b%x01", "origin/main..origin/develop"]);
  const prs = [];
  const direct = [];
  for (const entry of log.split("\x01")) {
    const [sha, subject, body] = entry.replace(/^\s+/, "").split("\0");
    if (!sha) continue;
    const pr = parseMergeCommit(subject, body);
    if (pr) prs.push(pr);
    else direct.push(`${sha.slice(0, 8)} ${subject}`);
  }
  return {
    prs: prs.reverse(),
    direct,
    released: versionOn("origin/main"),
    onDevelop: versionOn("origin/develop"),
  };
}

function draft({ prs, direct, released, onDevelop }) {
  if (!prs.length && !direct.length) {
    process.stdout.write("Nothing to release: origin/develop has no changes that aren't on origin/main.\n");
    return;
  }
  const next = suggestVersion(
    released,
    prs.map((p) => p.title),
  );
  const bumped = isNewerVersion(released, onDevelop);
  process.stdout.write(
    [
      `Unreleased on develop: ${prs.length} PR(s)${direct.length ? `, ${direct.length} commit(s) not via PR` : ""}`,
      `Released (main): ${released}   develop: ${onDevelop}   suggested next: ${next}`,
      bumped
        ? `Version bump done: develop is at ${onDevelop}. Next: --create --title "release: v${onDevelop}"`
        : `Version bump needed first: release.mjs --bump ${next} (opens a PR into develop for the user to merge)`,
      "",
      "Draft release notes:",
      releaseNotes(prs) || "(no PRs)",
      ...(direct.length ? ["", "Commits not via PR (investigate):", ...direct.map((d) => `- ${d}`)] : []),
      "",
    ].join("\n"),
  );
}

function bump(version, { released, onDevelop }) {
  if (!isNewerVersion(released, version))
    throw new Error(`${version} must be X.Y.Z and newer than released ${released}`);
  if (onDevelop === version) throw new Error(`develop is already at ${version}: nothing to bump`);
  if (git(["status", "--porcelain", "--untracked-files=all"])) throw new Error("commit or stash your changes first");
  const branch = bumpBranch(version);
  if (git(["branch", "--list", branch])) throw new Error(`branch ${branch} already exists locally`);

  const back = currentBranch();
  const root = repoRoot();
  git(["switch", "-c", branch, "origin/develop"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    for (const [file, set] of [
      ["package.json", setPackageVersion],
      ["package-lock.json", setLockVersion],
    ]) {
      const p = path.join(root, file);
      writeFileSync(p, set(readFileSync(p, "utf8"), version));
    }
    git(["add", "package.json", "package-lock.json"]);
    const commit = spawnSync("git", ["commit", "-q", "-m", bumpTitle(version), "-m", CO_AUTHOR], {
      cwd: root,
      stdio: "inherit",
    });
    if (commit.status !== 0) throw new Error("commit rejected by the pre-commit gate (see above)");
    const push = gitAuthed(["push", "-u", "origin", branch], "write", { stdio: "inherit" });
    if (push.status !== 0) throw new Error("push failed (pre-push gate or GitHub, see above)");
    const body = ensureBody(
      `## Summary\n- Bump the version to **${version}** (released: ${released}) in \`package.json\` and \`package-lock.json\`.\n` +
        `- Part of the v${version} release: merge this into develop before the release PR \`develop → main\`.\n`,
    );
    const url = gh(
      ["pr", "create", "--base", "develop", "--head", branch, "--title", bumpTitle(version), "--body-file", "-"],
      "write",
      {
        input: body,
      },
    )
      .trim()
      .split("\n")
      .pop();
    process.stdout.write(`Opened version bump PR: ${url}\nNot merged: the user merges it, then run --create.\n`);
  } finally {
    git(["switch", back], { stdio: ["ignore", "pipe", "pipe"] });
  }
}

function create(state) {
  const title = arg("--title");
  const bodyFile = arg("--body-file");
  if (!title || !bodyFile) throw new Error('usage: release.mjs --create --title "release: vX.Y.Z" --body-file <file>');
  if (!state.prs.length && !state.direct.length) throw new Error("nothing to release");
  if (!isNewerVersion(state.released, state.onDevelop)) {
    throw new Error(
      `develop's package.json is still ${state.onDevelop} (released: ${state.released}). ` +
        "Every release includes its version bump: run --bump X.Y.Z, have the user merge that PR, then --create.",
    );
  }
  if (title !== `release: v${state.onDevelop}`)
    throw new Error(`title must be "release: v${state.onDevelop}" to match develop's version`);
  const body = ensureBody(readFileSync(bodyFile, "utf8"));
  const open = ghJson(
    ["pr", "list", "--base", "main", "--head", "develop", "--state", "open", "--json", "number,url"],
    "read",
  );
  if (open?.length) {
    gh(["pr", "edit", String(open[0].number), "--title", title, "--body-file", "-"], "write", { input: body });
    process.stdout.write(`Updated release PR #${open[0].number}: ${open[0].url}\n`);
  } else {
    const url = gh(
      ["pr", "create", "--base", "main", "--head", "develop", "--title", title, "--body-file", "-"],
      "write",
      {
        input: body,
      },
    )
      .trim()
      .split("\n")
      .pop();
    process.stdout.write(`Opened release PR: ${url}\n`);
  }
  process.stdout.write("Not merged, not tagged: the user merges. Tags/GitHub Releases only when asked.\n");
}

try {
  const state = fetchAndCollect();
  const version = arg("--bump");
  if (process.argv.includes("--bump")) {
    if (!version) throw new Error("usage: release.mjs --bump X.Y.Z");
    bump(version, state);
  } else if (process.argv.includes("--create")) create(state);
  else draft(state);
} catch (err) {
  process.stderr.write(`github:release: ${err.message}\n`);
  process.exitCode = 1;
}
