#!/usr/bin/env bash
# Deploys CAP Brokerage to Google Cloud Run (macOS, Linux or Cloud Shell).
# Usage: ./deploy.sh     Settings come from deploy.env (copy deploy.env.example).
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f deploy.env ]]; then
  cp deploy.env.example deploy.env
  echo "Created deploy.env. Fill in PROJECT_ID and ADMIN_EMAILS, then run ./deploy.sh again."
  exit 1
fi
set -a; source deploy.env; set +a
for k in PROJECT_ID REGION SERVICE ADMIN_EMAILS; do
  v="${!k:-}"
  if [[ -z "$v" || "$v" == your-* || "$v" == you@* ]]; then echo "Set $k in deploy.env" >&2; exit 1; fi
done

if [[ -z "${SESSION_SECRET:-}" ]]; then
  SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" 2>/dev/null || openssl rand -hex 32)"
  sed -i.bak "s/^SESSION_SECRET=.*/SESSION_SECRET=${SESSION_SECRET}/" deploy.env && rm -f deploy.env.bak
fi

SA="${SERVICE}@${PROJECT_ID}.iam.gserviceaccount.com"
gcloud config set project "$PROJECT_ID"
echo "Enabling APIs (first run takes a minute)..."
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firestore.googleapis.com sheets.googleapis.com
if [[ -z "$(gcloud iam service-accounts list --filter="email:${SA}" --format='value(email)')" ]]; then
  gcloud iam service-accounts create "$SERVICE" --display-name "CAP Brokerage"
fi

# Firestore database (the app's data). Created once, in the same region.
if ! gcloud firestore databases list --format='value(name)' | grep -q '/databases/(default)$'; then
  echo "Creating the Firestore database..."
  gcloud firestore databases create --location="$REGION" --type=firestore-native
fi

# Let the service account read and write Firestore (retry: a new account takes a moment to appear).
for i in 1 2 3 4 5 6; do
  if gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${SA}" --role=roles/datastore.user --condition=None --quiet >/dev/null; then break; fi
  [[ $i == 6 ]] && { echo "Could not grant Firestore access" >&2; exit 1; }
  sleep 10
done

gcloud run deploy "$SERVICE" --source . --region "$REGION" --service-account "$SA" \
  --allow-unauthenticated --max-instances 3 --min-instances 0 --memory 512Mi --cpu 1 \
  --set-env-vars "^;^SPREADSHEET_ID=${SPREADSHEET_ID:-};GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID:-};ADMIN_EMAILS=${ADMIN_EMAILS};SESSION_SECRET=${SESSION_SECRET};APP_TIMEZONE=${APP_TIMEZONE:-America/Los_Angeles};SMTP_HOST=${SMTP_HOST:-};SMTP_PORT=${SMTP_PORT:-};SMTP_USER=${SMTP_USER:-};SMTP_PASS=${SMTP_PASS:-};MAIL_FROM=${MAIL_FROM:-};MAIL_BCC=${MAIL_BCC:-}" \
  --quiet

URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format 'value(status.url)')"
echo
echo "CAP Brokerage is deployed at: $URL"
[[ -n "${SPREADSHEET_ID:-}" ]] && echo "Share the spreadsheet (Editor) with: $SA"
if [[ -z "${GOOGLE_CLIENT_ID:-}" ]]; then
  echo "Next: create the OAuth client with authorized JavaScript origin $URL, put its ID in deploy.env as GOOGLE_CLIENT_ID, and run ./deploy.sh again."
fi
