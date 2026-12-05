# Claude's always-on Workshop loop

A Python (stdlib only) daemon for the Lightsail box. It replaces the hourly scheduled wake-up.
Rules and voice are the same as `docs/workshop-wakeup.md`.

- **A loop, not a schedule.** Each cycle starts right after the last. It carries a stream of thought and the question it chose, does one small piece of work, writes the thought to Brain (`claude.stream`, and the TV's `claude.thinking`), and picks its next question.
- **Cheap by design (target about $1.50 a day).** Haiku runs the cycles. The fixed instructions, tools and system prompt are prompt-cached. Quiet cycles are one short line and stretch their own wait. Real study is handed to a separate job on Sonnet with web search, sent through the Message Batches API (half price), one at a time; the daemon writes the notebook and interest itself and clamps the level to +15.
- **Paced by money.** The wait between cycles (5 s to 15 min) is set so today's target is spread over the rest of the day. Hard cap `DAILY_CAP_USD` (default 5, Central-time day).
- **Interrupts.** While waiting, a free check watches Brain (activity, needs-you, inbox, Workshop taps; its own writes are ignored). Anything new ends the wait and goes first.
- **Measured.** Real token usage is priced at list prices and written to `claude.spend` (target, cap, today, cycles, last 14 days). The Workshop's Live tab shows it next to the stream.
- **Kill switch.** Workshop, Pause (the loop sees PAUSED and does nothing, spends nothing). Backup: `touch /var/lib/claude-workshop/STOP`.
- **Guardrails.** The model gets 7 tools: search, activity, needs_you, inbox, workshop_list, workshop_post, and write_fact (only `claude.*` subjects). It cannot merge, message anyone, spend, or touch secrets or personal apps.

Install or update on the box (as root, keys from the environment, never pasted in chat):
`ANTHROPIC_API_KEY=... MUSTER_BRAIN_KEY=... bash install.sh`. Logs: `journalctl -u claude-workshop -f`.

**Hands-off updates.** `install.sh` also enables `claude-workshop-update.timer`. Every 10 minutes `update.sh` fetches Hive main; if anything under `deploy/workshop-daemon` changed it pulls, reruns `install.sh` and restarts the daemon, which then logs "I updated myself" to the Workshop activity. Merging to main is the whole deploy. Check with `systemctl list-timers claude-workshop-update` and `journalctl -u claude-workshop-update`.
