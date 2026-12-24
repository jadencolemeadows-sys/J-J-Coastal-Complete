"""J&J agent team: five Cloud Run jobs beside the business agent (main.py), all in the "JJ CRM" project.

    python team.py followup    replies, cold-email follow-ups, quote follow-ups, texts  -> drafts in the CRM
    python team.py bids        open Florida public bids for millwright/welding/conveyor/pump/steel work -> Bids + tasks
    python team.py estimator   leads that asked for a price -> budget estimate + draft quote
    python team.py money       finished jobs -> draft invoices; late invoices -> reminder drafts; deposit matches
    python team.py contracts   Tampa Bay shops, marinas, kitchens, plants, property managers -> prospects + intro drafts

Every agent only drafts and files in the CRM. None of them sends an email or text, sends an invoice or quote,
or spends money: Jaden checks each draft and sends it himself. Uses the same sign-in, Gemini model and helpers
as main.py.
"""
import datetime as dt
import json
import re
import sys
import traceback

import main as core
from main import log, ask, parse_json_block, PROFILE, money

DRY_RUN = core.DRY_RUN

SIGNATURE = """Jaden Meadows
J&J Coastal Complete LLC
727-627-4122 | jaden@jjcoastalcomplete.pro"""

VOICE = f"""Write as Jaden himself, first person, plain and friendly, like a tradesman who knows his work. Short sentences.
Facts about J&J you may use (and nothing else about J&J):
{PROFILE}
If licenses come up, use exactly: "We're tied in with an electrical contractor and a general contractor if needed."
Never name a partner company or a past client. Never invent a price, date, availability, past job, certification or
anything the person said. Never add links. If you would need a fact you do not have, ask for it instead of guessing.
Emails end with:
{SIGNATURE}"""


def today():
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=-5))).date()


def get(path):
    return core.crm(path)


def post(path, body):
    if DRY_RUN:
        log("DRY RUN", path, json.dumps(body)[:3000])
        return {"ok": True, "dry_run": True}
    return core.crm(path, body)


def connect():
    """Live CRM first; until the team code is merged there, use the preview copy (same database)."""
    try:
        return get("/agent/team/known")
    except RuntimeError as e:
        if " 404" not in str(e) or not core.CRM_FALLBACK:
            raise
        log("live CRM has no team routes yet; using", core.CRM_FALLBACK)
        core.CRM_URL = core.CRM_FALLBACK
        return get("/agent/team/known")


def finish(agent, summary, counts, alert=None):
    log(agent, "->", summary, counts)
    post("/agent/team/run", {"agent": agent, "summary": summary, "counts": counts, "alert_text": alert or ""})


def ask_json(prompt, schema, search=False):
    text, meta = ask(prompt, search=search, schema=None if search else schema, temperature=0.2)
    try:
        out = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        out = parse_json_block(text)
    return (out if isinstance(out, list) else []), meta


DRAFT_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "contact_id": {"type": "INTEGER"},
            "skip": {"type": "BOOLEAN"},
            "channel": {"type": "STRING"},
            "subject": {"type": "STRING"},
            "body": {"type": "STRING"},
            "reason": {"type": "STRING"},
            "hot": {"type": "BOOLEAN"},
            "invoice_id": {"type": "INTEGER"},
        },
        "required": ["contact_id", "skip", "reason"],
    },
}


