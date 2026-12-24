"""J&J business agent: runs once each morning as a Cloud Run job in the "JJ CRM" Google Cloud project.

1. Reads a snapshot of the J&J CRM (jobs, money, quotes, leads, replies, tasks).
2. Searches Florida with Gemini + Google Search for welding and millwright installation projects
   (end clients and the GCs building for them, never other millwright companies), sized for
   J&J's share at roughly $50K to $250K. New ones go into the CRM as Industrial prospects,
   each with an intro email draft that Jaden reviews and sends himself. The agent sends nothing.
3. Writes the morning report and saves it in the CRM, which sends a phone alert.

It signs in to the CRM with a Google ID token for its own service account (no keys stored anywhere).
Settings come from environment variables; see README.md.
"""
import datetime as dt
import json
import os
import re
import sys
import traceback
import urllib.error
import urllib.request

CRM_URL = os.environ.get("CRM_URL", "https://crm.jjcoastalcomplete.pro/crm").rstrip("/")
# Until the agent code is merged into the live CRM, its routes only exist on the preview copy (same database).
CRM_FALLBACK = os.environ.get("CRM_FALLBACK", "https://crm-agent.j-j-coastal-complete.pages.dev/crm").rstrip("/")
AUDIENCE = "jj-crm-agent"
PROJECT = os.environ.get("GCP_PROJECT") or os.environ.get("GOOGLE_CLOUD_PROJECT", "jj-crm-518218")
LOCATION = os.environ.get("GEMINI_LOCATION", "global")
MODEL = os.environ.get("MODEL", "gemini-3.8-flash")
SEARCHES_PER_DAY = int(os.environ.get("SEARCHES_PER_DAY", "4"))
MIN_SCORE = int(os.environ.get("MIN_SCORE", "6"))
MAX_JOB = int(os.environ.get("MAX_JOB", "250000"))
MIN_JOB = int(os.environ.get("MIN_JOB", "50000"))
SKIP_SEARCH = os.environ.get("SKIP_SEARCH") == "1"
# The bid watcher (team.py bids) covers public bids, so the business agent can leave them out.
SKIP_BIDS = os.environ.get("SKIP_BIDS") == "1"
DRY_RUN = os.environ.get("DRY_RUN") == "1"  # print instead of saving to the CRM

PROFILE = """J&J Coastal Complete LLC (industrial side), Madeira Beach, Florida. Owner Jaden Meadows:
journeyman millwright and journeyman welder (UBC journeyman, Red Seal welding), 15 years in heavy industry:
food processing plants and slaughterhouses (conveyors, kill lines, saws, pumps, hydraulics), paper and pulp
mills, oil sites, mines, hydro dams. Services: equipment installs, setting and optical/motor alignment,
conveyor and packaging line installs/moves/repairs, pumps, hydraulics and process piping, TIG and stick
welding and fabrication, structural and misc. steel, shutdowns and planned maintenance. Licensed, insured
LLC working as a subcontractor; no GC license of its own, but bigger projects come with the licenses needed
through a partner GC and an electrical contractor. Serves all of Florida."""

# Each day runs the public-bid search plus a few of these, rotating, so a week covers them all.
THEMES = [
    "Florida food or beverage processing plants (meat, poultry, seafood, dairy, bakery, citrus, bottling, breweries) announcing a new plant, expansion, new production line or major equipment install",
    "Florida manufacturing plants announcing an expansion, new facility or new production line (metals, plastics, packaging, building products, aerospace parts, boats) where equipment must be set, aligned and welded in",
    "Florida distribution centers, cold storage and warehouses being built or expanded that need conveyor, sortation or material handling installed",
    "Florida ports and terminals (Port Tampa Bay, Port Manatee, JAXPORT, Port Canaveral, Port Everglades, PortMiami, Port of Palm Beach, Port Panama City) projects with conveyors, cranes, crane rail, steel or mechanical install work",
    "Florida phosphate, fertilizer, aggregate, cement, sugar mill and paper mill projects, upgrades, turnarounds or shutdown work needing millwrights, welders or mechanical contractors",
    "Florida water and wastewater plants and pump stations (cities, counties, utilities) with pump, blower, mechanical equipment or process piping install or rehab projects",
    "Florida slaughterhouses, meat packing and poultry processing facilities planning new construction, renovation, kill floor or processing line upgrades",
    "General contractors and design-build firms that won contracts to build or expand food plants, factories or industrial facilities in Florida and will need millwright, welding or equipment setting subcontractors",
]
BID_THEME = ("Open public bids and RFPs in Florida (state agencies, counties, cities, school districts, utilities, ports, "
             "universities) for mechanical equipment installation, millwright work, conveyor work, pump replacement, "
             "structural or miscellaneous steel fabrication and welding, with due dates in the future")


