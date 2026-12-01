#!/usr/bin/env node
// Prints one value from secrets.yaml to stdout (no trailing newline), for use in a single command:
//   GH_TOKEN="$(node scripts/read-secret.cjs github.readToken)" gh api user
// Never echo the result. Exit code 1 = key missing or empty, 2 = usage error.
const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("yaml");

const [keyPath, file = path.join(__dirname, "..", "secrets.yaml")] = process.argv.slice(2);
if (!keyPath) {
  process.stderr.write("usage: read-secret.cjs <section.key> [file]\n");
  process.exit(2);
}
let value;
try {
  value = keyPath.split(".").reduce((o, k) => (o == null ? undefined : o[k]), parse(fs.readFileSync(file, "utf8")));
} catch {
  process.stderr.write(`cannot read ${file}\n`);
  process.exit(1);
}
if (value === undefined || value === null || String(value) === "") {
  process.stderr.write(`secret ${keyPath} not found or empty\n`);
  process.exit(1);
}
process.stdout.write(String(value));
