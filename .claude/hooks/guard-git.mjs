#!/usr/bin/env node
// Claude Code PreToolUse hook (Bash / PowerShell / Write / Edit): enforces the dev flow for Claude itself,
// even where git hooks could be bypassed. Wired in .claude/settings.json.
//
//   deny  – push to main/develop (incl. delete / force / HEAD:main), skipping hooks (--no-verify, commit -n,
//           core.hooksPath overrides), merging PRs directly (gh pr merge, gh api …/merge), touching merge tickets,
//           and running the /github:merge script for a PR the user hasn't requested (no fresh merge ticket)
//   (no output) – everything else: normal permission rules apply
// Merge tickets are written by merge-ticket.mjs (UserPromptSubmit) only when the USER types "/github:merge <PR#>".
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TICKET_TTL_MS = 15 * 60 * 1000;
const TICKET_DIR_NAME = "claude-merge-tickets";

const PROTECTED = ["main", "develop"];
const protectedRef = new RegExp(`^\\+?(?:refs/heads/)?(?:${PROTECTED.join("|")})$`);

/**
 * Splits a shell command line into simple commands (on && || ; | and newlines OUTSIDE quotes) and tokens.
 * Quoted strings (even multi-line, e.g. commit messages) stay single tokens, so their text can't look like flags.
 * Heredoc bodies are dropped: they're data, not commands.
 */
export function commands(line) {
  const src = String(line).replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, "");
  const out = [];
  let cmd = [];
  let tok = "";
  let inTok = false;
  let quote = "";
  const endTok = () => {
    if (inTok) cmd.push(tok);
    tok = "";
    inTok = false;
  };
  const endCmd = () => {
    endTok();
    if (cmd.length) out.push(cmd);
    cmd = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && i + 1 < src.length) tok += src[++i];
      else tok += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inTok = true;
    } else if (c === "\\" && i + 1 < src.length) {
      tok += src[++i];
      inTok = true;
    } else if (c === "\n" || c === ";" || c === "|" || (c === "&" && src[i + 1] === "&")) {
      if (c === "&" || (c === "|" && src[i + 1] === "|")) i++;
      endCmd();
    } else if (/\s/.test(c)) {
      endTok();
    } else {
      tok += c;
      inTok = true;
    }
  }
  endCmd();
  return out;
}

/** Index of the git subcommand (skipping `git -c x=y`, `git -C dir`), or -1. */
function gitSub(tokens, name) {
  const g = tokens.findIndex((t) => t === "git" || t.endsWith("/git") || t.endsWith("\\git.exe"));
  if (g === -1) return -1;
  let i = g + 1;
  while (i < tokens.length && tokens[i].startsWith("-")) i += tokens[i] === "-c" || tokens[i] === "-C" ? 2 : 1;
  return tokens[i] === name ? i : -1;
}

/**
 * Pure decision function (unit-tested). `branch` = currently checked-out branch.
 * `hasTicket(pr)` = whether the user requested a merge of that PR (fresh ticket).
 * Returns { decision: "deny", reason } or null.
 */