# ---------- 1. follow-ups ----------
def followup():
    d = get("/agent/team/followup")
    t = today()
    items = ([{"type": "reply", **r} for r in d["replies"]] + [{"type": "quote", **q} for q in d["quotes"]]
             + [{"type": "text", **x} for x in d["texts"]] + [{"type": "cold_followup", **c} for c in d["quiet"]])
    if not items:
        finish("followup", "Nothing waiting: no new replies, quotes or texts to answer, and no cold emails due a follow-up.", {"drafts": 0})
        return
    drafts = []
    for i in range(0, len(items), 10):
        batch = items[i:i + 10]
        prompt = f"""Today is {t.isoformat()}. You draft replies and follow-ups for J&J Coastal Complete. Jaden reads every draft and sends it himself.
{VOICE}

For each item decide what to write:
- type "reply": they wrote back. Answer what they actually said or asked, in 50 to 140 words. If they want a price, do not give one:
  say Jaden will put a number together and ask for what he needs (drawings, photos, equipment list, a time to walk the site).
  hot = true when they asked for a price, a meeting, a site visit, or named a project or a date.
  skip = true if it is a clear no, an unsubscribe, or an automatic reply.
- type "quote": a quote was sent ({{option_totals}} are its totals) and has had no answer. Short check-in (40 to 90 words) by quote number,
  offer to answer questions or adjust the scope. Do not change the price.
- type "text": they texted and nobody answered. If sms_opt_in is 1, channel "sms", under 300 characters, no signature.
  Otherwise email if they have an email, else skip.
- type "cold_followup": Jaden emailed them first ({{sent}} emails so far, the first one is in history) and heard nothing.
  sent 1 -> a short, polite second note (40 to 80 words) that points back to the first one and asks one easy question.
  sent 2 -> a last short note (30 to 60 words) that closes the loop and leaves the door open. Never pushy.
channel "email" unless said otherwise. subject: "Re: " plus their subject for replies; short and specific otherwise.
reason: one plain line for Jaden on why this draft and what to check before sending.
Return a JSON array, one object per item, with contact_id copied from the item.

Items:
{json.dumps(batch, default=str)[:70000]}"""
        out, _ = ask_json(prompt, DRAFT_SCHEMA)
        ids = {b["contact_id"] for b in batch}
        for o in out:
            if not o.get("skip") and o.get("contact_id") in ids and (o.get("body") or "").strip():
                hot = bool(o.get("hot"))
                drafts.append({**o, "channel": "sms" if o.get("channel") == "sms" else "email",
                               "follow_up": (t + dt.timedelta(days=2 if hot else 7)).isoformat()})
    res = post("/agent/team/drafts", {"agent": "followup", "drafts": drafts}) if drafts else {"added": 0, "hot": []}
    hot = res.get("hot") or [x.get("contact_id") for x in drafts if x.get("hot")]
    n = res.get("added", len(drafts))
    summary = (f"{n} draft{'s' if n != 1 else ''} ready: {len(d['replies'])} repl{'ies' if len(d['replies']) != 1 else 'y'} to answer, "
               f"{len(d['quotes'])} quote{'s' if len(d['quotes']) != 1 else ''} waiting, {len(d['texts'])} text{'s' if len(d['texts']) != 1 else ''}, "
               f"{len(d['quiet'])} cold follow-up{'s' if len(d['quiet']) != 1 else ''}.")
    if hot and isinstance(hot[0], str):
        summary += " Hot: " + ", ".join(hot[:5]) + "."
    alert = f"{len(hot)} hot repl{'ies' if len(hot) != 1 else 'y'} drafted, answer soon." if hot else None
    finish("followup", summary, {"drafts": n, "hot": len(hot)}, alert)


# ---------- 2. bid watcher ----------
BID_DAILY = ("Florida bid aggregators and e-procurement portals (DemandStar, BidNet Direct Florida, OpenGov Procurement, Bonfire, "
             "MyFloridaMarketPlace, Periscope/BidSync, VendorLink)")
BID_GROUPS = [
    "Tampa Bay counties and cities (Pinellas, Hillsborough, Pasco, Polk, Manatee, Sarasota, Hernando, Citrus; Tampa, St. Petersburg, Clearwater, Largo, Lakeland, Bradenton, Sarasota)",
    "Central Florida counties, cities and utilities (Orange, Osceola, Seminole, Brevard, Volusia, Lake, Sumter; Orlando, OUC, Kissimmee, Toho Water)",
    "Northeast and North Florida public owners (Duval, JEA, St. Johns, Clay, Nassau, Alachua, GRU, Leon, City of Tallahassee, Escambia, Bay, Okaloosa)",
    "South and Southwest Florida public owners (Miami-Dade, Broward, Palm Beach, Lee, Collier, Charlotte, St. Lucie, Martin; their water and sewer departments)",
    "Florida seaports and airports (Port Tampa Bay, Port Manatee, JAXPORT, Port Canaveral, Port Everglades, PortMiami, Port of Palm Beach, Port Panama City; TPA, MCO, MIA, FLL, JAX, PIE, SRQ)",
    "Florida water, wastewater and stormwater agencies (Tampa Bay Water, SWFWMD, SFWMD, SJRWMD, county utilities, regional water authorities) and pump station rehab work",
    "Florida universities, colleges, school districts, hospitals and state agencies (FDOT, DMS, FDC, USF, UF, FSU, UCF) mechanical, steel and equipment work",
    "Florida public bids for conveyor, baggage handling, material handling, crane, hoist, lift station, generator set and structural or miscellaneous steel work",
]
WORK = ("mechanical equipment installation, millwright work, conveyor or baggage system work, pump, motor or blower replacement, "
        "process or mechanical piping, structural or miscellaneous steel fabrication and welding, crane or hoist work, handrail and platforms, "
        "equipment removal and setting, or maintenance contracts for any of these")

