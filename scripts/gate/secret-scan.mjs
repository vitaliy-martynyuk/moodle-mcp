#!/usr/bin/env node
// Secret scanner for the push gate. Reports file:line + rule name only, never the matched text.
//
//   node scripts/gate/secret-scan.mjs              # all tracked files (working tree)
//   node scripts/gate/secret-scan.mjs --staged     # staged content (what the next commit will contain)
//   node scripts/gate/secret-scan.mjs --range A..B # lines ADDED by the commits in A..B (history that gets pushed)
//
// Two kinds of checks:
//   1. Patterns for known secret formats (GitHub tokens, Moodle wstoken, private keys, filled YAML passwords).
//   2. Literal values from the local secrets.yaml (if present): the strongest check. Any of your real secret
//      values appearing in a tracked file or commit is caught, whatever its format.
// A line containing "secret-scan:allow" is skipped (for deliberate fakes; never use it on real values).
// Exit code: 0 = clean, 1 = findings, 2 = error.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const RULES = [
  { id: "github-fine-grained-token", re: /github_pat_[A-Za-z0-9_]{22,}/ },
  { id: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
  { id: "moodle-wstoken", re: /\bwstoken=[a-f0-9]{32}\b/i },
  { id: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  // Only in YAML files: a password key with a non-empty value.
  { id: "yaml-password", re: /^\s*password:\s*(?!""|''|$)\S/, files: /\.ya?ml$/i },
];

const ALLOW = "secret-scan:allow";
const MIN_LITERAL = 8; // shorter values (e.g. a username) are too likely to collide with normal text

/** Scans one file's text. `literals` are real secret values that must never appear. */
export function scanText(text, file, literals = []) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes(ALLOW)) continue;
    for (const rule of RULES) {
      if (rule.files && !rule.files.test(file)) continue;
      if (rule.re.test(line)) findings.push({ file, line: i + 1, rule: rule.id });
    }
    for (const lit of literals) {
      if (line.includes(lit.value)) findings.push({ file, line: i + 1, rule: `secrets.yaml value (${lit.key})` });
    }
  }
  return findings;
}

/** Leaf string values from secrets.yaml (>= MIN_LITERAL chars), with their key paths. Values are never printed. */
export function loadLiterals(root) {
  const file = path.join(root, "secrets.yaml");
  if (!existsSync(file)) return [];
  const { parse } = createRequire(path.join(root, "package.json"))("yaml");
  let doc;
  try {
    doc = parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const out = [];
  const walk = (node, prefix) => {
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) walk(v, prefix ? `${prefix}.${k}` : k);
    } else if (node !== null && node !== undefined && String(node).length >= MIN_LITERAL) {
      out.push({ key: prefix, value: String(node) });
    }
  };
  walk(doc, "");
  return out;
}

const git = (root, args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const SKIP_FILES = /(^|\/)(package-lock\.json|secrets\.yaml)$/;
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
/** A real secrets file (secrets.yaml, secrets.local.yaml…), not the committed schema or the old empty template. */
const isSecretsFile = (f) =>
  /(^|\/)secrets(\.[^/]*)?\.yaml$/.test(f) && !/(^|\/)secrets\.(schema|example)\.yaml$/.test(f);

export function scanTracked(root, literals = loadLiterals(root)) {
  const files = git(root, ["ls-files", "-z"]).split("\0").filter(Boolean);
  const findings = [];
  for (const f of files) {
    if (SKIP_FILES.test(f)) continue;
    const abs = path.join(root, f);
    if (!existsSync(abs)) continue;
    const buf = readFileSync(abs);
    if (buf.length > 2_000_000 || isBinary(buf)) continue;
    findings.push(...scanText(buf.toString("utf8"), f, literals));
  }
  return findings;
}

export function scanStaged(root, literals = loadLiterals(root)) {
  const files = git(root, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]).split("\0").filter(Boolean);
  const findings = [];
  for (const f of files) {
    if (f === "package-lock.json") continue;
    if (isSecretsFile(f)) {
      findings.push({ file: f, line: 0, rule: "secrets file staged" });
      continue;
    }
    const buf = execFileSync("git", ["show", `:${f}`], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    if (buf.length > 2_000_000 || isBinary(buf)) continue;
    findings.push(...scanText(buf.toString("utf8"), f, literals));
  }
  return findings;
}

/** Scans only the lines added by the commits in `range` (so a secret added and later removed is still caught). */
export function scanRange(root, range, literals = loadLiterals(root)) {
  const diff = git(root, [
    "log",
    "-p",
    "--no-color",
    "--format=commit %H",
    range,
    "--",
    ".",
    ":(exclude)package-lock.json",
  ]);
  const findings = [];
  let commit = "";
  let file = "";
  let lineNo = 0;
  for (const raw of diff.split(/\r?\n/)) {
    if (raw.startsWith("commit ")) commit = raw.slice(7, 19);
    else if (raw.startsWith("+++ ")) file = raw.slice(4).replace(/^b\//, "");
    else if (raw.startsWith("@@")) lineNo = Number(raw.match(/\+(\d+)/)?.[1] ?? 0) - 1;
    else if (raw.startsWith("+") && !raw.startsWith("+++")) {
      lineNo++;
      if (isSecretsFile(file)) {
        findings.push({ file, line: lineNo, rule: `secrets file in commit ${commit}` });
        continue;
      }
      for (const f of scanText(raw.slice(1), file, literals))
        findings.push({ ...f, line: lineNo, rule: `${f.rule} in commit ${commit}` });
    } else if (!raw.startsWith("-")) lineNo++;
  }
  return findings;
}

export function formatFindings(findings) {
  return findings.map((f) => `  ${f.file}${f.line ? `:${f.line}` : ""}  ${f.rule}`).join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  let findings;
  let what;
  if (args.includes("--staged")) {
    findings = scanStaged(root);
    what = "staged changes";
  } else if (args.includes("--range")) {
    const range = args[args.indexOf("--range") + 1];
    if (!range) throw new Error("--range needs A..B");
    findings = scanRange(root, range);
    what = `commits ${range}`;
  } else {
    findings = scanTracked(root);
    what = "tracked files";
  }
  if (findings.length) {
    process.stdout.write(`secret-scan: ${findings.length} finding(s) in ${what}:\n${formatFindings(findings)}\n`);
    process.exitCode = 1;
  } else process.stdout.write(`secret-scan: ${what} clean\n`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`secret-scan: ${err.message}\n`);
    process.exitCode = 2;
  }
}
