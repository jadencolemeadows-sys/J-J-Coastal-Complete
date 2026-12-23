#!/usr/bin/env bash
# Sets up all six J&J agents in the "JJ CRM" Google Cloud project. Run it in Cloud Shell:
#   bash <(curl -fsSL https://crm-team.j-j-coastal-complete.pages.dev/crm-lib/gcp-agent/setup.sh)
# It turns on the Google services the agents use (Vertex AI Gemini, Cloud Run, Cloud Scheduler, Cloud Build,
# Artifact Registry), creates the agents' own service account, builds one image, deploys six jobs, puts each on
# its schedule (Florida time), and runs the business agent and the follow-up agent once.
# The agents only write drafts and lists in the CRM. None of them sends email, texts or invoices, or spends money.
# Run it again any time to update the agents; it changes nothing else in the project.
set -euo pipefail
PROJECT="${PROJECT:-jj-crm-518218}"
REGION="${REGION:-us-east1}"
BASE="${BASE:-https://crm-team.j-j-coastal-complete.pages.dev/crm-lib/gcp-agent}"
CRM_URL="${CRM_URL:-https://crm.jjcoastalcomplete.pro/crm}"
CRM_FALLBACK="${CRM_FALLBACK:-https://crm-team.j-j-coastal-complete.pages.dev/crm}"
SA_NAME=jj-agent
SA="$SA_NAME@$PROJECT.iam.gserviceaccount.com"
REPO=jj-agents
IMAGE="$REGION-docker.pkg.dev/$PROJECT/$REPO/agent:latest"
ENV="CRM_URL=$CRM_URL,CRM_FALLBACK=$CRM_FALLBACK,GCP_PROJECT=$PROJECT,MODEL=gemini-3.8-flash"

echo "== Project $PROJECT"
gcloud config set project "$PROJECT" >/dev/null
NUM=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')

echo "== Turning on Google services (takes a minute)"
gcloud services enable aiplatform.googleapis.com run.googleapis.com cloudscheduler.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com iamcredentials.googleapis.com

echo "== Agent service account"
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SA_NAME" --display-name="J&J agents"
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/aiplatform.user --condition=None --quiet >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$NUM-compute@developer.gserviceaccount.com" --role=roles/run.builder --condition=None --quiet >/dev/null || true

echo "== Getting the agent code"
DIR="$HOME/jj-agent"; mkdir -p "$DIR"; cd "$DIR"
for f in main.py team.py requirements.txt Dockerfile; do curl -fsSL "$BASE/$f" -o "$f"; done
python3 -c "import ast; [ast.parse(open(f).read()) for f in ('main.py','team.py')]"

echo "== Building the agent image once"
gcloud artifacts repositories describe "$REPO" --location "$REGION" >/dev/null 2>&1 || \
  gcloud artifacts repositories create "$REPO" --repository-format=docker --location "$REGION" --quiet
gcloud builds submit --tag "$IMAGE" --quiet .

# name | command args | schedule (cron, Florida time) | extra env | timeout seconds
JOBS=(
  "jj-agent|main.py|30 6 * * *|SEARCHES_PER_DAY=4,MAX_JOB=250000,MIN_JOB=50000,SKIP_BIDS=1|900"
  "jj-followup|team.py,followup|0 8,12,16 * * 1-5||600"
  "jj-bids|team.py,bids|0 7 * * *||900"
  "jj-estimator|team.py,estimator|0 9,14 * * 1-5||900"
  "jj-billing|team.py,money|30 7 * * 1-5||600"
  "jj-contracts|team.py,contracts|0 10 * * 1-5||900"
)
for row in "${JOBS[@]}"; do
  IFS='|' read -r NAME ARGS CRON EXTRA TMO <<<"$row"
  echo "== $NAME"
  gcloud run jobs deploy "$NAME" --image "$IMAGE" --region "$REGION" --service-account "$SA" \
    --command python --args "$ARGS" --set-env-vars "$ENV${EXTRA:+,$EXTRA}" \
    --task-timeout "$TMO" --max-retries 0 --memory 1Gi --quiet
  gcloud run jobs add-iam-policy-binding "$NAME" --region "$REGION" --member="serviceAccount:$SA" --role=roles/run.invoker --quiet >/dev/null
  URI="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$NAME:run"
  if gcloud scheduler jobs describe "$NAME-schedule" --location "$REGION" >/dev/null 2>&1; then
    gcloud scheduler jobs update http "$NAME-schedule" --location "$REGION" --schedule "$CRON" --time-zone "America/New_York" --uri "$URI" --http-method POST --oauth-service-account-email "$SA" --quiet >/dev/null
  else
    gcloud scheduler jobs create http "$NAME-schedule" --location "$REGION" --schedule "$CRON" --time-zone "America/New_York" --uri "$URI" --http-method POST --oauth-service-account-email "$SA" --quiet >/dev/null
  fi
done
# The first version of the business agent used a schedule with another name; keep only one.
gcloud scheduler jobs delete jj-agent-morning --location "$REGION" --quiet >/dev/null 2>&1 || true

echo "== First run of the business agent and the follow-up agent (a few minutes)"
gcloud run jobs execute jj-agent --region "$REGION" --wait || echo "The business agent did not finish cleanly. Logs: gcloud run jobs executions list --job jj-agent --region $REGION"
gcloud run jobs execute jj-followup --region "$REGION" --wait || echo "The follow-up agent did not finish cleanly. Logs: gcloud run jobs executions list --job jj-followup --region $REGION"
echo "== Done. Reports, drafts and bids are on the Agent page in the CRM (Agent > Team)."
echo "To pause one agent: gcloud scheduler jobs pause NAME-schedule --location $REGION   (for example jj-contracts-schedule)"