export function decide(commandLine, branch = "", hasTicket = () => false) {
  if (commandLine.includes(TICKET_DIR_NAME)) {
    return { decision: "deny", reason: "Merge tickets are created only by the user's /github:merge prompt." };
  }
  for (const t of commands(commandLine)) {
    const joined = t.join(" ");
    const deny = (reason) => ({ decision: "deny", reason });

    // Skipping or redirecting git hooks.
    // `git -c core.hooksPath=<other>` (a one-off override for that command) or the env-var equivalent.
    const override = t.findIndex((x, i) => t[i - 1] === "-c" && /^core\.hookspath=/i.test(x));
    if (override !== -1 && !/^core\.hookspath=\.githooks$/i.test(t[override])) {
      return deny("Overriding core.hooksPath is not allowed: the push gate's git hooks must run.");
    }
    if (/GIT_CONFIG_KEY_\d+=core\.hookspath/i.test(joined)) {
      return deny("Overriding core.hooksPath is not allowed: the push gate's git hooks must run.");
    }
    const cfg = gitSub(t, "config");
    if (cfg !== -1 && t.some((x) => /^core\.hookspath$/i.test(x))) {
      const value = t[t.findIndex((x) => /^core\.hookspath$/i.test(x)) + 1];
      if (t.includes("--unset") || (value !== undefined && value !== ".githooks")) {
        return deny("Changing core.hooksPath is not allowed: it must stay .githooks.");
      }
    }
    const commit = gitSub(t, "commit");
    if (commit !== -1 && t.slice(commit + 1).some((x) => x === "--no-verify" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(x))) {
      return deny("git commit --no-verify/-n skips the pre-commit gate. Fix the failing checks instead.");
    }

    // Pushing.
    const push = gitSub(t, "push");
    const isPushScript = t.some((x) => /(^|[\\/])push\.sh$/.test(x));
    if (push !== -1 || isPushScript) {
      const args = push !== -1 ? t.slice(push + 1) : t.slice(t.findIndex((x) => /push\.sh$/.test(x)) + 1);
      if (args.includes("--no-verify")) return deny("git push --no-verify skips the pre-push gate.");
      const positional = args.filter((a) => !a.startsWith("-"));
      const refs = positional.slice(1); // first positional = remote
      const targets = refs.flatMap((r) => (r.includes(":") ? [r.split(":").pop()] : [r]));
      if (targets.some((r) => protectedRef.test(r) || r === "HEAD:main" || r === "HEAD:develop")) {
        return deny("Pushing to main/develop is not allowed. Push a feature branch and open a PR (/github:pr).");
      }
      if (!refs.length && PROTECTED.includes(branch)) {
        return deny(`You are on "${branch}"; pushing it is not allowed. Work on a feature branch.`);
      }
    }

    // Merging PRs: only via /github:merge, confirmed by the user.
    const gh = t.indexOf("gh");
    if (gh !== -1 && t[gh + 1] === "pr" && t[gh + 2] === "merge") {
      return deny("Merging is manual. Only the user merges, or /github:merge when the user explicitly asks.");
    }
    if (gh !== -1 && t[gh + 1] === "api" && t.some((x) => /\/pulls\/\d+\/merge\b/.test(x))) {
      return deny("Merging through the API is not allowed. Only the user merges, or /github:merge on request.");
    }
    // Executing the merge script (node …/merge.mjs). Merely mentioning the path (grep, cat, git add) is fine.
    const script = t.findIndex((x) => /plugins[\\/]github[\\/]skills[\\/]merge[\\/]merge\.mjs$/.test(x));
    const runner = script > 0 ? t[script - 1] : "";
    if (script !== -1 && (script === 0 || /(^|[\\/])node(\.exe)?$/i.test(runner) || runner === "--")) {
      const prs = t
        .slice(script + 1)
        .filter((x) => /^#?\d+$/.test(x))
        .map((x) => Number(x.replace("#", "")));
      if (prs.length !== 1) return deny("The merge script takes exactly one PR number.");
      if (!hasTicket(prs[0])) {
        return deny(
          `The user hasn't requested a merge of PR #${prs[0]}. Only the user can, by typing /github:merge ${prs[0]}.`,
        );
      }
    }
  }
  return null;
}

/** Path-based check for Write/Edit tools: merge tickets can't be created or edited by Claude. */
export function decideFile(filePath) {
  return String(filePath ?? "").includes(TICKET_DIR_NAME)
    ? { decision: "deny", reason: "Merge tickets are created only by the user's /github:merge prompt." }
    : null;
}

function ticketChecker(cwd) {
  let dir = "";
  try {
    const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    dir = path.join(gitDir, TICKET_DIR_NAME);
  } catch {
    return () => false;
  }
  return (pr) => {
    const file = path.join(dir, String(pr));
    if (!existsSync(file)) return false;
    try {
      const { createdAt } = JSON.parse(readFileSync(file, "utf8"));
      return Date.now() - createdAt < TICKET_TTL_MS;
    } catch {
      return false;
    }
  };
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return; // not our concern: let Claude Code proceed normally
  }
  const cwd = input.cwd || process.cwd();
  const command = input?.tool_input?.command;
  let d = null;
  if (typeof command === "string") {
    let branch = "";
    try {
      branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      // not a git repo
    }
    d = decide(command, branch, ticketChecker(cwd));
  } else {
    d = decideFile(input?.tool_input?.file_path ?? input?.tool_input?.notebook_path);
  }
  if (!d) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: d.decision,
        permissionDecisionReason: d.reason,
      },
    }),
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
