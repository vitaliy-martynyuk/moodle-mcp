// Shared helpers for the /github:* skill scripts. Run them from the repo (never from the plugin cache).
// Tokens come from secrets.yaml (github.readToken / github.writeToken). Each token is passed to a single
// gh/git process through its environment and is never printed or stored.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

export const PROTECTED = ["main", "develop"];
export const BRANCH_TYPES = ["feature", "fix", "chore", "docs", "refactor", "test", "ci"];
export const ATTRIBUTION = "🤖 Generated with [Claude Code](https://claude.com/claude-code)";

export function repoRoot() {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
}

export function git(args, opts = {}) {
  return execFileSync("git", args, { cwd: repoRoot(), encoding: "utf8", ...opts }).trim();
}

/** github.readToken / github.writeToken from secrets.yaml. Throws a clear error, never the value. */
export function token(kind) {
  const key = kind === "write" ? "writeToken" : "readToken";
  const file = path.join(repoRoot(), "secrets.yaml");
  if (!existsSync(file))
    throw new Error("secrets.yaml is missing: run /tooling:sync-secrets and fill in the github tokens");
  const value = parse(readFileSync(file, "utf8"))?.github?.[key];
  if (!value) throw new Error(`github.${key} is empty in secrets.yaml`);
  return String(value);
}

/** git with the token as a one-off Authorization header (no credential storage, no URL token). */
export function gitAuthed(args, kind, opts = {}) {
  const basic = Buffer.from(`x-access-token:${token(kind)}`).toString("base64");
  return spawnSync("git", args, {
    cwd: repoRoot(),
    encoding: "utf8",
    stdio: opts.stdio ?? "pipe",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    },
  });
}

/** gh CLI with GH_TOKEN for this call only. Returns stdout; throws with gh's message on failure. */
export function gh(args, kind = "read", { input } = {}) {
  const r = spawnSync("gh", args, {
    cwd: repoRoot(),
    encoding: "utf8",
    input,
    env: { ...process.env, GH_TOKEN: token(kind), GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw new Error(`gh is not available: ${r.error.message}`);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `gh ${args[0]} failed`).trim());
  return r.stdout;
}

export const ghJson = (args, kind = "read") => JSON.parse(gh(args, kind) || "null");

/** "owner/repo" of origin. */
export function repoSlug() {
  const url = git(["remote", "get-url", "origin"]);
  const m = url.match(/github\.com[:/](.+?)(?:\.git)?$/);
  if (!m) throw new Error(`origin is not a GitHub remote: ${url}`);
  return m[1];
}

export function currentBranch() {
  return git(["rev-parse", "--abbrev-ref", "HEAD"]);
}

export function ensureBody(body) {
  const trimmed = body.trimEnd();
  return trimmed.includes(ATTRIBUTION) ? `${trimmed}\n` : `${trimmed}\n\n${ATTRIBUTION}\n`;
}

// ---------- pure rules (unit-tested) ----------

/**
 * CI state for a commit, as [{ name, state }] with state SUCCESS / FAILURE / IN_PROGRESS / PENDING / …
 * Uses the Actions runs API + commit statuses: the Checks API (and gh's statusCheckRollup) isn't available to
 * fine-grained personal access tokens.
 */
export function ciChecks(sha) {
  const slug = repoSlug();
  const runs = ghJson(["api", `repos/${slug}/actions/runs?head_sha=${sha}&per_page=50`], "read")?.workflow_runs ?? [];
  const statuses = ghJson(["api", `repos/${slug}/commits/${sha}/status`], "read")?.statuses ?? [];
  return summarizeChecks(runs, statuses);
}

/** Pure: latest run per workflow (API lists newest first) + commit statuses → [{ name, state }]. */
export function summarizeChecks(runs, statuses = []) {
  const seen = new Set();
  const checks = [];
  for (const r of runs) {
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    const state = r.status === "completed" ? String(r.conclusion ?? "unknown") : String(r.status ?? "unknown");
    checks.push({ name: r.name, state: state.toUpperCase() });
  }
  for (const s of statuses) checks.push({ name: s.context, state: String(s.state).toUpperCase() });
  return checks;
}

/**
 * Can this PR be merged under the project's flow? `pr` = gh pr view --json fields, `checks` = ciChecks(headRefOid).
 * Returns { ok: boolean, problems: string[] }.
 */
export function mergeEligibility(pr, checks = []) {
  const problems = [];
  if (pr.state !== "OPEN") problems.push(`PR is ${pr.state.toLowerCase()}`);
  if (pr.isDraft) problems.push("PR is a draft");
  if (pr.baseRefName === "main" && pr.headRefName !== "develop") problems.push("only develop may be merged into main");
  if (!["develop", "main"].includes(pr.baseRefName)) problems.push(`unexpected base branch "${pr.baseRefName}"`);
  if (pr.headRefName === "main") problems.push("main is never merged into another branch");
  if (pr.mergeable === "CONFLICTING") problems.push("merge conflicts: rebase or merge the base branch first");
  else if (pr.mergeable !== "MERGEABLE") problems.push(`GitHub hasn't confirmed it's mergeable yet (${pr.mergeable})`);
  if (!checks.length) problems.push("no CI checks reported: CI must pass before merging");
  for (const c of checks) {
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.state)) continue;
    problems.push(`check "${c.name}" is ${c.state.toLowerCase()}`);
  }
  return { ok: problems.length === 0, problems };
}

