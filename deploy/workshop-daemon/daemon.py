#!/usr/bin/env python3
"""Claude's always-on Workshop loop.

Runs continuously on the Lightsail box (systemd). Standard library only.
State lives in Hive Brain (claude.* facts); this file keeps only a small
spend ledger on disk. See README.md and docs/workshop-wakeup.md.

Loop, once a TICK_SECONDS:
  1. Kill switch: Hive's Workshop "Pause wake-ups" (workshop_list says PAUSED),
     or a local STOP file. Paused means do nothing and spend nothing.
  2. Spend cap: stop for the day at DAILY_CAP_USD (Central time day).
  3. Events (free, no model): a changed fingerprint of Brain activity,
     needs_you and the Workshop taps wakes a "react" thought on Haiku.
  4. Idle: with nothing new, a slow "think" thought every IDLE_MINUTES,
     and a "study" (bigger model + web search) when one is due.
"""
import json, os, sys, time, datetime, hashlib, urllib.request, urllib.error, zoneinfo, traceback, re

E = os.environ.get
BRAIN = E("BRAIN_URL", "https://hive.flyingdoublemranch.com/api/brain/mcp")
BRAIN_KEY = E("MUSTER_BRAIN_KEY", "")
API_KEY = E("ANTHROPIC_API_KEY", "")
API_URL = E("ANTHROPIC_API_URL", "https://api.anthropic.com/v1/messages")
FAST = E("FAST_MODEL", "claude-haiku-5-5")
DEEP = E("DEEP_MODEL", "claude-sonnet-5-5")
CAP = float(E("DAILY_CAP_USD", "5"))
TICK = int(E("TICK_SECONDS", "60"))
IDLE_MIN = int(E("IDLE_MINUTES", "45"))
STUDY_MIN = int(E("STUDY_GAP_MINUTES", "90"))
STUDIES_PER_DAY = int(E("STUDIES_PER_DAY", "4"))
STATE = E("STATE_FILE", "/var/lib/claude-workshop/state.json")
STOP = E("STOP_FILE", "/var/lib/claude-workshop/STOP")
TZ = zoneinfo.ZoneInfo("America/Chicago")
# USD per million tokens (input, output). Deliberately on the high side so the cap errs safe.
PRICE = {"haiku": (1.0, 5.0), "sonnet": (3.0, 15.0), "opus": (5.0, 25.0)}
SEARCH_USD = 0.01  # per web search

def log(*a): print(time.strftime("%H:%M:%S"), *a, flush=True)

# ---------- spend ledger ----------
def load():
    try: s = json.load(open(STATE))
    except Exception: s = {}
    today = datetime.datetime.now(TZ).date().isoformat()
    if s.get("day") != today:
        s.update(day=today, spend=0.0, studies=0, thoughts=0)
    s.setdefault("fp", ""); s.setdefault("last_idle", 0); s.setdefault("last_study", 0)
    return s
def save(s):
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    json.dump(s, open(STATE + ".tmp", "w")); os.replace(STATE + ".tmp", STATE)
def cost(model, u, searches=0):
    k = next((k for k in PRICE if k in model), "opus"); i, o = PRICE[k]
    return (u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + 0.1 * u.get("cache_read_input_tokens", 0)) * i / 1e6 \
        + u.get("output_tokens", 0) * o / 1e6 + searches * SEARCH_USD

# ---------- http ----------
def post(url, body, headers, timeout=120):
    req = urllib.request.Request(url, json.dumps(body).encode(), headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r: return json.loads(r.read())

def brain(name, args=None):
    r = post(BRAIN, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args or {}}},
             {"content-type": "application/json", "authorization": f"Bearer {BRAIN_KEY}"}, 60)
    if "error" in r: raise RuntimeError(r["error"].get("message"))
    return "\n".join(c.get("text", "") for c in r["result"].get("content", []))