def log(*a):
    print(*a, flush=True)


# ---------- CRM ----------
def id_token():
    import google.auth.transport.requests
    from google.oauth2 import id_token as gid
    return gid.fetch_id_token(google.auth.transport.requests.Request(), AUDIENCE)


def crm(path, body=None):
    url = CRM_URL + path
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method="GET" if body is None else "POST")
    req.add_header("Authorization", "Bearer " + id_token())
    req.add_header("User-Agent", "jj-business-agent/1.0")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"CRM {path} answered {e.code}: {e.read()[:300]!r}") from None


# ---------- Gemini ----------
_client = None


def gemini():
    global _client
    if _client is None:
        from google import genai
        _client = genai.Client(vertexai=True, project=PROJECT, location=LOCATION)
    return _client


def ask(prompt, search=False, schema=None, temperature=0.3):
    from google.genai import types
    cfg = dict(temperature=temperature, thinking_config=types.ThinkingConfig(thinking_level="low"))
    if search:
        cfg["tools"] = [types.Tool(google_search=types.GoogleSearch())]
    if schema:
        cfg["response_mime_type"] = "application/json"
        cfg["response_schema"] = schema
    r = gemini().models.generate_content(model=MODEL, contents=prompt, config=types.GenerateContentConfig(**cfg))
    meta = {"queries": [], "sources": []}
    try:
        gm = r.candidates[0].grounding_metadata
        if gm:
            meta["queries"] = list(gm.web_search_queries or [])
            for ch in gm.grounding_chunks or []:
                if ch.web:
                    meta["sources"].append({"title": ch.web.title, "uri": ch.web.uri})
    except Exception:
        pass
    return (r.text or ""), meta


def parse_json_block(text):
    m = re.search(r"```(?:json)?\s*(\[.*?\])\s*```", text, re.S) or re.search(r"(\[\s*\{.*\}\s*\])", text, re.S)
    if not m:
        return []
    try:
        v = json.loads(m.group(1))
        return v if isinstance(v, list) else []
    except json.JSONDecodeError:
        return []


# ---------- project search ----------
def todays_themes(today):
    n = max(0, SEARCHES_PER_DAY - (0 if SKIP_BIDS else 1))
    start = (today.toordinal() * n) % len(THEMES)
    picks = [THEMES[(start + i) % len(THEMES)] for i in range(min(n, len(THEMES)))]
    return picks if SKIP_BIDS else [BID_THEME] + picks


def search_theme(theme, today):
    prompt = f"""Today is {today.isoformat()}. You find work for this company:
{PROFILE}

Search Google for: {theme}.
Look for real, current opportunities (announced, bid or under way in the last 9 months, or work that starts in the next 18 months).
Only Florida. Only owners, end clients, public agencies or the general contractors building for them.
Never list millwright, welding, rigging or mechanical contracting companies as the client (they are competitors).
For each opportunity, estimate the part J&J could do (installs, setting, alignment, welding, piping, steel)
and keep it if that part could be roughly ${MIN_JOB:,} to ${MAX_JOB:,}, or if a small public bid fits fully.

Return up to 8 opportunities as a JSON array in a ```json block, each object with:
title, client (company or agency name), location (city, FL), county, kind (expansion | new_build | public_bid | maintenance | shutdown),
scope (what J&J would do, one or two sentences), est_low and est_high (numbers, J&J's share in US dollars, your best estimate),
timing (when the work happens), deadline (YYYY-MM-DD if a bid or response is due, else empty),
source_url (the exact article, notice or bid page about this project that you read, never a home page or search page), source_name, website (client's site if known),
phone and email (only if printed on the client's own site or the bid notice, else empty).
If you find nothing that fits, return []."""
    text, meta = ask(prompt, search=True, temperature=0.2)
    items = parse_json_block(text)
    for it in items:
        it["_theme"] = theme[:60]
    return items, meta


SCORE_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "i": {"type": "INTEGER"},
            "keep": {"type": "BOOLEAN"},
            "score": {"type": "INTEGER"},
            "why": {"type": "STRING"},
            "draft_subject": {"type": "STRING"},
            "draft_body": {"type": "STRING"},
        },
        "required": ["i", "keep", "score", "why"],
    },
}


def job_page(url):
    """True only for a page about the job: a bare home page (no path) is not a source."""
    from urllib.parse import urlparse
    try:
        u = urlparse(str(url or ""))
    except ValueError:
        return False
    return u.scheme in ("http", "https") and bool(u.netloc) and bool(u.path.strip("/"))


def norm(s):
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


