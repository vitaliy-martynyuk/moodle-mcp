#!/usr/bin/env node
// /github:release: prepare a release PR develop → main. Never merges, never tags.
//   node plugins/github/skills/release/release.mjs                    # draft: unreleased PRs, notes, version
//   node plugins/github/skills/release/release.mjs --create --title "release: v0.2.0" --body-file <file>
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ensureBody,
  gh,
  ghJson,
  git,
  gitAuthed,
  parseMergeCommit,
  releaseNotes,
  repoRoot,
  suggestVersion,
} from "../../lib/github.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function unreleased() {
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
  return { prs: prs.reverse(), direct };
}

function main() {
  const version = JSON.parse(readFileSync(path.join(repoRoot(), "package.json"), "utf8")).version;
  const { prs, direct } = unreleased();

  if (!process.argv.includes("--create")) {
    if (!prs.length && !direct.length) {
      process.stdout.write("Nothing to release: origin/develop has no changes that aren't on origin/main.\n");
      return;
    }
    const next = suggestVersion(
      version,
      prs.map((p) => p.title),
    );
    process.stdout.write(
      [
        `Unreleased on develop: ${prs.length} PR(s)${direct.length ? `, ${direct.length} commit(s) not via PR` : ""}`,
        `Current version: ${version} → suggested: ${next}`,
        "",
        "Draft release notes:",
        releaseNotes(prs) || "(no PRs)",
        ...(direct.length ? ["", "Commits not via PR (investigate):", ...direct.map((d) => `- ${d}`)] : []),
        "",
      ].join("\n"),
    );
    return;
  }

  const title = arg("--title");
  const bodyFile = arg("--body-file");
  if (!title || !bodyFile) throw new Error('usage: release.mjs --create --title "release: vX.Y.Z" --body-file <file>');
  if (!prs.length && !direct.length) throw new Error("nothing to release");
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
  main();
} catch (err) {
  process.stderr.write(`github:release: ${err.message}\n`);
  process.exitCode = 1;
}
