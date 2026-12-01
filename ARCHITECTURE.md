# KNTU Moodle MCP — Architecture

A system that lets AI agents work with **https://mdl.kntu.net.ua** (Kherson National Technical
University Moodle) on behalf of a signed-in **student**. It has three layers:

```
 AGENTS   (plugins/<group>/agents/*.md)   orchestrate: pick skills, run them in sequence, scoped permissions
    │ invoke
 SKILLS   (plugins/<group>/skills/*/SKILL.md)  one capability each, with its own pool of allowed MCP tools
    │ call
 MCP SERVER  (src/)   atomic, typed tools over Moodle Web Services; enforces scope + write confirmation
    │ HTTPS
 mdl.kntu.net.ua  (Moodle 4.5, moodle_mobile_app web service)
```

**Decided (2026-12-01):** TypeScript + official MCP SDK · student-only scope · write tools supported,
**every write explicitly confirmed by the user** · tools grouped into skills · skills composed by
agents (the specific agents will be designed later).

---

## 1. What the target site supports (checked 2026-12-01)

| Fact | Value | Consequence |
|---|---|---|
| Moodle version | `2024100706.04` → **Moodle 4.5.x (LTS)** | Modern WS API (course, assign, quiz, forum, calendar, gradereport, message, completion) |
| `enablewebservices` / `enablemobilewebservice` | `1` / `1` | Built-in **`moodle_mobile_app`** service is usable, with no admin involvement |
| `typeoflogin` | `1` (log in inside the app) | `POST /login/token.php` with username + password returns a token (verified: it answers `invalidlogin` to bad credentials) |
| SSO / OAuth2 providers | none seen | No browser SSO flow needed |
| Site language | `uk` (+ `en`) | Content is in Ukrainian. `moodlewslang` is available |

Auth: a token from `/login/token.php?service=moodle_mobile_app`. **Only the token is stored, never
the password.** Calls go to `POST /webservice/rest/server.php?moodlewsrestformat=json`. We act with
exactly the student's own Moodle permissions.

---

## 2. Prior art

