---
name: verify
description: Run every push-gate check for this repo in one go (secrets safety, secret scan, lint, formatting, typecheck, tests, build, tool manifest freshness, plugin validation, secrets schema, commit messages) and report pass/fail per step. Use before every commit or PR, after larger changes, or when the user asks whether the project is in a good state.
allowed-tools: Bash(node plugins/tooling/skills/verify/verify.mjs:*)
---

# /tooling:verify

These are the same checks the git hooks and CI run (the push gate). If this passes locally, the push and CI pass too.

## Run it
From the repo root (or `npm run verify`):
```bash
node plugins/tooling/skills/verify/verify.mjs                          # everything
node plugins/tooling/skills/verify/verify.mjs --only lint,format,test  # a subset
node plugins/tooling/skills/verify/verify.mjs --skip plugins           # all but some
node plugins/tooling/skills/verify/verify.mjs --commits A..B           # check a specific commit range
```

| Step | Checks | Fails when |
|---|---|---|
| `secrets-safety` | `secrets.yaml` is untracked, unstaged, gitignored | it's tracked or staged, or the ignore rule is gone |
| `secret-scan` | tracked files: token formats + the literal values from `secrets.yaml` | any finding (reported as file:line + rule, never the value) |
| `lint` | `biome lint .` | lint errors |
| `format` | `biome check` without lint (formatting + import order) | unformatted: run `npm run format` |
| `typecheck` | `tsc --noEmit` | type errors |
| `test` | `vitest run` | any test fails |
| `build` | `tsup` → `dist/` | build error |
| `manifest` | committed `tools.manifest.json` vs freshly generated | stale: tools changed without `npm run manifest` |
| `plugins` | `claude plugin validate ./` | invalid marketplace or plugin. **SKIP** if the CLI is missing |
| `secrets-schema` | `sync-secrets --check` | **WARN** only, if the local `secrets.yaml` lacks new fields |
| `commits` | commits in `--commits A..B` (default `origin/develop..HEAD`): Conventional Commit messages + secret scan of every added line | bad message, or a secret in any commit (even if a later commit removed it) |

Every step runs even after a failure. The script changes nothing except `dist/`: it never regenerates
the manifest, formats, or edits files.

## Then
1. Report the summary lines (`PASS/WARN/FAIL/SKIP <step> <note>`) and the final line.
2. For each FAIL, use the detail block printed below the summary to explain the cause and propose the fix.
   Only apply fixes the user agrees to:
   - formatting: `npm run format`
   - stale manifest: `npm run manifest`
   - secrets staged: `git restore --staged secrets.yaml`
   - a secret in a commit: the commit must be rewritten before pushing; ask the user
   - bad commit message: `git commit --amend` (last commit) or an interactive rebase, done by the user
3. A WARN for `secrets-schema` → suggest `/tooling:sync-secrets`. It doesn't block.
4. **Don't commit or push while any step FAILs.** The hooks refuse anyway.
