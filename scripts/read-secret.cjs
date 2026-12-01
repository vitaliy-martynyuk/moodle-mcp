#!/usr/bin/env node
// Prints one value from secrets.yaml to stdout (no trailing newline), for use in a single command:
//   GH_TOKEN="$(node scripts/read-secret.cjs github.readToken)" gh api user
// Supports the simple two-level "section:\n  key: value" layout used by secrets.yaml.
// Never echo the result; exit code 1 = key missing or empty.
const fs = require("fs");
const path = require("path");

const [keyPath, file = path.join(__dirname, "..", "secrets.yaml")] = process.argv.slice(2);
if (!keyPath) {
  process.stderr.write("usage: read-secret.cjs <section.key> [file]\n");
  process.exit(2);
}
const [section, key] = keyPath.split(".");
let current = null;
for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
  const line = raw.replace(/\s+#.*$/, "");
  if (!line.trim() || line.trim().startsWith("#")) continue;
  const top = line.match(/^([A-Za-z0-9_-]+):\s*$/);
  if (top) {
    current = top[1];
    continue;
  }
  const kv = line.match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/);
  if (kv && current === section && kv[1] === key) {
    const value = kv[2].trim().replace(/^["']|["']$/g, "");
    if (!value) break;
    process.stdout.write(value);
    process.exit(0);
  }
}
process.stderr.write(`secret ${keyPath} not found or empty\n`);
process.exit(1);
