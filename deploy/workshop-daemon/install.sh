#!/usr/bin/env bash
# Run once on the Lightsail box as root: bash install.sh
# Reads ANTHROPIC_API_KEY and MUSTER_BRAIN_KEY from the environment (never from chat),
# or keeps the existing /etc/claude-workshop.env. Safe to re-run (it is also the update step).
set -euo pipefail
id claude-workshop >/dev/null 2>&1 || useradd --system --home /var/lib/claude-workshop --shell /usr/sbin/nologin claude-workshop
mkdir -p /opt/claude-workshop
if [ -d /opt/claude-workshop/.git ]; then git -C /opt/claude-workshop pull --ff-only; else git clone --depth 1 https://github.com/elliotmai/Hive.git /opt/claude-workshop; fi
if [ ! -f /etc/claude-workshop.env ]; then
  : "${ANTHROPIC_API_KEY:?set ANTHROPIC_API_KEY}" "${MUSTER_BRAIN_KEY:?set MUSTER_BRAIN_KEY}"
  umask 077
  printf 'ANTHROPIC_API_KEY=%s\nMUSTER_BRAIN_KEY=%s\nDAILY_CAP_USD=5\n' "$ANTHROPIC_API_KEY" "$MUSTER_BRAIN_KEY" > /etc/claude-workshop.env
fi
cp /opt/claude-workshop/deploy/workshop-daemon/claude-workshop*.service /opt/claude-workshop/deploy/workshop-daemon/claude-workshop-update.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now claude-workshop && systemctl enable --now claude-workshop-update.timer && systemctl restart claude-workshop
sleep 3; journalctl -u claude-workshop -n 5 --no-pager