| Project | Takeaway |
|---|---|
| [Snaw80/moodle-mcp](https://github.com/Snaw80/moodle-mcp) | Student-centric. Separate token helper. `pluginfile.php` → `webservice/pluginfile.php?token=` rewrite |
| [marcosnahuel/moodle-mcp](https://github.com/marcosnahuel/moodle-mcp) | `src/tools/<family>/`, retries + token-bucket limit, structured error codes, token redaction, preview→confirm writes |
| [csmediapro/moodle-mcp-server](https://github.com/csmediapro/moodle-mcp-server) | Auto-registered tool modules |
| [linomck/moodle-mcp](https://github.com/linomck/moodle-mcp) | username/password → token. Stores the password in the config, which **we avoid** |
| [Jawadh-Salih/moodle-mcp-server](https://github.com/Jawadh-Salih/moodle-mcp-server) | Keeps credentials out of config. Deadlines + notifications are the high-value tools |

None of them pair MCP tools with skills, agents, or confirmation that the server enforces. That is
what this project adds.

---

## 3. How Claude Code primitives map onto the design

Verified against current Claude Code docs ([skills](https://code.claude.com/docs/en/skills.md),
[sub-agents](https://code.claude.com/docs/en/sub-agents.md),
[permissions](https://code.claude.com/docs/en/permissions.md),
[mcp](https://code.claude.com/docs/en/mcp.md), [hooks](https://code.claude.com/docs/en/hooks.md)):

| Need | Mechanism | Strength |
|---|---|---|
| A skill's "pool of allowed actions" | `allowed-tools` **pre-approves** listed tools during the skill's turn. **It does not restrict.** `disallowed-tools` removes tools while the skill is active | Soft for skills |
| An agent's hard boundary | Subagent `tools:` is a **strict allowlist**. `disallowedTools:` removes tools. `skills:` preloads skills. `mcpServers:` can give the agent its own server instance | **Hard** |
| Scope inside the server | `MOODLE_TOOLS` env allowlist: tools not listed are **never registered** | **Hard** (the model can't call what doesn't exist) |
| Write confirmation | **MCP elicitation** (`elicitation/create`, form dialog in Claude Code) issued **by the server** before every write | **Hard** (the model cannot answer it) |
| Second confirmation layer | `permissions.ask` rules for every write tool, and a PreToolUse hook returning `permissionDecision: "ask"` | Hard (ask beats allow) |

**Consequences for the design**
1. A skill's pool is written as `allowed-tools` (its reads), plus `disallowed-tools` = every other
   `mcp__kntu-moodle__*` tool. It is enforced only as far as Claude Code enforces skills. The **hard**
   boundaries are the agent's `tools:` allowlist and the server's `MOODLE_TOOLS`.
2. Write tools are **never** placed in any skill's `allowed-tools`, so they are never pre-approved.
   CI checks this (§8).
3. Skills don't call each other. **Agents (or the main session) chain skills.** A skill declares its
   prerequisites. For example, a tool returning `AUTH_REQUIRED` tells the caller to run `moodle:login`.

---

## 4. Write confirmation: every write needs explicit user approval

The model can never confirm a write by itself. Every write tool goes through the same server-side
pipeline (`src/writes/guard.ts`):

```
model calls write tool (e.g. submit_assignment {assignid, files})
  │
  ├─ 1. Claude Code permission prompt          ← permissions.ask rule / PreToolUse hook ("ask")
  │
  ├─ 2. server re-reads live state             ← due/cut-off date, lock status, size & filetype limits
  │       └─ invalid → error, nothing sent
  ├─ 3. server builds a PREVIEW                ← course, activity, files (name/size/sha256), text excerpt,
  │                                              reversible? yes/no, deadline
  ├─ 4. server sends elicitation/create        ← dialog shown to the USER, not the model:
  │       "Submit 2 files to 'Лаб. робота 3' (Програмування)? This cannot be undone."
  │       [Accept] [Decline]   (+ required checkbox "I understand this is final" for irreversible actions)
  │       ├─ decline / cancel / timeout → USER_DECLINED, nothing sent
  │       └─ client lacks elicitation (e.g. `claude -p`, Agent SDK) → CONFIRMATION_UNAVAILABLE, nothing sent
  ├─ 5. execute WS calls
  └─ 6. re-read and return resulting state   ← new submission status / post id
```

- **It fails closed.** No interactive confirmation means no write, so writes cannot run headless.
- **Every write is confirmed once.** There is no "remember my choice" and no batch approval. An agent
  that submits 3 things produces 3 dialogs.
- **Audit log:** each attempted write (tool, target, preview hash, decision, result) is appended to
  `~/.kntu-moodle-mcp/audit.log`. The token never appears in it.
- **Annotations:** write tools declare `readOnlyHint:false`. Irreversible ones also declare `destructiveHint:true`.
- **Quiz attempts are not implemented.** Starting, answering or finishing a test attempt is not offered
  as a write action. The tests are graded assessments meant to measure the student's own knowledge,
  and having an agent take them would be academic dishonesty. The quiz skill is read-only: availability,
  windows, my past results and reviews. A study-prep skill (§6) covers learning for a test.

---

## 5. MCP server: atomic tools

Tool names are `snake_case` verb_noun. In Claude Code they appear as `mcp__kntu-moodle__<name>`.
Each tool has a model-oriented description, a zod `inputSchema` + `outputSchema`, annotations and a
`kind: "read" | "write" | "auth"` in the registry. The registry is the single source of truth for
generated permissions and skill linting.

| Tool | Kind | WS functions |
|---|---|---|
| `auth_status` | auth | `core_webservice_get_site_info` |
| `login` | auth | URL-mode elicitation → local page → `/login/token.php` (§7) |
| `logout` | auth | deletes the stored token |
| `whoami` | read | `core_webservice_get_site_info` |
| `list_courses` | read | `core_course_get_enrolled_courses_by_timeline_classification` |
| `get_course` | read | `core_course_get_contents` |
| `search_course_content` | read | cached `core_course_get_contents` |
| `get_upcoming_deadlines` | read | `core_calendar_get_action_events_by_timesort` |
| `list_calendar_events` | read | `core_calendar_get_calendar_events` |
| `list_assignments` | read | `mod_assign_get_assignments` |
| `get_assignment` | read | `mod_assign_get_submission_status` |
| `save_assignment_draft` | **write** | `webservice/upload.php`, `mod_assign_save_submission` |
| `remove_assignment_submission` | **write** | `mod_assign_remove_submission` |
| `submit_assignment` | **write (irreversible)** | `mod_assign_submit_for_grading` (+ draft save if content given) |
| `get_grades_overview` | read | `gradereport_overview_get_course_grades` |
| `get_course_grades` | read | `gradereport_user_get_grade_items` |
| `list_quizzes` | read | `mod_quiz_get_quizzes_by_courses` |
| `get_quiz_results` | read | `mod_quiz_get_user_attempts`, `mod_quiz_get_attempt_review` |
| `list_course_files` | read | `core_course_get_contents` |
| `download_file` | read* | `webservice/pluginfile.php` (*writes only to the local download dir) |
| `read_file` | read | pluginfile + text extraction (PDF/DOCX/PPTX/TXT/HTML) |
| `upload_private_file` | **write** | `webservice/upload.php`, `core_user_add_user_private_files` |
| `list_discussions` | read | `mod_forum_get_forums_by_courses`, `mod_forum_get_forum_discussions` |
| `get_discussion` | read | `mod_forum_get_discussion_posts` |
| `reply_to_discussion` | **write** | `mod_forum_add_discussion_post` |
| `start_discussion` | **write** | `mod_forum_add_discussion` |
| `get_notifications` | read | `message_popup_get_popup_notifications` |
| `mark_notifications_read` | **write** | `core_message_mark_all_notifications_as_read` |
| `list_conversations` | read | `core_message_get_conversations` |
| `get_conversation` | read | `core_message_get_conversation_messages` |
| `send_message` | **write** | `core_message_send_messages_to_conversation` |
| `get_course_progress` | read | `core_completion_get_activities_completion_status` |
| `mark_activity_done` | **write** | `core_completion_update_activity_completion_status_manually` |

On start-up the server calls `core_webservice_get_site_info`. Tools whose WS functions aren't in
the token's `functions[]` list are not registered, so the server adapts if KNTU disables something.

Resources: `moodle://course/{id}`, `moodle://module/{cmid}`, `moodle://file/{…}` (read-only, lazy
content for agents). The MCP *prompts* from the earlier draft are replaced by skills.

---

## 6. Skills: one capability, one tool pool

Each skill is `plugins/<group>/skills/<name>/SKILL.md` inside a project-local plugin (§6a), invoked as `/<group>:<name>`. It holds instructions on how to perform the capability
well, its prerequisites, and its tool pool. Read and write capabilities are **separate skills**, so an
agent can be given reading power without writing power.

| Skill | Tool pool | Writes |
|---|---|---|
| `moodle:login` | `auth_status`, `login`, `logout`, `whoami` | — |
| `moodle:courses` | `list_courses`, `get_course`, `search_course_content` | — |
| `moodle:deadlines` | `get_upcoming_deadlines`, `list_calendar_events`, `list_courses` | — |
| `moodle:assignments-read` | `list_assignments`, `get_assignment` | — |
| `moodle:assignment-submit` | `get_assignment`, `save_assignment_draft`, `remove_assignment_submission`, `submit_assignment` | ✍️ |
| `moodle:grades` | `get_grades_overview`, `get_course_grades` | — |
| `moodle:quizzes-read` | `list_quizzes`, `get_quiz_results` | — |
| `moodle:files-read` | `list_course_files`, `download_file`, `read_file` | — |
| `moodle:file-upload` | `upload_private_file` | ✍️ |
| `moodle:forums-read` | `list_discussions`, `get_discussion` | — |
| `moodle:forum-post` | `get_discussion`, `reply_to_discussion`, `start_discussion` | ✍️ |
| `moodle:messages-read` | `list_conversations`, `get_conversation`, `get_notifications` | — |
| `moodle:message-send` | `get_conversation`, `send_message` | ✍️ |
| `moodle:notifications-manage` | `get_notifications`, `mark_notifications_read` | ✍️ |
| `moodle:progress` | `get_course_progress` | — |
| `moodle:progress-update` | `get_course_progress`, `mark_activity_done` | ✍️ |
| `moodle:study-prep` | `list_courses`, `get_course`, `list_quizzes`, `read_file`, `get_quiz_results` | — |

Example: a read skill

```markdown
---
name: moodle:deadlines
description: List the student's upcoming Moodle deadlines (assignments, quizzes, events) across
  courses, sorted by due date. Use for "what's due", "deadlines this week", planning.
allowed-tools: mcp__kntu-moodle__get_upcoming_deadlines mcp__kntu-moodle__list_calendar_events mcp__kntu-moodle__list_courses
disallowed-tools: <generated: every other mcp__kntu-moodle__* tool>
---
Prerequisite: if any tool returns AUTH_REQUIRED, stop and report that `moodle:login` is needed.
1. Call get_upcoming_deadlines with days=<requested, default 14>.
2. Group by course, sort by due time (Europe/Kyiv), flag overdue / < 48h …
```

Example: a write skill. The write tools are **not** in `allowed-tools`, so they are never pre-approved:

```markdown
---
name: moodle:assignment-submit
description: Save a draft or submit files/text to a Moodle assignment. Every save/submit is
  confirmed by the user in a dialog.
allowed-tools: mcp__kntu-moodle__get_assignment
disallowed-tools: <generated: every mcp__kntu-moodle__* tool outside this skill's pool>
---
1. get_assignment → check status, deadlines, accepted file types, size limit.
2. Prefer save_assignment_draft (reversible). Call submit_assignment only if the user asked to submit.
3. If the user declines the confirmation dialog, stop. Do not retry or rephrase the request.
```

Generated parts (`disallowed-tools`, tool names) come from the registry via `npm run gen:skills`.
Skill instructions are written by hand.

### 6a. Skill groups as project-local plugins

**Decided (2026-12-02):** Claude Code only discovers project skills at `.claude/skills/<name>/SKILL.md`, one
level deep (a nested probe in a grouping folder was not picked up). Skills are therefore grouped as
**plugins** inside the repo, served by a local marketplace:

```
.claude-plugin/marketplace.json       marketplace "kntu-moodle-mcp" → ./plugins/{moodle,github,tooling}
.claude/settings.json                 extraKnownMarketplaces (directory "./") + enabledPlugins (committed)
plugins/
  moodle/   .claude-plugin/plugin.json   skills/<name>/SKILL.md → /moodle:<name>   (Moodle student skills)
  github/   .claude-plugin/plugin.json   skills/…               → /github:<name>   (dev-flow skills, none yet)
  tooling/  .claude-plugin/plugin.json   skills/sync-secrets/   → /tooling:sync-secrets (project helpers)
```

- **Naming:** a skill's frontmatter `name` is the part after the colon (`name: login` → `/moodle:login`).
  Plugin-level `agents/` can hold the §8 agents later.
- **Plugins are cached:** Claude Code copies each plugin into `~/.claude/plugins/cache/<marketplace>/<plugin>/<git-sha>/`
  and loads it from there. Consequences:
  - Scripts a skill runs must be executed **from the repo** (e.g. `node plugins/tooling/skills/sync-secrets/sync.mjs`),
    because the cache has no `node_modules` and may hold an older schema.
  - After changing plugin files, run `/tooling:refresh-plugins`, then `/reload-plugins`. It reinstalls each plugin,
    because `claude plugin update` keeps a stale copy when there are uncommitted edits (same commit sha).
  - Verified 2026-12-02 from a fresh clone: the relative marketplace path (`./`) resolves, and the plugins install.
- **Caveat for §8:** plugin subagents ignore `permissionMode`, `mcpServers` and `hooks` in their frontmatter.
  The `tools:` allowlist still applies. If an agent needs a scoped server instance, it can live in `.claude/agents/` instead.
- **Onboarding:** a new developer trusts the folder once, and Claude Code offers the project's marketplace and plugins.
  The fallback is `claude plugin install <name>@kntu-moodle-mcp --scope project`.

---

## 7. Login as a standalone skill

**Decided (2026-12-01):** credentials live in the gitignored `secrets.yaml` (`moodle.username`,
`moodle.password`), and the server signs in by itself:

```
moodle:login skill → login tool (no arguments)
  → server reads moodle.* from MOODLE_SECRETS_FILE (set to secrets.yaml in .mcp.json)
  → password registered for redaction immediately; POST /login/token.php (service=moodle_mobile_app)
  → token saved to the token store; tool returns "Signed in as <fullname>"
```

- **Automatic re-login:** if any non-auth tool hits `AUTH_REQUIRED` (no token or an expired one), the
  registry signs in from the secrets file once and retries the call. An explicit `logout` disables this
  until `login` is called again.
- **Errors:** `CREDENTIALS_MISSING` means the file or its fields are missing or empty. `INVALID_LOGIN` means the
  credentials are wrong. Neither is retried automatically, to avoid locking the account.
- **The model never sees the password.** No tool takes it as an argument, and it is redacted from all output and logs.
- **Without `MOODLE_SECRETS_FILE`** (e.g. an npm install), the server never reads any file and cannot sign in:
  `login` returns `CREDENTIALS_MISSING`. The CLI `kntu-moodle-mcp login [--secrets file]` uses the same secrets file
  (default `./secrets.yaml`). There is no password prompt, no `MOODLE_TOKEN` override, and Moodle's `privatetoken`
  is never stored (removed 2026-12-01).
- **Trade-off, accepted:** the password sits in plain text on disk, protected only by the gitignore and
  the OS user account. A keychain backend can replace the file later without changing the tools.

## 8. Agents: composition (concept only, specific agents designed later)

An agent is a subagent file that:
- lists the skills it may use (`skills:` preloads them),
- gets a **strict** `tools:` allowlist = `Skill` + the union of those skills' tool pools (nothing else
  from the server, and no `Bash`/`Write` unless needed),
- optionally runs its own scoped server instance (`mcpServers:` with `MOODLE_TOOLS=<same list>`), so
  even the server refuses anything outside the agent's scope,
- inherits write confirmation unchanged. **Agents cannot pre-approve writes.**

Illustrative example (not final):

```markdown
---
name: deadline-tracker
description: Checks active assignments and deadlines, sorts them by due date, reports what needs attention.
tools: Skill, mcp__kntu-moodle__auth_status, mcp__kntu-moodle__login, mcp__kntu-moodle__whoami,
       mcp__kntu-moodle__get_upcoming_deadlines, mcp__kntu-moodle__list_calendar_events,
       mcp__kntu-moodle__list_courses, mcp__kntu-moodle__list_assignments, mcp__kntu-moodle__get_assignment
disallowedTools: Agent, Bash, Write, Edit
skills: [moodle:login, moodle:deadlines, moodle:assignments-read]
---
Sequence: moodle:login (only if auth_status says signed out) → moodle:deadlines → moodle:assignments-read
for each item due within 7 days → report sorted by due date.
```

Scope generation: `npm run gen:agent-scope <agent>` computes the `tools:` list and the `MOODLE_TOOLS`
value from the agent's `skills:` list, so the scope never drifts from the skills.

**CI policy checks (`npm run lint:policy`):**
- no skill or agent pre-approves a `write` tool (in `allowed-tools`, or `permissions.allow`),
- every write tool appears in `.claude/settings.json` → `permissions.ask` (generated),
- every tool referenced by a skill/agent exists in the registry,
- each agent's `tools:` ⊆ the union of its skills' pools (+ `Skill`).

---

## 9. Server internals

```
 transport/ (stdio; HTTP later) → server.ts (registry, MOODLE_TOOLS filter, capability filter)
   → tools/ (schemas, formatting) → writes/guard.ts (preview → elicitation → execute → audit)
   → services/ (domain logic, caching) → moodle/client.ts (REST, errors, retry, throttle, files)
   → auth/ (token store, login page, session)
```

- `tools/` never calls `fetch`. `services/` know nothing about MCP. Only `moodle/` knows URLs and `wstoken`.
- **Client:** form-encoded POST with nested params flattened. Moodle answers HTTP 200 even on errors,
  so `{exception, errorcode}` is detected and mapped (`invalidtoken` → `AUTH_REQUIRED`;
  `nopermissions` → `NOT_ALLOWED`; `invalidparameter` → a message the model can fix). Retries 3× on
  network errors and 5xx. Throttled to ~5 req/s with at most 4 calls in flight. 20 s timeout.
- **Output:** compact Markdown `content` + typed `structuredContent`. Moodle HTML is converted to
  Markdown. Dates are shown in Europe/Kyiv with relative hints. Ids are always included. Large lists
  are paginated with `limit`/`offset`.
- **Cache (memory):** site info and courses 30 min, course contents 10 min, grades/deadlines/notifications
  1 min. Downloads are keyed by `timemodified`.
- **Security:** the token lives in the keychain. `token` is redacted from logs and errors. Logs go to
  stderr only. Downloads stay in `MOODLE_DOWNLOAD_DIR`, with traversal-safe names. Uploads come only
  from paths the user names, checked against size and type limits before upload.

---

## 10. Repository layout

```
moodle-mcp/
├─ package.json  tsconfig.json  tsup.config.ts  vitest.config.ts  .env.example
├─ ARCHITECTURE.md  README.md
├─ src/
│  ├─ index.ts                 # CLI: serve | login | logout | whoami | manifest
│  ├─ server.ts  config.ts  log.ts
│  ├─ transport/   stdio.ts  http.ts
│  ├─ auth/        login.ts  loginPage.ts  tokenStore.ts  session.ts
│  ├─ moodle/      client.ts  params.ts  errors.ts  files.ts  functions.ts
│  ├─ services/    site  courses  assignments  grades  calendar  quizzes  files  forums  messages  completion  search
│  ├─ writes/      guard.ts  preview.ts  audit.ts
│  ├─ tools/       registry.ts  <family>.tools.ts …
│  ├─ resources/   course.ts  module.ts  file.ts
│  ├─ cache/       ttlCache.ts
│  └─ format/      html.ts  markdown.ts  time.ts
├─ .claude/
│  ├─ settings.json            # marketplace + enabledPlugins; later: permissions.ask for write tools + PreToolUse hook
│  └─ hooks/confirm-writes.mjs # PreToolUse: force "ask" on kind=write tools (belt and braces)
├─ .claude-plugin/marketplace.json   # local marketplace (§6a)
├─ plugins/
│  ├─ moodle/skills/<name>/SKILL.md  # §6, /moodle:<name>; agents/<agent>.md later (§8)
│  ├─ github/skills/…                # /github:<name>
│  └─ tooling/skills/sync-secrets/   # /tooling:sync-secrets (+ secrets.schema.yaml, sync.mjs)
├─ scripts/
│  ├─ gen-manifest.ts          # registry → tools.manifest.json (name, kind, ws functions)
│  ├─ gen-skills.ts            # fills generated frontmatter in skills
│  ├─ gen-agent-scope.ts       # skills → agent tools: + MOODLE_TOOLS
│  ├─ gen-permissions.ts       # write tools → settings.json permissions.ask
│  ├─ lint-policy.ts           # §8 checks
│  └─ record-fixture.ts        # record + anonymise real WS responses
└─ test/  fixtures/  unit/  e2e/ (in-memory MCP client, incl. elicitation accept/decline paths)
```

Config:
```
MOODLE_URL=https://mdl.kntu.net.ua
MOODLE_SECRETS_FILE=secrets.yaml  # credentials for sign-in (set in .mcp.json)
MOODLE_TOOLS=*                 # allowlist of tool names (agent instances get a narrow list)
MOODLE_READ_ONLY=false         # true = never register write tools
MOODLE_DOWNLOAD_DIR=./moodle-downloads
MOODLE_LANG=uk
MOODLE_LOG_LEVEL=info
```

---

## 11. Roadmap
1. **Phase 0: skeleton. ✅ done (2026-12-01).** Config, logger with redaction, `MoodleClient` (throttle,
   retry, error mapping), token store, CLI login, `auth_status`/`login`/`logout`/`whoami`, tool registry
   + `tools.manifest.json`, `moodle:login` skill, 27 tests.
   Interim choices, to be revisited:
   - The token store is a JSON file (`~/.kntu-moodle-mcp/tokens.json`). The keychain backend comes in Phase 4.
   - ~~The `login` tool returns the terminal command.~~ Superseded: it signs in from `secrets.yaml`, with automatic re-login (§7).
   - The running server re-reads the token store on every tool call, so a CLI login/logout applies without a restart.
   - Tools are filtered by the token's WS functions only if the token was valid at start-up.
2. **Phase 1: read tools + read skills.** Courses, deadlines, assignments, grades, files, notifications,
   quizzes (read).
3. **Phase 2: write pipeline.** `writes/guard.ts` (preview, elicitation, audit), generated
   `permissions.ask` + hook, policy linter. Then the write tools and write skills.
4. **Phase 3: agents.** Agent scope generator and the first agents (to be designed together).
5. **Phase 4: richness and distribution.** Resources, `read_file` extraction, URL-elicitation login,
   HTTP transport, npm publish.

Out of scope: teacher/manager features, and taking quizzes/tests.

---

## 12. Development workflow and push gate

**Decided (2026-12-02):** the repo goes public, so GitHub rulesets can enforce the flow. Features accumulate on
`develop` through PRs; only the user merges; Claude creates PRs and release PRs but merges only on an explicit
`/github:merge <PR#>`.

```
/github:start → work → /tooling:verify → commit ─(pre-commit + commit-msg hooks)─→ /github:pr ─(pre-push hook: full verify)─→
PR into develop ─(CI verify)─→ user merges ──…features accumulate…──→ /github:release → PR develop→main ─(CI)─→ user merges
```

| Layer | Bypassable by | Purpose |
|---|---|---|
| git hooks (`.githooks/`, installed by `npm install`) | `--no-verify`, not installing | fast local feedback; the authoritative local gate is `pre-push` (full verify on exactly the pushed commit) |
| Claude guard (PreToolUse) + merge tickets (UserPromptSubmit) | editing `.claude/settings.json` | Claude can't push to `main`/`develop`, skip hooks, or merge without the user's typed `/github:merge <n>` (independent of permission mode: auto mode may auto-approve "ask") |
| CI (`.github/workflows/verify.yml`) | nothing | same checks in a clean checkout; catches bypassed hooks |
| GitHub ruleset on `main`/`develop` (active, no bypass actors) | admins editing or deleting the ruleset | PR-only (merge commits), required `verify` check pinned to the GitHub Actions app, no force-push or deletion. **No required approvals:** PRs are opened with the owner's token, and GitHub doesn't let authors approve their own PRs |
| GitHub secret scanning + push protection | admins | rejects pushes containing known token formats (an extra layer behind our own secret scan) |

**Who can do what (2026-12-02 audit):** nobody can push to, force-push or delete `main`/`develop`; merging requires a green
`verify`. GitHub can't tell Claude apart from the owner (same token), so "Claude merges only on `/github:merge <n>`" is
enforced locally (guard + ticket), against accidents, not by GitHub. The write token should not keep *Administration*
after setup (it can delete rulesets and the repo). Contributors should fork and open PRs from the fork rather than
become collaborators (personal-repo collaborators can merge any green PR).

Checks (`/tooling:verify`): secrets safety, secret scan (patterns + literal `secrets.yaml` values), Biome lint and
format, typecheck, tests, build, manifest freshness, plugin validation, secrets schema (warn), commit messages and
secret scan of the pushed commits. ESLint was not used because `typescript-eslint` doesn't support TypeScript 7;
Biome lints and formats without depending on the compiler.
