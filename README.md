# kntu-moodle-mcp

MCP server + Claude Code skills for the KNTU Moodle (**https://mdl.kntu.net.ua**), acting as the
signed-in **student**. See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.

**Status: Phase 0.** Skeleton, sign-in, `auth_status` / `login` / `logout` / `whoami` tools, and the `moodle-login` skill.

## Setup

```bash
npm install
npm run build
node dist/index.js login      # prompts for Moodle username + password; stores only the token
node dist/index.js status     # check
```

The token is saved in `~/.kntu-moodle-mcp/tokens.json` (override with `MOODLE_HOME`).
The password is never stored.

## Use with Claude Code

The project ships a `.mcp.json` that registers the server as `kntu-moodle` (run `npm run build` first).
Open the folder in Claude Code and approve the server. Tools appear as `mcp__kntu-moodle__<tool>`.
The `moodle-login` skill lives in `.claude/skills/`.

To register it for use from any folder:

```bash
claude mcp add kntu-moodle -s user -- node "<absolute path>/dist/index.js"
```

## Commands

| | |
|---|---|
| `npm run build` | bundle to `dist/` |
| `npm test` | unit + in-memory MCP e2e tests |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run manifest` | regenerate `tools.manifest.json` (tool names, kinds, WS functions) |
| `npm run inspect` | open the MCP Inspector against the built server |

## Configuration

See [.env.example](.env.example). The most relevant settings are `MOODLE_TOOLS` (tool allowlist),
`MOODLE_READ_ONLY`, and `MOODLE_LANG`.
