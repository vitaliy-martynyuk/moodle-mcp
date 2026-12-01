# CLAUDE.md

MCP server + Claude Code skills/agents for the KNTU Moodle (**https://mdl.kntu.net.ua**, Moodle 4.5),
acting as the signed-in **student**. The full design is in [ARCHITECTURE.md](ARCHITECTURE.md). Read it
before adding tools, skills or agents. Current status is in its §11 roadmap.

## Architecture in one screen

```
AGENTS  plugins/<group>/agents/*.md  compose skills in sequence; strict `tools:` allowlist (hard boundary)
SKILLS  plugins/<group>/skills/*/SKILL.md  one capability each, own tool pool; read and write are separate skills
SERVER  src/                       atomic MCP tools over Moodle Web Services (REST, moodle_mobile_app token)
```

Server layers. Each may only call the layer below it:

| Layer | Path | Rule |
|---|---|---|
| CLI / entry | `src/index.ts` | `serve` (stdio, default) · `login` · `logout` · `status` · `manifest` |
| MCP wiring | `src/server.ts`, `src/tools/registry.ts` | registers tools filtered by `MOODLE_TOOLS`, `MOODLE_READ_ONLY`, and the token's WS functions |
| Tools | `src/tools/*.tools.ts` (listed in `src/tools/index.ts`) | schemas + Markdown formatting. **Never call `fetch`.** |
| Services | `src/services/` (Phase 1+) | domain logic, caching. **Know nothing about MCP.** |
| Moodle client | `src/moodle/client.ts` | the **only** place that knows URLs, `wstoken`, the error envelope; throttle/retry/timeout |
| Auth | `src/auth/`, `src/secrets.ts` | token from `/login/token.php` using credentials from `secrets.yaml` (the only sign-in method); token store `~/.kntu-moodle-mcp/tokens.json`, re-read on every tool call; automatic re-login on `AUTH_REQUIRED` unless the user explicitly logged out |

### Invariants. Don't break these.
- **Tool definitions:** every tool is created with `defineTool({... kind: "read" | "write" | "auth", wsFunctions, inputSchema, outputSchema })`.
  Return `{ text, data }`, where `text` is compact Markdown for the model and `data` matches `outputSchema`.
  Errors are thrown as `MoodleError(code, …)`, and the registry turns them into `isError` results.
  The codes are `AUTH_REQUIRED, INVALID_LOGIN, CREDENTIALS_MISSING, NOT_ALLOWED, INVALID_PARAMETER, MAINTENANCE, NETWORK_ERROR, MOODLE_ERROR`.
- **Write tools:** every write goes through explicit **user** confirmation (MCP elicitation, failing closed, plus `permissions.ask`).
  Never put a write tool in any skill's `allowed-tools`, an agent's pre-approvals, or `permissions.allow`.
- **Quiz attempts:** never implement starting, answering or submitting them (academic integrity). Quiz tools are read-only.
- **Scope:** student only. Don't add teacher/manager features.
- **Passwords:** never pass a password through a tool argument, tool output, chat or log. The server reads
  `moodle.password` from `secrets.yaml` itself (`src/secrets.ts`, which registers it for redaction at once).
  The `login` tool takes no arguments. Never retry `INVALID_LOGIN` in a loop, because it can lock the account.
- **stdout:** it is the MCP channel. Log only via `src/log.ts` (stderr, redacts tokens).
- **Manifest:** after adding or renaming tools, run `npm run manifest` and commit `tools.manifest.json`.
  Skills and agents reference tools as `mcp__kntu-moodle__<name>`.

## Skills = project-local plugins

Claude Code doesn't load skills from nested folders, so skill groups are **plugins** (ARCHITECTURE §6a):

| Group | Folder | Invoked as | Holds |
|---|---|---|---|
| moodle | `plugins/moodle/skills/<name>/` | `/moodle:<name>` | Moodle student skills (one capability, own tool pool) |
| github | `plugins/github/skills/<name>/` | `/github:<name>` | dev flow: `start`, `pr`, `release`, `status`, `merge` (user-only) |
| tooling | `plugins/tooling/skills/<name>/` | `/tooling:<name>` | project helpers: `sync-secrets`, `refresh-plugins`, `verify` |

- **New skill:** `plugins/<group>/skills/<name>/SKILL.md` with frontmatter `name: <name>` (no group prefix).
- **Wiring:** `.claude-plugin/marketplace.json` lists the plugins. `.claude/settings.json` registers the marketplace
  (`directory`, `./`) and enables them. Validate with `claude plugin validate ./`.
- **Plugins load from a cache** (`~/.claude/plugins/cache/…`, keyed by git commit). After editing anything under
  `plugins/` or `.claude-plugin/` (committed or not), run **`/tooling:refresh-plugins`**, then ask the user to run
  `/reload-plugins`. Plain `claude plugin update` skips uncommitted edits, because the commit sha doesn't change.
- **Scripts:** a skill's scripts must be run from the **repo** path (`node plugins/<group>/skills/<name>/x.mjs`),
  never from `${CLAUDE_SKILL_DIR}`, because the cache has no `node_modules`.

## Commands

```bash
npm run build        # tsup → dist/index.js (the .mcp.json server runs this)
npm test             # vitest: unit + in-memory MCP e2e (test/helpers.ts has fakeFetch, SITE_INFO)
npm run typecheck    # tsc --noEmit (strict, noUncheckedIndexedAccess)
npm run manifest     # regenerate tools.manifest.json
npm run lint         # biome lint .        (npm run format = biome check --write .)
npm run verify       # = /tooling:verify, every gate check
node dist/index.js status | login | logout
```

Tests never hit the real site; use `fakeFetch`. Code style is Biome (`biome.json`: 2 spaces, 120 columns, double quotes).

## Push gate (nothing reaches GitHub unless every check passes)

| Layer | Where | Enforces |
|---|---|---|
| `pre-commit` hook | `.githooks/` → `scripts/gate/pre-commit.mjs` | no commits on `main`/`develop`; secret scan of staged content; lint, format, typecheck, tests, manifest |
| `commit-msg` hook | `scripts/gate/commit-msg.mjs` | Conventional Commits: `type(scope)?!?: subject` (feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert) |
| `pre-push` hook | `scripts/gate/pre-push.mjs` | no pushes to `main`/`develop`; only HEAD, from a clean tree; **full `/tooling:verify`** incl. commit messages + secret scan of every pushed commit |
| Claude guard | `.claude/hooks/guard-git.mjs` (PreToolUse) | denies Claude: pushes to `main`/`develop`, `--no-verify`/`commit -n`, `core.hooksPath` changes, `gh pr merge`/API merges, and the merge script without the user's ticket |
| Merge ticket | `.claude/hooks/merge-ticket.mjs` (UserPromptSubmit) | only the user typing `/github:merge <n>` creates a single-use, 15-minute ticket for PR n |
| CI | `.github/workflows/verify.yml` | the same `verify` on every PR/push in a clean checkout (catches `--no-verify`) |
| GitHub ruleset (active since 2026-12-02) | repo settings → Rules ("protect main and develop") | `main`/`develop`: PR-only (merge commits), required `verify` check from GitHub Actions, no force-push or deletion, no bypass actors |
| GitHub secret scanning | repo settings → Security | push protection rejects pushes containing known token formats |

Hooks are installed by `npm install` (`prepare` → `core.hooksPath=.githooks`). **Never** bypass them (`--no-verify`,
`-n`, `core.hooksPath` changes). If a hook fails, fix the cause.

## secrets.yaml

Local sensitive values live in **`secrets.yaml`** at the repo root. It is **gitignored**; never commit it,
print it, open it with Read/cat, or paste its values into chat, logs, commit messages or files.

- **Schema (source of truth, committed):** `plugins/tooling/skills/sync-secrets/secrets.schema.yaml` lists every field
  with a description and `usedBy`.
- **Generate or extend:** the `/tooling:sync-secrets` skill (`node plugins/tooling/skills/sync-secrets/sync.mjs`, `--check` for a dry run).
  It creates the file if missing and adds `""` placeholders for new fields. Existing content is never changed
  (it inserts text and verifies all existing values parse identically).
- **Adding a secret:** add it to the schema, use it in code, run `/tooling:sync-secrets`, and ask the user to fill it in.

Current keys:

| Key | Use |
|---|---|
| `moodle.username` / `moodle.password` | KNTU Moodle account. Read **only by the MCP server/CLI** (`src/secrets.ts`), never by you via `read-secret.cjs` |
| `github.readToken` | Read-only GitHub PAT: `gh api`, listing repos/PRs/runs, fetching |
| `github.writeToken` | Read/write PAT: **only** for push, creating PRs, merging, releases |

Read a value with `scripts/read-secret.cjs` and pass it to **one command** via an env var. Never write
it into git config, a remote URL, or a file:

```bash
# read-only GitHub calls
GH_TOKEN="$(node scripts/read-secret.cjs github.readToken)" gh pr list

# writes (PRs, merges, releases)
GH_TOKEN="$(node scripts/read-secret.cjs github.writeToken)" gh pr create ...

# git push without storing credentials (or just: scripts/push.sh <args>)
B=$(printf 'x-access-token:%s' "$(node scripts/read-secret.cjs github.writeToken)" | base64 -w0)
GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=1 \
  GIT_CONFIG_KEY_0="http.https://github.com/.extraheader" \
  GIT_CONFIG_VALUE_0="Authorization: Basic $B" git push
```

**Where things live:**

| What | Where |
|---|---|
| Dev/tooling secrets (GitHub) and Moodle credentials | `secrets.yaml` |
| The user's Moodle token (derived) | token store `~/.kntu-moodle-mcp/`, outside the repo |
| Server config (non-secret) | `MOODLE_*` env vars passed by the MCP client. There is **no `.env` loading**. `.env.example` only documents them |

The server reads `secrets.yaml` **only** when `MOODLE_SECRETS_FILE` points at it (set in `.mcp.json`),
and only the `moodle` section. Without that variable (e.g. installed from npm), it never touches the file.

If a token gets a 401, tell the user which key failed and ask them to update `secrets.yaml`. Don't
try to repair the value.

## Development flow (mandatory)

Remote: `origin` = https://github.com/vitaliy-martynyuk/moodle-mcp. Long-lived branches are `main` (released) and
`develop` (integration). **Never commit or push directly to either**: the push gate refuses.

| Step | Skill | Notes |
|---|---|---|
| 1. Branch | `/github:start <name>` | `feature/`, `fix/`, `chore/`, `docs/`, `refactor/`, `test/`, `ci/` from fresh `origin/develop`. One branch per feature |
| 2. Check + commit | `/tooling:verify`, then commit | Conventional Commit messages, ending with the `Co-Authored-By` line |
| 3. PR into develop | `/github:pr` | pushes through the pre-push gate, opens or updates the PR, then **stop** and report the link |
| 4. Release | `/github:release` | only when the user asks. Draft and agree on a version, then a **version bump PR** into `develop` (`--bump X.Y.Z`; the user merges it), then the release PR `develop` → `main` (`--create`, refused until `develop` has the new version). **Stop** after each PR. `package.json` is the only place the version lives |
| Overview | `/github:status` | open PRs (CI, mergeable), unreleased PRs, cleanup candidates |

Features accumulate on `develop`; they don't go on to `main` one by one.

**Merging is manual and done by the user** (other contributors may join later). Claude merges **only** when the user
types `/github:merge <PR#>` for that PR. That skill is user-invoked only, and the guard denies the merge script
without the matching single-use ticket from the user's prompt. Never merge on your own initiative, never treat an
earlier approval as covering a later PR, and never work around a refusal. Don't fast-forward `develop` after a
release. Tags and GitHub Releases happen only when asked. PR bodies end with the Claude Code attribution line (added
automatically by the scripts).

(Revised by the user 2026-12-02.)
