#!/usr/bin/env bash
# Push using github.writeToken from secrets.yaml for this one command only
# (nothing is stored in git config, remote URLs or the credential manager).
# Usage: scripts/push.sh [git push args...]   e.g. scripts/push.sh -u origin feature/x
set -euo pipefail
cd "$(dirname "$0")/.."
token="$(node scripts/read-secret.cjs github.writeToken)"
basic="$(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')"
GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=1 \
  GIT_CONFIG_KEY_0="http.https://github.com/.extraheader" \
  GIT_CONFIG_VALUE_0="Authorization: Basic $basic" \
  git push "$@" 2>&1 | sed -E 's/(Basic )[A-Za-z0-9+\/=]+/\1***/g'
exit "${PIPESTATUS[0]}"
