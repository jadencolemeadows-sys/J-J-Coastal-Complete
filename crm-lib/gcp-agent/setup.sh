#!/usr/bin/env bash
# Sets up the J&J business agent in the "JJ CRM" Google Cloud project. Run it in Cloud Shell:
#   bash <(curl -fsSL https://crm-agent.j-j-coastal-complete.pages.dev/crm-lib/gcp-agent/setup.sh)
# It turns on the Google services the agent uses (Vertex AI Gemini, Cloud Run, Cloud Scheduler, Cloud Build,
# Artifact Registry), creates the agent's own service account, deploys the daily job, schedules it for
# 6:30 AM Florida time, and runs it once so the first report shows up in the CRM.
set -euo pipefail
PROJECT="${PROJECT:-jj-crm-518218}"
REGION="${REGION:-us-east1}"
BASE="${BASE:-https://crm-agent.j-j-coastal-complete.pages.dev/crm-lib/gcp-agent}"
CRM_URL="${CRM_URL:-https://crm.jjcoastalcomplete.pro/crm}"
SA_NAME=jj-agent
SA="$SA_NAME@$PROJECT.iam.gserviceaccount.com"

echo "== Project $PROJECT"
gcloud config set project "$PROJECT" >/dev/null
NUM=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')

echo "== Turning on Google services (takes a minute)"
gcloud services enable aiplatform.googleapis.com run.googleapis.com cloudscheduler.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com iamcredentials.googleapis.com

echo "== Agent service account"
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SA_NAME" --display-name="J&J business agent"
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/aiplatform.user --condition=None --quiet >/dev/null
# Lets Cloud Build build the job from source on projects created after 2024.
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$NUM-compute@developer.gserviceaccount.com" --role=roles/run.builder --condition=None --quiet >/dev/null || true

echo "== Getting the agent code"
DIR="$HOME/jj-agent"; mkdir -p "$DIR"; cd "$DIR"
for f in main.py requirements.txt Dockerfile; do curl -fsSL "$BASE/$f" -o "$f"; done
python3 -c "import ast,sys; ast.parse(open('main.py').read())"

echo "== Deploying the job"
gcloud run jobs deploy jj-agent --source . --region "$REGION" --service-account "$SA" \
  --set-env-vars "CRM_URL=$CRM_URL,GCP_PROJECT=$PROJECT,MODEL=gemini-3.8-flash,SEARCHES_PER_DAY=4,MAX_JOB=250000,MIN_JOB=50000" \
  --task-timeout 900 --max-retries 1 --memory 1Gi --quiet

echo "== Daily schedule, 6:30 AM Florida time"
gcloud run jobs add-iam-policy-binding jj-agent --region "$REGION" --member="serviceAccount:$SA" --role=roles/run.invoker --quiet >/dev/null
URI="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/jj-agent:run"
if gcloud scheduler jobs describe jj-agent-morning --location "$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http jj-agent-morning --location "$REGION" --schedule "30 6 * * *" --time-zone "America/New_York" --uri "$URI" --http-method POST --oauth-service-account-email "$SA" --quiet
else
  gcloud scheduler jobs create http jj-agent-morning --location "$REGION" --schedule "30 6 * * *" --time-zone "America/New_York" --uri "$URI" --http-method POST --oauth-service-account-email "$SA" --quiet
fi

echo "== First run (a few minutes)"
gcloud run jobs execute jj-agent --region "$REGION" --wait || echo "The first run did not finish cleanly. Logs: gcloud run jobs executions list --job jj-agent --region $REGION"
echo "== Done. The report is on the Agent page in the CRM."