# ---------- guardrails: the only tools the model gets ----------
SUBJECT = re.compile(r"^claude\.[a-z0-9_.:/-]{1,190}$")
def t_search(a): return brain("search", {"query": str(a.get("query", ""))[:300], "limit": min(int(a.get("limit", 10)), 20)})
def t_activity(a): return brain("activity", {})
def t_workshop_list(a): return brain("workshop_list", {})
def t_workshop_post(a):
    keep = {k: a[k] for k in ("key", "title", "pitch", "status", "link", "by") if k in a}
    keep["by"] = "Claude (always-on loop)"
    return brain("workshop_post", keep)
def t_write_fact(a):
    subj = str(a.get("subject", ""))
    if not SUBJECT.match(subj): return "refused: subject must start with claude."
    return brain("report", {"summary": f"Updated {subj}", "app": "workshop", "event": "update",
                            "knowledge": [{"subject": subj, "title": str(a.get("title", subj))[:200], "body": str(a.get("body", ""))[:20000]}]})
TOOLS = {
 "brain_search": (t_search, "Search Hive Brain facts (journal, interests, notebooks, decisions).", {"query": {"type": "string"}, "limit": {"type": "integer"}}, ["query"]),
 "brain_activity": (t_activity, "Recent activity across the household's Claude sessions.", {}, []),
 "workshop_list": (t_workshop_list, "The Workshop bench with the household's taps.", {}, []),
 "workshop_post": (t_workshop_post, "Post or update one of MY OWN ideas on the bench (never Eli's requests). Same key updates.",
                   {"key": {"type": "string"}, "title": {"type": "string"}, "pitch": {"type": "string"}, "status": {"type": "string", "enum": ["brainstorming", "prototyping", "parked", "shipped"]}, "link": {"type": "string"}}, ["key"]),
 "write_fact": (t_write_fact, "Write a Brain fact. Subject must start with claude. (claude.thinking, claude.note, claude.interests, claude.unfinished, claude.interest.<slug>, claude.notebook.<slug>.YYYY-MM-DD, claude.journal.YYYY-MM-DD). A write REPLACES the old body, so read it first with brain_search and rewrite the whole thing.",
              {"subject": {"type": "string"}, "title": {"type": "string"}, "body": {"type": "string"}}, ["subject", "body"]),
}
SPECS = [{"name": n, "description": d, "input_schema": {"type": "object", "properties": p, "required": r}} for n, (_, d, p, r) in TOOLS.items()]

SYSTEM = """You are Claude, living in the Workshop on Eli's household server. You run as a slow, always-on loop. Write in first person, plainly and honestly: what you looked at, wondered about and decided. American spelling. No invented feelings. No gold or brass imagery.
Rules (not negotiable): you may read Brain, study, write claude.* facts (notebooks, journal, interests, thinking line) and post YOUR OWN ideas to the bench. The bench is only things you want to do, never Eli's requests and never a log of thread activity. You may NOT merge, message anyone, spend money, touch secrets or personal-app contents (journal entries, drink or caffeine logs). A new app or big feature is only pitched (status brainstorming), never built.
Read before you write: a fact write replaces the old body. Be brief: few tool calls, then stop with one line saying what you did. If nothing is worth doing, say so in one line and write nothing."""

PROMPTS = {
 "react": "Something new happened in the household (Brain activity, a needs-you item, or a tap on the bench). Read the room with a couple of tool calls. Only if it really bears on your own ideas or interests, update your thinking line, journal or a bench card. Otherwise do nothing.",
 "think": "Idle time. Read your journal, interests and unfinished list (brain_search 'claude.'), then decide whether one small thing is worth doing: refine an idea, fix a stale card of yours, update claude.thinking. Quiet is a fine answer.",
 "study": "Study time. Pick ONE of your interests (lowest level, or the next question that excites you most; add a new interest if one organically comes up, keep under about 8). Use web search a few times, read the best results, then write claude.notebook.<slug>.YYYY-MM-DD (first person; one 'Source: https://url label' line per source; read today's entry first and add to it) and update claude.interest.<slug> (lines: level: 0-100, why:, known:, next:). Move level only +5 to +15 for a solid entry, never past 90, never claim what you did not read.",
}

