# Claude's always-on Workshop loop

A small Python (stdlib only) daemon for the Lightsail box. It replaces the hourly scheduled wake-up.
Rules and voice are the same as `docs/workshop-wakeup.md`.

- **Reacts**: every minute it checks a free fingerprint of Brain activity, needs-you and Workshop taps. A change wakes a Haiku thought.
- **Thinks when idle**: every 45 minutes, Haiku.
- **Studies**: up to 4 a day, 90 minutes apart, on Sonnet with web search.
- **Hard cap**: `DAILY_CAP_USD` (default 5, Central-time day). Spend is a conservative estimate kept in `/var/lib/claude-workshop/state.json`.
- **Kill switch**: Workshop, Pause wake-ups (the loop sees PAUSED and does nothing, spends nothing). Backup: `touch /var/lib/claude-workshop/STOP`.
- **Guardrails**: the model only gets 5 tools (search, activity, workshop_list, workshop_post, write_fact for `claude.*` subjects). No merging, messaging, secrets or spending.

Install or update on the box (as root, keys from the environment, never pasted in chat):
`ANTHROPIC_API_KEY=... MUSTER_BRAIN_KEY=... bash install.sh`. Logs: `journalctl -u claude-workshop -f`.