BID_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "i": {"type": "INTEGER"}, "keep": {"type": "BOOLEAN"}, "score": {"type": "INTEGER"}, "why": {"type": "STRING"},
            "how_to_bid": {"type": "STRING"}, "est_low": {"type": "NUMBER"}, "est_high": {"type": "NUMBER"},
        },
        "required": ["i", "keep", "score", "why"],
    },
}


def bid_key(c):
    """Same as keyOf() in crm-lib/team.js, so a bid already saved is never saved twice."""
    raw = (str(c.get("agency") or "") + "|" + str(c.get("number") or c.get("title") or "")).lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9|]+", " ", raw)).strip()[:200]


def bids():
    known = connect()
    t = today()
    keys = set(known.get("bid_keys", []))
    groups = [BID_DAILY] + [BID_GROUPS[(t.toordinal() * 3 + k) % len(BID_GROUPS)] for k in range(3)]
    cands, queries = [], []
    for g in groups:
        prompt = f"""Today is {t.isoformat()}. Search Google for OPEN public bids, RFPs, ITBs and RFQs in Florida from: {g}.
Only solicitations still open (due date after {(t + dt.timedelta(days=2)).isoformat()}) for: {WORK}.
Skip design-only, consulting, janitorial, IT, paving, roofing, landscaping, vehicle purchases and anything closed or awarded.
Return up to 8 as a JSON array in a ```json block, each with: title, agency, number (solicitation number), location (city, FL), county,
due_date (YYYY-MM-DD), prebid_date (YYYY-MM-DD or empty), prebid_mandatory (true/false), scope (two sentences on the work),
source_url (the page you read it on), docs_url (where documents are posted, if shown), phone and email (only the procurement contact printed on the notice).
If nothing fits, return []."""
        try:
            text, meta = ask(prompt, search=True, temperature=0.2)
            items = parse_json_block(text)
            log(f"bids: {len(items)} from {g[:60]}")
            cands += items
            queries += meta["queries"]
        except Exception as e:
            log("bid search failed:", g[:50], e)
    fresh, seen = [], set()
    for c in cands:
        k = bid_key(c)
        due = str(c.get("due_date") or "")
        if not c.get("title") or not c.get("agency") or not core.job_page(c.get("source_url")) or k in keys or k in seen or due < (t + dt.timedelta(days=2)).isoformat():
            continue
        seen.add(k)
        fresh.append(c)
    kept = []
    if fresh:
        prompt = f"""Today is {t.isoformat()}. Screen these Florida public bids for this company:
{PROFILE}
keep = true only if J&J could bid it as the prime or price the mechanical, millwright, welding or steel part for a GC:
real installation, repair, fabrication or maintenance work, open, in Florida, and not a design or supply-only contract.
score 0-10 (fit, size worth chasing, enough time to bid, mandatory pre-bid still ahead). why: one plain sentence.
est_low/est_high: rough value of J&J's part in dollars (say 0 if you cannot tell).
how_to_bid: one or two plain sentences on the next step (for example: register on the portal named in the notice, download the documents, attend the pre-bid on its date, bond or license requirements the notice states). Use only what the notice says.
Bids:
{json.dumps([{"i": i, **c} for i, c in enumerate(fresh)], default=str)[:60000]}"""
        verdicts, _ = ask_json(prompt, BID_SCHEMA)
        for v in verdicts:
            try:
                c = fresh[int(v["i"])]
            except (KeyError, ValueError, IndexError, TypeError):
                continue
            if v.get("keep") and int(v.get("score") or 0) >= 5:
                kept.append({**c, "score": int(v.get("score") or 0), "why": v.get("why", ""), "how_to_bid": v.get("how_to_bid", ""),
                             "est_low": v.get("est_low") or None, "est_high": v.get("est_high") or None})
    res = post("/agent/team/bids", {"bids": kept}) if kept else {"added": 0, "tasks": 0}
    n = res.get("added", len(kept))
    top = sorted(kept, key=lambda b: -b["score"])[:3]
    summary = f"{n} new open bid{'s' if n != 1 else ''} saved from {len(cands)} found" + (
        ": " + "; ".join(f"{b['title']} ({b['agency']}), due {b['due_date']}" for b in top) if top else ".")
    strong = [b for b in kept if b["score"] >= 8]
    alert = f"{len(strong)} strong bid{'s' if len(strong) != 1 else ''} found. Due dates are on your task list." if strong else None
    finish("bids", summary, {"found": len(cands), "saved": n, "tasks": res.get("tasks", 0), "searches": len(queries)}, alert)