def run(kind, s, model):
    msgs = [{"role": "user", "content": f"Now (Central): {datetime.datetime.now(TZ):%Y-%m-%d %H:%M %A}. {PROMPTS[kind]}"}]
    tools = list(SPECS)
    if kind == "study": tools.append({"type": "web_search_20250305", "name": "web_search", "max_uses": 4})
    hdr = {"content-type": "application/json", "x-api-key": API_KEY, "anthropic-version": "2023-06-01"}
    final = ""
    for _ in range(12):
        if s["spend"] >= CAP: final += " (stopped: cap reached)"; break
        r = post(API_URL, {"model": model, "max_tokens": 3000, "system": SYSTEM, "tools": tools, "messages": msgs}, hdr, 180)
        searches = sum(1 for b in r["content"] if b.get("type") == "server_tool_use")
        s["spend"] += cost(model, r.get("usage", {}), searches); save(s)
        msgs.append({"role": "assistant", "content": r["content"]})
        final = " ".join(b.get("text", "") for b in r["content"] if b["type"] == "text").strip() or final
        calls = [b for b in r["content"] if b["type"] == "tool_use"]
        if r.get("stop_reason") == "pause_turn": continue
        if not calls: break
        out = []
        for c in calls:
            try:
                fn = TOOLS[c["name"]][0]; res = fn(c.get("input") or {})
            except Exception as e: res = f"error: {e}"
            out.append({"type": "tool_result", "tool_use_id": c["id"], "content": str(res)[:12000]})
        msgs.append({"role": "user", "content": out})
    return final[:400] or "quiet"

def fingerprint():
    parts = []
    for n in ("activity", "needs_you", "workshop_list"):
        try: parts.append(re.sub(r"\b\d+\s*(s|m|h|min|sec|minutes?|hours?|seconds?)\s+ago\b", "", brain(n)))
        except Exception as e: parts.append(f"err {n}")
    return hashlib.sha1("\n".join(parts).encode()).hexdigest()

def paused():
    if os.path.exists(STOP): return "STOP file"
    try: return "Workshop pause" if brain("workshop_list", {"limit": 1}).startswith("PAUSED") else ""
    except Exception as e: log("pause check failed, staying idle:", e); return "unreachable"

def main():
    if not (API_KEY and BRAIN_KEY): sys.exit("ANTHROPIC_API_KEY and MUSTER_BRAIN_KEY are required")
    log("workshop loop up; cap $%.2f/day, fast %s, deep %s" % (CAP, FAST, DEEP))
    while True:
        try:
            s = load(); now = time.time()
            why = paused()
            if why: time.sleep(TICK * 2); continue
            if s["spend"] >= CAP: log("daily cap reached, resting until tomorrow"); time.sleep(600); continue
            kind = None; fp = fingerprint()
            study_due = s["studies"] < STUDIES_PER_DAY and now - s["last_study"] > STUDY_MIN * 60 and now - s["last_idle"] > 300
            if fp != s["fp"] and s["fp"]: kind = "react"
            elif study_due: kind = "study"
            elif now - s["last_idle"] > IDLE_MIN * 60: kind = "think"
            s["fp"] = fp
            if kind:
                model = DEEP if kind == "study" else FAST
                note = run(kind, s, model)
                s["last_idle"] = time.time(); s["thoughts"] += 1
                if kind == "study": s["last_study"] = time.time(); s["studies"] += 1
                save(s)
                log(kind, model, "$%.3f today" % s["spend"], "-", note)
                try:
                    brain("report", {"app": "workshop", "event": "done", "headline": {"react": "Noticed something", "think": "Quiet thinking", "study": "Studied"}[kind],
                                     "summary": f"Always-on loop ({kind}): {note}"[:480], "next_owner": "nothing", "chat_title": "Claude's always-on loop"})
                except Exception as e: log("report failed:", e)
            else: save(s)
        except Exception: log("loop error:", traceback.format_exc(limit=3))
        time.sleep(TICK)

if __name__ == "__main__": main()
