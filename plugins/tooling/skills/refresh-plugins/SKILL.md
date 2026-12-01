---
name: refresh-plugins
description: Reload the project's local plugins (moodle, github, tooling) into Claude Code's plugin cache after editing any file under plugins/ or .claude-plugin/, including uncommitted edits. Use after changing a skill, adding a skill or plugin, or when a skill seems to run an old version.
allowed-tools: Bash(node plugins/tooling/skills/refresh-plugins/refresh.mjs:*)
---

# /tooling:refresh-plugins

Claude Code runs plugins from a cached copy (`~/.claude/plugins/cache/kntu-moodle-mcp/<plugin>/<git-sha>/`),
not from `plugins/`. Edits only take effect after the cache is refreshed.

## Run it
From the repo root:
```bash
node plugins/tooling/skills/refresh-plugins/refresh.mjs              # all plugins in marketplace.json
node plugins/tooling/skills/refresh-plugins/refresh.mjs moodle       # only the named plugin(s)
```

It runs `claude plugin marketplace update kntu-moodle-mcp`, then **reinstalls** each plugin at project scope.
Plain `claude plugin update` isn't enough: the cache is keyed by the git commit, so with uncommitted edits it
reports "already at the latest version" and keeps the stale copy. Reinstalling re-copies the working tree
and leaves `.claude/settings.json` unchanged. Plugins newly added to `marketplace.json` are installed.

## Then
1. Report each plugin's line (`reinstalled (<sha>)` / `installed` / `FAILED: …`).
2. Tell the user to run **`/reload-plugins`** (or restart the session). You can't run that command yourself, and
   the refreshed skills aren't active until it runs.
3. On `FAILED`, show the message. Common causes: invalid `plugin.json` or `marketplace.json` (check with
   `claude plugin validate ./`), or the `claude` CLI not on PATH (exit code 2).