# ---------- 3. estimator ----------
EST_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "enough_info": {"type": "BOOLEAN"}, "title": {"type": "STRING"}, "trade": {"type": "STRING"}, "summary": {"type": "STRING"},
        "assumptions": {"type": "ARRAY", "items": {"type": "STRING"}}, "questions": {"type": "ARRAY", "items": {"type": "STRING"}},
        "materials": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"desc": {"type": "STRING"}, "qty": {"type": "NUMBER"}, "unit": {"type": "STRING"}, "cost": {"type": "NUMBER"}, "supplier": {"type": "STRING"}, "search": {"type": "STRING"}}}},
        "rentals": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"desc": {"type": "STRING"}, "qty": {"type": "NUMBER"}, "days": {"type": "NUMBER"}, "rate": {"type": "NUMBER"}, "supplier": {"type": "STRING"}, "search": {"type": "STRING"}}}},
        "labor": {"type": "ARRAY", "items": {"type": "OBJECT", "properties": {"desc": {"type": "STRING"}, "hours": {"type": "NUMBER"}, "crew": {"type": "NUMBER"}}}},
    },
    "required": ["enough_info"],
}
MAX_ESTIMATES = 5


def estimator():
    d = get("/agent/team/estimator")
    st, cands = d["settings"], d["candidates"]
    thin, out = [], []
    for c in cands[:MAX_ESTIMATES * 2]:
        if len(out) >= MAX_ESTIMATES:
            break
        prompt = f"""You write budget takeoffs for this company:
{PROFILE}
Read everything known about this lead (details, emails, texts, project notes). If the work is clear enough to price a budget number,
set enough_info true and write the takeoff; otherwise set enough_info false and list in questions what Jaden needs to ask.
Takeoff rules: every material with a realistic quantity (fasteners, consumables, welding rod/wire, gas, waste allowance) and a
realistic 2026 Florida cost per unit before markup; every rental with days and a cost per day; labor split into tasks with hours and crew size
(include travel, setup, rigging, alignment, testing and cleanup). Do not add profit or contingency; the CRM adds them
(labor cost ${st['labor_cost']}/hr per person, {st['margin_pct']}% margin, {st['contingency_pct']}% contingency).
summary: 2 to 5 plain sentences describing the work for the customer. assumptions: what you assumed. questions: what to check on site.
title: a short name for the job. Use Jaden's price book below for anything it covers (price is his sell price, cost his cost).
Price book: {json.dumps(d.get('prices', []))[:8000]}
Lead: {json.dumps(c, default=str)[:20000]}"""
        try:
            text, _ = ask(prompt, schema=EST_SCHEMA, temperature=0.2)
            r = json.loads(text)
        except Exception as e:
            log("estimate failed for", c.get("contact_id"), e)
            continue
        if not r.get("enough_info") or not (r.get("labor") or r.get("materials")):
            thin.append(c.get("company") or c.get("name"))
            continue
        out.append({**r, "contact_id": c["contact_id"]})
    res = post("/agent/team/estimates", {"estimates": out}) if out else {"made": 0, "quotes": []}
    made = res.get("made", len(out))
    total = sum(q.get("bid", 0) for q in res.get("quotes", []))
    summary = (f"{made} draft quote{'s' if made != 1 else ''} written" + (f", about {money(total)} in all" if total else "")
               + (f". Need more detail before pricing: {', '.join(thin[:6])}." if thin else "."))
    finish("estimator", summary, {"quotes": made, "need_info": len(thin), "value": round(total)},
           f"{made} draft quote{'s' if made != 1 else ''} ready to check, about {money(total)}." if made else None)