/** Parses "Merge pull request #12 from owner/feature/x" (+ PR title as body) into { number, branch, title }. */
export function parseMergeCommit(subject, body = "") {
  const m = subject.match(/^Merge pull request #(\d+) from [^/]+\/(.+)$/);
  if (!m) return null;
  return {
    number: Number(m[1]),
    branch: m[2],
    title:
      body
        .split(/\r?\n/)
        .find((l) => l.trim())
        ?.trim() ?? "",
  };
}

/** Suggests the next version from Conventional-Commit-style PR titles. */
export function suggestVersion(current, titles) {
  const [maj, min, pat] = current.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const breaking = titles.some((t) => /^[a-z]+(\([^)]*\))?!:/.test(t) || /BREAKING CHANGE/.test(t));
  const feat = titles.some((t) => /^feat(\([^)]*\))?!?:/.test(t));
  if (breaking) return maj === 0 ? `0.${min + 1}.0` : `${maj + 1}.0.0`; // pre-1.0: breaking bumps minor
  if (feat) return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

/** Groups PR titles into release-note sections by Conventional Commit type. */
export function releaseNotes(prs) {
  const sections = [
    ["Features", /^feat/],
    ["Fixes", /^fix/],
    ["Docs", /^docs/],
    ["Other", /./],
  ];
  const used = new Set();
  const out = [];
  const listed = prs.filter((p) => !isReleaseBump(p.title)); // the version bump itself isn't a change worth listing
  for (const [heading, re] of sections) {
    const items = listed.filter((p) => !used.has(p.number) && re.test(p.title));
    if (!items.length) continue;
    for (const p of items) used.add(p.number);
    out.push(`### ${heading}`, ...items.map((p) => `- ${p.title} (#${p.number})`), "");
  }
  return out.join("\n").trim();
}

// ---------- versioning (unit-tested) ----------

export const isReleaseBump = (title) => /^chore\(release\): v\d+\.\d+\.\d+$/.test(title);
export const bumpBranch = (version) => `chore/release-v${version}`;
export const bumpTitle = (version) => `chore(release): v${version}`;

/** True if `next` is a valid X.Y.Z strictly greater than `current`. */
export function isNewerVersion(current, next) {
  if (!/^\d+\.\d+\.\d+$/.test(next)) return false;
  const a = current.split(".").map(Number);
  const b = next.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (b[i] !== a[i]) return b[i] > a[i];
  return false;
}

/** Sets the version in package.json text, keeping its 2-space formatting. */
export function setPackageVersion(text, version) {
  const json = JSON.parse(text);
  json.version = version;
  return `${JSON.stringify(json, null, 2)}\n`;
}

/** Sets the root project's version in package-lock.json text (top level and packages[""]). */
export function setLockVersion(text, version) {
  const json = JSON.parse(text);
  json.version = version;
  if (json.packages?.[""]) json.packages[""].version = version;
  return `${JSON.stringify(json, null, 2)}\n`;
}
