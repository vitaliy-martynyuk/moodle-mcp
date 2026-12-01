#!/usr/bin/env node
// The push gate's checks. Runs every step (continues after failures), prints a summary.
// Used by /tooling:verify, the git hooks (scripts/gate/) and CI (.github/workflows/verify.yml).
//
//   node plugins/tooling/skills/verify/verify.mjs [--only s1,s2] [--skip s] [--commits A..B]
//
// Steps: secrets-safety, secret-scan, lint, format, typecheck, test, build, manifest, plugins,
//        secrets-schema, commits.
// Exit code: 0 = all pass (warnings allowed), 1 = at least one step failed, 2 = usage error.
// Read-only apart from the build output in dist/: it never regenerates or rewrites tracked files.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const isWin = process.platform === "win32";
// biome-ignore lint/suspicious/noControlCharactersInRegex: matches ANSI colour escapes (ESC [ … m) in CLI output
const ANSI = /\x1b\[[0-9;]*m/g;

function findRepoRoot() {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(path.join(dir, ".git")) && existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("not inside the repo (no .git + package.json found)");
    dir = parent;
  }
}

function run(cmd, args, cwd) {
  // On Windows npx/claude are .cmd shims and need a shell. Pass one command string (our args are fixed, never user input).
  const r = isWin
    ? spawnSync([cmd, ...args].join(" "), { cwd, encoding: "utf8", shell: true, maxBuffer: 64 * 1024 * 1024 })
    : spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(ANSI, "");
  return { status: r.error ? -1 : r.status, out, error: r.error };
}

const tail = (text, n = 25) => text.trim().split(/\r?\n/).slice(-n).join("\n");

/** Each step returns { status: "pass" | "warn" | "fail" | "skip", note, detail? }. */
const STEPS = {
  "secrets-safety": (root) => {
    // secrets.yaml must be untracked, unstaged, and still gitignored.
    const tracked = run("git", ["ls-files", "--", "secrets.yaml"], root).out.trim();
    const staged = run("git", ["diff", "--cached", "--name-only"], root)
      .out.split(/\r?\n/)
      .filter((f) => /(^|\/)secrets(\.[^/]*)?\.yaml$/.test(f) && !f.includes("secrets.schema.yaml"));
    const ignored = run("git", ["check-ignore", "-q", "secrets.yaml"], root).status === 0;
    if (tracked)
      return {
        status: "fail",
        note: "secrets.yaml is TRACKED by git: remove it from the index (git rm --cached secrets.yaml)",
      };
    if (staged.length) return { status: "fail", note: `secrets file staged: ${staged.join(", ")}` };
    if (!ignored) return { status: "fail", note: "secrets.yaml is not gitignored" };
    return { status: "pass", note: "secrets.yaml untracked, unstaged, ignored" };
  },

  "secret-scan": (root) => {
    // Tracked files: known token formats + the literal values from secrets.yaml (file:line only, never values).
    const r = run("node", ["scripts/gate/secret-scan.mjs"], root);
    if (r.status === 0) return { status: "pass", note: "no secrets in tracked files" };
    return { status: "fail", note: "possible secrets in tracked files", detail: tail(r.out, 30) };
  },

  lint: (root) => {
    const r = run("npx", ["biome", "lint", "."], root);
    return r.status === 0
      ? { status: "pass", note: "biome lint clean" }
      : { status: "fail", note: "lint errors (npx biome lint .)", detail: tail(r.out, 40) };
  },

  format: (root) => {
    // Formatting + import order, without lint rules (those are the lint step).
    const r = run("npx", ["biome", "check", "--linter-enabled=false", "."], root);
    return r.status === 0
      ? { status: "pass", note: "formatted" }
      : { status: "fail", note: "not formatted: run npx biome check --write .", detail: tail(r.out, 30) };
  },

  typecheck: (root) => {
    const r = run("npx", ["tsc", "--noEmit"], root);
    return r.status === 0
      ? { status: "pass", note: "no type errors" }
      : { status: "fail", note: "type errors", detail: tail(r.out) };
  },

  test: (root) => {
    const r = run("npx", ["vitest", "run"], root);
    const summary = r.out.match(/Tests\s+([^\n]+)/)?.[1]?.trim() ?? "";
    return r.status === 0
      ? { status: "pass", note: summary || "passed" }
      : { status: "fail", note: summary || "tests failed", detail: tail(r.out, 40) };
  },

  build: (root) => {
    const r = run("npx", ["tsup"], root);
    return r.status === 0
      ? { status: "pass", note: "dist/ built" }
      : { status: "fail", note: "build failed", detail: tail(r.out) };
  },

  manifest: (root) => {
    // Compare the committed tools.manifest.json with what the current source would generate.
    const r = run("npx", ["tsx", "src/index.ts", "manifest"], root);
    if (r.status !== 0) return { status: "fail", note: "could not generate the manifest", detail: tail(r.out) };
    const file = path.join(root, "tools.manifest.json");
    if (!existsSync(file)) return { status: "fail", note: "tools.manifest.json missing: run npm run manifest" };
    const norm = (s) => JSON.stringify(JSON.parse(s));
    let generated;
    try {
      generated = norm(r.out.slice(r.out.indexOf("{")));
    } catch {
      return { status: "fail", note: "manifest output was not JSON", detail: tail(r.out) };
    }
    return generated === norm(readFileSync(file, "utf8"))
      ? { status: "pass", note: "tools.manifest.json up to date" }
      : { status: "fail", note: "tools.manifest.json is stale: run npm run manifest and commit it" };
  },

  plugins: (root) => {
    const probe = run("claude", ["--version"], root);
    if (probe.status !== 0) return { status: "skip", note: "claude CLI not on PATH" };
    const r = run("claude", ["plugin", "validate", "./"], root);
    if (r.status !== 0) return { status: "fail", note: "marketplace/plugin validation failed", detail: tail(r.out) };
    return { status: "pass", note: /warning/i.test(r.out) ? "valid (with warnings)" : "valid" };
  },

  "secrets-schema": (root) => {
    // Local secrets.yaml vs the committed schema. Outdated is a warning: it's per-developer state, not code.
    const r = run("node", ["plugins/tooling/skills/sync-secrets/sync.mjs", "--check"], root);
    if (r.status === 0) return { status: "pass", note: "secrets.yaml matches the schema" };
    if (r.status === 1)
      return {
        status: "warn",
        note: "secrets.yaml is missing fields: run /tooling:sync-secrets",
        detail: tail(r.out, 5),
      };
    return { status: "fail", note: "sync-secrets --check errored", detail: tail(r.out, 5) };
  },

  commits: (root, ctx) => {
    // Commits that are about to be pushed: Conventional Commits messages + no secrets in any added line.
    // Range: --commits A..B (pre-push, CI), else origin/develop..HEAD when it exists.
    let range = ctx.commits;
    if (!range) {
      const hasDevelop = run("git", ["rev-parse", "--verify", "--quiet", "origin/develop"], root).status === 0;
      if (!hasDevelop) return { status: "skip", note: "no --commits range and no origin/develop" };
      range = "origin/develop..HEAD";
    }
    const count = Number(run("git", ["rev-list", "--count", "--no-merges", range], root).out.trim() || 0);
    if (!count) return { status: "pass", note: `no new commits in ${range}` };
    const msg = run("node", ["scripts/gate/commit-msg.mjs", "--range", range], root);
    const scan = run("node", ["scripts/gate/secret-scan.mjs", "--range", range], root);
    const problems = [msg.status !== 0 && "commit messages", scan.status !== 0 && "secrets in commits"].filter(Boolean);
    if (!problems.length) return { status: "pass", note: `${count} commit(s): messages OK, no secrets` };
    return {
      status: "fail",
      note: `${problems.join(" + ")} (${range})`,
      detail: tail([msg.status !== 0 ? msg.out : "", scan.status !== 0 ? scan.out : ""].join("\n"), 40),
    };
  },
};