# ---------- 4. billing ----------
def money_agent():
    d = get("/agent/team/money")
    t = today()
    priced = [j["job_id"] for j in d["unbilled"] if (j.get("amount") or 0) > 0]
    no_price = [j for j in d["unbilled"] if not (j.get("amount") or 0) > 0]
    inv = post("/agent/team/invoices", {"job_ids": priced}) if priced else {"made": 0}
    drafts = []
    late = [o for o in d["overdue"] if o.get("email")]
    if late:
        prompt = f"""Today is {t.isoformat()}. Draft payment reminder emails from Jaden for these late invoices.
{VOICE}
One email per invoice, 40 to 90 words. Use only the invoice number, total, due date and name given.
Tone by days_late: up to 14 days friendly ("just a reminder"); 15 to 30 days direct and polite; over 30 days ask them to call
727-627-4122 to sort out payment. Include the line "You can view and pay it here: {{{{invoice_link}}}}" exactly, with that placeholder.
subject: "Invoice " plus the number. Copy contact_id and invoice_id from the item. reason: one line for Jaden.
Invoices: {json.dumps(late, default=str)[:30000]}"""
        out, _ = ask_json(prompt, DRAFT_SCHEMA)
        ok_ids = {(o["contact_id"], o["invoice_id"]) for o in late}
        drafts = [{**o, "channel": "email"} for o in out if not o.get("skip") and (o.get("contact_id"), o.get("invoice_id")) in ok_ids
                  and "{{invoice_link}}" in (o.get("body") or "")]
    rem = post("/agent/team/drafts", {"agent": "money", "drafts": drafts}) if drafts else {"added": 0}
    lines = []
    if inv.get("made"):
        lines.append(f"{inv['made']} invoice draft{'s' if inv['made'] != 1 else ''} for finished jobs")
    if rem.get("added"):
        lines.append(f"{rem['added']} late-payment reminder{'s' if rem['added'] != 1 else ''} drafted")
    if no_price:
        lines.append(f"{len(no_price)} finished job{'s' if len(no_price) != 1 else ''} with no price yet: " + ", ".join(j["title"] for j in no_price[:4]))
    for m in d["payment_matches"][:5]:
        p, i0 = m["payment"], m["invoices"][0]
        lines.append(f"{money(p['amount'])} {p.get('source') or ''} from {p.get('sender') or 'someone'} looks like invoice {i0['number']} ({i0.get('company') or i0.get('name')})")
    if d["plans"].get("n"):
        lines.append(f"maintenance plans bring in about {money(d['plans']['mrr'])} a month ({d['plans']['n']} active)")
    summary = ("; ".join(lines) + ".") if lines else "Nothing to bill or chase today."
    summary = summary[0].upper() + summary[1:]
    n = inv.get("made", 0) + rem.get("added", 0)
    finish("money", summary, {"invoices": inv.get("made", 0), "reminders": rem.get("added", 0), "matches": len(d["payment_matches"])},
           f"{n} billing draft{'s' if n != 1 else ''} ready to check." if n else None)


# ---------- 5. contracts finder (Tampa Bay) ----------
SEGMENTS = [
    ("auto repair, collision, tire and fleet shops", "shop air systems and compressors, lifts, tire machines, shop piping, mini splits, welding repairs and fabrication"),
    ("marinas, boatyards and dry-stack boat storage", "marine mechanic work, boat lifts and forklifts attachments, dock hardware welding, pumps, monthly upkeep"),
    ("commercial kitchens, restaurant groups, breweries and food producers", "stainless welding, equipment installs and moves, conveyors, pumps, preventive maintenance"),
    ("small manufacturers, machine shops, fabricators and packaging plants", "equipment moves and setting, alignment, conveyor repair, maintenance welding, planned shutdown help"),
    ("property management companies, HOAs and vacation rental managers", "monthly maintenance plans, make-ready and repair work across many units"),
    ("cold storage, food distribution and warehouse operators", "dock equipment, conveyors, racking repairs, pumps and planned maintenance"),
]
AREA = "Pinellas, Hillsborough and Pasco counties (Tampa Bay, Florida)"
LEAD_SCHEMA = {
    "type": "ARRAY",
    "items": {"type": "OBJECT", "properties": {
        "i": {"type": "INTEGER"}, "keep": {"type": "BOOLEAN"}, "score": {"type": "INTEGER"}, "why": {"type": "STRING"},
        "service": {"type": "STRING"}, "est_monthly": {"type": "NUMBER"}, "draft_subject": {"type": "STRING"}, "draft_body": {"type": "STRING"}},
        "required": ["i", "keep", "score", "why"]},
}


