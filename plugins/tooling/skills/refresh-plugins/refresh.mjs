#!/usr/bin/env node
// Re-copies the project-local plugins into Claude Code's plugin cache so edits take effect.
//
//   node plugins/tooling/skills/refresh-plugins/refresh.mjs [plugin ...]
//
// Why reinstall instead of `claude plugin update`: the cache is keyed by the git commit, so with
// uncommitted edits (same HEAD) `update` reports "already at the latest version" and keeps the stale
// copy. Uninstall + install always re-copies the working tree and leaves .claude/settings.json as-is.
// Plugins and the marketplace name come from .claude-plugin/marketplace.json (nothing hardcoded).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// biome-ignore lint/suspicious/noControlCharactersInRegex: matches ANSI colour escapes (ESC [ … m) in CLI output
const ANSI = /\x1b\[[0-9;]*m/g;

function findRepoRoot() {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(path.join(dir, ".claude-plugin", "marketplace.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("no .claude-plugin/marketplace.json found above the current directory");
    dir = parent;
  }
}

/** Runs the claude CLI; returns { ok, out } with the last meaningful output line. */
function claude(args, cwd) {
  const r =
    process.platform === "win32"
      ? spawnSync(["claude", ...args].join(" "), { cwd, encoding: "utf8", shell: true }) // .cmd shim needs a shell; args are fixed
      : spawnSync("claude", args, { cwd, encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`
    .split(/\r?\n/)
    .map((l) => l.replace(ANSI, "").trim())
    .filter(Boolean);
  return { ok: r.status === 0, out: out.at(-1) ?? "", error: r.error };
}

function installedVersion(key, root) {
  const file = path.join(
    process.env.USERPROFILE ?? process.env.HOME ?? "",
    ".claude",
    "plugins",
    "installed_plugins.json",
  );
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    const entries = (j.plugins ?? j)[key] ?? [];
    const mine = entries.find((e) => e.scope === "project" && path.resolve(e.projectPath ?? "") === path.resolve(root));
    return mine?.version ?? null;
  } catch {
    return null;
  }
}

function main() {
  const root = findRepoRoot();
  const market = JSON.parse(readFileSync(path.join(root, ".claude-plugin", "marketplace.json"), "utf8"));
  const wanted = process.argv.slice(2);
  const plugins = market.plugins.map((p) => p.name).filter((n) => !wanted.length || wanted.includes(n));
  const unknown = wanted.filter((w) => !market.plugins.some((p) => p.name === w));
  if (unknown.length) throw new Error(`not in marketplace.json: ${unknown.join(", ")}`);

  const probe = claude(["--version"], root);
  if (probe.error || !probe.ok) throw new Error("the `claude` CLI is not available on PATH");

  const lines = [];
  const mu = claude(["plugin", "marketplace", "update", market.name], root);
  lines.push(`marketplace ${market.name}: ${mu.ok ? "updated" : `FAILED: ${mu.out}`}`);
  if (!mu.ok) {
    process.stdout.write(`${lines.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }

  let failed = 0;
  for (const name of plugins) {
    const key = `${name}@${market.name}`;
    const before = installedVersion(key, root);
    if (before) {
      const un = claude(["plugin", "uninstall", key, "--scope", "project"], root);
      if (!un.ok) {
        lines.push(`${key}: FAILED to uninstall: ${un.out}`);
        failed++;
        continue;
      }
    }
    const inst = claude(["plugin", "install", key, "--scope", "project"], root);
    const after = installedVersion(key, root);
    if (inst.ok) lines.push(`${key}: ${before ? "reinstalled" : "installed"} (${after ?? "?"})`);
    else {
      lines.push(`${key}: FAILED to install: ${inst.out}`);
      failed++;
    }
  }
  lines.push(
    failed
      ? `${failed} plugin(s) failed.`
      : "Done. Run /reload-plugins (or restart the session) to load the new copies.",
  );
  process.stdout.write(`${lines.join("\n")}\n`);
  if (failed) process.exitCode = 1;
}

try {
  main();
} catch (err) {
  process.stderr.write(`refresh-plugins: ${err.message}\n`);
  process.exitCode = 2;
}