function parseList(flag, args) {
  const i = args.indexOf(flag);
  if (i === -1) return null;
  const v = args[i + 1];
  if (!v) throw new Error(`${flag} needs a comma-separated list of steps`);
  const list = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const bad = list.filter((s) => !(s in STEPS));
  if (bad.length) throw new Error(`unknown step(s): ${bad.join(", ")}. Steps: ${Object.keys(STEPS).join(", ")}`);
  return list;
}

function main() {
  const args = process.argv.slice(2);
  const only = parseList("--only", args);
  const skip = parseList("--skip", args) ?? [];
  const ci = args.indexOf("--commits");
  if (ci !== -1 && !args[ci + 1]) throw new Error("--commits needs a range A..B");
  const ctx = { commits: ci === -1 ? null : args[ci + 1] };
  const root = findRepoRoot();
  const names = Object.keys(STEPS).filter((s) => (!only || only.includes(s)) && !skip.includes(s));

  const icon = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };
  const results = [];
  for (const name of names) {
    const t0 = Date.now();
    let res;
    try {
      res = STEPS[name](root, ctx);
    } catch (err) {
      res = { status: "fail", note: `crashed: ${err.message}` };
    }
    results.push({ name, ...res, secs: ((Date.now() - t0) / 1000).toFixed(1) });
    process.stdout.write(`${icon[res.status]}  ${name.padEnd(15)} ${res.note}  (${results.at(-1).secs}s)\n`);
  }

  const failed = results.filter((r) => r.status === "fail");
  for (const r of results.filter((x) => x.detail && x.status !== "pass")) {
    process.stdout.write(`\n--- ${r.name} ---\n${r.detail}\n`);
  }
  const warned = results.filter((r) => r.status === "warn").length;
  process.stdout.write(
    `\n${failed.length ? `FAILED: ${failed.map((r) => r.name).join(", ")}` : "ALL CHECKS PASSED"}${warned ? ` (${warned} warning${warned > 1 ? "s" : ""})` : ""}\n`,
  );
  if (failed.length) process.exitCode = 1;
}

try {
  main();
} catch (err) {
  process.stderr.write(`verify: ${err.message}\n`);
  process.exitCode = 2;
}
