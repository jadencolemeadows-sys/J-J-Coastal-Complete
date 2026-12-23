# J&J agents (Google Cloud)

Six Cloud Run jobs in the project `jj-crm-518218` ("JJ CRM"), one image, all set up by `setup.sh`.
None of them sends email, texts, invoices or quotes, or spends money: they only draft and file in the CRM.

| Job | Runs (Florida time) | What it does |
|---|---|---|
| jj-agent | daily 6:30 AM | morning report + Florida welding/millwright project search (main.py) |
| jj-followup | weekdays 8, 12, 4 | reply drafts for answers, quote check-ins, texts, cold-email follow-ups (team.py followup) |
| jj-bids | daily 7 AM | open Florida public bids, saved with due-date tasks (team.py bids) |
| jj-estimator | weekdays 9, 2 | budget takeoff + draft quote for leads that asked for a price (team.py estimator) |
| jj-billing | weekdays 7:30 AM | draft invoices for finished jobs, late-payment reminder drafts, deposit matches (team.py money) |
| jj-contracts | weekdays 10 AM | Tampa Bay shops, marinas, kitchens, plants, property managers as prospects + intro drafts (team.py contracts) |

CRM side: crm-lib/team.js (routes /crm/agent/team/*, same Google ID token check as below). Estimator margin and labor cost:
settings key `agent_estimator` (JSON, default labor_cost 45, margin_pct 25, contingency_pct 5).
Pause one: `gcloud scheduler jobs pause jj-contracts-schedule --location us-east1`.

## Business agent (main.py)

Runs once a day at 6:30 AM Florida time as the Cloud Run job `jj-agent` in the Google Cloud project
`jj-crm-518218` ("JJ CRM"), started by the Cloud Scheduler job `jj-agent-morning`.

What it does each run:
1. Reads `GET /crm/agent/snapshot` from the J&J CRM: jobs, money, quotes, leads, replies, tasks.
2. Searches Florida with Gemini (Vertex AI) plus Google Search for welding and millwright installation
   projects: public bids every day, plus 3 rotating themes (food plants, factories, warehouses, ports,
   mills and mines, water plants, slaughterhouses, GCs building plants). Screens out competitors and
   out-of-range work (J&J's share about $50K to $250K to start), dedupes against the CRM, and saves the
   rest with `POST /crm/agent/finds`. Each new company becomes an Industrial prospect with an intro email
   draft. The agent never sends email, texts or anything else to anyone.
3. Writes the morning report with Gemini and saves it with `POST /crm/agent/report`; the CRM sends a
   phone alert and shows it on Home and on the Agent page.

Sign-in: the job sends a Google ID token for its service account `jj-agent@jj-crm-518218.iam.gserviceaccount.com`
(audience `jj-crm-agent`). The CRM checks it against Google's public keys and the email saved in
CRM settings as `agent_sa_email`. No key or password is stored anywhere.

Settings (environment variables on the job): `CRM_URL`, `GCP_PROJECT`, `MODEL` (default `gemini-3.8-flash`),
`GEMINI_LOCATION` (`global`), `SEARCHES_PER_DAY` (4), `MIN_JOB` (50000), `MAX_JOB` (250000), `MIN_SCORE` (6),
`SKIP_SEARCH=1`, `DRY_RUN=1` (prints instead of saving).

Set up or update: run `setup.sh` in Cloud Shell. Run it now: `gcloud run jobs execute jj-agent --region us-east1`.
Change the size target later: `gcloud run jobs update jj-agent --region us-east1 --update-env-vars MAX_JOB=500000`.

Cost (Dec 2026 prices): Cloud Run, Cloud Scheduler and Artifact Registry stay inside Google's free monthly
allowance at one short run a day. Google Search grounding: about 4 searches a day, well under the 5,000 free
a month. Gemini 3.8 Flash tokens: roughly $3 to $8 a month. Paid from the trial credit first.
