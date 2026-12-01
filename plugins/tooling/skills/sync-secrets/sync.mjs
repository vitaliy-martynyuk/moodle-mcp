#!/usr/bin/env node
// Creates or extends secrets.yaml from secrets.schema.yaml (next to this script).
//
//   node plugins/tooling/skills/sync-secrets/sync.mjs [--check] [path/to/secrets.yaml]
//   (or the /tooling:sync-secrets skill)
//
// - Missing file   → created with every field as an empty "" placeholder.
// - Existing file  → only missing sections/fields are added. Existing values, comments, order and
//                    quoting are left exactly as they are. Unknown keys are kept and reported.
// - Prints key NAMES only, never values.
// - --check        → dry run: report what would change; exit 1 if the file is missing or outdated.
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMap, isScalar, parse, parseDocument } from "yaml";

const HEADER = [
  " Local secrets. GITIGNORED: never commit, print, or paste these values anywhere.",
  " Generated and extended by the /tooling:sync-secrets skill from plugins/tooling/skills/sync-secrets/secrets.schema.yaml.",
  " Fill in the empty values and keep them quoted. Re-running sync never changes values you've filled in.",
].join("\n");

/** Schema description → comment lines at the given indent. */
function commentLines(text, indent, eol) {
  const t = String(text ?? "").trim();
  if (!t) return "";
  return t
    .split(/\r?\n/)
    .map((l) => `${indent}# ${l.trim()}${eol}`)
    .join("");
}

function fieldLines(def, keys, indent, eol) {
  return keys.map((k) => `${commentLines(def.fields[k]?.description, indent, eol)}${indent}${k}: ""${eol}`).join("");
}

function sectionBlock(name, def, eol) {
  return `${commentLines(def.description, "", eol)}${name}:${eol}${fieldLines(def, Object.keys(def.fields), "  ", eol)}`;
}

function loadSchema(schemaText) {
  const schema = parse(schemaText);
  if (!schema || typeof schema !== "object") throw new Error("secrets.schema.yaml is empty or not a mapping");
  for (const [section, def] of Object.entries(schema)) {
    if (!def?.fields || typeof def.fields !== "object") throw new Error(`schema section "${section}" has no fields`);
  }
  return schema;
}

const keyName = (pair) => String(isScalar(pair.key) ? pair.key.value : pair.key);

/**
 * Pure function: returns the synced YAML text plus a report (key names only, never values).
 * Existing content is never re-serialized: new lines are inserted into the original text, so
 * values, comments, spacing and quoting stay byte-for-byte identical.
 * @param {string} schemaText
 * @param {string | null} existingText  null = file doesn't exist yet
 */
