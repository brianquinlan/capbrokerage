# Deploys CAP Brokerage to Google Cloud Run.
# Run from this folder in PowerShell:   .\deploy.ps1
# Settings come from deploy.env (copy deploy.env.example the first time).

$envFile = Join-Path $PSScriptRoot 'deploy.env'
if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $PSScriptRoot 'deploy.env.example') $envFile
  Write-Host "Created deploy.env. Fill in PROJECT_ID and ADMIN_EMAILS, then run .\deploy.ps1 again."
  exit 1
}

$cfg = @{}
Get-Content $envFile | ForEach-Object {
  if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)$') { $cfg[$Matches[1]] = $Matches[2].Trim() }
}
foreach ($k in 'PROJECT_ID', 'REGION', 'SERVICE', 'ADMIN_EMAILS') {
  if (-not $cfg[$k] -or $cfg[$k] -like 'your-*' -or $cfg[$k] -like 'you@*') { Write-Error "Set $k in deploy.env"; exit 1 }
}

function Run([string]$what) {
  if ($LASTEXITCODE -ne 0) { Write-Error "$what failed (exit code $LASTEXITCODE)"; exit 1 }
}

# A random secret for signing login cookies, created once and kept in deploy.env.
if (-not $cfg['SESSION_SECRET']) {
  $cfg['SESSION_SECRET'] = (node -e "console.log(require('crypto').randomBytes(32).toString('hex'))").Trim()
  Run 'Generating SESSION_SECRET (is Node.js installed?)'
  (Get-Content $envFile) -replace '^SESSION_SECRET=.*$', "SESSION_SECRET=$($cfg['SESSION_SECRET'])" | Set-Content $envFile
}

$project = $cfg['PROJECT_ID']
$region = $cfg['REGION']
$service = $cfg['SERVICE']
$sa = "$service@$project.iam.gserviceaccount.com"

gcloud config set project $project; Run 'Selecting project'
Write-Host 'Enabling APIs (first run takes a minute)...'
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firestore.googleapis.com sheets.googleapis.com; Run 'Enabling APIs'

$existing = gcloud iam service-accounts list --filter="email:$sa" --format='value(email)'
if (-not $existing) {
  gcloud iam service-accounts create $service --display-name 'CAP Brokerage'; Run 'Creating service account'
}

# Firestore database (the app's data). Created once, in the same region.
$dbs = gcloud firestore databases list --format='value(name)'
if (-not ($dbs -match '/databases/\(default\)$')) {
  Write-Host 'Creating the Firestore database...'
  gcloud firestore databases create --location=$region --type=firestore-native; Run 'Creating Firestore database'
}

# Let the service account read and write Firestore (retry: a new account takes a moment to appear).
for ($i = 0; $i -lt 6; $i++) {
  gcloud projects add-iam-policy-binding $project --member="serviceAccount:$sa" --role='roles/datastore.user' --condition=None --quiet | Out-Null
  if ($LASTEXITCODE -eq 0) { break }
  Start-Sleep -Seconds 10
}
Run 'Granting Firestore access'

$tz = if ($cfg['APP_TIMEZONE']) { $cfg['APP_TIMEZONE'] } else { 'America/Los_Angeles' }
# "^;^" tells gcloud to split on ";" so ADMIN_EMAILS can contain commas.
$vars = "^;^SPREADSHEET_ID=$($cfg['SPREADSHEET_ID']);GOOGLE_CLIENT_ID=$($cfg['GOOGLE_CLIENT_ID']);ADMIN_EMAILS=$($cfg['ADMIN_EMAILS']);SESSION_SECRET=$($cfg['SESSION_SECRET']);APP_TIMEZONE=$tz"
# Trade confirmation emails (blank SMTP_HOST = off).
foreach ($k in 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'MAIL_BCC') { $vars += ";$k=$($cfg[$k])" }

gcloud run deploy $service --source $PSScriptRoot --region $region --service-account $sa `
  --allow-unauthenticated --max-instances 3 --min-instances 0 --memory 512Mi --cpu 1 `
  --set-env-vars $vars --quiet
Run 'Deploying'

$url = gcloud run services describe $service --region $region --format 'value(status.url)'
Write-Host ''
Write-Host "CAP Brokerage is deployed at: $url"
if ($cfg['SPREADSHEET_ID']) { Write-Host "Share the spreadsheet (Editor) with: $sa" }
if (-not $cfg['GOOGLE_CLIENT_ID']) {
  Write-Host "Next: create the OAuth client with authorized JavaScript origin $url, put its ID in deploy.env as GOOGLE_CLIENT_ID, and run .\deploy.ps1 again."
}