def score_and_draft(cands, snap, today):
    known = set(snap.get("known", {}).get("companies", []))
    keys = set(snap.get("known", {}).get("find_keys", []))
    fresh = []
    seen = set()
    for c in cands:
        client, title = str(c.get("client") or "").strip(), str(c.get("title") or "").strip()
        if not title or not client or not job_page(c.get("source_url")):
            continue
        k = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9|]+", " ", (client + "|" + title).lower())).strip()[:200]
        if k in keys or k in seen:
            continue
        seen.add(k)
        c["_known_client"] = client.lower() in known
        fresh.append(c)
    if not fresh:
        return []
    listing = json.dumps([{"i": i, **{k: v for k, v in c.items() if not k.startswith("_")}, "already_in_crm": c["_known_client"]} for i, c in enumerate(fresh)], indent=1)[:60000]
    prompt = f"""Today is {today.isoformat()}. You screen project leads for this company:
{PROFILE}

Target: J&J's share of the work about ${MIN_JOB:,} to ${MAX_JOB:,} (start here; bigger later), welding and millwright
installation work first, maintenance contracts second. Florida only.

For each lead below decide keep true or false. Drop it if: the client is a millwright, welding, rigging or mechanical
contractor (a competitor); it is outside Florida; it is finished, cancelled or older news with no work left; J&J's share
is clearly under ${MIN_JOB // 2:,} or the work has nothing to do with installs, welding, millwright or mechanical work;
or the facts look made up or have no source_url.
score 0 to 10 = how likely and how good a fit (size in range, real work for a millwright and welder, timing soon, reachable client).
why = one plain sentence on why it fits.

For kept leads with score {MIN_SCORE} or more, write an intro email draft from Jaden (he reviews and sends it himself):
- draft_subject: short and specific to their project.
- draft_body: plain text. Start "Hi" plus a name only if a real contact name is in the lead, else "Hi {{client}} team".
  First paragraph: "My name is Jaden Meadows. I own J&J Coastal Complete, an industrial mechanic company based in Madeira Beach that works across Florida," then why you are writing about their project.
  One short paragraph tied to their project. Then this list, exactly:
  • Equipment installs, setting and optical/motor alignment
  • Conveyor and packaging line installs, moves and repairs
  • Pumps, hydraulics and process piping
  • TIG and stick welding and fabrication
  • Shutdowns and planned maintenance
  Then exactly: "Bigger projects come with the licenses needed. We're tied in with a GC and an electrical contractor."
  Then an offer to walk the site and price it. Sign off:
  Thanks for your time,
  Jaden Meadows
  J&J Coastal Complete LLC, Industrial Services
  727-627-4122 | jaden@jjcoastalcomplete.pro
  Then a last line: "If you'd rather not hear from me, just reply and I won't email again."
  For a public bid, write instead a short note saying J&J plans to look at the bid documents, with no claims about prequalification.
  Never claim J&J holds a GC license, has worked for them before, or has done a job you were not told about.

Leads:
{listing}"""
    text, _ = ask(prompt, schema=SCORE_SCHEMA, temperature=0.2)
    try:
        verdicts = json.loads(text)
    except json.JSONDecodeError:
        verdicts = parse_json_block(text)
    out = []
    for v in verdicts or []:
        try:
            c = fresh[int(v["i"])]
        except (KeyError, ValueError, IndexError, TypeError):
            continue
        if not v.get("keep") or int(v.get("score") or 0) < MIN_SCORE or not c.get("source_url"):
            continue
        rec = {k: c.get(k) for k in ("title", "client", "location", "county", "kind", "scope", "est_low", "est_high", "timing", "deadline", "source_url", "source_name", "website", "phone", "email")}
        rec.update(score=int(v.get("score") or 0), why=v.get("why", ""), draft_subject=v.get("draft_subject", ""), draft_body=v.get("draft_body", ""))
        out.append(rec)
    out.sort(key=lambda r: -r["score"])
    return out[:15]


def project_search(snap, today):
    cands, queries = [], []
    for theme in todays_themes(today):
        try:
            items, meta = search_theme(theme, today)
            log(f"search: {len(items)} from: {theme[:70]}")
            cands += items
            queries += meta["queries"]
        except Exception as e:
            log("search failed:", theme[:60], e)
    finds = score_and_draft(cands, snap, today) if cands else []
    return finds, queries, len(cands)


# ---------- morning report ----------
def money(n):
    try:
        return "${:,.0f}".format(float(n or 0))
    except (TypeError, ValueError):
        return "$0"


