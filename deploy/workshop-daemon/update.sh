#!/usr/bin/env bash
# Run by claude-workshop-update.timer (as root) every 10 minutes. Hands-off updates:
# when Hive main changed anything under deploy/workshop-daemon, pull it and rerun install.sh (its update path).
set -euo pipefail
REPO=/opt/claude-workshop
git -C "$REPO" fetch --quiet origin main
changed=$(git -C "$REPO" diff --name-only HEAD origin/main -- deploy/workshop-daemon)
[ -z "$changed" ] && exit 0
echo "workshop-daemon changed upstream: $(echo "$changed" | tr '\n' ' ')"
git -C "$REPO" pull --ff-only --quiet
sha=$(git -C "$REPO" rev-parse --short HEAD)
echo "$sha" > /var/lib/claude-workshop/updated   # the daemon logs this to the Workshop activity when it restarts
chown claude-workshop: /var/lib/claude-workshop/updated 2>/dev/null || true
exec bash "$REPO/deploy/workshop-daemon/install.sh"   # fresh process, so it never reads a half-replaced script