export function syncSecrets(schemaText, existingText) {
  const schema = loadSchema(schemaText);
  const src = existingText ?? "";
  const created = src.trim() === "";
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const added = [];
  const toFill = [];
  const unknown = [];

  if (created) {
    const blocks = Object.entries(schema).map(([name, def]) => {
      for (const k of Object.keys(def.fields)) {
        added.push(`${name}.${k}`);
        toFill.push(`${name}.${k}`);
      }
      return sectionBlock(name, def, eol);
    });
    const text =
      HEADER.split("\n")
        .map((l) => `#${l}`)
        .join(eol) +
      eol +
      eol +
      blocks.join(eol);
    return { text, created: true, changed: true, added, toFill, unknown };
  }

  const doc = parseDocument(src);
  if (doc.errors.length) {
    // Line number only: the parser message can quote the offending line, which may hold a secret.
    const line = doc.errors[0].linePos?.[0]?.line;
    throw new Error(`secrets.yaml is not valid YAML${line ? ` (around line ${line})` : ""}; fix it by hand first`);
  }
  const root = doc.contents;
  if (root !== null && !isMap(root)) throw new Error("secrets.yaml must be a mapping of sections");
  const rootItems = root?.items ?? [];

  const endOfLine = (offset) => {
    const i = src.indexOf("\n", offset);
    return i === -1 ? src.length : i + 1;
  };
  const indentAt = (offset) => {
    const ws = src.slice(src.lastIndexOf("\n", offset - 1) + 1, offset);
    return /^[ \t]*$/.test(ws) ? ws : "  ";
  };

  const inserts = []; // { at, text }
  const newSections = [];

  for (const [section, def] of Object.entries(schema)) {
    const pair = rootItems.find((p) => keyName(p) === section);
    if (!pair) {
      newSections.push(sectionBlock(section, def, eol));
      for (const k of Object.keys(def.fields)) {
        added.push(`${section}.${k}`);
        toFill.push(`${section}.${k}`);
      }
      continue;
    }
    const value = pair.value;
    const emptySection = value === null || (isScalar(value) && (value.value === null || value.value === ""));
    if (!emptySection && !isMap(value)) {
      throw new Error(`"${section}" in secrets.yaml is not a mapping; fix it by hand (sync never overwrites values)`);
    }
    const items = emptySection ? [] : value.items;
    const missing = Object.keys(def.fields).filter((k) => !items.some((p) => keyName(p) === k));
    for (const p of items) {
      const k = keyName(p);
      if (!(k in def.fields)) unknown.push(`${section}.${k}`);
      else {
        const v = p.value && isScalar(p.value) ? p.value.value : p.value;
        if (v === null || v === undefined || String(v).trim() === "") toFill.push(`${section}.${k}`);
      }
    }
    if (!missing.length) continue;
    if (emptySection && value && isScalar(value) && value.value === "") {
      throw new Error(`"${section}" in secrets.yaml has a scalar value; fix it by hand (sync never overwrites values)`);
    }
    const last = items.at(-1);
    const at = last ? endOfLine((last.value ?? last.key).range[1]) : endOfLine(pair.key.range[1]);
    const indent = items[0] ? indentAt(items[0].key.range[0]) : "  ";
    inserts.push({ at, text: fieldLines(def, missing, indent, eol) });
    for (const k of missing) {
      added.push(`${section}.${k}`);
      toFill.push(`${section}.${k}`);
    }
  }
  for (const p of rootItems) if (!(keyName(p) in schema)) unknown.push(keyName(p));

  let text = src;
  for (const { at, text: ins } of inserts.sort((a, b) => b.at - a.at)) {
    const needsEol = at === text.length && text.length > 0 && !text.endsWith("\n");
    text = text.slice(0, at) + (needsEol ? eol : "") + ins + text.slice(at);
  }
  if (newSections.length) {
    if (!text.endsWith("\n")) text += eol;
    text += eol + newSections.join(eol);
  }

  // Safety net: every value that existed before must parse to exactly the same thing after.
  const before = parse(src) ?? {};
  const after = parse(text) ?? {};
  for (const [sec, val] of Object.entries(before)) {
    if (val === null) continue; // an empty section ("moodle:") is allowed to gain placeholders
    const a = after[sec];
    const same =
      val && typeof val === "object" && a && typeof a === "object"
        ? Object.entries(val).every(([k, v]) => JSON.stringify(a[k]) === JSON.stringify(v))
        : JSON.stringify(a) === JSON.stringify(val);
    if (!same) throw new Error(`internal error: syncing would alter "${sec}"; nothing was written`);
  }

  return { text, created: false, changed: text !== src, added, toFill, unknown };
}

/** Repo root = nearest ancestor with a .git entry: from this script first (in-place plugin), then from cwd. */
function findRepoRoot(here) {
  for (const start of [here, process.cwd()]) {
    let dir = path.resolve(start);
    for (;;) {
      if (existsSync(path.join(dir, ".git"))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return process.cwd();
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const target = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(findRepoRoot(here), "secrets.yaml"));

  const schemaText = await readFile(path.join(here, "secrets.schema.yaml"), "utf8");
  let existing = null;
  try {
    existing = await readFile(target, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  const r = syncSecrets(schemaText, existing);
  const out = [];
  out.push(
    `${check ? "[check] " : ""}${target}: ${r.created ? "created" : r.changed ? "updated" : "already up to date"}`,
  );
  if (r.added.length) out.push(`  added placeholders: ${r.added.join(", ")}`);
  if (r.toFill.length) out.push(`  still empty (fill in): ${r.toFill.join(", ")}`);
  if (r.unknown.length) out.push(`  not in schema (kept as-is): ${r.unknown.join(", ")}`);
  process.stdout.write(`${out.join("\n")}\n`);

  if (check) {
    if (r.changed) process.exitCode = 1;
    return;
  }
  if (r.changed) {
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, r.text, { mode: 0o600 });
    await rename(tmp, target);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`sync-secrets: ${err.message}\n`);
    process.exitCode = 2;
  });
}