def plain_report(snap, finds):
    m = snap["money"]
    od = [i for i in m["open_invoices"] if i.get("overdue")]
    lines = ["## What needs you"]
    if od:
        lines.append(f"- {len(od)} overdue invoice(s), {money(sum(i['total'] or 0 for i in od))} total.")
    if m["done_not_billed"]:
        lines.append(f"- {len(m['done_not_billed'])} finished job(s) not billed yet.")
    if snap["leads"]["email_replies_3d"]:
        lines.append(f"- {len(snap['leads']['email_replies_3d'])} email repl(ies) in the last 3 days.")
    if snap["leads"]["follow_ups_due"]:
        lines.append(f"- {len(snap['leads']['follow_ups_due'])} follow-up(s) due.")
    if len(lines) == 1:
        lines.append("- Nothing urgent.")
    lines += ["## Money", f"- This month: {money(m['this_month']['revenue'])} revenue (last month {money(m['last_month']['revenue'])})."]
    wk = [f"- {j['scheduled_for']}: {j['title']} ({j.get('company') or j.get('client')})" for j in snap["jobs"]["next_7_days"]]
    lines += ["## Jobs this week"] + (wk or ["- None scheduled."])
    if finds:
        lines += ["## New projects found"] + [f"- {f['title']} ({f['client']}), est. {money(f.get('est_low'))} to {money(f.get('est_high'))}" for f in finds[:5]]
    return "\n".join(lines)


def write_report(snap, finds, search_note, today):
    data = {k: v for k, v in snap.items() if k != "known"}
    data["new_projects_found_today"] = [{k: f.get(k) for k in ("title", "client", "location", "est_low", "est_high", "deadline", "score", "why")} for f in finds]
    data["project_search"] = search_note
    prompt = f"""Today is {today.strftime('%A, %B %-d, %Y')}. Write Jaden's morning report for his businesses
(J&J Coastal: handyman, mobile mechanic, marine, home services in Pinellas; J&J Industrial Worx: millwright and welding across Florida).
His goal is a 7-figure business ($1,000,000 a year, about $83,000 a month).

Use only the numbers and names in the data below. Never invent a job, amount, reply or date. If something is empty, skip it.
Write for a phone: short lines, plain words, no jargon, markdown with ## headings and - bullets, under 300 words.
Sections in this order (skip any with nothing in it):
## What needs you today  (numbered by urgency: replies to answer, overdue invoices, finished jobs to bill, quotes to chase, follow-ups due, tasks due)
## Money  (this month's revenue vs last month, pace vs the $83K/month goal, what's owed)
## Jobs this week
## Leads and outreach  (new leads, replies, cold email numbers)
## New projects found  (top 3 by score: title, client, city, estimate, bid due date)
## One move toward $1M  (one specific, practical suggestion based on the data)

Data:
{json.dumps(data, default=str)[:80000]}"""
    text, _ = ask(prompt, temperature=0.3)
    return text.strip()


def main():
    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=-5))).date()  # Florida (EST); fine for a once-a-day run
    global CRM_URL
    try:
        snap = crm("/agent/snapshot")
    except RuntimeError as e:
        if " 404" not in str(e) or not CRM_FALLBACK:
            raise
        log("live CRM has no agent routes yet; using", CRM_FALLBACK)
        CRM_URL = CRM_FALLBACK
        snap = crm("/agent/snapshot")
    log("snapshot ok:", len(json.dumps(snap)), "bytes")
    finds, queries, raw = [], [], 0
    search_note = "skipped"
    if not SKIP_SEARCH:
        try:
            finds, queries, raw = project_search(snap, today)
            search_note = f"{raw} raw results, {len(finds)} kept after screening"
        except Exception as e:
            traceback.print_exc()
            search_note = f"search failed: {e}"
    saved = {}
    if finds and not DRY_RUN:
        saved = crm("/agent/finds", {"found_on": today.isoformat(), "finds": finds})
        log("finds saved:", saved)
    try:
        body = write_report(snap, finds, search_note, today) or plain_report(snap, finds)
    except Exception as e:
        traceback.print_exc()
        body = plain_report(snap, finds)
    if queries:
        body += "\n\n_Google searches used: " + "; ".join(sorted(set(queries))[:12]) + "_"
    title = "Morning report, " + today.strftime("%b %-d")
    new_n = saved.get("added", len(finds)) if isinstance(saved, dict) else len(finds)
    alert = f"Your morning report is ready." + (f" {new_n} new project{'s' if new_n != 1 else ''} found." if new_n else "")
    if DRY_RUN:
        log(title, "\n", body, "\n\nFINDS:", json.dumps(finds, indent=1)[:6000])
        return
    crm("/agent/report", {"title": title, "body": body, "alert_text": alert, "data": {"search": search_note, "queries": queries[:30]}})
    log("report saved")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)
