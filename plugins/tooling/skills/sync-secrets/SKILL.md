---
name: sync-secrets
description: Create or update the gitignored secrets.yaml at the repo root from the committed secrets schema. It adds empty placeholders for new fields and never changes values already filled in. Use when secrets.yaml is missing (fresh clone), after a secret was added to the schema, when a tool reports CREDENTIALS_MISSING or a missing key in secrets.yaml, or when the user asks to sync/refresh/generate secrets.
allowed-tools: Bash(node plugins/tooling/skills/sync-secrets/sync.mjs:*)
---

# /tooling:sync-secrets

Brings `secrets.yaml` (repo root, gitignored) up to date with
[`secrets.schema.yaml`](secrets.schema.yaml), the committed list of every secret the project uses.

## Run it
Run from the repo root (the default working directory):
```bash
node plugins/tooling/skills/sync-secrets/sync.mjs            # create or extend ./secrets.yaml
node plugins/tooling/skills/sync-secrets/sync.mjs --check    # dry run; exit 1 if missing or outdated
```

Always run the **repo** copy of the script, never the plugin cache copy (`${CLAUDE_SKILL_DIR}`): Claude Code
caches plugins outside the repo, where the `yaml` dependency and the current schema aren't available.

What it does:
- **No file** → creates it with every field as an empty `""` placeholder, each with a comment explaining it.
- **Existing file** → adds only the missing sections and fields. Filled-in values, comments, order and
  quoting are left exactly as they are. Empty values stay empty.
- **Keys not in the schema** → kept untouched and listed as "not in schema". Never delete them yourself;
  ask the user.
- Its output lists key **names** only.

## Then
1. Report the result line plus any "still empty" keys to the user, and ask them to fill those in
   `secrets.yaml` in their editor, with values quoted.
2. **Never read, print, or ask for the values**, and never fill them in yourself. Never open
   `secrets.yaml` with Read/cat. The script is the only tool that touches it.
3. If the script exits with `2` (invalid YAML, or a section that isn't a mapping), tell the user the
   message. It names a line or section, never values. Ask them to fix it by hand. Don't try to repair the file.

## Adding a new secret (for development)
1. Add the field to `secrets.schema.yaml`, under a section, with `description` and `usedBy`.
2. Use it in code (e.g. via `scripts/read-secret.cjs <section.key>` or the server's own reader).
3. Run this skill, so the placeholder appears in the local `secrets.yaml`, and ask the user to fill it in.
