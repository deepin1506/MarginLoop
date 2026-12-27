#!/usr/bin/env bash
# Starts MarginLoop on this computer with Gemini and the real TriageAgent and Drilldown.
# The keys come from Google Secret Manager straight into the app. They're never shown or written to a file.
#
#   npm run start:connected -- PROJECT_ID [REGION]
#
# Set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION first to hear the natural voice.
set -euo pipefail
cd "$(dirname "$0")/.."

project="${1:-}"; region="${2:-asia-south1}"; port="${PORT:-8080}"
[ -n "$project" ] || { echo "Add your project ID at the end."; exit 2; }
gcloud="${GCLOUD:-$(command -v gcloud || echo "$HOME/google-cloud-sdk/bin/gcloud")}"
[ -x "$gcloud" ] || { echo "The Google Cloud tool (gcloud) isn't on this computer."; exit 1; }
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Something already runs on port $port. If it's MarginLoop, press Ctrl+C in its window, then start this again."
  exit 1
fi

secret() {
  "$gcloud" secrets versions access latest --secret="$1" --project="$project" 2>/dev/null ||
    { echo "Couldn't get \"$1\" from Google. Run: gcloud auth login" >&2; exit 1; }
}
# The other agents' addresses are the ones the live app uses. They aren't secret.
settings="$("$gcloud" run services describe marginloop --project="$project" --region="$region" --format=json 2>/dev/null)" ||
  { echo "Couldn't read the live app's settings from Google. Run: gcloud auth login" >&2; exit 1; }
address() {
  printf '%s' "$settings" | node -e '
    const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
    process.stdout.write(s.spec.template.spec.containers[0].env.find((e) => e.name === process.argv[1])?.value ?? "")' "$1"
}

echo "Getting the keys from Google…"
GEMINI_API_KEY="$(secret gemini-api-key)"
TRIAGE_AGENT_URL="$(address TRIAGE_AGENT_URL)"
TRIAGE_AGENT_KEY="$(secret triage-agent-key)"
DRILLDOWN_URL="$(address DRILLDOWN_URL)"
DRILLDOWN_KEY="$(secret drilldown-key)"
export GEMINI_API_KEY TRIAGE_AGENT_URL TRIAGE_AGENT_KEY DRILLDOWN_URL DRILLDOWN_KEY

echo "Building the app…"
npm run build --silent >/dev/null 2>&1 || { echo "The build didn't work. Run: npm run build"; exit 1; }
exec node apps/server/dist/server.mjs