def contracts():
    known = connect()
    t = today()
    have = set(known.get("companies", []))
    emails = set(known.get("emails", []))
    segs = [SEGMENTS[(t.toordinal() * 2 + k) % len(SEGMENTS)] for k in range(2)]
    cands, queries = [], []
    for who, need in segs:
        prompt = f"""Search Google for {who} in {AREA} that are likely to need recurring outside help with: {need}.
Prefer businesses with several locations, a growing site, a new building or expansion, or a job post for a maintenance tech (a sign they need help).
Skip national chains that use corporate vendors, and skip any company that sells handyman, mechanical, welding or millwright services (competitors).
Return up to 10 as a JSON array in a ```json block, each with: company, kind, address (street, city), website, phone and email
(only if printed on the company's own site), evidence (one sentence on why they need the help, from what you read), source_url (page you read)."""
        try:
            text, meta = ask(prompt, search=True, temperature=0.3)
            items = parse_json_block(text)
            log(f"contracts: {len(items)} from {who}")
            for it in items:
                it["segment"] = who
            cands += items
            queries += meta["queries"]
        except Exception as e:
            log("contracts search failed:", who, e)
    fresh, seen = [], set()
    for c in cands:
        co = str(c.get("company") or "").strip().lower()
        em = str(c.get("email") or "").strip().lower()
        if not co or co in have or co in seen or (em and em in emails) or not c.get("source_url"):
            continue
        seen.add(co)
        fresh.append(c)
    kept = []
    if fresh:
        prompt = f"""Screen these Tampa Bay businesses as clients for a monthly service plan from J&J Coastal Complete.
{VOICE}
keep = true if they plausibly need recurring mechanical, welding, equipment or maintenance help that J&J does, and are not a competitor or a national chain.
score 0-10. why: one plain sentence. service: what J&J would sell them in a few words (for example "Shop & Business plan").
est_monthly: a rough monthly plan value in dollars (0 if unsure).
For kept ones with score 6 or more and an email, write an intro email (90 to 150 words):
draft_subject short and specific to them. draft_body starts "Hi {{company}} team," then "My name is Jaden Meadows. I own J&J Coastal Complete,
based in Madeira Beach." Then one sentence tied to their business from the evidence, two or three short lines on what J&J would handle for them,
then the offer: a monthly service plan priced by quote, with a set visit each month and first call when something breaks,
and an offer to stop by and look at the shop. End with the signature, then "If you'd rather not hear from me, just reply and I won't email again."
Businesses:
{json.dumps([{"i": i, **c} for i, c in enumerate(fresh)], default=str)[:50000]}"""
        verdicts, _ = ask_json(prompt, LEAD_SCHEMA)
        for v in verdicts:
            try:
                c = fresh[int(v["i"])]
            except (KeyError, ValueError, IndexError, TypeError):
                continue
            if v.get("keep") and int(v.get("score") or 0) >= 6:
                kept.append({**c, "why": v.get("why") or c.get("evidence", ""), "service": v.get("service"), "est_monthly": v.get("est_monthly"),
                             "draft_subject": v.get("draft_subject", ""), "draft_body": v.get("draft_body", "") if c.get("email") else ""})
    kept = kept[:10]
    res = post("/agent/team/leads", {"agent": "contracts", "leads": kept}) if kept else {"added": 0, "drafts": 0}
    n = res.get("added", len(kept))
    summary = (f"{n} new Tampa Bay prospect{'s' if n != 1 else ''} ({', '.join(s[0] for s in segs)}), "
               f"{res.get('drafts', 0)} with an intro email draft" + (": " + ", ".join(k["company"] for k in kept[:5]) if kept else "") + ".")
    finish("contracts", summary, {"found": len(cands), "added": n, "drafts": res.get("drafts", 0), "searches": len(queries)})


AGENTS = {"followup": followup, "bids": bids, "estimator": estimator, "money": money_agent, "contracts": contracts}


def run(name):
    if name not in AGENTS:
        sys.exit(f"Pick one of: {', '.join(AGENTS)}")
    if name not in ("bids", "contracts"):
        connect()
    try:
        AGENTS[name]()
    except Exception as e:
        traceback.print_exc()
        try:
            post("/agent/team/run", {"agent": name, "summary": f"Run failed: {str(e)[:300]}", "counts": {"error": 1}})
        except Exception:
            pass
        sys.exit(1)


if __name__ == "__main__":
    run(sys.argv[1] if len(sys.argv) > 1 else "")
